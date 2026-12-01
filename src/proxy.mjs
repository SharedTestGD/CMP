// Local loopback HTTP server that streams YouTube Music audio to the renderer.
// It adds CORS headers (so the Web Audio visualizer can read samples) and
// fetches from googlevideo in small ranged chunks, which avoids throttling.
import http from 'node:http';
import fs from 'node:fs';
import { once } from 'node:events';
import { streamInfo, NeedsYtDlpError } from './yt.mjs';

const CHUNK = 1024 * 1024; // 1 MB
const INFO_TTL = 4 * 60 * 60 * 1000;
const infoCache = new Map(); // id -> { info, at, total }
const inflight = new Map();   // id -> Promise (dedupe concurrent lookups)
export const lastErrors = new Map(); // id -> message
const dbg = (...a) => { if (process.env.CMP_DEBUG) console.log(new Date().toISOString().slice(17, 23), '[proxy]', ...a); };
let APP_DIR = null;
let CACHE_FILE = null;

// Stream URLs carry their own expiry (`expire=` unix seconds, ~6 h). Entries
// are reused until 10 minutes before that, and kept on disk so a replayed or
// restored song starts instantly even after restarting CMP.
function expiresAt(entry) {
  try {
    const e = Number(new URL(entry.info.url).searchParams.get('expire')) * 1000;
    if (e) return e - 10 * 60 * 1000;
  } catch {}
  return entry.at + INFO_TTL;
}
const fresh = (entry) => entry && Date.now() < expiresAt(entry);

function loadDiskCache() {
  try {
    const rows = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    for (const [id, entry] of rows) if (fresh(entry)) infoCache.set(id, entry);
  } catch {}
}
let diskTimer;
export function flushDiskCache() {
  clearTimeout(diskTimer);
  if (CACHE_FILE) try { fs.writeFileSync(CACHE_FILE, JSON.stringify([...infoCache].filter(([, e]) => fresh(e)))); } catch {}
}
function saveDiskCache() {
  if (!CACHE_FILE) return;
  clearTimeout(diskTimer);
  diskTimer = setTimeout(() => {
    try { fs.writeFileSync(CACHE_FILE, JSON.stringify([...infoCache].filter(([, e]) => fresh(e)))); } catch {}
  }, 1000);
}

// Background lookups (prefetch) run at most 2 at a time so hovering over a
// list doesn't start a pile of yt-dlp processes; a song you actually press
// play on never waits in this line.
const PREFETCH_MAX = 2;
let prefetchRunning = 0;
const prefetchQueue = []; // { id, prio, at } — highest prio first, then newest
function pumpPrefetch() {
  while (prefetchRunning < PREFETCH_MAX && prefetchQueue.length) {
    prefetchQueue.sort((a, b) => b.prio - a.prio || b.at - a.at);
    const { id } = prefetchQueue.shift();
    if (fresh(infoCache.get(id)) || inflight.has(id)) continue;
    prefetchRunning++;
    getInfo(id).catch(() => {}).finally(() => { prefetchRunning--; pumpPrefetch(); });
  }
}

function getInfo(id, force = false) {
  const hit = infoCache.get(id);
  if (!force && fresh(hit)) return Promise.resolve(hit);
  if (!force && inflight.has(id)) return inflight.get(id);
  const p = resolveInfo(id).finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}

async function resolveInfo(id) {
  dbg('resolve start', id);
  let info;
  try { info = await streamInfo(id, APP_DIR); lastErrors.delete(id); }
  catch (e) { lastErrors.set(id, { message: e.message, needsYtDlp: e instanceof NeedsYtDlpError }); throw e; }
  // Freshly resolved URLs only start working at `availableAt` (a few seconds
  // later); requesting earlier gets a 403, so wait like yt-dlp does.
  const wait = (info.availableAt || 0) - Date.now();
  dbg('resolved', id, 'wait', wait);
  if (wait > 0) await new Promise((r) => setTimeout(r, Math.min(wait + 250, 30000)));
  let total = Number(info.contentLength) || 0;
  if (!total) {
    const r = await fetch(info.url, { headers: { ...info.headers, Range: 'bytes=0-0' } });
    const cr = r.headers.get('content-range');
    total = cr ? Number(cr.split('/')[1]) : 0;
    try { await r.body?.cancel(); } catch {}
  }
  const entry = { info, at: Date.now(), total };
  infoCache.delete(id); infoCache.set(id, entry);
  while (infoCache.size > 300) infoCache.delete(infoCache.keys().next().value);
  saveDiskCache();
  return entry;
}

// Low-priority warm-up (hover, top search results, up next).
// prio: 3 = hovered, 2/1 = top search results, 0 = next song in the queue.
export function prefetchInfo(id, prio = 2) {
  dbg('prefetch req', id, fresh(infoCache.get(id)) ? 'cached' : inflight.has(id) ? 'inflight' : 'queue');
  if (!/^[\w-]{11}$/.test(id || '') || fresh(infoCache.get(id)) || inflight.has(id)) return true;
  const at = prefetchQueue.findIndex((q) => q.id === id);
  if (at >= 0) prefetchQueue.splice(at, 1);
  prefetchQueue.push({ id, prio: Number(prio) || 0, at: Date.now() });
  prefetchQueue.sort((a, b) => b.prio - a.prio || b.at - a.at);
  prefetchQueue.length = Math.min(prefetchQueue.length, 6); // drop stale, low-priority interest
  pumpPrefetch();
  return true;
}

const ALLOWED_IMG = /(^|\.)(googleusercontent\.com|ytimg\.com|ggpht\.com)$/;

export function startProxy(appDir, cacheFile) {
  APP_DIR = appDir;
  CACHE_FILE = cacheFile || null;
  if (CACHE_FILE) loadDiskCache();
  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Range');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

    const u = new URL(req.url, 'http://localhost');
    const ac = new AbortController();
    let closed = false;
    res.on('close', () => { closed = true; ac.abort(); });

    try {
      // ---- album art (CORS-safe for canvas sampling) ----
      if (u.pathname === '/img') {
        const target = new URL(u.searchParams.get('u') || '');
        if (target.protocol !== 'https:' || !ALLOWED_IMG.test(target.hostname)) { res.writeHead(400); return res.end(); }
        const r = await fetch(target, { signal: ac.signal });
        res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'image/jpeg', 'Cache-Control': 'max-age=86400' });
        return res.end(Buffer.from(await r.arrayBuffer()));
      }

      // ---- audio stream ----
      const m = u.pathname.match(/^\/stream\/([\w-]{11})$/);
      if (!m) { res.writeHead(404); return res.end(); }
      const id = m[1];
      dbg('stream req', id, req.headers.range, fresh(infoCache.get(id)) ? 'cached' : inflight.has(id) ? 'inflight' : 'cold');
      let entry = await getInfo(id);
      dbg('stream ready', id);
      const { total } = entry;
      const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
      let start = range && range[1] ? Number(range[1]) : 0;
      let end = range && range[2] ? Number(range[2]) : total - 1;
      if (range && !range[1] && range[2]) { start = total - Number(range[2]); end = total - 1; }
      end = Math.min(end, total - 1);
      if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${total}` }); return res.end(); }

      const mime = (entry.info.mime || 'audio/webm').split(';')[0];
      res.writeHead(range ? 206 : 200, {
        'Content-Type': mime,
        'Content-Length': end - start + 1,
        'Accept-Ranges': 'bytes',
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${total}` } : {}),
      });
      if (req.method === 'HEAD') return res.end();

      let retried = false;
      for (let pos = start; pos <= end && !closed;) {
        const to = Math.min(pos + CHUNK - 1, end);
        const r = await fetch(entry.info.url, { headers: { ...entry.info.headers, Range: `bytes=${pos}-${to}` }, signal: ac.signal });
        if (!r.ok) {
          try { await r.body?.cancel(); } catch {}
          if (!retried && (r.status === 403 || r.status === 410)) { retried = true; entry = await getInfo(id, true); continue; }
          throw new Error(`upstream ${r.status}`);
        }
        for await (const chunk of r.body) {
          if (closed) break;
          pos += chunk.length;
          if (!res.write(chunk)) await once(res, 'drain');
        }
      }
      res.end();
    } catch (e) {
      if (process.env.CMP_DEBUG) console.error('[proxy]', e);
      if (!closed) {
        if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end(String(e.message || e)); }
        else res.destroy();
      }
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

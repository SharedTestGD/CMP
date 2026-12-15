// YouTube Music backend (main process). Uses youtubei.js (InnerTube API).
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Innertube, Platform, UniversalCache, YTNodes } from 'youtubei.js';

// youtubei.js needs a JS evaluator to decipher stream URLs. Run the player
// snippet in an isolated VM context instead of the main realm.
Platform.shim.eval = (data) => {
  const ctx = vm.createContext({ URL, URLSearchParams, decodeURIComponent, encodeURIComponent, console: { log() {}, warn() {}, error() {} } });
  return vm.runInContext(`(function(){\n${data.output}\n})()`, ctx, { timeout: 5000 });
};

let ytPromise = null, ytCacheDir;
export function getYT(cacheDir) {
  if (cacheDir) ytCacheDir = cacheDir;
  if (!ytPromise) {
    ytPromise = Innertube.create({
      cache: ytCacheDir ? new UniversalCache(true, ytCacheDir) : undefined,
      generate_session_locally: true,
    }).catch((e) => { ytPromise = null; throw e; });
  }
  return ytPromise;
}

// "fetch failed" and friends: the request never got an answer (internet
// dropped, the PC just woke from sleep, a VPN / firewall / antivirus blocked
// it). Different from YouTube answering with an error.
const NET_CODES = /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|EPIPE|UND_ERR_\w+)$/;
function isNetworkError(e) {
  for (let x = e, i = 0; x && i < 5; x = x.cause, i++) {
    if (NET_CODES.test(x.code || '')) return true;
    if (/fetch failed|network|socket hang up|other side closed/i.test(x.message || '')) return true;
  }
  return false;
}
const OFFLINE_MSG = "can't reach YouTube. Check your internet connection, and that no VPN, firewall or antivirus is blocking CMP, then try again.";

// Run a YouTube request. On a network error, start over with a fresh
// connection and try once more (a connection left over from before the PC
// slept is often dead); if that fails too, say so in plain words.
async function withRetry(fn) {
  try { return await fn(await getYT()); } catch (e) {
    if (!isNetworkError(e)) throw e;
    ytPromise = null;
    await new Promise((r) => setTimeout(r, 700));
    try { return await fn(await getYT()); } catch (e2) {
      if (isNetworkError(e2)) { const err = new Error(OFFLINE_MSG); err.offline = true; throw err; }
      throw e2;
    }
  }
}

const txt = (t) => (t == null ? '' : typeof t === 'string' ? t : t.toString?.() ?? String(t.text ?? ''));
const bestThumb = (thumbs) => {
  const arr = Array.isArray(thumbs) ? thumbs : thumbs?.contents || [];
  if (!arr.length) return '';
  const t = [...arr].sort((a, b) => (b.width || 0) - (a.width || 0))[0];
  return (t.url || '').replace(/=w\d+-h\d+/, '=w544-h544');
};

function mapSong(item) {
  const id = item.id || item.video_id || item.videoId;
  if (!id) return null;
  const artists = (item.artists || item.authors || []).map((a) => a.name).filter(Boolean);
  return {
    id,
    title: txt(item.title) || txt(item.name) || 'Unknown',
    artist: artists.join(', ') || txt(item.author?.name) || txt(item.author) || '',
    album: txt(item.album?.name),
    duration: item.duration?.seconds || 0,
    thumb: bestThumb(item.thumbnail?.contents || item.thumbnails || item.thumbnail),
    type: item.item_type === 'video' ? 'video' : 'audio only',
  };
}

// A playlist in search results: who made it and how popular, from the row's
// second line ("Lofi Fruits • 3.3M views").
function mapPlaylist(item) {
  if (!item.id) return null;
  const line = (item.flex_columns || []).slice(1).map((c) => txt(c.title)).join(' • ');
  return {
    id: item.id,
    title: txt(item.title) || 'Untitled playlist',
    author: txt(item.author?.name) || (typeof item.author === 'string' ? item.author : '') || line.split(' • ')[0] || '',
    info: line.split(' • ').slice(1).join(' • '),
    thumb: bestThumb(item.thumbnail?.contents || item.thumbnails || item.thumbnail),
  };
}

export async function search(query, filter = 'song') {
  const res = await withRetry((yt) => yt.music.search(query, { type: filter }));
  if (filter === 'playlist') {
    return (res.contents || []).flatMap((s) => s.contents || [])
      .filter((i) => i.item_type === 'playlist').map(mapPlaylist).filter(Boolean);
  }
  const out = [];
  for (const shelf of res.contents || []) {
    for (const item of shelf.contents || []) {
      if (item.item_type && !['song', 'video'].includes(item.item_type)) continue;
      const s = mapSong(item);
      if (s) out.push(s);
    }
  }
  return out;
}

export async function suggestions(query) {
  try {
    const sections = await withRetry((yt) => yt.music.getSearchSuggestions(query));
    const out = [];
    for (const sec of sections) for (const c of sec.contents || []) {
      const t = txt(c.suggestion) || txt(c.query);
      if (t) out.push(t);
    }
    return out.slice(0, 8);
  } catch { return []; }
}

// The songs in a YouTube Music playlist. Big playlists come in pages of about
// 100; stop at `max` so a 5,000-song playlist doesn't take forever.
export async function playlist(id, max = 500) {
  const pl = await withRetry((yt) => yt.music.getPlaylist(id));
  const tracks = [], seen = new Set();
  const take = (items) => {
    for (const it of items || []) {
      if (it.item_type && !['song', 'video'].includes(it.item_type)) continue;
      const s = mapSong(it);
      if (s && !seen.has(s.id)) { seen.add(s.id); tracks.push(s); }
    }
  };
  take(pl.items);
  let page = pl;
  while (page.has_continuation && tracks.length < max) {
    try { page = await withRetry(() => page.getContinuation()); } catch { break; }
    const before = tracks.length;
    take(page.items);
    if (tracks.length === before) break; // nothing new: stop rather than loop
  }
  const h = pl.header || {};
  return {
    id,
    title: txt(h.title) || 'Playlist',
    info: [txt(h.subtitle), txt(h.second_subtitle)].filter(Boolean).join(' · '),
    thumb: bestThumb(h.thumbnail?.contents || h.thumbnails || h.thumbnail),
    tracks: tracks.slice(0, max),
    more: tracks.length >= max && !!page.has_continuation,
  };
}

export async function upNext(videoId) {
  const panel = await withRetry((yt) => yt.music.getUpNext(videoId, true));
  return (panel.contents || [])
    .filter((c) => c.is(YTNodes.PlaylistPanelVideo))
    .map((c) => mapSong({ ...c, id: c.video_id, artists: c.artists, thumbnail: c.thumbnail, duration: c.duration }))
    .filter(Boolean)
    .filter((s) => s.id !== videoId);
}

// ------------------------------------------------------------------ streams
// YouTube now refuses most stream requests past the first ~1 MB unless the
// client proves it is a real browser (a "PO token"). yt-dlp keeps up with
// those changes, so it is the primary resolver; youtubei.js is a fallback.
const execFileP = promisify(execFile);
let ytdlpPath; // undefined = not looked up yet, null = not found

export async function findYtDlp(appDir) {
  if (ytdlpPath !== undefined) return ytdlpPath;
  const exe = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const candidates = [
    appDir && path.join(appDir, 'bin', exe),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', exe),
    ...(process.env.PATH || '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, exe)),
    ...wingetPackageDirs().map((d) => path.join(d, exe)),
  ].filter(Boolean);
  ytdlpPath = candidates.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
  return ytdlpPath;
}
export function resetYtDlp() { ytdlpPath = undefined; }

// winget installs portable apps under WinGet\Packages\<id>_<source>\ and may not
// add a Links shim or update PATH until the next login.
function wingetPackageDirs() {
  const root = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
  try { return fs.readdirSync(root).filter((d) => /^yt-dlp\.yt-dlp/i.test(d)).map((d) => path.join(root, d)); } catch { return []; }
}

let jsRuntimeFlagOk = true;
async function streamViaYtDlp(bin, videoId) {
  const base = ['-j', '--no-playlist', '--no-warnings', '--no-progress',
    '-f', 'bestaudio[acodec=opus][protocol^=http]/bestaudio[protocol^=http]/bestaudio',
    `https://music.youtube.com/watch?v=${videoId}`];
  // yt-dlp needs a JavaScript runtime to solve YouTube's player challenges.
  // CMP brings its own: CMP.exe runs as plain Node when ELECTRON_RUN_AS_NODE
  // is set, so playback works on PCs without Node.js installed. (yt-dlp passes
  // the environment on to the runtime it starts.)
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  const run = (extra) => execFileP(bin, [...extra, ...base], { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 60000, env });
  let out;
  try {
    out = (await run(jsRuntimeFlagOk ? ['--js-runtimes', `node:${process.execPath}`] : [])).stdout;
  } catch (e) {
    if (jsRuntimeFlagOk && /js-runtimes/.test(e.stderr || '')) { jsRuntimeFlagOk = false; out = (await run([])).stdout; }
    else throw new Error((e.stderr || e.message || '').trim().split('\n').pop());
  }
  const j = JSON.parse(out);
  if (!j.url) throw new Error('yt-dlp returned no URL');
  return {
    url: j.url,
    headers: j.http_headers || {},
    client: 'yt-dlp',
    mime: j.ext === 'webm' ? 'audio/webm' : j.ext === 'm4a' || j.ext === 'mp4' ? 'audio/mp4' : `audio/${j.ext}`,
    contentLength: j.filesize || 0,
    // YouTube now rejects (403) a freshly resolved URL until this moment.
    availableAt: (Number(j.available_at) || 0) * 1000,
    meta: {
      id: videoId, title: j.track || j.title || '', artist: j.artist || j.creator || j.uploader || '',
      duration: j.duration || 0, thumb: j.thumbnail || '',
    },
  };
}

async function streamViaYoutubei(videoId) {
  const yt = await getYT();
  let lastErr;
  for (const client of ['YTMUSIC', 'IOS', 'YTMUSIC_ANDROID', 'WEB']) {
    try {
      const info = client.startsWith('YTMUSIC') ? await yt.music.getInfo(videoId, { client }) : await yt.getBasicInfo(videoId, { client });
      const fmt = info.chooseFormat({ type: 'audio', quality: 'best', format: 'any' });
      const url = await fmt.decipher(yt.session.player);
      const len = Number(fmt.content_length) || 0;
      // Probe past the first MB — that's where un-tokened requests get a 403.
      if (len > 1.5e6) {
        const p = await fetch(url, { headers: { Range: `bytes=${len - 2000}-${len - 1}` } });
        try { await p.body?.cancel(); } catch {}
        if (!p.ok) throw new Error(`stream blocked (${p.status})`);
      }
      const b = info.basic_info || {};
      return {
        url, headers: {}, client, mime: fmt.mime_type, contentLength: len,
        meta: { id: videoId, title: b.title || '', artist: b.author || '', duration: b.duration || 0, thumb: bestThumb(b.thumbnail) },
      };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Could not resolve stream');
}

export class NeedsYtDlpError extends Error {}

export async function streamInfo(videoId, appDir) {
  const bin = await findYtDlp(appDir);
  if (bin) {
    try { return await streamViaYtDlp(bin, videoId); }
    catch (e) { try { return await streamViaYoutubei(videoId); } catch { throw new Error(`yt-dlp: ${e.message}`); } }
  }
  try { return await streamViaYoutubei(videoId); }
  catch { throw new NeedsYtDlpError('YouTube blocked the built-in stream resolver. Install yt-dlp to enable playback.'); }
}

export async function ytLyrics(videoId) {
  const yt = await getYT();
  try {
    const l = await yt.music.getLyrics(videoId);
    return l?.description ? txt(l.description) : '';
  } catch { return ''; }
}

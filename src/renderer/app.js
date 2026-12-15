import { STYLES, PALETTES, resolvePalette, drawViz, fitCanvas, level } from './viz.js';
import { DotDisc } from './disc.js';
import { BUILTIN_VINYLS, DEFAULT_VINYL, ZONES, normalizeVinyl, sameVinyl, themeVinyl } from './vinyl.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const api = window.cmp;

let S = await api.settings.get();
const DEFAULTS = await api.settings.defaults();
const { port } = await api.info();
const BASE = `http://127.0.0.1:${port}`;
const img = (u) => (u ? `${BASE}/img?u=${encodeURIComponent(u)}` : '');
const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(msg, ms = 2200) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), ms);
}

// ================================================================ settings
const THEMES = {
  ICE: { bg: '#07101a', fg: '#d6eef8', accent: '#8be9ff', dim: '#5b7d90', border: '#9fdcf0' },
  AMBER: { bg: '#110b03', fg: '#ffd9a0', accent: '#ffb000', dim: '#8a6a3a', border: '#ffbf4d' },
  MATRIX: { bg: '#020a04', fg: '#b8ffc8', accent: '#39ff6a', dim: '#3f7a4c', border: '#5dff86' },
  SYNTHWAVE: { bg: '#0f0618', fg: '#f5d6ff', accent: '#ff3ddc', dim: '#7d5a92', border: '#c77dff' },
  BLOOD: { bg: '#120406', fg: '#ffd6db', accent: '#ff3b5c', dim: '#8a4a55', border: '#ff6b81' },
  MONO: { bg: '#0b0b0b', fg: '#e8e8e8', accent: '#ffffff', dim: '#777777', border: '#cfcfcf' },
};

async function setSetting(path, value) {
  const patch = {}; let o = patch; const keys = path.split('.');
  keys.slice(0, -1).forEach((k) => (o = o[k] = {}));
  o[keys.at(-1)] = value;
  S = await api.settings.set(patch);
  applySettings();
}
const get = (path, obj = S) => path.split('.').reduce((o, k) => o?.[k], obj);

// The big home-page title shrinks to fit the panel; if it would get too small
// to read, it wraps onto more lines instead.
function fitTitle() {
  const el = $('#big-title');
  el.style.fontSize = ''; el.classList.remove('wrap');
  const avail = el.clientWidth;
  if (!avail) return; // home view hidden: refit when it is shown
  const need = el.scrollWidth;
  if (need <= avail) return;
  const base = parseFloat(getComputedStyle(el).fontSize);
  const size = Math.max(Math.min(base, 40), Math.floor((base * avail) / need) - 1);
  el.style.fontSize = `${size}px`;
  if (el.scrollWidth > el.clientWidth) el.classList.add('wrap');
  // Keep a wrapped title to about three lines, and never taller than the
  // panel has room for (small windows).
  const home = $('#view-home');
  let s = size;
  const tooBig = () => (el.classList.contains('wrap') && el.scrollHeight > s * 1.05 * 3 + 4) || home.scrollHeight > home.clientHeight + 1;
  while (s > 18 && tooBig()) {
    s -= 2; el.style.fontSize = `${s}px`;
    if (!el.classList.contains('wrap') && el.scrollWidth > el.clientWidth) el.classList.add('wrap');
  }
}
new ResizeObserver(() => fitTitle()).observe(document.querySelector('#view-home'));
document.fonts?.ready.then(() => fitTitle());

function applySettings() {
  const r = document.documentElement.style;
  for (const k of ['bg', 'fg', 'accent', 'dim', 'border']) r.setProperty(`--${k}`, S.theme[k]);
  r.setProperty('--glow', S.theme.glow);
  document.body.classList.toggle('no-crt', !S.scanlines);
  const crt = { ...DEFAULTS.crt, ...S.crt };
  r.setProperty('--crt-a', crt.strength);
  r.setProperty('--crt-p', `${crt.spacing}px`);
  r.setProperty('--crt-v', crt.vignette);
  r.setProperty('--crt-f', crt.flicker);
  r.setProperty('--crt-g', crt.grain);
  // the extra layers only exist (and only animate) when they're turned up
  document.body.classList.toggle('crt-v', crt.vignette > 0);
  document.body.classList.toggle('crt-f', crt.flicker > 0);
  document.body.classList.toggle('crt-g', crt.grain > 0);
  r.setProperty('--radius', `${S.window?.radius ?? DEFAULTS.window.radius}px`);
  if ($('#window-form')?.childElementCount) {
    const cur = windowLook(), looks = allWindowLooks();
    $$('#window-form [data-wl]').forEach((b) => b.classList.toggle('on', sameWindowLook(looks[+b.dataset.wl].look, cur)));
  }
  $('#big-title').textContent = S.title;
  fitTitle();
  $('#big-sub').textContent = S.subtitle;
  $('#tb-title').textContent = S.title.toLowerCase();
  $('#home-viz').style.display = S.homeViz ? '' : 'none';
  disc.setStyle(S.vinyl);
  vizColors = resolvePalette(S.viz.palette, S.viz.custom, S.theme);
  waveCache.key = ''; // theme may have changed
  renderVizChips();
  $('#q-auto').classList.toggle('on', !!S.autoplay);
}

// ================================================================ audio engine
const audio = new Audio();
audio.crossOrigin = 'anonymous';
audio.preload = 'auto';
let actx, analyser, gain;
const freq = new Uint8Array(1024);
const waveRaw = new Uint8Array(2048);
const wave = new Uint8Array(256).fill(128);

function ensureAudio() {
  if (actx) { if (actx.state === 'suspended') actx.resume(); return; }
  actx = new AudioContext({ latencyHint: 'playback' });
  const src = actx.createMediaElementSource(audio);
  analyser = actx.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0.78;
  gain = actx.createGain();
  gain.gain.value = S.volume;
  src.connect(analyser); analyser.connect(gain); gain.connect(actx.destination);
}

// The bar, scroll wheel and arrow keys go up to 100%. A typed value can go
// higher (click the % number); above 150% asks twice first (see askLoud).
function setVolume(v, { typed = false } = {}) {
  if (!Number.isFinite(v)) return;
  if (!typed) v = Math.min(v, Math.max(1, S.volume)); // never pulls a boosted volume up or snaps it down to 100%
  v = Math.round(Math.max(0, v) * 100) / 100;
  S.volume = v;
  if (gain) gain.gain.setTargetAtTime(v, actx.currentTime, 0.02);
  const n = Math.round(Math.min(1, v) * 20);
  $('#vol-bar').textContent = '#'.repeat(n) + '-'.repeat(20 - n);
  $('#vol-pct').textContent = `${Math.round(v * 100)}%`;
  $('#volume').classList.toggle('boost', v > 1);
  clearTimeout(setVolume.t); setVolume.t = setTimeout(() => api.settings.set({ volume: v }), 400);
}

// analysis tick: feeds both the local visuals and the overlay (setInterval
// keeps running while minimized, unlike requestAnimationFrame).
let quietTicks = 0;
const fpsCap = () => Math.min(60, Math.max(10, +S.fps || 30));
(function analysisTick() {
  setTimeout(analysisTick, 1000 / fpsCap());
  if (!analyser) return;
  analyser.getByteFrequencyData(freq);
  analyser.getByteTimeDomainData(waveRaw);
  for (let i = 0; i < 256; i++) wave[i] = waveRaw[i * 8];
  if (!overlayState.visible) return;
  const silent = audio.paused && freq[4] === 0 && freq[40] === 0;
  quietTicks = silent ? quietTicks + 1 : 0;
  if (quietTicks < 20) api.viz.send({ f: freq, w: wave });
})();

// ================================================================ queue / playback
let queue = [];
let idx = -1;
let current = null;
let repeat = 'off'; // off | all | one
let failCount = 0;
let peaks = null;
let lyricData = null;
let loadToken = 0;

function sendNP() {
  api.np.send(current ? { title: current.title, artist: current.artist, thumb: img(current.thumb), playing: !audio.paused } : null);
}

function updateMeta() {
  $('#m-name').textContent = current ? (current.artist ? `${current.artist} - ${current.title}` : current.title) : 'nothing playing';
  $('#m-artist').textContent = current?.artist || '-';
  $('#m-type').textContent = current ? `${current.type || 'audio only'}${current.album ? ` · ${current.album}` : ''}` : '-';
  document.title = current ? `${current.title} — CMP` : 'CMP';
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = current ? new MediaMetadata({
      title: current.title, artist: current.artist, album: current.album || '',
      artwork: current.thumb ? [{ src: img(current.thumb), sizes: '544x544', type: 'image/jpeg' }] : [],
    }) : null;
  }
}

async function playIndex(i, { autostart = true, startAt = 0 } = {}) {
  if (i < 0 || i >= queue.length) return;
  idx = i; current = queue[i];
  const token = ++loadToken;
  updateMeta(); renderQueue(); highlightResults();
  peaks = null; lyricData = null; renderLyrics();
  disc.setArt(img(current.thumb));
  audio.src = `${BASE}/stream/${current.id}`;
  if (startAt) audio.currentTime = startAt;
  sendNP();
  saveSession();
  if (autostart) {
    ensureAudio();
    try { await audio.play(); } catch (e) { if (token === loadToken && e.name !== 'AbortError') toast('playback failed: ' + e.message); }
  }
  loadWaveform(current.id, token);
  loadLyrics(current, token);
  if (idx >= queue.length - 1 && S.autoplay) extendWithUpNext();
  prefetchNext();
}

// Resolve the next track's stream ahead of time so skipping is instant.
function prefetchNext() {
  clearTimeout(prefetchNext.t);
  prefetchNext.t = setTimeout(() => { const n = queue[idx + 1]; if (n) api.yt.prepare(n.id, 0); }, 1500);
}

async function loadWaveform(id, token) {
  try {
    ensureAudio();
    const buf = await (await fetch(`${BASE}/stream/${id}`)).arrayBuffer();
    if (token !== loadToken) return;
    const ab = await actx.decodeAudioData(buf);
    if (token !== loadToken) return;
    const ch = ab.getChannelData(0), N = 600, step = Math.floor(ch.length / N);
    const p = new Float32Array(N); let max = 0;
    for (let i = 0; i < N; i++) {
      let s = 0;
      for (let k = i * step, e = k + step; k < e; k += 16) s += ch[k] * ch[k];
      p[i] = Math.sqrt(s / (step / 16)); max = Math.max(max, p[i]);
    }
    for (let i = 0; i < N; i++) p[i] = Math.pow(p[i] / (max || 1), 0.85);
    peaks = p;
  } catch { /* waveform is cosmetic */ }
}

let upNextBusy = false;
async function extendWithUpNext() {
  if (upNextBusy || !current) return;
  upNextBusy = true;
  try {
    const more = await api.yt.upNext(current.id);
    const have = new Set(queue.map((s) => s.id));
    const add = more.filter((s) => !have.has(s.id)).slice(0, 25);
    queue.push(...add);
    renderQueue();
    prefetchNext();
  } catch {} finally { upNextBusy = false; }
}

async function next(auto = false) {
  if (!queue.length) return;
  if (auto && repeat === 'one') { audio.currentTime = 0; audio.play(); return; }
  if (idx + 1 < queue.length) return playIndex(idx + 1);
  if (repeat === 'all') return playIndex(0);
  if (S.autoplay) { await extendWithUpNext(); if (idx + 1 < queue.length) return playIndex(idx + 1); }
  if (auto) { audio.pause(); toast('end of queue'); }
}
function prev() {
  if (audio.currentTime > 3 || idx <= 0) { audio.currentTime = 0; return; }
  playIndex(idx - 1);
}
function toggle() {
  if (!current) { if (queue.length) playIndex(Math.max(0, idx)); return; }
  ensureAudio();
  if (audio.paused) audio.play().catch(() => {}); else audio.pause();
}

function playList(list, i) { queue = list.slice(); playIndex(i); }
function enqueue(song, nextUp = false) {
  if (nextUp && idx >= 0) queue.splice(idx + 1, 0, song); else queue.push(song);
  renderQueue();
  toast(nextUp ? `plays next: ${song.title}` : `queued: ${song.title}`);
  if (!current) playIndex(queue.length - 1);
}

audio.addEventListener('play', () => { $('#b-play').textContent = 'PAUSE'; sendNP(); });
audio.addEventListener('pause', () => { $('#b-play').textContent = 'PLAY'; sendNP(); saveSession(); });
audio.addEventListener('playing', () => { failCount = 0; });
audio.addEventListener('ended', () => next(true));
audio.addEventListener('error', async () => {
  if (!current || !audio.src) return;
  $('#b-play').textContent = 'PLAY';
  const err = await api.yt.lastError(current.id).catch(() => null);
  if (err?.needsYtDlp) { showSetup(); return; }
  failCount++;
  toast(`could not stream "${current.title}"${failCount < 3 ? ' — skipping' : ''}`);
  if (failCount < 3) setTimeout(() => next(true), 800);
});

if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', () => toggle());
  ms.setActionHandler('pause', () => toggle());
  ms.setActionHandler('nexttrack', () => next());
  ms.setActionHandler('previoustrack', () => prev());
  ms.setActionHandler('seekto', (d) => { audio.currentTime = d.seekTime; });
}
api.onMedia((cmd) => ({ toggle, next: () => next(), prev }[cmd]?.()));

// ---- stream engine (yt-dlp) setup notice
function showSetup() { $('#setup').classList.add('on'); $('#setup-status').textContent = ''; }
$('#setup-close').addEventListener('click', () => $('#setup').classList.remove('on'));
$('#setup-copy').addEventListener('click', () => { navigator.clipboard.writeText($('#setup-cmd').textContent); toast('copied'); });
$('#setup-recheck').addEventListener('click', async () => {
  const b = await api.yt.backend(true);
  if (b.ytdlp) { $('#setup').classList.remove('on'); toast('yt-dlp found — playing'); if (current) playIndex(idx); }
  else $('#setup-status').textContent = 'not found yet (restart CMP after installing if needed)';
});

// persist the queue between launches (does not auto-play)
function saveSession() {
  try { localStorage.setItem('session', JSON.stringify({ queue: queue.slice(0, 200), idx, t: audio.currentTime || 0, repeat })); } catch {}
}
function restoreSession() {
  try {
    const s = JSON.parse(localStorage.getItem('session') || 'null');
    if (!s?.queue?.length) return;
    queue = s.queue; repeat = s.repeat || 'off';
    if (s.idx >= 0 && s.idx < queue.length) playIndex(s.idx, { autostart: false, startAt: s.t });
    renderQueue();
  } catch {}
}
setInterval(() => { if (!audio.paused) saveSession(); }, 10000);

// ================================================================ views
function showView(name) {
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  $$('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.view === name));
  currentView = name;
  if (name === 'lyrics') scrollLyric(true);
  if (name === 'playlists') renderPlaylists();
  if (name === 'vinyl') renderVinylForm();
}
let currentView = 'home';
$$('.tabs button').forEach((b) => b.addEventListener('click', () => showView(currentView === b.dataset.view ? 'home' : b.dataset.view)));

// ---- search
let filter = 'song';
let results = [];
$$('[data-filter]').forEach((b) => b.addEventListener('click', () => {
  filter = b.dataset.filter;
  $$('[data-filter]').forEach((x) => x.classList.toggle('on', x === b));
  if ($('#search').value.trim()) doSearch($('#search').value.trim());
}));

function songRow(s, i, extra = '') {
  return `<div class="item" data-i="${i}" data-id="${esc(s.id)}">
    <span class="idx">${String(i + 1).padStart(2, '0')}</span>
    ${s.thumb ? `<img loading="lazy" src="${esc(img(s.thumb))}">` : '<span></span>'}
    <span class="tt"><b>${esc(s.title)}</b><span>${esc(s.artist)}${s.album ? ` · ${esc(s.album)}` : ''}</span></span>
    <span class="dur">${s.duration ? fmt(s.duration) : ''}</span>
    <span>${extra}</span>
  </div>`;
}

// ---- YouTube Music playlists (the "playlists" filter)
let plHits = [];            // playlists found by the last search
let ytPl = null;            // the YouTube playlist being looked at, or null
const ytPlCache = new Map(); // id -> loaded playlist, so going back and forth is instant
let searchToken = 0;        // a newer search or click wins over a slow older one
const songActs = `<button class="act" data-act="next" title="play next">&raquo;</button><button class="act" data-act="add" title="add to a playlist (or the queue)">+</button>`;

function renderPlHits(q) {
  ytPl = null; results = [];
  $('#search-status').textContent = `${plHits.length} playlists for "${q}"`;
  $('#results').innerHTML = plHits.map((p, i) => `<div class="item pl-hit" data-pi="${i}" title="open this playlist">
    <span class="idx">${String(i + 1).padStart(2, '0')}</span>
    ${p.thumb ? `<img loading="lazy" src="${esc(img(p.thumb))}">` : '<span></span>'}
    <span class="tt"><b>${esc(p.title)}</b><span>${esc(p.author)}${p.info ? ` · ${esc(p.info)}` : ''}</span></span>
    <span class="dur">playlist</span>
    <span><button class="act" data-act="pl-play" title="play this playlist">&#9654;</button><button class="act" data-act="pl-save" title="save to your PLAYLISTS">+</button></span>
  </div>`).join('') || '<div class="muted">no playlists found.</div>';
}
async function loadYtPlaylist(id) {
  if (ytPlCache.has(id)) return ytPlCache.get(id);
  const p = await api.yt.playlist(id);
  ytPlCache.set(id, p);
  return p;
}
async function openYtPlaylist(i) {
  const hit = plHits[i]; if (!hit) return;
  const my = ++searchToken;
  $('#search-status').textContent = `loading "${hit.title}"...`;
  try {
    const p = await loadYtPlaylist(hit.id);
    if (my !== searchToken) return;
    ytPl = p; results = p.tracks;
    $('#search-status').textContent = `${p.tracks.length}${p.more ? '+' : ''} songs in this playlist`;
    $('#results').innerHTML = `<div class="pl-bar">
        <button class="chip" data-pl="back" title="back to the playlists">&larr; back</button>
        <span class="pl-name"><b>${esc(p.title)}</b><span class="muted">${esc(hit.author)}${p.info ? ` · ${esc(p.info)}` : ''}</span></span>
        <button class="chip" data-pl="play">play all</button><button class="chip" data-pl="shuffle">shuffle</button><button class="chip" data-pl="save" title="save to your PLAYLISTS">save to my playlists</button>
      </div>` + (p.tracks.map((s, k) => songRow(s, k, songActs)).join('') || '<div class="muted">this playlist has no playable songs.</div>');
    $('#results').scrollTop = 0;
    highlightResults();
    p.tracks.slice(0, 1).forEach((s) => api.yt.prepare(s.id, 2));
  } catch (e) {
    if (my === searchToken) $('#search-status').textContent = `couldn't open the playlist: ${errText(e)}`;
  }
}
const shuffled = (a) => { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
function playYtPlaylist(p, mix = false) {
  if (!p.tracks.length) { toast('this playlist has no playable songs'); return; }
  playList(mix ? shuffled(p.tracks) : p.tracks, 0);
  toast(`playing "${p.title}" (${p.tracks.length} songs)`);
}
function saveYtPlaylist(p) {
  if (!p.tracks.length) { toast('this playlist has no playable songs'); return; }
  const have = playlists.find((x) => x.src === p.id);
  if (have) { have.songs = p.tracks.map(plSong); plSave(); toast(`updated "${have.name}" in PLAYLISTS (${p.tracks.length} songs)`); return; }
  const mine = plCreate(p.title, p.tracks);
  mine.src = p.id; plSave(); // remember where it came from, so saving again updates it
  toast(`saved "${mine.name}" to PLAYLISTS (${p.tracks.length} songs)`);
}
// play / save straight from the list of playlists
async function ytPlaylistAction(i, act) {
  const hit = plHits[i]; if (!hit) return;
  toast(`loading "${hit.title}"...`);
  try {
    const p = await loadYtPlaylist(hit.id);
    if (act === 'pl-play') playYtPlaylist(p); else saveYtPlaylist(p);
  } catch (e) { toast(`couldn't load the playlist: ${errText(e)}`); }
}

let lastQuery = '';
async function doSearch(q) {
  showView('search');
  lastQuery = q;
  const my = ++searchToken;
  $('#search-status').textContent = `searching "${q}"...`;
  $('#results').innerHTML = '';
  if (filter === 'playlist') {
    try {
      const hits = await api.yt.search(q, 'playlist');
      if (my !== searchToken) return;
      plHits = hits; renderPlHits(q);
    } catch (e) { if (my === searchToken) $('#search-status').textContent = `search failed: ${errText(e)}`; }
    return;
  }
  ytPl = null;
  try {
    const found = await api.yt.search(q, filter);
    if (my !== searchToken) return;
    results = found;
    $('#search-status').textContent = `${results.length} results for "${q}"`;
    $('#results').innerHTML = results.map((s, i) => songRow(s, i, songActs)).join('') || '<div class="muted">no results.</div>';
    highlightResults();
    // Look up the top hits right away; YouTube makes a fresh stream link wait
    // a few seconds, so this usually finishes before you click.
    results.slice(0, 2).forEach((s, i) => api.yt.prepare(s.id, 2 - i));
  } catch (e) {
    if (my === searchToken) $('#search-status').textContent = `search failed: ${errText(e)}`;
  }
}
// Errors from the main process arrive as "Error invoking remote method 'x': Error: msg"; keep just msg.
const errText = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']*': (\w*Error: )?/, '');
$('#results').addEventListener('click', (e) => {
  const bar = e.target.closest('[data-pl]');
  if (bar && ytPl) {
    const a = bar.dataset.pl;
    if (a === 'back') { ++searchToken; renderPlHits(lastQuery); }
    else if (a === 'play') playYtPlaylist(ytPl);
    else if (a === 'shuffle') playYtPlaylist(ytPl, true);
    else if (a === 'save') saveYtPlaylist(ytPl);
    return;
  }
  const hit = e.target.closest('.pl-hit');
  if (hit) {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act) ytPlaylistAction(+hit.dataset.pi, act); else openYtPlaylist(+hit.dataset.pi);
    return;
  }
  const row = e.target.closest('.item'); if (!row) return;
  const s = results[+row.dataset.i];
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'add') openPlaylistMenu(s, e.target.closest('[data-act]'));
  else if (act === 'next') enqueue(s, true);
  else playList(results, +row.dataset.i);
});
// Hovering a song for a moment starts looking it up in the background.
let hoverPrep;
document.addEventListener('pointerover', (e) => {
  const row = e.target.closest?.('.item[data-id]');
  if (!row || row === hoverPrep?.row) return;
  clearTimeout(hoverPrep?.t);
  hoverPrep = { row, t: setTimeout(() => api.yt.prepare(row.dataset.id, 3), 250) };
});
document.addEventListener('pointerout', (e) => {
  if (hoverPrep && !hoverPrep.row.contains(e.relatedTarget)) { clearTimeout(hoverPrep.t); hoverPrep = null; }
});
function highlightResults() {
  $$('#results .item').forEach((r) => r.classList.toggle('current', r.dataset.id === current?.id));
}

// suggestions
const input = $('#search'), sug = $('#suggest');
let sugSel = -1, sugList = [];
input.addEventListener('input', () => {
  clearTimeout(input.t);
  const q = input.value.trim();
  if (!q) { sug.classList.remove('on'); return; }
  input.t = setTimeout(async () => {
    sugList = await api.yt.suggest(q).catch(() => []);
    if (input.value.trim() !== q) return;
    sugSel = -1;
    sug.innerHTML = sugList.map((s) => `<div>${esc(s)}</div>`).join('');
    sug.classList.toggle('on', sugList.length > 0 && document.activeElement === input);
  }, 220);
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!sugList.length) return;
    e.preventDefault();
    sugSel = (sugSel + (e.key === 'ArrowDown' ? 1 : -1) + sugList.length) % sugList.length;
    [...sug.children].forEach((d, i) => d.classList.toggle('sel', i === sugSel));
  } else if (e.key === 'Enter') {
    if (sugSel >= 0 && sug.classList.contains('on')) input.value = sugList[sugSel];
    sug.classList.remove('on');
    if (input.value.trim()) doSearch(input.value.trim());
  } else if (e.key === 'Escape') { sug.classList.remove('on'); input.blur(); }
});
input.addEventListener('blur', () => setTimeout(() => sug.classList.remove('on'), 150));
sug.addEventListener('mousedown', (e) => {
  const d = e.target.closest('div'); if (!d) return;
  input.value = d.textContent; sug.classList.remove('on'); doSearch(input.value);
});

// ---- queue
function renderQueue() {
  $('#queue-count').textContent = queue.length ? `${idx + 1}/${queue.length}` : 'empty — search something';
  $('#queue').innerHTML = queue.map((s, i) => songRow(s, i, `<span class="acts"><button class="act" data-act="pl" title="add to a playlist">+</button><button class="act" data-act="rm" title="remove from queue">x</button></span>`)).join('');
  $$('#queue .item').forEach((r) => r.classList.toggle('current', +r.dataset.i === idx));
  $('#q-repeat').textContent = `repeat: ${repeat}`;
  $('#q-repeat').classList.toggle('on', repeat !== 'off');
}
$('#queue').addEventListener('click', (e) => {
  const row = e.target.closest('.item'); if (!row) return;
  const i = +row.dataset.i;
  if (e.target.closest('[data-act="pl"]')) { openPlaylistMenu(queue[i], e.target.closest('[data-act]')); return; }
  if (e.target.closest('[data-act="rm"]')) {
    queue.splice(i, 1);
    if (i < idx) idx--; else if (i === idx) { idx--; if (queue.length) next(); else { audio.pause(); current = null; updateMeta(); } }
    renderQueue(); saveSession();
  } else playIndex(i);
});
$('#q-shuffle').addEventListener('click', () => {
  const rest = queue.splice(idx + 1);
  for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
  queue.push(...rest); renderQueue(); toast('shuffled up next');
});
$('#q-repeat').addEventListener('click', () => { repeat = { off: 'all', all: 'one', one: 'off' }[repeat]; renderQueue(); saveSession(); });
$('#q-auto').addEventListener('click', () => { setSetting('autoplay', !S.autoplay); toast(`autoplay ${!S.autoplay ? 'off' : 'on'}`); });
$('#q-save').addEventListener('click', () => {
  if (!queue.length) { toast('the queue is empty'); return; }
  showView('playlists'); plStartNew(queue.slice());
});
$('#q-clear').addEventListener('click', () => { queue = current ? [current] : []; idx = current ? 0 : -1; renderQueue(); saveSession(); });

// ---- lyrics
async function loadLyrics(song, token) {
  $('#lyr-src').textContent = 'loading...';
  try {
    const l = await api.lyrics({ id: song.id, title: song.title, artist: song.artist, duration: song.duration || audio.duration || 0 });
    if (token !== loadToken) return;
    lyricData = l;
  } catch { lyricData = null; }
  renderLyrics();
}
function renderLyrics() {
  const box = $('#lyrics');
  if (!current) { box.innerHTML = '<div class="muted">play something to load lyrics.</div>'; $('#lyr-src').textContent = ''; return; }
  if (!lyricData) { box.innerHTML = '<div class="muted">no lyrics found (yet).</div>'; $('#lyr-src').textContent = ''; return; }
  $('#lyr-src').textContent = `${lyricData.synced ? 'synced' : 'plain'} · ${lyricData.source}`;
  if (lyricData.synced) {
    box.innerHTML = lyricData.lines.map((l, i) => `<p data-i="${i}" data-t="${l.t}">${esc(l.text) || '&#9834;'}</p>`).join('');
  } else box.innerHTML = `<pre>${esc(lyricData.text)}</pre>`;
  lastLyric = -1;
}
let lastLyric = -1;
function scrollLyric(force) {
  if (!lyricData?.synced) return;
  const t = audio.currentTime + 0.25;
  let i = lyricData.lines.findIndex((l) => l.t > t) - 1;
  if (i === -2) i = lyricData.lines.length - 1;
  if (i === lastLyric && !force) return;
  lastLyric = i;
  const ps = $('#lyrics').children;
  for (const p of ps) p.classList.remove('now');
  if (ps[i]) { ps[i].classList.add('now'); if (currentView === 'lyrics') ps[i].scrollIntoView({ block: 'center', behavior: force ? 'auto' : 'smooth' }); }
}
$('#lyrics').addEventListener('click', (e) => { const p = e.target.closest('p[data-t]'); if (p) audio.currentTime = +p.dataset.t; });

// ---- visualizer view
let vizColors = [];
const swatch = (cols) => `<span class="swatch">${cols.map((c) => `<i style="background:${c}"></i>`).join('')}</span>`;
function renderVizChips() {
  $('#viz-styles').innerHTML = STYLES.map((s) => `<button class="chip ${s.id === S.viz.style ? 'on' : ''}" data-style="${s.id}">${s.name}</button>`).join('');
  const pals = [...Object.keys(PALETTES), 'theme', 'custom'];
  $('#viz-palettes').innerHTML = pals.map((p) => `<button class="chip ${p === S.viz.palette ? 'on' : ''}" data-pal="${p}">${swatch(resolvePalette(p, S.viz.custom, S.theme))}${p}</button>`).join('');
}
$('#viz-styles').addEventListener('click', (e) => { const b = e.target.closest('[data-style]'); if (b) setSetting('viz.style', b.dataset.style); });
$('#viz-palettes').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pal]'); if (!b) return;
  setSetting('viz.palette', b.dataset.pal);
  if (b.dataset.pal === 'custom') toast('edit the custom colors below');
});

// ================================================================ controls
$('#b-play').addEventListener('click', toggle);
$('#b-next').addEventListener('click', () => next());
$('#b-prev').addEventListener('click', prev);
$('#win-min').addEventListener('click', api.win.min);
$('#win-max').addEventListener('click', api.win.max);
$('#win-close').addEventListener('click', api.win.close);

const vol = $('#volume');
function volFromEvent(e) {
  const r = $('#vol-bar').getBoundingClientRect();
  setVolume(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
}
vol.addEventListener('pointerdown', (e) => {
  if (e.target.closest('#vol-pct')) return; // the number is for typing a value
  vol.setPointerCapture(e.pointerId); volFromEvent(e); vol.onpointermove = volFromEvent;
});
$('#vol-pct').title = 'click to type a volume (can go above 100%)';
$('#vol-pct').addEventListener('click', () => {
  editNumber($('#vol-pct'), Math.round(S.volume * 100), (n) => {
    const v = n / 100;
    if (v > 1.5) askLoud(v); else setVolume(v, { typed: true });
  });
});

// Above 150% the "are you sure" button has to be clicked twice.
function askLoud(v) {
  $('#loud-warn')?.remove();
  const pctTxt = `${Math.round(v * 100)}%`;
  const box = document.createElement('div');
  box.id = 'loud-warn';
  box.innerHTML = `<div class="loud-card" role="alertdialog" aria-labelledby="loud-h">
      <h3 id="loud-h">⚠ VOLUME ABOVE 150%</h3>
      <p>You're about to set the volume to <b>${pctTxt}</b>. Sound this loud can hurt your hearing and damage headphones or speakers, and it will usually distort.</p>
      <p class="muted" id="loud-step">click "are you sure?" twice to go ahead.</p>
      <div class="row"><button class="chip" id="loud-yes">are you sure?</button><button class="chip" id="loud-no">cancel</button></div>
    </div>`;
  document.body.append(box);
  let clicks = 0;
  const close = () => { box.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  box.addEventListener('click', (e) => { if (e.target === box) close(); });
  $('#loud-no').addEventListener('click', close);
  $('#loud-yes').addEventListener('click', () => {
    clicks++;
    if (clicks === 1) {
      $('#loud-yes').textContent = `yes, I'm sure: set ${pctTxt}`;
      $('#loud-yes').classList.add('on');
      $('#loud-step').textContent = 'click once more to confirm.';
      return;
    }
    close(); setVolume(v, { typed: true }); toast(`volume ${pctTxt}`);
  });
}
vol.addEventListener('pointerup', () => { vol.onpointermove = null; });
vol.addEventListener('wheel', (e) => setVolume(S.volume + (e.deltaY < 0 ? 0.05 : -0.05)), { passive: true });

// progress bar seeking
const waveCv = $('#wave');
let hoverX = -1;
waveCv.addEventListener('pointermove', (e) => { hoverX = e.offsetX; });
waveCv.addEventListener('pointerleave', () => { hoverX = -1; });
waveCv.addEventListener('click', (e) => {
  if (!audio.duration) return;
  audio.currentTime = (e.offsetX / waveCv.clientWidth) * audio.duration;
});

document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.code === 'Space') { e.preventDefault(); toggle(); }
  else if (e.key === 'ArrowRight') audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 5);
  else if (e.key === 'ArrowLeft') audio.currentTime = Math.max(0, audio.currentTime - 5);
  else if (e.key === 'ArrowUp') setVolume(S.volume + 0.05);
  else if (e.key === 'ArrowDown') setVolume(S.volume - 0.05);
  else if (e.key === '/' || (e.ctrlKey && e.key === 'f')) { e.preventDefault(); input.focus(); input.select(); }
  else if (e.key === 'n') next();
  else if (e.key === 'p') prev();
});

// ================================================================ playlists
// Saved to playlists.json by the main process. A playlist is
// { id, name, songs: [{ id, title, artist, album, thumb, duration }], created }.
let playlists = await api.playlists.get().catch(() => []);
let plOpen = null;       // id of the playlist being viewed, or null for the list
let plNewSongs = null;   // songs to put in the playlist being named (null = not creating)
const plSave = () => api.playlists.set(playlists).catch(() => toast('could not save playlists'));
const plFind = (id) => playlists.find((p) => p.id === id);
const plSong = (s) => ({ id: s.id, title: s.title, artist: s.artist, album: s.album || '', thumb: s.thumb || '', duration: s.duration || 0 });
const plDur = (p) => p.songs.reduce((a, s) => a + (s.duration || 0), 0);
const plCleanName = (n) => String(n || '').trim().replace(/\s+/g, ' ').slice(0, 60);

function plCreate(name, songs = []) {
  const p = { id: crypto.randomUUID(), name: plCleanName(name) || `playlist ${playlists.length + 1}`, songs: songs.map(plSong), created: Date.now() };
  playlists.push(p); plSave(); return p;
}
function plAdd(p, s) {
  if (p.songs.some((x) => x.id === s.id)) { toast(`already in "${p.name}"`); return false; }
  p.songs.push(plSong(s)); plSave(); toast(`added to "${p.name}"`);
  if (currentView === 'playlists') renderPlaylists();
  return true;
}
function plStartNew(songs = []) { plOpen = null; plNewSongs = songs; renderPlaylists(); setTimeout(() => $('#pl-new-name')?.focus(), 30); }

function renderPlaylists() {
  const head = $('#pl-head'), body = $('#pl-body');
  const p = plOpen && plFind(plOpen);
  if (!p) {
    plOpen = null;
    head.innerHTML = `// PLAYLISTS <span class="muted">${playlists.length ? `${playlists.length} saved` : ''}</span>
      <span class="filters"><button class="chip" data-pl="new">+ new playlist</button></span>`;
    const make = plNewSongs ? `<div class="pl-new"><input id="pl-new-name" maxlength="60" placeholder="name your playlist${plNewSongs.length ? ` (${plNewSongs.length} songs)` : ''}, then press enter">
      <button class="chip" data-pl="create">create</button><button class="chip" data-pl="cancel">cancel</button></div>` : '';
    body.innerHTML = make + (playlists.length ? playlists.map((q, i) => `<div class="item pl" data-pl-id="${q.id}">
        <span class="idx">${String(i + 1).padStart(2, '0')}</span>
        ${q.songs[0]?.thumb ? `<img loading="lazy" src="${esc(img(q.songs[0].thumb))}">` : '<span class="art">&#9835;</span>'}
        <span class="tt"><b>${esc(q.name)}</b><span>${q.songs.length} song${q.songs.length === 1 ? '' : 's'}${q.songs.length ? ` · ${fmt(plDur(q))}` : ''}</span></span>
        <span class="dur"></span>
        <span class="acts"><button class="act" data-pl="play" title="play">&#9654;</button><button class="act" data-pl="shuffle" title="shuffle play">&#8645;</button></span>
      </div>`).join('') : (plNewSongs ? '' : `<div class="pl-empty">no playlists yet.<br>click <b>+ new playlist</b>, or press <b>+</b> next to any song in ONLINE STREAMING or the QUEUE.</div>`));
    return;
  }
  head.innerHTML = `<button class="chip back" data-pl="back" title="all playlists">&lt; back</button>
    <span class="name" title="${esc(p.name)}">${esc(p.name)}</span>
    <span class="muted">${p.songs.length} song${p.songs.length === 1 ? '' : 's'}${p.songs.length ? ` · ${fmt(plDur(p))}` : ''}</span>
    <span class="filters"><button class="chip" data-pl="play">play</button><button class="chip" data-pl="shuffle">shuffle</button><button class="chip" data-pl="queue" title="add every song to the end of the queue">+ queue</button><button class="chip" data-pl="rename">rename</button><button class="chip" data-pl="delete">delete</button></span>`;
  body.innerHTML = p.songs.length
    ? p.songs.map((s, i) => songRow(s, i, `<span class="acts"><button class="act" data-pl="up" title="move up">&#8593;</button><button class="act" data-pl="down" title="move down">&#8595;</button><button class="act danger" data-pl="rm" title="remove from playlist">x</button></span>`)).join('')
    : `<div class="pl-empty">this playlist is empty.<br>press <b>+</b> next to a song in ONLINE STREAMING or the QUEUE to add it here.</div>`;
  $$('#pl-body .item').forEach((r) => { r.draggable = true; r.classList.toggle('current', r.dataset.id === current?.id); });
}

function plPlay(p, start = 0, shuffle = false) {
  if (!p?.songs.length) { toast('this playlist is empty'); return; }
  let list = p.songs.slice();
  if (shuffle) { for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; } start = 0; }
  playList(list, start);
  toast(`playing "${p.name}"`);
}

$('#pl-head').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pl]'); if (!b) return;
  const p = plOpen && plFind(plOpen);
  switch (b.dataset.pl) {
    case 'new': plStartNew([]); break;
    case 'back': plOpen = null; renderPlaylists(); break;
    case 'play': plPlay(p); break;
    case 'shuffle': plPlay(p, 0, true); break;
    case 'queue': if (p?.songs.length) { queue.push(...p.songs.map(plSong)); renderQueue(); saveSession(); toast(`added ${p.songs.length} songs to the queue`); if (!current) playIndex(queue.length - p.songs.length); } break;
    case 'rename': {
      const nameEl = $('#pl-head .name');
      nameEl.outerHTML = `<input id="pl-rename" maxlength="60" value="${esc(p.name)}">`;
      const inp = $('#pl-rename'); inp.focus(); inp.select();
      const done = (save) => { if (save && plCleanName(inp.value)) { p.name = plCleanName(inp.value); plSave(); } renderPlaylists(); };
      inp.addEventListener('keydown', (k) => { if (k.key === 'Enter') done(true); else if (k.key === 'Escape') done(false); });
      inp.addEventListener('blur', () => done(true));
      break;
    }
    case 'delete':
      if (b.dataset.sure) { playlists = playlists.filter((x) => x !== p); plSave(); plOpen = null; renderPlaylists(); toast(`deleted "${p.name}"`); }
      else { b.dataset.sure = 1; b.textContent = 'click again to delete'; b.classList.add('on'); setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = 'delete'; b.classList.remove('on'); } }, 3000); }
      break;
  }
});


function plCommitNew() {
  const inp = $('#pl-new-name'); if (!inp) return;
  const name = plCleanName(inp.value);
  if (!name) { inp.focus(); toast('type a name first'); return; }
  const p = plCreate(name, plNewSongs || []);
  plNewSongs = null; plOpen = p.id; renderPlaylists();
  toast(`created "${p.name}"`);
}

$('#pl-body').addEventListener('keydown', (e) => {
  if (e.target.id !== 'pl-new-name') return;
  if (e.key === 'Enter') plCommitNew();
  else if (e.key === 'Escape') { plNewSongs = null; renderPlaylists(); }
});
$('#pl-body').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pl]');
  if (b?.dataset.pl === 'create') return plCommitNew();
  if (b?.dataset.pl === 'cancel') { plNewSongs = null; renderPlaylists(); return; }
  const plRow = e.target.closest('.item.pl');
  if (plRow) {
    const p = plFind(plRow.dataset.plId);
    if (b?.dataset.pl === 'play') plPlay(p);
    else if (b?.dataset.pl === 'shuffle') plPlay(p, 0, true);
    else { plOpen = p.id; renderPlaylists(); }
    return;
  }
  const row = e.target.closest('.item'); if (!row) return;
  const p = plFind(plOpen); if (!p) return;
  const i = +row.dataset.i;
  const move = (to) => { if (to < 0 || to >= p.songs.length) return; const [s] = p.songs.splice(i, 1); p.songs.splice(to, 0, s); plSave(); renderPlaylists(); };
  if (b?.dataset.pl === 'up') move(i - 1);
  else if (b?.dataset.pl === 'down') move(i + 1);
  else if (b?.dataset.pl === 'rm') { const [s] = p.songs.splice(i, 1); plSave(); renderPlaylists(); toast(`removed "${s.title}"`); }
  else plPlay(p, i);
});

// drag a song to reorder the playlist
let plDrag = -1;
$('#pl-body').addEventListener('dragstart', (e) => {
  const row = e.target.closest('.item'); if (!row || !plOpen) return;
  plDrag = +row.dataset.i; row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move';
});
$('#pl-body').addEventListener('dragover', (e) => {
  const row = e.target.closest('.item'); if (plDrag < 0 || !row) return;
  e.preventDefault();
  const r = row.getBoundingClientRect(), below = e.clientY > r.top + r.height / 2;
  $$('#pl-body .item').forEach((x) => x.classList.remove('drop-above', 'drop-below'));
  row.classList.add(below ? 'drop-below' : 'drop-above');
});
$('#pl-body').addEventListener('drop', (e) => {
  const row = e.target.closest('.item'); const p = plFind(plOpen);
  if (plDrag < 0 || !row || !p) return;
  e.preventDefault();
  let to = +row.dataset.i + (row.classList.contains('drop-below') ? 1 : 0);
  const [s] = p.songs.splice(plDrag, 1); if (to > plDrag) to--;
  p.songs.splice(to, 0, s); plSave();
});
$('#pl-body').addEventListener('dragend', () => { plDrag = -1; renderPlaylists(); });

// ---- the "+" menu: add a song to a playlist, a new playlist, or the queue
const pop = $('#pl-pop');
let popSong = null;
function openPlaylistMenu(song, anchor) {
  popSong = song;
  pop.innerHTML = `<div class="ttl">add "${esc(song.title)}" to…</div>
    ${playlists.map((p) => { const has = p.songs.some((x) => x.id === song.id);
      return `<button class="opt" data-pop="${p.id}"><span class="ok">${has ? '&#10003;' : ''}</span><span>${esc(p.name)}</span><span class="n">${p.songs.length}</span></button>`; }).join('')}
    ${playlists.length ? '<hr>' : ''}
    <div class="mk"><input id="pop-new" maxlength="60" placeholder="new playlist name"><button class="chip" data-pop="new">create</button></div>
    <hr>
    <button class="opt" data-pop="queue"><span class="ok">&#8618;</span><span>add to queue</span></button>
    <button class="opt" data-pop="next"><span class="ok">&raquo;</span><span>play next</span></button>`;
  pop.classList.add('on');
  // place it under the button, kept on screen
  const r = anchor.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight;
  let x = Math.min(window.innerWidth - pw - 8, Math.max(8, r.right - pw));
  let y = r.bottom + 6; if (y + ph > window.innerHeight - 8) y = Math.max(8, r.top - ph - 6);
  pop.style.left = `${x}px`; pop.style.top = `${y}px`;
}
function closePop() { pop.classList.remove('on'); popSong = null; }
pop.addEventListener('click', (e) => {
  const b = e.target.closest('[data-pop]'); if (!b || !popSong) return;
  const k = b.dataset.pop;
  if (k === 'queue') { enqueue(popSong); closePop(); }
  else if (k === 'next') { enqueue(popSong, true); closePop(); }
  else if (k === 'new') popCreate();
  else { const p = plFind(k); if (p) plAdd(p, popSong); closePop(); }
});
function popCreate() {
  const inp = $('#pop-new'), name = plCleanName(inp.value);
  if (!name) { inp.focus(); inp.placeholder = 'type a name first'; return; }
  const p = plCreate(name, [popSong]); toast(`created "${p.name}" with "${popSong.title}"`);
  closePop(); if (currentView === 'playlists') renderPlaylists();
}
pop.addEventListener('keydown', (e) => {
  if (e.target.id === 'pop-new' && e.key === 'Enter') popCreate();
  if (e.key === 'Escape') closePop();
});
document.addEventListener('pointerdown', (e) => { if (pop.classList.contains('on') && !pop.contains(e.target) && !e.target.closest('[data-act="add"],[data-act="pl"]')) closePop(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && pop.classList.contains('on')) closePop(); });
window.addEventListener('resize', closePop);
document.addEventListener('scroll', (e) => { if (!pop.contains(e.target)) closePop(); }, true);

// ================================================================ drawing
const disc = new DotDisc($('#disc'));
disc.enableDrag();
const vizState = {}, homeState = {};

// The dotted waveform only changes when the song, size or theme changes, so it
// is rendered once into two cached layers (played / unplayed) and each frame
// just copies the right slice of each.
const waveCache = { key: '', played: null, rest: null };
function waveLayers(w, h, dpr) {
  const T = S.theme, key = `${w}x${h}@${dpr}|${T.fg}|${T.dim}|${peaks?.length}|${peaks?.[7]}|${peaks?.[Math.floor((peaks?.length || 0) / 2)]}`;
  if (waveCache.key === key) return waveCache;
  const mk = (color, alpha) => {
    const c = new OffscreenCanvas(Math.max(1, Math.round(w * dpr)), Math.max(1, Math.round(h * dpr)));
    const x = c.getContext('2d'); x.scale(dpr, dpr); x.fillStyle = color; x.globalAlpha = alpha;
    const cell = 4, cols = Math.floor(w / cell), rows = Math.floor((h - 4) / cell / 2), mid = Math.floor(h / 2);
    for (let i = 0; i < cols; i++) {
      const p = peaks ? peaks[Math.floor((i / cols) * peaks.length)] : 0;
      const k = Math.max(0, Math.round(p * rows)), px = i * cell;
      x.fillRect(px, mid - 1, cell - 1, 2);
      for (let j = 1; j <= k; j++) { x.fillRect(px, mid - j * cell - 1, cell - 1, cell - 1); x.fillRect(px, mid + j * cell - 2, cell - 1, cell - 1); }
    }
    return c;
  };
  Object.assign(waveCache, { key, played: mk(T.fg, 1), rest: mk(T.dim, 0.55) });
  return waveCache;
}
function drawWave() {
  const { ctx, w, h } = fitCanvas(waveCv);
  if (!w || !h) return;
  const dpr = window.devicePixelRatio || 1;
  ctx.clearRect(0, 0, w, h);
  const fg = S.theme.fg, acc = S.theme.accent;
  const prog = audio.duration ? audio.currentTime / audio.duration : 0;
  const L = waveLayers(w, h, dpr);
  const cols = Math.floor(w / 4), cut = Math.min(w, Math.ceil(prog * cols) * 4); // whole cells
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const W = L.played.width, H = L.played.height, cx = Math.round(cut * dpr);
  if (cx > 0) ctx.drawImage(L.played, 0, 0, Math.min(cx, W), H, 0, 0, Math.min(cx, W), H);
  if (cx < W) ctx.drawImage(L.rest, cx, 0, W - cx, H, cx, 0, W - cx, H);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (audio.duration) {
    ctx.fillStyle = acc; ctx.shadowBlur = 8; ctx.shadowColor = acc;
    ctx.fillRect(Math.round(prog * w) - 1, 2, 2, h - 4); ctx.shadowBlur = 0;
  }
  if (hoverX >= 0 && audio.duration) {
    ctx.fillStyle = acc; ctx.globalAlpha = 0.5; ctx.fillRect(hoverX, 0, 1, h); ctx.globalAlpha = 1;
    const label = fmt((hoverX / w) * audio.duration);
    ctx.font = '12px Cascadia Mono, Consolas, monospace';
    const tw = ctx.measureText(label).width + 10, lx = Math.min(w - tw, Math.max(0, hoverX - tw / 2));
    ctx.fillStyle = S.theme.bg; ctx.fillRect(lx, 0, tw, 16);
    ctx.fillStyle = fg; ctx.fillText(label, lx + 5, 12);
  }
}

let last = performance.now();
const setText = (el, t) => { if (el.textContent !== t) el.textContent = t; };
function frame(now) {
  requestAnimationFrame(frame);
  // Nothing to draw while minimized / covered; the analysis tick still feeds the overlay.
  if (document.hidden) { last = now; return; }
  // Frame-rate cap (Settings -> performance). When paused, a few frames a
  // second is enough once the visuals have settled.
  const energy = level(freq);
  const idle = audio.paused && energy < 0.002 && hoverX < 0 && !disc.busy;
  const minGap = idle ? 250 : 1000 / fpsCap() - 2;
  if (now - last < minGap) return;
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  disc.draw(dt, !audio.paused, energy);
  drawWave();
  setText($('#t-cur'), fmt(audio.currentTime));
  setText($('#t-dur'), fmt(audio.duration || current?.duration || 0));
  if (currentView === 'viz') {
    const { ctx, w, h } = fitCanvas($('#viz-big'));
    drawViz(ctx, w, h, S.viz.style, freq, wave, vizColors, vizState);
  } else if (currentView === 'home' && S.homeViz) {
    const { ctx, w, h } = fitCanvas($('#home-viz'));
    drawViz(ctx, w, h, S.viz.style, freq, wave, vizColors, homeState);
  }
  scrollLyric();
}

// ================================================================ forms (settings + overlay)
function colorRow(label, path) {
  return `<label>${label}</label><div class="ctl"><input type="color" data-path="${path}" value="${get(path)}"><span class="val muted">${get(path)}</span></div>`;
}
function rangeRow(label, path, min, max, step, unit = '') {
  return `<label>${label}</label><div class="ctl"><input type="range" data-path="${path}" min="${min}" max="${max}" step="${step}" value="${get(path)}"><span class="val">${get(path)}${unit}</span></div>`;
}
function fmtRow(label, path, min, max, step, fmt) {
  const v = get(path);
  return `<label>${label}</label><div class="ctl"><input type="range" data-path="${path}" data-fmt="${fmt}" min="${min}" max="${max}" step="${step}" value="${v}"><span class="val">${fmtVal(v, fmt)}</span></div>`;
}
const fmtVal = (v, fmt) => (fmt === 'pct' ? `${Math.round(v * 100)}%` : fmt === 'px' ? `${v}px` : v);
function checkRow(label, path) {
  return `<label>${label}</label><div class="ctl"><input type="checkbox" data-path="${path}" ${get(path) ? 'checked' : ''}></div>`;
}
function textRow(label, path) {
  return `<label>${label}</label><div class="ctl"><input type="text" data-path="${path}" value="${esc(get(path))}"></div>`;
}
function chipRow(label, path, options) {
  return `<label>${label}</label><div class="ctl chips">${options.map(([v, n]) => `<button class="chip ${get(path) === v ? 'on' : ''}" data-path="${path}" data-val="${v}">${n}</button>`).join('')}</div>`;
}
function customPaletteRow(label, path) {
  const cols = get(path) || [];
  return `<label>${label}</label><div class="ctl">${cols.map((c, i) => `<input type="color" data-pal-path="${path}" data-i="${i}" value="${c}">`).join('')}
    <button class="chip" data-pal-add="${path}" ${cols.length >= 7 ? 'disabled' : ''}>+</button><button class="chip" data-pal-rm="${path}" ${cols.length <= 2 ? 'disabled' : ''}>-</button></div>`;
}

const paletteOpts = () => [...Object.keys(PALETTES), 'theme', 'custom'].map((p) => [p, p]);

// Renders the SETTINGS, THEME and the visualizer's extra options together, so
// anything that changes one (a theme, a reset) keeps all three in step.
function renderSettingsForm() {
  renderThemeForm();
  renderWindowForm();
  renderVizForm();
  $('#settings-form').innerHTML = `
    <h3>// text</h3>
    ${textRow('big title', 'title')}
    ${textRow('subtitle', 'subtitle')}
    <h3>// performance</h3>
    ${chipRow('animation fps', 'fps', [['60', 'smooth · 60'], ['30', 'balanced · 30'], ['20', 'saver · 20']])}
    <label></label><div class="ctl muted">lower = less CPU. applies to the player and the on-screen bar.</div>
    <h3>// playback</h3>
    ${checkRow('autoplay similar songs', 'autoplay')}
    <label>stream engine</label><div class="ctl">${backendInfo?.ytdlp ? `<span>yt-dlp ✓</span><span class="muted">${esc(backendInfo.ytdlp)}</span>` : '<span>built-in (limited)</span><button class="chip" id="open-setup">set up yt-dlp</button>'}</div>
    <h3>// reset</h3>
    <label>defaults</label><div class="ctl"><button class="chip" id="reset-all">reset all settings</button></div>
  `;
}
// ---- WINDOW tab
// A window look is the CRT effect plus how round the frames are. Built-in
// looks can't be changed; your own are saved in S.windowPresets.
const WINDOW_LOOKS = [
  { name: 'Classic', look: { scanlines: true, crt: { strength: 0.16, spacing: 3, vignette: 0, flicker: 0, grain: 0 }, radius: 8 } },
  { name: 'Clean', look: { scanlines: false, crt: { strength: 0.16, spacing: 3, vignette: 0, flicker: 0, grain: 0 }, radius: 8 } },
  { name: 'Arcade', look: { scanlines: true, crt: { strength: 0.24, spacing: 3, vignette: 0.35, flicker: 0, grain: 0.08 }, radius: 12 } },
  { name: 'Retro TV', look: { scanlines: true, crt: { strength: 0.32, spacing: 4, vignette: 0.6, flicker: 0.3, grain: 0.18 }, radius: 18 } },
  { name: 'Sharp', look: { scanlines: true, crt: { strength: 0.1, spacing: 2, vignette: 0, flicker: 0, grain: 0 }, radius: 0 } },
];
const windowLook = () => ({ scanlines: !!S.scanlines, crt: { ...DEFAULTS.crt, ...S.crt }, radius: S.window?.radius ?? DEFAULTS.window.radius });
const sameWindowLook = (a, b) => JSON.stringify([a.scanlines, ...Object.keys(DEFAULTS.crt).map((k) => +a.crt[k]), +a.radius])
  === JSON.stringify([b.scanlines, ...Object.keys(DEFAULTS.crt).map((k) => +b.crt[k]), +b.radius]);
const allWindowLooks = () => [...WINDOW_LOOKS.map((l) => ({ ...l, builtin: true })), ...(S.windowPresets || [])];
function renderWindowForm() {
  const cur = windowLook();
  const looks = allWindowLooks();
  const on = looks.findIndex((l) => sameWindowLook(l.look, cur));
  $('#window-form').innerHTML = `
    <h3>// looks</h3>
    <label>presets</label><div class="ctl chips">${looks.map((l, i) => l.builtin
      ? `<button class="chip lock ${i === on ? 'on' : ''}" data-wl="${i}" title="built-in look">${esc(l.name)}</button>`
      : `<span class="saved"><button class="chip ${i === on ? 'on' : ''}" data-wl="${i}">${esc(l.name)}</button><button class="chip x" data-wl-del="${i - WINDOW_LOOKS.length}" title="delete look">×</button></span>`).join('')}</div>
    <label>save as look</label><div class="ctl"><input type="text" id="wl-name" maxlength="40" placeholder="name this look"><button class="chip" data-wl-save>save</button></div>
    <label></label><div class="ctl muted">a look is the CRT effect and the corner roundness. saved themes remember the CRT effect too.</div>
    <h3>// crt effect</h3>
    ${checkRow('CRT effect', 'scanlines')}
    ${fmtRow('scanline strength', 'crt.strength', 0, 0.6, 0.01, 'pct')}
    ${fmtRow('scanline spacing', 'crt.spacing', 2, 8, 1, 'px')}
    ${fmtRow('dark corners', 'crt.vignette', 0, 1, 0.01, 'pct')}
    ${fmtRow('screen flicker', 'crt.flicker', 0, 1, 0.01, 'pct')}
    ${fmtRow('grain', 'crt.grain', 0, 1, 0.01, 'pct')}
    <h3>// frames</h3>
    ${fmtRow('corner roundness', 'window.radius', 0, 20, 1, 'px')}
    <h3>// window</h3>
    ${checkRow('always on top', 'window.onTop')}
    ${fmtRow('window opacity', 'window.opacity', 0.3, 1, 0.01, 'pct')}
    <h3>// reset</h3>
    <label>defaults</label><div class="ctl"><button class="chip" id="window-reset">reset this tab</button></div>
  `;
}
async function applyWindowLook(l) {
  S = await api.settings.set({ scanlines: l.look.scanlines, crt: { ...DEFAULTS.crt, ...l.look.crt }, window: { radius: l.look.radius } });
  applySettings(); renderWindowForm(); toast(`window look: ${l.name}`);
}
$('#window-form').addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.wl !== undefined) { const l = allWindowLooks()[+b.dataset.wl]; if (l) applyWindowLook(l); }
  else if (b.dataset.wlDel !== undefined) {
    if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'delete?'; setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = '×'; } }, 3000); return; }
    const list = [...(S.windowPresets || [])]; const [gone] = list.splice(+b.dataset.wlDel, 1);
    S = await api.settings.set({ windowPresets: list }); renderWindowForm(); toast(`deleted look "${gone.name}"`);
  }
  else if (b.dataset.wlSave !== undefined) saveWindowLook();
});
$('#window-form').addEventListener('keydown', (e) => { if (e.target.id === 'wl-name' && e.key === 'Enter') saveWindowLook(); });
async function saveWindowLook() {
  const inp = $('#wl-name'), name = inp.value.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!name) { inp.focus(); toast('type a name first'); return; }
  if (WINDOW_LOOKS.some((l) => l.name.toLowerCase() === name.toLowerCase())) { inp.focus(); toast(`"${name}" is a built-in look; pick another name`); return; }
  const list = [...(S.windowPresets || [])];
  const at = list.findIndex((l) => l.name.toLowerCase() === name.toLowerCase());
  const entry = { name, look: windowLook() };
  if (at >= 0) list[at] = entry; else list.push(entry); // same name = update it
  S = await api.settings.set({ windowPresets: list }); renderWindowForm(); toast(`saved window look "${name}"`);
}

function renderVizForm() {
  $('#viz-form').innerHTML = `
    ${customPaletteRow('custom palette', 'viz.custom')}
    ${checkRow('show strip on home', 'homeViz')}
  `;
}
function renderThemeForm() {
  $('#theme-form').innerHTML = `
    <h3>// themes</h3>
    <label>presets</label><div class="ctl chips">${Object.keys(THEMES).map((t) => `<button class="chip ${themeIs(THEMES[t]) ? 'on' : ''}" data-theme="${t}">${swatch([THEMES[t].bg, THEMES[t].accent, THEMES[t].fg])}${t}</button>`).join('')}</div>
    <label>your themes</label><div class="ctl chips">${(S.customThemes || []).map((t, i) => `<span class="saved"><button class="chip ${themeIs(t.theme) ? 'on' : ''}" data-ctheme="${i}" title="${[t.vinyl ? `includes vinyl: ${esc(t.vinyl.name)}` : '', t.overlay ? `includes bar look: ${esc(t.overlay.name)}` : ''].filter(Boolean).join(' · ') || 'colors only'}">${swatch([t.theme.bg, t.theme.accent, t.theme.fg])}${esc(t.name)}${t.vinyl ? ' ◉' : ''}${t.overlay ? ' ▭' : ''}</button><button class="chip x" data-ctheme-del="${i}" title="delete theme">×</button></span>`).join('') || '<span class="muted">none yet. set the colors below, then save them as a theme.</span>'}</div>
    <label>save as theme</label><div class="ctl"><input type="text" id="th-name" maxlength="40" placeholder="name your theme">
      <select id="th-vinyl" title="a vinyl to switch to whenever this theme is picked">${themeVinylOptions()}</select>
      <select id="th-look" title="an on-screen bar look to switch to whenever this theme is picked">${themeLookOptions()}</select>
      <button class="chip" data-th-save>save theme</button></div>
    <h3>// colors</h3>
    ${colorRow('background', 'theme.bg')}
    ${colorRow('text', 'theme.fg')}
    ${colorRow('accent / glow', 'theme.accent')}
    ${colorRow('dim text', 'theme.dim')}
    ${colorRow('borders', 'theme.border')}
    ${rangeRow('glow intensity', 'theme.glow', 0, 2, 0.05)}
  `;
}

let overlayState = { visible: false, edit: false };
const OVERLAY_SIZES = [['XS', 200, 52], ['S', 250, 64], ['M', 300, 76], ['L', 400, 96], ['XL', 540, 124]];
let backendInfo = null;
// Saved overlay presets: positions and sizes are kept in separate named lists.
function savedRow(kind) {
  const list = (kind === 'pos' ? S.overlay.savedPositions : S.overlay.savedSizes) || [];
  const what = kind === 'pos' ? 'position' : 'size';
  const desc = (p) => (kind === 'pos' ? `${p.x}, ${p.y}` : `${p.width}×${p.height}`);
  return `<label>saved ${what}s</label><div class="ctl">
      <div class="row"><input type="text" id="ov-${kind}-name" maxlength="40" placeholder="name this ${what}, e.g. ${kind === 'pos' ? 'gaming' : 'streaming'}">
        <button class="chip" data-ov-save="${kind}">save current ${what}</button></div>
      <div class="chips" style="margin-top:6px">${list.length ? list.map((p, i) => `<span class="saved"><button class="chip" data-ov-apply="${kind}" data-i="${i}" title="${desc(p)}">${esc(p.name)} <span class="muted">${desc(p)}</span></button><button class="chip x" data-ov-del="${kind}" data-i="${i}" title="delete">×</button></span>`).join('') : `<span class="muted">none saved yet</span>`}</div>
    </div>`;
}
async function saveOverlayPreset(kind) {
  const input = $(`#ov-${kind}-name`);
  const name = input.value.trim();
  if (!name) { input.focus(); toast('type a name first'); return; }
  const b = await api.overlay.bounds();
  const key = kind === 'pos' ? 'savedPositions' : 'savedSizes';
  const entry = kind === 'pos' ? { name, x: b.x, y: b.y } : { name, width: b.width, height: b.height };
  const list = [...(S.overlay[key] || [])];
  const at = list.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
  if (at >= 0) list[at] = entry; else list.push(entry); // same name = overwrite
  await setSetting(`overlay.${key}`, list);
  toast(`saved ${kind === 'pos' ? 'position' : 'size'} "${name}"`);
  renderOverlayForm();
}
async function applyOverlayPreset(kind, i) {
  if (kind === 'pos') { const p = S.overlay.savedPositions[i]; if (p) api.overlay.move(p.x, p.y); }
  else { const p = S.overlay.savedSizes[i]; if (p) api.overlay.size(p.width, p.height); }
  setTimeout(async () => { S = await api.settings.get(); renderOverlayForm(); }, 150);
}
async function deleteOverlayPreset(kind, i) {
  const key = kind === 'pos' ? 'savedPositions' : 'savedSizes';
  const list = [...(S.overlay[key] || [])]; list.splice(i, 1);
  await setSetting(`overlay.${key}`, list); renderOverlayForm();
}
function renderOverlayForm() {
  const o = overlayState;
  $('#overlay-form').innerHTML = `
    <h3>// on-screen bar</h3>
    <label>show bar</label><div class="ctl"><button class="chip ${o.visible ? 'on' : ''}" id="ov-toggle">${o.visible ? 'ON — click to hide' : 'OFF — click to show'}</button></div>
    <label>interaction</label><div class="ctl"><button class="chip ${o.edit ? 'on' : ''}" id="ov-edit" ${o.visible ? '' : 'disabled'}>${o.edit ? 'UNLOCKED — click to lock' : 'LOCKED (click-through) — click to unlock'}</button>
      <span class="muted">${o.edit ? 'drag the bar to move it' : 'clicks pass straight through it'}</span></div>
    <label>position</label><div class="ctl"><button class="chip" id="ov-reset">reset to bottom-right</button></div>
    ${savedRow('pos')}
    <label>size presets</label><div class="ctl chips">${OVERLAY_SIZES.map(([n, w, h]) => `<button class="chip" data-ov-size="${w}x${h}">${n} ${w}×${h}</button>`).join('')}</div>
    ${rangeRow('width', 'overlay.bounds.width', 140, 1200, 5, 'px')}
    ${rangeRow('height', 'overlay.bounds.height', 40, 300, 2, 'px')}
    ${savedRow('size')}
    ${chipRow('layout', 'overlay.layout', [['stacked', 'name above visualizer'], ['wide', 'single row']])}
    <h3>// saved looks</h3>
    <label></label><div class="ctl muted">a look is the bar's colors and content: layout, song name, vinyl on/off, visualizer and palette. themes can include one.</div>
    <label>your looks</label><div class="ctl chips">${(S.overlayPresets || []).map((p, i) => `<span class="saved"><button class="chip ${lookIs(p.look) ? 'on' : ''}" data-look="${i}">${swatch([p.look.bg, p.look.border, p.look.fg])}${esc(p.name)}</button><button class="chip x" data-look-del="${i}" title="delete look">×</button></span>`).join('') || '<span class="muted">none saved yet</span>'}</div>
    <label>save look</label><div class="ctl"><input type="text" id="look-name" maxlength="40" placeholder="name this look, e.g. minimal"><button class="chip" data-look-save>save current look</button></div>
    <h3>// content</h3>
    ${checkRow('show song name', 'overlay.showText')}
    ${chipRow('visualizer', 'overlay.style', [...STYLES.map((s) => [s.id, s.name.toLowerCase()]), ['none', 'none']])}
    ${chipRow('palette', 'overlay.palette', paletteOpts())}
    ${customPaletteRow('custom palette', 'overlay.custom')}
    <h3>// colors</h3>
    ${colorRow('background', 'overlay.bg')}
    ${rangeRow('background opacity', 'overlay.bgOpacity', 0, 1, 0.05)}
    ${colorRow('text', 'overlay.fg')}
    ${colorRow('border', 'overlay.border')}
    ${rangeRow('border opacity', 'overlay.borderOpacity', 0, 1, 0.05)}
    ${rangeRow('overall opacity', 'overlay.opacity', 0.2, 1, 0.05)}
  `;
  // bounds may be null before first show
  const b = S.overlay.bounds || { width: 300, height: 76 };
  const [w, h] = $$('#overlay-form input[type=range]');
  w.value = b.width; w.nextElementSibling.textContent = `${b.width}px`;
  h.value = b.height; h.nextElementSibling.textContent = `${b.height}px`;
}

function wireForm(root, rerender) {
  root.addEventListener('input', (e) => {
    const el = e.target;
    if (el.dataset.palPath) {
      const arr = [...get(el.dataset.palPath)]; arr[+el.dataset.i] = el.value;
      setSetting(el.dataset.palPath, arr); return;
    }
    const path = el.dataset.path; if (!path) return;
    if (path.startsWith('overlay.bounds.')) {
      el.nextElementSibling.textContent = `${el.value}px`;
      const b = S.overlay.bounds || { width: 300, height: 76 };
      const w = path.endsWith('width') ? +el.value : b.width, h = path.endsWith('height') ? +el.value : b.height;
      S.overlay.bounds = { ...b, width: w, height: h };
      api.overlay.size(w, h);
      return;
    }
    let v = el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value;
    if (el.nextElementSibling?.classList.contains('val')) el.nextElementSibling.textContent = el.dataset.fmt ? fmtVal(v, el.dataset.fmt) : v;
    setSetting(path, v);
  });
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.val !== undefined) { await setSetting(b.dataset.path, b.dataset.val); rerender(); }
    else if (b.dataset.theme) {
      const t = b.dataset.theme;
      S = await api.settings.set({ theme: { ...S.theme, ...THEMES[t] }, vinyl: themeVinyl(t, THEMES[t]) });
      applySettings(); rerender();
    }
    else if (b.dataset.ctheme !== undefined) {
      const t = S.customThemes[+b.dataset.ctheme]; if (!t) return;
      S = await api.settings.set({ theme: { ...S.theme, ...t.theme }, scanlines: t.scanlines ?? S.scanlines, ...(t.crt ? { crt: t.crt } : {}), ...(t.vinyl ? { vinyl: normalizeVinyl(t.vinyl) } : {}), ...(t.overlay ? { overlay: normalizeLook(t.overlay.look) } : {}) });
      applySettings(); rerender(); toast(`theme: ${t.name}`);
    }
    else if (b.dataset.cthemeDel !== undefined) {
      if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'delete?'; setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = '×'; } }, 3000); return; }
      const list = [...S.customThemes]; const [gone] = list.splice(+b.dataset.cthemeDel, 1);
      S = await api.settings.set({ customThemes: list }); rerender(); toast(`deleted theme "${gone.name}"`);
    }
    else if (b.dataset.thSave !== undefined) saveCustomTheme();
    else if (b.dataset.look !== undefined) {
      const p = S.overlayPresets[+b.dataset.look]; if (!p) return;
      S = await api.settings.set({ overlay: normalizeLook(p.look) }); applySettings(); rerender(); toast(`bar look: ${p.name}`);
    }
    else if (b.dataset.lookDel !== undefined) {
      if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'delete?'; setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = '×'; } }, 3000); return; }
      const list = [...S.overlayPresets]; const [gone] = list.splice(+b.dataset.lookDel, 1);
      S = await api.settings.set({ overlayPresets: list }); rerender(); toast(`deleted look "${gone.name}"`);
    }
    else if (b.dataset.lookSave !== undefined) saveLook();
    else if (b.dataset.palAdd) { const a = [...get(b.dataset.palAdd)]; a.push(a.at(-1)); await setSetting(b.dataset.palAdd, a); rerender(); }
    else if (b.dataset.palRm) { const a = get(b.dataset.palRm).slice(0, -1); await setSetting(b.dataset.palRm, a); rerender(); }
    else if (b.dataset.ovSize) {
      const [w, h] = b.dataset.ovSize.split('x').map(Number);
      S.overlay.bounds = { ...(S.overlay.bounds || {}), width: w, height: h };
      api.overlay.size(w, h); renderOverlayForm();
    }
    else if (b.dataset.ovSave) saveOverlayPreset(b.dataset.ovSave);
    else if (b.dataset.ovApply) applyOverlayPreset(b.dataset.ovApply, +b.dataset.i);
    else if (b.dataset.ovDel) deleteOverlayPreset(b.dataset.ovDel, +b.dataset.i);
    else if (b.id === 'open-setup') showSetup();
    else if (b.id === 'window-reset') {
      S = await api.settings.set({ scanlines: DEFAULTS.scanlines, crt: DEFAULTS.crt, window: DEFAULTS.window });
      applySettings(); rerender(); toast('window & CRT back to default');
    }
    else if (b.id === 'reset-all') {
      const keep = { overlay: { ...DEFAULTS.overlay, enabled: S.overlay.enabled, bounds: S.overlay.bounds, savedPositions: S.overlay.savedPositions, savedSizes: S.overlay.savedSizes }, volume: S.volume, vinylPresets: S.vinylPresets || [], customThemes: S.customThemes || [], overlayPresets: S.overlayPresets || [], windowPresets: S.windowPresets || [] };
      S = await api.settings.set({ ...DEFAULTS, ...keep }, true); applySettings(); rerender(); toast('settings reset');
    }
    else if (b.id === 'ov-toggle') { overlayState = await api.overlay.set({ visible: !overlayState.visible }); renderOverlayForm(); }
    else if (b.id === 'ov-edit') { overlayState = await api.overlay.set({ edit: !overlayState.edit }); renderOverlayForm(); }
    else if (b.id === 'ov-reset') { api.overlay.resetPos(); setTimeout(async () => { S = await api.settings.get(); renderOverlayForm(); }, 150); }
  });
}
wireForm($('#settings-form'), renderSettingsForm);
wireForm($('#theme-form'), renderSettingsForm);
wireForm($('#viz-form'), renderSettingsForm);
wireForm($('#window-form'), renderSettingsForm);
wireForm($('#overlay-form'), renderOverlayForm);
$('#overlay-form').addEventListener('keydown', (e) => {
  if (e.target.id === 'look-name' && e.key === 'Enter') return saveLook();
  const m = e.target.id?.match(/^ov-(pos|size)-name$/);
  if (m && e.key === 'Enter') saveOverlayPreset(m[1]);
});
api.overlay.onState(async (st) => {
  overlayState = st; S = await api.settings.get(); renderOverlayForm();
  if (st.visible) sendNP();
});

// ================================================================ type a value
// Click the number next to any slider (or the volume %) to type an exact
// value. Enter or clicking away applies it, Esc cancels.
function editNumber(span, start, apply) {
  if (span.querySelector('input')) return;
  const shown = span.textContent;
  const ed = document.createElement('input');
  ed.type = 'text'; ed.className = 'val-edit'; ed.value = start; ed.spellcheck = false;
  ed.style.width = `${Math.max(4, String(start).length + 2)}ch`;
  span.textContent = ''; span.append(ed); ed.focus(); ed.select();
  let done = false;
  const finish = (ok) => {
    if (done) return; done = true;
    const n = parseFloat(ed.value.replace(',', '.').replace(/[^\d.\-]/g, ''));
    span.textContent = shown;
    if (ok && Number.isFinite(n)) apply(n);
  };
  ed.addEventListener('keydown', (k) => {
    k.stopPropagation();
    if (k.key === 'Enter') finish(true); else if (k.key === 'Escape') finish(false);
  });
  ed.addEventListener('blur', () => finish(true));
  ed.addEventListener('click', (k) => k.stopPropagation());
}
// Sliders: numbers shown as a percent are typed as a percent; the value
// stays inside the slider's range.
document.addEventListener('click', (e) => {
  const span = e.target.closest('.val');
  const range = span?.previousElementSibling;
  if (!span || range?.type !== 'range' || span.querySelector('input')) return;
  const isPct = span.textContent.includes('%');
  // vinyl shape values may go past the slider's ends when typed (like volume)
  const free = range.hasAttribute('data-free') && range.dataset.vk;
  const cur = free ? S.vinyl[free] : +range.value;
  editNumber(span, isPct ? +(cur * 100).toFixed(2) : +cur, (n) => {
    if (free) {
      const v = vyClone(); v[free] = isPct ? n / 100 : n;
      vySet(v);
      range.value = S.vinyl[free]; // the slider sits at its end; the number shows the real value
      span.textContent = vyVal(free, S.vinyl[free]);
      return;
    }
    range.value = Math.min(+range.max, Math.max(+range.min, isPct ? n / 100 : n));
    range.dispatchEvent(new Event('input', { bubbles: true }));
    range.dispatchEvent(new Event('change', { bubbles: true }));
  });
});

// ================================================================ bar looks
// A look is everything about the on-screen bar except where it is and its size.
const LOOK_KEYS = ['layout', 'showText', 'showDisc', 'style', 'palette', 'custom', 'bg', 'bgOpacity', 'fg', 'border', 'borderOpacity', 'opacity'];
const currentLook = () => structuredClone(Object.fromEntries(LOOK_KEYS.map((k) => [k, S.overlay[k]])));
const normalizeLook = (l) => Object.fromEntries(LOOK_KEYS.filter((k) => l?.[k] !== undefined).map((k) => [k, structuredClone(l[k])]));
const lookIs = (l) => LOOK_KEYS.every((k) => JSON.stringify(l?.[k]) === JSON.stringify(S.overlay[k]));
async function saveLook() {
  const inp = $('#look-name'), name = inp.value.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!name) { inp.focus(); toast('type a name first'); return; }
  const list = [...(S.overlayPresets || [])];
  const at = list.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
  const entry = { name, look: currentLook() };
  if (at >= 0) list[at] = entry; else list.push(entry); // same name = update it
  S = await api.settings.set({ overlayPresets: list }); renderOverlayForm(); renderSettingsForm();
  toast(`saved bar look "${name}"`);
}
function themeLookOptions() {
  return `<option value="none">keep the bar as it is</option>
    <option value="current">with the current bar look</option>
    ${(S.overlayPresets || []).length ? `<optgroup label="saved bar looks">${S.overlayPresets.map((p, i) => `<option value="p${i}">with bar look: ${esc(p.name)}</option>`).join('')}</optgroup>` : ''}`;
}

// ================================================================ custom themes
// A theme is the five colours + glow (+ scanlines), and optionally a vinyl.
// The vinyl is stored as a copy, so deleting the vinyl preset later doesn't
// break the theme.
const THEME_KEYS = ['bg', 'fg', 'accent', 'dim', 'border'];
const themeIs = (t) => THEME_KEYS.every((k) => (t[k] || '').toLowerCase() === (S.theme[k] || '').toLowerCase());
function themeVinylOptions() {
  const mine = (S.vinylPresets || []).map(normalizeVinyl);
  return `<option value="current">with the current vinyl (${esc(S.vinyl.name)})</option>
    <option value="none">colors only (keep whatever vinyl is on)</option>
    <optgroup label="vinyl presets">${[...BUILTIN_VINYLS, ...mine].map((v, i) => `<option value="p${i}">with ${esc(v.name)}</option>`).join('')}</optgroup>`;
}
async function saveCustomTheme() {
  const inp = $('#th-name'), name = inp.value.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!name) { inp.focus(); toast('type a name first'); return; }
  if (Object.keys(THEMES).some((t) => t.toLowerCase() === name.toLowerCase())) { inp.focus(); toast(`"${name}" is a built-in theme; pick another name`); return; }
  const pick = $('#th-vinyl').value, all = [...BUILTIN_VINYLS, ...(S.vinylPresets || [])];
  const vinyl = pick === 'none' ? null : pick === 'current' ? normalizeVinyl(S.vinyl) : normalizeVinyl(all[+pick.slice(1)]);
  const lp = $('#th-look').value;
  const overlay = lp === 'none' ? null
    : lp === 'current' ? { name: (S.overlayPresets || []).find((p) => lookIs(p.look))?.name || 'bar look', look: currentLook() }
    : structuredClone(S.overlayPresets[+lp.slice(1)]);
  const entry = { name, theme: { ...Object.fromEntries(THEME_KEYS.map((k) => [k, S.theme[k]])), glow: S.theme.glow }, scanlines: S.scanlines, crt: { ...S.crt }, vinyl, overlay };
  const list = [...(S.customThemes || [])];
  const at = list.findIndex((t) => t.name.toLowerCase() === name.toLowerCase());
  if (at >= 0) list[at] = entry; else list.push(entry); // same name = update it
  S = await api.settings.set({ customThemes: list, ...(vinyl ? { vinyl } : {}), ...(overlay ? { overlay: normalizeLook(overlay.look) } : {}) });
  applySettings(); renderSettingsForm(); renderOverlayForm();
  const extras = [vinyl && `vinyl "${vinyl.name}"`, overlay && `bar look "${overlay.name}"`].filter(Boolean).join(' and ');
  toast(`saved theme "${name}"${extras ? ` with ${extras}` : ''}`);
}
$('#theme-form').addEventListener('keydown', (e) => { if (e.target.id === 'th-name' && e.key === 'Enter') saveCustomTheme(); });

// ================================================================ vinyl editor
// The record's whole look lives in S.vinyl (see vinyl.js). Built-in presets
// can't be changed or deleted; your own presets are saved in S.vinylPresets.
const vyAll = () => [...BUILTIN_VINYLS.map((v) => ({ ...normalizeVinyl(v), builtin: true })), ...(S.vinylPresets || []).map(normalizeVinyl)];
const vyClone = () => structuredClone(normalizeVinyl(S.vinyl));
const pct = (v) => `${Math.round(v * 100)}%`;
const vyFmt = {
  density: (v) => `${v} dots`,
  // kept short so the slider doesn't jump around as the label changes length
  speed: (v) => (+v === 0 ? '0 s' : `${Math.abs(v).toFixed(1)} ${v > 0 ? 'c' : 'cc'}`),
  hole: pct, label: pct, r: pct, inner: pct, outer: pct,
  rimWidth: (v) => (+v === 0 ? 'none' : `${(+v).toFixed(1)} dots`),
  width: (v, kind) => (kind === 'cuts' ? `${Math.round(v)}°` : `${(+v).toFixed(1)} dots`),
  angle: (v) => `${Math.round(v)}°`,
  brightness: (v) => `${Math.round(v * 100)}%`,
};
const vyVal = (k, v, kind) => (vyFmt[k] ? vyFmt[k](v, kind) : v);

function vySlider(label, k, v, min, max, step, attrs = '') {
  return `<span class="k">${label}</span><input type="range" ${attrs} data-vk="${k}" min="${min}" max="${max}" step="${step}" value="${v}"><span class="val">${vyVal(k, v, attrs.includes('cuts') ? 'cuts' : '')}</span>`;
}

// every vinyl that has a name: presets, plus the hidden ones that come with themes
const vyKnown = () => [...vyAll(), ...Object.entries(THEMES).map(([n, c]) => themeVinyl(n, c)), ...(S.customThemes || []).filter((t) => t.vinyl).map((t) => normalizeVinyl(t.vinyl))];
function vyState() {
  const v = S.vinyl, base = vyKnown().find((p) => p.name === v.name);
  const modified = !base || !sameVinyl(base, v);
  $('#vy-state').textContent = `${v.name}${modified ? ' · modified (save it as a preset to keep it)' : ''}`;
  return { base, modified };
}

function renderVinylForm() {
  const v = normalizeVinyl(S.vinyl);
  const { modified } = vyState();
  const presets = vyAll();
  $('#vinyl-form').innerHTML = `
    <h3>// presets</h3>
    <label>presets</label><div class="ctl chips">${presets.map((p, i) => p.builtin
      ? `<button class="chip lock ${p.name === v.name && !modified ? 'on' : ''}" data-vy-apply="${i}" title="built-in preset">${esc(p.name)}</button>`
      : `<span class="saved"><button class="chip ${p.name === v.name && !modified ? 'on' : ''}" data-vy-apply="${i}">${esc(p.name)}</button><button class="chip x" data-vy-del="${esc(p.name)}" title="delete preset">×</button></span>`).join('')}</div>
    <label>save as preset</label><div class="ctl"><input type="text" id="vy-name" maxlength="40" placeholder="name this vinyl" value="${modified && !BUILTIN_VINYLS.some((b) => b.name === v.name) ? esc(v.name) : ''}"><button class="chip" data-vy-save>save</button></div>

    <h3>// disc</h3>
    <label>pattern</label><div class="ctl chips">${[['art', 'album art dots'], ['grooves', 'vinyl grooves'], ['solid', 'plain']].map(([k, n]) => `<button class="chip ${v.pattern === k ? 'on' : ''}" data-vy-pattern="${k}">${n}</button>`).join('')}</div>
    <label>shape</label><div class="ctl vy-grid">
      ${vySlider('dot density', 'density', v.density, 16, 56, 1, 'data-free')}
      ${vySlider('hole size', 'hole', v.hole, 0, 0.5, 0.01, 'data-free')}
      ${vySlider('label size', 'label', v.label, 0, 0.8, 0.01, 'data-free')}
      ${vySlider('rim thickness', 'rimWidth', v.rimWidth, 0, 4, 0.1, 'data-free')}
    </div>
    <label>spin while playing</label><div class="ctl vy-grid">${vySlider('speed', 'speed', v.speed, -3, 3, 0.1)}</div>
    ${checkRow('show on the on-screen bar', 'overlay.showDisc')}

    <h3>// areas</h3>
    <div class="vy-sub">color and brightness of each part of the record. brightness 0 hides that part.</div>
    <label>all areas</label><div class="ctl"><input type="color" data-vy-allcolor value="${v.zones.surface.color}"><span class="muted">set every area and ring to one color</span></div>
    ${ZONES.map(([k, n]) => `<label>${n}</label><div class="ctl vy-grid"><input type="color" data-vy-zone="${k}" data-vk="color" value="${v.zones[k].color}">
      <input type="range" data-vy-zone="${k}" data-vk="brightness" min="0" max="2" step="0.05" value="${v.zones[k].brightness}"><span class="val">${vyVal('brightness', v.zones[k].brightness)}</span></div>`).join('')}

    <h3>// rings</h3>
    <div class="vy-sub">circular bands across the record: lighter (over 100%), darker, or a full gap (0).</div>
    ${v.rings.map((g, i) => `<div class="vy-item"><b>ring ${i + 1} <button class="chip x" data-vy-rm="rings" data-i="${i}" title="remove">×</button></b><div class="vy-grid">
      ${vySlider('position', 'r', g.r, 0, 1, 0.01, `data-vy-list="rings" data-i="${i}"`)}
      ${vySlider('thickness', 'width', g.width, 0.5, 6, 0.5, `data-vy-list="rings" data-i="${i}"`)}
      ${vySlider('brightness', 'brightness', g.brightness, 0, 2, 0.05, `data-vy-list="rings" data-i="${i}"`)}
      <span class="k">color</span><input type="color" data-vy-list="rings" data-i="${i}" data-vk="color" value="${g.color}"><span></span>
    </div></div>`).join('')}
    <label></label><div class="ctl"><button class="chip" data-vy-add="rings">+ add ring</button></div>

    <h3>// breaks</h3>
    <div class="vy-sub">wedge-shaped gaps cut out of the record, like a chip. they spin with it.</div>
    ${v.cuts.map((c, i) => `<div class="vy-item"><b>break ${i + 1} <button class="chip x" data-vy-rm="cuts" data-i="${i}" title="remove">×</button></b><div class="vy-grid">
      ${vySlider('angle', 'angle', c.angle, 0, 359, 1, `data-vy-list="cuts" data-i="${i}"`)}
      ${vySlider('width', 'width', c.width, 1, 180, 1, `data-vy-list="cuts" data-i="${i}"`)}
      ${vySlider('starts at', 'inner', c.inner, 0, 1, 0.01, `data-vy-list="cuts" data-i="${i}"`)}
      ${vySlider('ends at', 'outer', c.outer, 0, 1, 0.01, `data-vy-list="cuts" data-i="${i}"`)}
    </div></div>`).join('') || '<label></label><div class="ctl muted">no breaks: a solid disc.</div>'}
    <label></label><div class="ctl"><button class="chip" data-vy-add="cuts">+ add break</button></div>
  `;
}

// Sliders and colour pickers change the live style; the big disc redraws as you drag.
let vySaveT;
function vySet(v, rerender = false) {
  S.vinyl = normalizeVinyl({ ...v, name: S.vinyl.name });
  disc.setStyle(S.vinyl);
  clearTimeout(vySaveT); vySaveT = setTimeout(() => api.settings.set({ vinyl: S.vinyl }), 120); // also updates the bar
  vyState();
  if (rerender) renderVinylForm();
}
$('#vinyl-form').addEventListener('input', (e) => {
  const el = e.target, k = el.dataset.vk;
  if (el.dataset.path) return; // plain settings rows (show on bar) are handled by wireForm
  const v = vyClone();
  const num = el.type === 'range' ? +el.value : el.value;
  if (el.dataset.vyAllcolor !== undefined) {
    for (const z of Object.values(v.zones)) z.color = el.value;
    for (const g of v.rings) g.color = el.value;
    $$('#vinyl-form input[type=color][data-vk="color"]').forEach((c) => { c.value = el.value; });
  } else if (el.dataset.vyZone) v.zones[el.dataset.vyZone][k] = num;
  else if (el.dataset.vyList) v[el.dataset.vyList][+el.dataset.i][k] = num;
  else if (k) v[k] = num;
  else return;
  if (el.type === 'range') el.nextElementSibling.textContent = vyVal(k, num, el.dataset.vyList);
  vySet(v);
});
$('#vinyl-form').addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const v = vyClone();
  if (b.dataset.vyPattern) { v.pattern = b.dataset.vyPattern; vySet(v, true); }
  else if (b.dataset.vyAdd === 'rings') { v.rings.push({ r: 0.8, width: 1, brightness: 1.6, color: v.zones.surface.color }); vySet(v, true); }
  else if (b.dataset.vyAdd === 'cuts') { v.cuts.push({ angle: (v.cuts.length * 97 + 40) % 360, width: 30, inner: Math.min(0.9, v.label + 0.02), outer: 1 }); vySet(v, true); }
  else if (b.dataset.vyRm) { v[b.dataset.vyRm].splice(+b.dataset.i, 1); vySet(v, true); }
  else if (b.dataset.vyApply !== undefined) {
    const p = vyAll()[+b.dataset.vyApply]; if (!p) return;
    const { builtin, ...style } = p;
    S.vinyl = normalizeVinyl(style); disc.setStyle(S.vinyl);
    await api.settings.set({ vinyl: S.vinyl }); renderVinylForm(); toast(`vinyl: ${p.name}`);
  } else if (b.dataset.vySave !== undefined) vySavePreset();
  else if (b.dataset.vyDel) {
    if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'delete?'; setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = '×'; } }, 3000); return; }
    const list = (S.vinylPresets || []).filter((p) => p.name !== b.dataset.vyDel);
    S = await api.settings.set({ vinylPresets: list }); renderVinylForm(); toast(`deleted preset "${b.dataset.vyDel}"`);
  }
});
$('#vinyl-form').addEventListener('keydown', (e) => { if (e.target.id === 'vy-name' && e.key === 'Enter') vySavePreset(); });
async function vySavePreset() {
  const inp = $('#vy-name'), name = inp.value.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!name) { inp.focus(); toast('type a name first'); return; }
  if (BUILTIN_VINYLS.some((p) => p.name.toLowerCase() === name.toLowerCase())) { inp.focus(); toast(`"${name}" is a built-in preset; pick another name`); return; }
  const style = { ...normalizeVinyl(S.vinyl), name };
  const list = [...(S.vinylPresets || [])];
  const at = list.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
  if (at >= 0) list[at] = style; else list.push(style); // same name = update it
  clearTimeout(vySaveT);
  S = await api.settings.set({ vinylPresets: list, vinyl: style });
  disc.setStyle(S.vinyl); renderVinylForm(); toast(`saved vinyl preset "${name}"`);
}
wireForm($('#vinyl-form'), renderVinylForm);

// ================================================================ boot
applySettings();
setVolume(S.volume);
renderSettingsForm();
overlayState = await api.overlay.get();
renderOverlayForm();
renderQueue();
restoreSession();
requestAnimationFrame(frame);
api.yt.backend().then((b) => { backendInfo = b; renderSettingsForm(); });
if (!queue.length) setTimeout(() => { input.focus(); toast('search YouTube Music below to start ↓', 3500); }, 400);

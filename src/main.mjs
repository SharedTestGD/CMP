// CMP (Coy's Music Player) — Electron main process.
// NOTE: deliberately no system-tray icon and no background mode. Closing the
// main window fully quits the app (overlay, stream server and hotkeys included).
import { app, BrowserWindow, ipcMain, globalShortcut, screen, shell, net } from 'electron';
import { Platform } from 'youtubei.js';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getYT, search, suggestions, upNext, playlist, findYtDlp, resetYtDlp } from './yt.mjs';
import { startProxy, prefetchInfo, lastErrors, flushDiskCache } from './proxy.mjs';
import { getLyrics } from './lyrics.mjs';
import { DEFAULT_VINYL, normalizeVinyl } from './renderer/vinyl.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const R = (...p) => path.join(__dirname, 'renderer', ...p);

// The app used to be called Soniq. Its saved data (settings, playlists,
// themes, presets, the queue) lived in %APPDATA%\soniq: copy it over once.
// The old folder is left as it was, as a backup.
try {
  const now = app.getPath('userData'), old = path.join(app.getPath('appData'), 'soniq');
  if (path.resolve(now).toLowerCase() !== path.resolve(old).toLowerCase()
    && !fs.existsSync(path.join(now, 'settings.json')) && fs.existsSync(path.join(old, 'settings.json'))) {
    fs.mkdirSync(now, { recursive: true });
    for (const f of ['settings.json', 'playlists.json', 'stream-cache.json']) {
      try { fs.copyFileSync(path.join(old, f), path.join(now, f)); } catch {}
    }
    try { fs.cpSync(path.join(old, 'Local Storage'), path.join(now, 'Local Storage'), { recursive: true }); } catch {}
  }
} catch {}

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

// ---------------------------------------------------------------- settings
const DEFAULTS = {
  title: 'CMP',
  subtitle: "COY'S MUSIC PLAYER",
  theme: { bg: '#07101a', fg: '#d6eef8', accent: '#8be9ff', dim: '#5b7d90', border: '#9fdcf0', glow: 0.8 },
  scanlines: true,                      // CRT effect on/off
  // CRT look (SETTINGS -> window). The defaults are the original look.
  crt: { strength: 0.16, spacing: 3, vignette: 0, flicker: 0, grain: 0 },
  // the player window itself (SETTINGS -> window)
  window: { onTop: false, opacity: 1, radius: 8 },
  vinyl: normalizeVinyl(DEFAULT_VINYL), // the record's look (VINYL tab)
  vinylPresets: [],                     // user-saved vinyl styles
  customThemes: [],                     // user-saved themes: { name, theme, scanlines, vinyl|null, overlay|null }
  overlayPresets: [],
  windowPresets: [],                    // saved WINDOW looks: { name, look: { scanlines, crt, radius } }                   // saved looks for the on-screen bar: { name, look }
  viz: { style: 'mirror-bars', palette: 'rainbow', custom: ['#29d3ff', '#a55bff', '#ff4fd8', '#ffb443'] },
  homeViz: true,
  volume: 0.7,
  autoplay: true,
  fps: '30', // animation frame-rate cap: '60' | '30' | '20' (lower = less CPU)
  overlay: {
    enabled: false,
    style: 'glow-bars',
    palette: 'rainbow',
    custom: ['#29d3ff', '#a55bff', '#ff4fd8', '#ffb443'],
    bg: '#060b12', bgOpacity: 0.6, fg: '#eaf7ff', border: '#8be9ff', borderOpacity: 0.5,
    layout: 'stacked', // 'stacked' = name above visualizer, 'wide' = one row
    showDisc: true, showText: true, opacity: 1,
    sizeV: 2,
    bounds: null,
    savedPositions: [], // [{ name, x, y }]
    savedSizes: [],     // [{ name, width, height }]
  },
};

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function merge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch || {})) out[k] = isObj(v) && isObj(base[k]) ? merge(base[k], v) : v;
  return out;
}
let settings = DEFAULTS;
const OVERLAY_DEFAULT = { width: 300, height: 76 };
function loadSettings() {
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch {}
  settings = raw ? merge(DEFAULTS, raw) : DEFAULTS;
  // renamed from Soniq: swap the old default title / subtitle (custom ones are kept)
  if (raw && raw.title === 'SONIQ') settings.title = DEFAULTS.title;
  if (raw && raw.subtitle === 'THE ULTIMATE TERMINAL MUSIC PLAYER') settings.subtitle = DEFAULTS.subtitle;
  // A boosted volume above 150% is for this session only: start back at 100%
  // so the first song after a restart doesn't blast.
  if (!(settings.volume >= 0)) settings.volume = DEFAULTS.volume;
  else if (settings.volume > 1.5) settings.volume = 1;
  if (settings.window) delete settings.window.zoom; // removed setting
  // v1 overlays were 560x104 single-row bars: shrink to the compact stacked
  // layout once, keeping the bar anchored at its bottom-right corner.
  // v1 had a small `disc` section (pattern, dot colour, spin on/off). Carry
  // those over into the new vinyl style once, on the solid Default Vinyl.
  if (raw && raw.disc && !raw.vinyl) {
    const c = /^#[0-9a-f]{6}$/i.test(raw.disc.color || '') ? raw.disc.color : '#eaf7ff';
    const v = structuredClone(normalizeVinyl(DEFAULT_VINYL));
    for (const z of Object.values(v.zones)) z.color = c;
    for (const g of v.rings) g.color = c;
    v.pattern = raw.disc.mode === 'vinyl' ? 'grooves' : 'art';
    if (raw.disc.spin === false) v.speed = 0;
    settings.vinyl = v;
    delete settings.disc;
    saveSettings();
  }
  settings.vinyl = normalizeVinyl(settings.vinyl);
  const b = raw?.overlay?.bounds;
  if (raw && !raw.overlay?.sizeV && b) {
    settings.overlay.bounds = { x: b.x + b.width - OVERLAY_DEFAULT.width, y: b.y + b.height - OVERLAY_DEFAULT.height, ...OVERLAY_DEFAULT };
    saveSettings();
  }
}
let saveTimer;
function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch {} }, 300);
}
function flushSettings() { clearTimeout(saveTimer); try { fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch {} }

// ---------------------------------------------------------------- playlists
// Kept in their own file so "reset all settings" never touches them.
const playlistsFile = () => path.join(app.getPath('userData'), 'playlists.json');
function readPlaylists() {
  try { const v = JSON.parse(fs.readFileSync(playlistsFile(), 'utf8')); return Array.isArray(v) ? v : []; } catch { return []; }
}
function writePlaylists(list) {
  if (!Array.isArray(list)) return false;
  const tmp = playlistsFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list, null, 1));
  fs.renameSync(tmp, playlistsFile()); // atomic: a crash can't leave a half-written file
  return true;
}

// ---------------------------------------------------------------- windows
let mainWin = null;
let overlayWin = null;
let overlayEdit = false;
let proxyPort = 0;
let proxyServer = null;
let quitting = false;

// Window settings that only the main process can apply.
const clampN = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
function applyWindow() {
  if (!mainWin || mainWin.isDestroyed()) return;
  const w = settings.window || DEFAULTS.window;
  mainWin.setAlwaysOnTop(!!w.onTop);
  mainWin.setOpacity(clampN(w.opacity, 0.3, 1, 1));
  // Always 100%: an "interface size" (zoom) setting broke the layout and was
  // removed. Chromium remembers zoom by itself, so undo any left over.
  mainWin.webContents.setZoomFactor(1);
}

function createMain() {
  mainWin = new BrowserWindow({
    width: 1280, height: 760, minWidth: 980, minHeight: 640,
    frame: false, backgroundColor: settings.theme.bg, show: false,
    title: 'CMP',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, sandbox: true,
      backgroundThrottling: false, // keep audio analysis feeding the overlay while minimized
    },
  });
  mainWin.loadFile(R('index.html'));
  mainWin.once('ready-to-show', () => { applyWindow(); mainWin.show(); });
  mainWin.webContents.on('did-finish-load', applyWindow);
  mainWin.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  mainWin.on('maximize', () => mainWin.webContents.send('win:state', { max: true }));
  mainWin.on('unmaximize', () => mainWin.webContents.send('win:state', { max: false }));
  // Closing the player = quit everything. Nothing lingers in the tray.
  mainWin.on('close', () => { quitApp(); });
}

function defaultOverlayBounds() {
  const wa = screen.getPrimaryDisplay().workArea;
  const w = OVERLAY_DEFAULT.width, h = OVERLAY_DEFAULT.height;
  return { x: wa.x + wa.width - w - 24, y: wa.y + wa.height - h - 24, width: w, height: h };
}

function createOverlay() {
  if (overlayWin) return overlayWin;
  const b = settings.overlay.bounds || defaultOverlayBounds();
  overlayWin = new BrowserWindow({
    ...b,
    frame: false, transparent: true, resizable: true, movable: true,
    alwaysOnTop: true, skipTaskbar: true, focusable: false,
    hasShadow: false, minimizable: false, maximizable: false, fullscreenable: false,
    minWidth: 140, minHeight: 40, show: false,
    title: 'CMP Overlay',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlayWin.loadFile(R('overlay.html'));
  overlayWin.once('ready-to-show', () => { applyOverlayMode(); overlayWin.showInactive(); });
  const saveBounds = () => { if (overlayWin) { settings.overlay.bounds = overlayWin.getBounds(); saveSettings(); } };
  overlayWin.on('moved', saveBounds);
  overlayWin.on('resized', saveBounds);
  overlayWin.on('closed', () => { overlayWin = null; overlayEdit = false; });
  return overlayWin;
}

// Click-through unless the user explicitly unlocks it for editing.
function applyOverlayMode() {
  if (!overlayWin) return;
  overlayWin.setIgnoreMouseEvents(!overlayEdit);
  overlayWin.setFocusable(overlayEdit);
  overlayWin.setResizable(overlayEdit);
  overlayWin.webContents.send('overlay:edit', overlayEdit);
  if (overlayEdit) overlayWin.focus();
  broadcastOverlayState();
}

function setOverlay({ visible, edit }) {
  if (visible !== undefined) {
    settings.overlay.enabled = !!visible; saveSettings();
    if (visible) createOverlay();
    else if (overlayWin) { overlayEdit = false; overlayWin.destroy(); overlayWin = null; }
  }
  if (edit !== undefined && overlayWin) { overlayEdit = !!edit; applyOverlayMode(); }
  broadcastOverlayState();
}

function broadcastOverlayState() {
  mainWin?.webContents.send('overlay:state', { visible: !!overlayWin, edit: overlayEdit });
}

function quitApp() {
  if (quitting) return;
  quitting = true;
  flushSettings();
  flushDiskCache();
  globalShortcut.unregisterAll();
  try { overlayWin?.destroy(); } catch {}
  try { proxyServer?.close(); proxyServer?.closeAllConnections?.(); } catch {}
  app.quit();
}

// ---------------------------------------------------------------- hotkeys
function registerShortcuts() {
  const send = (cmd) => () => mainWin?.webContents.send('media', cmd);
  const keys = {
    // (hardware media keys are handled by the player's MediaSession)
    'CommandOrControl+Alt+P': send('toggle'),
    'CommandOrControl+Alt+Right': send('next'),
    'CommandOrControl+Alt+Left': send('prev'),
    'CommandOrControl+Alt+O': () => setOverlay({ visible: !overlayWin }),
    'CommandOrControl+Alt+E': () => { if (!overlayWin) setOverlay({ visible: true }); setOverlay({ edit: !overlayEdit }); },
  };
  for (const [k, fn] of Object.entries(keys)) { try { globalShortcut.register(k, fn); } catch {} }
}

// ---------------------------------------------------------------- IPC
function wireIPC() {
  ipcMain.handle('app:info', () => ({ port: proxyPort, version: app.getVersion() }));
  ipcMain.handle('settings:get', () => settings);
  ipcMain.handle('settings:defaults', () => DEFAULTS);
  ipcMain.handle('settings:set', (_e, patch, replace = false) => {
    settings = replace ? merge(DEFAULTS, patch) : merge(settings, patch);
    saveSettings();
    if (replace || patch?.window) applyWindow();
    overlayWin?.webContents.send('settings', settings);
    return settings;
  });

  ipcMain.handle('playlists:get', () => readPlaylists());
  ipcMain.handle('playlists:set', (_e, list) => writePlaylists(list));

  ipcMain.handle('yt:search', (_e, q, filter) => search(q, filter));
  ipcMain.handle('yt:suggest', (_e, q) => suggestions(q));
  ipcMain.handle('yt:upnext', (_e, id) => upNext(id));
  ipcMain.handle('yt:playlist', (_e, id) => playlist(id));
  ipcMain.handle('yt:prepare', (_e, id, prio) => prefetchInfo(id, prio));
  ipcMain.handle('lyrics:get', (_e, song) => getLyrics(song));
  ipcMain.handle('yt:last-error', (_e, id) => lastErrors.get(id) || null);
  ipcMain.handle('yt:backend', async (_e, recheck) => { if (recheck) resetYtDlp(); return { ytdlp: await findYtDlp(path.join(__dirname, '..')) }; });

  ipcMain.handle('overlay:set', (_e, opts) => { setOverlay(opts); return { visible: !!overlayWin, edit: overlayEdit }; });
  ipcMain.handle('overlay:get', () => ({ visible: !!overlayWin, edit: overlayEdit }));
  ipcMain.on('overlay:size', (_e, { width, height }) => {
    if (!overlayWin) { // remember the size for the next time it is shown
      const b = settings.overlay.bounds || defaultOverlayBounds();
      settings.overlay.bounds = { ...b, width: Math.round(width), height: Math.round(height) }; saveSettings();
      return;
    }
    const b = overlayWin.getBounds();
    overlayWin.setBounds({ ...b, width: Math.round(width), height: Math.round(height) });
    settings.overlay.bounds = overlayWin.getBounds(); saveSettings();
  });
  // Live bounds (the window may have been dragged since settings were read).
  ipcMain.handle('overlay:bounds', () => (overlayWin ? overlayWin.getBounds() : settings.overlay.bounds || defaultOverlayBounds()));
  ipcMain.on('overlay:move', (_e, { x, y }) => {
    const cur = overlayWin ? overlayWin.getBounds() : settings.overlay.bounds || defaultOverlayBounds();
    // Keep the bar on a connected screen, e.g. if the monitor it was saved on is unplugged.
    const wa = screen.getDisplayMatching({ ...cur, x: Math.round(x), y: Math.round(y) }).workArea;
    const nx = Math.min(Math.max(Math.round(x), wa.x), wa.x + wa.width - cur.width);
    const ny = Math.min(Math.max(Math.round(y), wa.y), wa.y + wa.height - cur.height);
    const b = { ...cur, x: nx, y: ny };
    if (overlayWin) { overlayWin.setBounds(b); settings.overlay.bounds = overlayWin.getBounds(); }
    else settings.overlay.bounds = b;
    saveSettings();
  });
  ipcMain.on('overlay:reset-pos', () => { if (overlayWin) { overlayWin.setBounds(defaultOverlayBounds()); settings.overlay.bounds = overlayWin.getBounds(); saveSettings(); } });

  // Relays from the player window to the overlay.
  ipcMain.on('viz', (_e, frame) => { if (overlayWin && !overlayWin.isDestroyed()) overlayWin.webContents.send('viz', frame); });
  ipcMain.on('np', (_e, np) => { lastNP = np; overlayWin?.webContents.send('np', np); });
  ipcMain.handle('np:get', () => lastNP);

  ipcMain.on('win:min', () => mainWin?.minimize());
  ipcMain.on('win:max', () => (mainWin?.isMaximized() ? mainWin.unmaximize() : mainWin?.maximize()));
  ipcMain.on('win:close', () => quitApp());
}
let lastNP = null;

// ---------------------------------------------------------------- boot
app.on('second-instance', () => { if (mainWin) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.focus(); } });
app.on('window-all-closed', () => quitApp());
app.on('before-quit', () => { quitting = true; flushSettings(); globalShortcut.unregisterAll(); try { overlayWin?.destroy(); } catch {} });
app.on('will-quit', () => globalShortcut.unregisterAll());

app.whenReady().then(async () => {
  // YouTube's API answers now carry headers bigger than the 16 KB that the
  // Node.js built into Electron accepts, so its fetch fails with "fetch
  // failed" (UND_ERR_HEADERS_OVERFLOW). Send youtubei.js's requests through
  // Chromium's network stack instead, like a browser would.
  Platform.shim.fetch = (input, init) => net.fetch(input, init);
  loadSettings();
  const p = await startProxy(path.join(__dirname, '..'), path.join(app.getPath('userData'), 'stream-cache.json'));
  proxyServer = p.server; proxyPort = p.port;
  getYT(path.join(app.getPath('userData'), 'yt-cache')).catch(() => {}); // warm up session
  wireIPC();
  createMain();
  if (settings.overlay.enabled) createOverlay();
  registerShortcuts();
});

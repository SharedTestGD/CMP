import { drawViz, resolvePalette, fitCanvas, level } from './viz.js';
import { DotDisc } from './disc.js';

const api = window.cmp;
const $ = (s) => document.querySelector(s);

let S = await api.settings.get();
let colors = [];
let playing = false;
let freq = new Uint8Array(1024);
let wave = new Uint8Array(256).fill(128);
let lastFrame = 0;
const state = {};
const disc = new DotDisc($('#disc'), { scale: 13 / 34 }); // fewer dots on the small bar

function hexA(hex, a) {
  const n = parseInt(hex.replace('#', ''), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function apply() {
  const o = S.overlay;
  const r = document.documentElement.style;
  r.setProperty('--bg', hexA(o.bg, o.bgOpacity));
  r.setProperty('--fg', o.fg);
  r.setProperty('--border', hexA(o.border, o.borderOpacity));
  r.setProperty('--accent', o.border);
  r.setProperty('--op', o.opacity);
  document.body.classList.toggle('no-disc', !o.showDisc);
  document.body.classList.toggle('no-text', !o.showText);
  document.body.classList.toggle('no-viz', o.style === 'none');
  document.body.classList.toggle('wide', o.layout === 'wide');
  disc.setStyle(S.vinyl); // the bar's disc follows the VINYL tab
  colors = resolvePalette(o.palette, o.custom, { accent: o.border, fg: o.fg });
  requestAnimationFrame(marquee);
}

// Long titles scroll back and forth. Driven from the (fps-capped) draw loop
// rather than a CSS animation, which would repaint at the full refresh rate.
const mq = { over: 0, t0: 0, x: null };
function marquee() {
  const el = $('#text');
  el.firstElementChild.style.transform = ''; mq.x = null;
  const over = document.body.classList.contains('wide') ? 0 : el.scrollWidth - el.clientWidth;
  mq.over = over > 4 ? over + 6 : 0; mq.t0 = performance.now();
}
function stepMarquee(now) {
  if (!mq.over) return;
  const period = Math.max(6000, (mq.over / 18) * 1000) / 0.7; // 15% hold at each end
  const ph = ((now - mq.t0) % (period * 2)) / period;          // 0..2 (there and back)
  const p = ph < 1 ? ph : 2 - ph;
  const x = -Math.round(mq.over * Math.min(1, Math.max(0, (p - 0.15) / 0.7)));
  if (x !== mq.x) { mq.x = x; $('#text').firstElementChild.style.transform = `translateX(${x}px)`; }
}

function setNP(np) {
  playing = !!np?.playing;
  document.body.classList.toggle('idle', !playing);
  const key = np ? np.title + np.artist : '';
  if (key !== setNP.key) {
    setNP.key = key;
    $('#title').textContent = np?.title || 'CMP';
    $('#artist').textContent = np?.artist || 'nothing playing';
    disc.setArt(np?.thumb || '');
    requestAnimationFrame(marquee);
  }
}

api.settings.onChange((s) => { S = s; apply(); });
api.np.on(setNP);
api.viz.on((fr) => { freq = fr.f; wave = fr.w; lastFrame = performance.now(); });
api.overlay.onEdit((on) => document.body.classList.toggle('edit', on));
$('#lock').addEventListener('click', () => api.overlay.set({ edit: false }));
window.addEventListener('resize', () => requestAnimationFrame(marquee));

let last = performance.now();
let settled = 0;
function frame(now) {
  requestAnimationFrame(frame);
  // Frame-rate cap (Settings -> performance). The bar is a transparent window,
  // which Windows makes expensive to repaint, so every skipped frame counts.
  const fps = Math.min(60, Math.max(10, +S.fps || 30));
  if (now - last < 1000 / fps - 2) return;
  const fresh = now - lastFrame < 150;
  if (!fresh) for (let i = 0; i < freq.length; i++) freq[i] *= 0.9; // fade when no data
  // Once paused and faded out, stop repainting entirely (only the title may scroll).
  const quiet = !playing && !fresh && level(freq) < 0.002;
  settled = quiet ? settled + 1 : 0;
  if (settled > 3) { if (mq.over && now - last > 100) { last = now; stepMarquee(now); } return; }
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (S.overlay.showDisc) disc.draw(dt, playing, level(freq));
  if (S.overlay.style !== 'none') {
    const { ctx, w, h } = fitCanvas($('#viz'));
    drawViz(ctx, w, h, S.overlay.style, freq, wave, colors, state);
  }
  stepMarquee(now);
}

apply();
setNP(await api.np.get());
requestAnimationFrame(frame);

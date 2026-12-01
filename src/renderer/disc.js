// Dot-matrix vinyl disc. Album art (or a groove pattern) is sampled into a
// grid of dots that rotates while music plays. How it looks (areas, colours,
// rings, breaks, spin) comes from a vinyl style; see vinyl.js.
import { fitCanvas } from './viz.js';
import { DEFAULT_VINYL, normalizeVinyl } from './vinyl.js';

export class DotDisc {
  // scale: density multiplier (the small disc on the on-screen bar uses fewer dots)
  constructor(canvas, { scale = 1 } = {}) {
    this.canvas = canvas;
    this.scale = scale;
    this.angle = 0;
    this.lum = null; // Float32Array(S*S) of album art luminance
    this.S = 96;
    this.style = normalizeVinyl(DEFAULT_VINYL);
    this.omega = 0;         // current angular velocity (rad/s, + = clockwise)
    this.drag = null;       // { last, samples[] } while the user holds the disc
  }

  setStyle(v) { this.style = normalizeVinyl(v); this.touched = performance.now(); }

  // ---- grab & fling ---------------------------------------------------------
  // Hold the disc to scrub it around; let go to throw it. The throw keeps its
  // speed and direction, then eases back to the normal spin (or to a stop
  // when nothing is playing).
  enableDrag() {
    const c = this.canvas;
    const local = (e) => {
      const r = c.getBoundingClientRect();
      return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2, R: Math.min(r.width, r.height) * 0.48 };
    };
    const onDisc = (e) => { const p = local(e); return Math.hypot(p.x, p.y) <= p.R * 1.04; };
    c.addEventListener('pointermove', (e) => {
      if (this.drag) return this.dragMove(e);
      c.style.cursor = onDisc(e) ? 'grab' : '';
    });
    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !onDisc(e)) return;
      e.preventDefault();
      c.setPointerCapture(e.pointerId);
      const p = local(e);
      this.drag = { last: Math.atan2(p.y, p.x), samples: [{ t: performance.now(), d: 0 }], local };
      this.omega = 0; // caught: the disc stops under your hand
      c.style.cursor = 'grabbing';
    });
    const release = (e) => {
      if (!this.drag) return;
      const now = performance.now();
      // fling speed = how far it turned in the last ~90 ms of the drag
      const recent = this.drag.samples.filter((s) => now - s.t < 90);
      const span = recent.length > 1 ? (now - recent[0].t) / 1000 : 0;
      const turned = recent.slice(1).reduce((a, s) => a + s.d, 0);
      this.omega = span > 0.008 ? Math.max(-40, Math.min(40, turned / span)) : 0;
      this.drag = null;
      c.style.cursor = onDisc(e) ? 'grab' : '';
    };
    c.addEventListener('pointerup', release);
    c.addEventListener('pointercancel', release);
    c.addEventListener('lostpointercapture', release);
  }

  dragMove(e) {
    const p = this.drag.local(e);
    if (Math.hypot(p.x, p.y) < 4) return; // too close to the centre to read an angle
    const a = Math.atan2(p.y, p.x);
    let d = a - this.drag.last;
    if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
    this.drag.last = a;
    this.angle += d;
    const now = performance.now();
    this.drag.samples.push({ t: now, d });
    while (this.drag.samples.length > 2 && now - this.drag.samples[0].t > 150) this.drag.samples.shift();
  }

  // true while held or still settling after a throw (keeps the draw loop at full speed)
  get busy() { return !!this.drag || Math.abs(this.omega - this.target) > 0.02 || performance.now() - (this.touched || 0) < 1500; }
  get target() { return this.playing ? this.style.speed : 0; }

  async setArt(url) {
    this.lum = null;
    if (!url) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = url;
    try { await img.decode(); } catch { return; }
    const S = this.S, c = new OffscreenCanvas(S, S), x = c.getContext('2d');
    // centre-crop square
    const m = Math.min(img.width, img.height);
    x.drawImage(img, (img.width - m) / 2, (img.height - m) / 2, m, m, 0, 0, S, S);
    const d = x.getImageData(0, 0, S, S).data;
    const lum = new Float32Array(S * S);
    let lo = 1, hi = 0;
    for (let i = 0; i < S * S; i++) {
      const v = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255;
      lum[i] = v; lo = Math.min(lo, v); hi = Math.max(hi, v);
    }
    const span = Math.max(0.15, hi - lo); // stretch contrast
    for (let i = 0; i < lum.length; i++) lum[i] = (lum[i] - lo) / span;
    this.lum = lum;
  }

  // Everything about each dot except where it is on screen (its place on the
  // record, colour, size, brightness) only changes with the style, the album
  // art or the bar's scale, so it is worked out once here and reused every
  // frame. Units: the disc radius is 1.
  build() {
    const st = this.style, density = Math.max(4, st.density * this.scale);
    const step = 1 / density;
    const hole = st.hole, label = st.label;
    const rimFrom = st.rimWidth > 0 ? 1 - step * 0.9 * st.rimWidth : Infinity;
    const S = this.S, lum = st.pattern === 'art' ? this.lum : null, grooves = st.pattern === 'grooves';
    const Z = st.zones;
    const rings = st.rings.map((g) => ({ ...g, at: g.r, half: step * 0.5 * g.width }));
    const cuts = st.cuts.map((c) => ({
      rad: (c.width / 2) * Math.PI / 180, mid: c.angle * Math.PI / 180,
      // a break that reaches the centre / the edge has no inner / outer side
      lo: c.inner <= 0.001 ? -Infinity : c.inner, hi: c.outer >= 0.999 ? Infinity : c.outer,
    }));
    const dots = []; // [u, v, colour, b, mult, cover, reflect]
    // Dots sit in rings, like grooves, one dot apart, and turn with the
    // record. The art and the breaks stay put on their dots, so nothing pops
    // on and off or lags behind (a grid fixed on screen made break edges
    // flicker as they swept past), and a ring looks the same at any angle
    // (a turning square grid showed diagonal bands). The outer ring is a
    // clean circle.
    const n = Math.floor(density + 1e-6);
    for (let k = 0; k <= n; k++) {
      const r = k * step;
      if (r < hole) continue;
      const cnt = k === 0 ? 1 : Math.round(2 * Math.PI * k);
      const phase = (k * 0.618) % 1; // stagger rings so no spokes line up
      for (let j = 0; j < cnt; j++) {
        const a0 = ((j + phase) / cnt) * 2 * Math.PI;
        const u = r * Math.cos(a0), v = r * Math.sin(a0);
        // Breaks: dots right on an edge keep the share of them that is still
        // record (smaller and dimmer), so the edge looks smooth, not jagged.
        let cover = 1;
        for (const c of cuts) {
          let d = Math.abs(a0 - c.mid) % (2 * Math.PI); if (d > Math.PI) d = 2 * Math.PI - d;
          // how deep inside the break this dot is (negative = outside)
          const depth = Math.min((c.rad - d) * r, r - c.lo, c.hi - r);
          cover *= Math.min(1, Math.max(0, 0.5 - depth / step));
          if (cover <= 0) break;
        }
        if (cover < 0.03) continue; // fully inside a break
        let b, z, reflect = false;
        if (r < label) {
          // centre label, with a bright ring at its edge and around the hole
          if (r > label * 0.88) { z = Z.labelRing; b = 0.95; }
          else if (r < hole * 1.35 + step * 0.5) { z = Z.holeRim; b = 0.85; }
          else { z = Z.label; b = 0.18; }
        } else {
          z = Z.surface;
          if (lum) {
            // blend the 4 nearest cover pixels
            const fx = Math.min(S - 1.001, Math.max(0, (u + 1) / 2 * S - 0.5));
            const fy = Math.min(S - 1.001, Math.max(0, (v + 1) / 2 * S - 0.5));
            const x0 = fx | 0, y0 = fy | 0, tx = fx - x0, ty = fy - y0, i0 = y0 * S + x0;
            const top = lum[i0] + (lum[i0 + 1] - lum[i0]) * tx;
            const bot = lum[i0 + S] + (lum[i0 + S + 1] - lum[i0 + S]) * tx;
            b = 0.25 + (top + (bot - top) * ty) * 0.75;
          } else if (!grooves) {
            b = 0.6;
          } else {
            // grooves: alternating ring brightness; the light reflection is
            // added per frame because it stays put on screen
            b = 0.45 + 0.2 * Math.sin(k * 3.4);
            reflect = true;
          }
        }
        let color = z.color, mult = z.brightness;
        if (r >= rimFrom) { color = Z.rim.color; mult = Z.rim.brightness; b = Math.max(b, 0.9); reflect = false; }
        else if (r >= label) {
          for (const g of rings) if (Math.abs(r - g.at) < g.half) { color = g.color; mult = g.brightness; break; }
        }
        if (mult <= 0) continue; // hidden area / gap ring
        dots.push([u, v, color, b, mult, cover, reflect]);
      }
    }
    // Dots are grouped by colour and level, and each group is filled with one
    // call instead of one fill per dot. 32 levels keep the shading smooth.
    // One "level" drives both size and opacity, so a dot at a break edge is
    // smaller and fainter together.
    const NB = 32;
    const level = (b, mult, cover) => {
      b = Math.min(1, Math.max(0.05, b * mult));
      return Math.min(NB - 1, Math.round((0.35 + 0.65 * b) * cover * (NB - 1)));
    };
    const fixed = new Map(), live = [];
    for (const d of dots) {
      if (d[6]) { live.push(d); continue; }
      const k = level(d[3], d[4], d[5]);
      if (k <= 0) continue;
      const key = d[2] + '|' + k;
      let g = fixed.get(key);
      if (!g) fixed.set(key, (g = { color: d[2], L: k / (NB - 1), pts: [] }));
      g.pts.push(d[0], d[1]);
    }
    for (const g of fixed.values()) g.pts = Float32Array.from(g.pts);
    this.cache = { style: this.style, lum: this.lum, scale: this.scale, step, fixed: [...fixed.values()], live, level, NB };
  }

  draw(dt, playing, energy = 0) {
    const { ctx, w, h } = fitCanvas(this.canvas);
    ctx.clearRect(0, 0, w, h);
    this.playing = playing;
    if (!this.drag) {
      // ease back towards the normal speed: quick at first, gentle at the end
      const k = 1 - Math.exp(-dt / 0.8);
      this.omega += (this.target - this.omega) * k;
      if (Math.abs(this.omega - this.target) < 0.005) this.omega = this.target;
      this.angle += this.omega * dt;
    }
    const c = this.cache;
    if (!c || c.style !== this.style || c.lum !== this.lum || c.scale !== this.scale) this.build();
    const { step, fixed, live, level, NB } = this.cache;
    const cx = w / 2, cy = h / 2;
    // the outer dots stick out past the radius by half a dot; with big dots
    // (low density, or the small disc on the bar) shrink so they stay in view
    const fit = Math.min(1, 0.49 / (0.48 * 1.03 * (1 + step * 0.46)));
    const R = Math.min(w, h) * 0.48 * fit * (1 + energy * 0.03);
    const rMax = step * 0.46 * R;
    // record -> screen: turn by the angle and scale up by the radius
    const cos = Math.cos(-this.angle) * R, sin = Math.sin(-this.angle) * R;
    const fill = (color, L, pts) => {
      const p = new Path2D(), rad = rMax * L;
      for (let i = 0; i < pts.length; i += 2) {
        const u = pts[i], v = pts[i + 1], px = cx + u * cos + v * sin, py = cy + v * cos - u * sin;
        p.moveTo(px + rad, py); p.arc(px, py, rad, 0, 6.283);
      }
      ctx.fillStyle = color; ctx.globalAlpha = L; ctx.fill(p);
    };
    for (const g of fixed) fill(g.color, g.L, g.pts);
    if (live.length) {
      // groove pattern: a light reflection that stays put while the record turns
      const groups = new Map();
      for (const d of live) {
        const gx = d[0] * cos + d[1] * sin, gy = d[1] * cos - d[0] * sin;
        const b = d[3] + 0.35 * Math.pow(Math.abs(Math.cos(Math.atan2(gy, gx) - 0.8)), 6);
        const k = level(b, d[4], d[5]);
        if (k <= 0) continue;
        const key = d[2] + '|' + k;
        let g = groups.get(key);
        if (!g) groups.set(key, (g = { color: d[2], L: k / (NB - 1), pts: [] }));
        g.pts.push(d[0], d[1]);
      }
      for (const g of groups.values()) fill(g.color, g.L, g.pts);
    }
    ctx.globalAlpha = 1;
  }
}

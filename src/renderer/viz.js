// Shared audio visualizer renderer — used by the player window and the overlay.
// drawViz(ctx, w, h, style, freq, wave, colors, state)
//   freq: Uint8Array of FFT magnitudes (0..255), wave: Uint8Array time-domain (128 = 0)

export const STYLES = [
  { id: 'mirror-bars', name: 'MIRROR BARS' },
  { id: 'glow-bars', name: 'GLOW BARS' },
  { id: 'spectrum', name: 'STACKED SPECTRUM' },
  { id: 'dots', name: 'DOT MATRIX' },
  { id: 'spikes', name: 'NEEDLES' },
  { id: 'silk', name: 'SILK STRANDS' },
  { id: 'harmonic', name: 'HARMONIC HILLS' },
  { id: 'blob', name: 'LIQUID BLOB' },
  { id: 'mountains', name: 'MOUNTAINS' },
  { id: 'rings', name: 'CONTOUR RINGS' },
  { id: 'scope', name: 'OSCILLOSCOPE' },
];

export const PALETTES = {
  rainbow: ['#29d3ff', '#5b8cff', '#a55bff', '#ff4fd8', '#ff9f43', '#ffe14d', '#4dff9a'],
  synthwave: ['#ff2bd6', '#b44bff', '#5b6bff', '#29d3ff'],
  ocean: ['#1de9b6', '#18c3d6', '#1a8fd6', '#3b5bdb'],
  sunset: ['#ffcf4d', '#ff9f43', '#ff5e62', '#d6246e'],
  ember: ['#ffb443', '#ff7a1a', '#ff3d00'],
  neon: ['#39ff14', '#00ffd5', '#00a2ff'],
  ice: ['#ffffff', '#bdf1ff', '#8be9ff', '#4cc4ff'],
  mono: ['#f4f4f4', '#9a9a9a'],
};

export function resolvePalette(name, custom, theme) {
  if (name === 'custom' && custom?.length) return custom;
  if (name === 'theme' && theme) return [theme.accent, theme.fg];
  return PALETTES[name] || PALETTES.rainbow;
}

// ---------------------------------------------------------------- helpers
function hexToRgb(h) {
  h = h.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mix(colors, t) {
  if (colors.length === 1) return colors[0];
  t = Math.min(1, Math.max(0, t)) * (colors.length - 1);
  const i = Math.min(colors.length - 2, Math.floor(t));
  const f = t - i;
  const a = hexToRgb(colors[i]), b = hexToRgb(colors[i + 1]);
  return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * f)).join(',')})`;
}
function rgba(hex, a) {
  const [r, g, b] = hexToRgb(hex.startsWith('rgb') ? '#ffffff' : hex);
  return `rgba(${r},${g},${b},${a})`;
}
function hGrad(ctx, w, colors, x0 = 0) {
  const g = ctx.createLinearGradient(x0, 0, x0 + w, 0);
  colors.forEach((c, i) => g.addColorStop(colors.length === 1 ? 0 : i / (colors.length - 1), c));
  return g;
}

// Sample n bands from the FFT using a log-ish frequency mapping, smoothed per state.
function bands(freq, n, state, key = 'b', smooth = 0.55) {
  const len = freq.length;
  const maxBin = Math.floor(len * 0.72);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(Math.pow(i / n, 1.7) * maxBin) + 1;
    const b = Math.max(a + 1, Math.floor(Math.pow((i + 1) / n, 1.7) * maxBin) + 1);
    let s = 0;
    for (let k = a; k < b; k++) s += freq[k];
    let v = s / (b - a) / 255;
    v *= 0.75 + (i / n) * 0.9; // tilt so highs aren't flat
    out[i] = Math.min(1, Math.pow(v, 1.25));
  }
  const prev = state[key];
  if (prev && prev.length === n) for (let i = 0; i < n; i++) out[i] = Math.max(out[i], prev[i] * smooth + out[i] * (1 - smooth));
  state[key] = out;
  return out;
}
function level(freq) {
  let s = 0; const n = Math.min(24, freq.length);
  for (let i = 1; i < n; i++) s += freq[i];
  return s / (n - 1) / 255;
}
function smoothPath(ctx, pts, close) {
  if (pts.length < 2) return;
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    const xc = (pts[i][0] + pts[i + 1][0]) / 2, yc = (pts[i][1] + pts[i + 1][1]) / 2;
    ctx.quadraticCurveTo(pts[i][0], pts[i][1], xc, yc);
  }
  const l = pts[pts.length - 1];
  ctx.lineTo(l[0], l[1]);
  if (close) ctx.closePath();
}
// Envelope that tapers to 0 at the edges like the reference waveforms.
const taper = (x) => Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, x))), 0.6);

// ---------------------------------------------------------------- styles
const draw = {
  'mirror-bars'(ctx, w, h, f, wv, C, st) {
    const n = Math.max(24, Math.floor(w / 9));
    const v = bands(f, n, st);
    const bw = w / n, mid = h / 2;
    ctx.fillStyle = hGrad(ctx, w, C);
    for (let i = 0; i < n; i++) {
      const bh = Math.max(1.5, v[i] * (h * 0.48) * taper((i + 0.5) / n) * 1.2);
      ctx.fillRect(i * bw + bw * 0.18, mid - bh, bw * 0.64, bh * 2);
    }
    ctx.globalAlpha = 0.7; ctx.fillRect(0, mid - 0.75, w, 1.5); ctx.globalAlpha = 1;
  },

  'glow-bars'(ctx, w, h, f, wv, C, st) {
    const n = Math.max(20, Math.floor(w / 12));
    const v = bands(f, n, st);
    const bw = w / n, mid = h / 2;
    ctx.save();
    ctx.shadowBlur = 14; ctx.shadowColor = C[0];
    for (let i = 0; i < n; i++) {
      const bh = Math.max(1.5, v[i] * h * 0.46);
      const g = ctx.createLinearGradient(0, mid - bh, 0, mid + bh);
      g.addColorStop(0, rgba(C[C.length - 1], 0.15)); g.addColorStop(0.5, mix(C, i / n)); g.addColorStop(1, rgba(C[C.length - 1], 0.15));
      ctx.fillStyle = g;
      ctx.fillRect(i * bw + bw * 0.22, mid - bh, bw * 0.56, bh * 2);
    }
    ctx.shadowBlur = 8;
    ctx.fillStyle = mix(C, 0.5); ctx.fillRect(0, mid - 1, w, 2);
    ctx.restore();
  },

  spectrum(ctx, w, h, f, wv, C, st) {
    const n = Math.max(16, Math.floor(w / 14));
    const v = bands(f, n, st);
    const bw = w / n, base = h * 0.68, seg = 4;
    for (let i = 0; i < n; i++) {
      const bh = Math.max(2, v[i] * base * 0.98);
      const x = i * bw + bw * 0.15, ww = bw * 0.7;
      for (let y = 0; y < bh; y += seg) {
        ctx.fillStyle = mix(C, y / (base * 0.95));
        ctx.fillRect(x, base - y - seg + 1, ww, seg - 1);
      }
      ctx.globalAlpha = 0.28; // reflection
      ctx.fillStyle = mix(C, 0);
      ctx.fillRect(x, base + 2, ww, bh * 0.45);
      ctx.globalAlpha = 1;
    }
  },

  dots(ctx, w, h, f, wv, C, st) {
    const gap = Math.max(5, Math.round(h / 22));
    const cols = Math.floor(w / gap), rows = Math.floor(h / gap / 2);
    const v = bands(f, cols, st);
    const mid = h / 2, r = gap * 0.3;
    for (let i = 0; i < cols; i++) {
      const k = Math.round(v[i] * rows * taper((i + 0.5) / cols) * 1.15);
      ctx.fillStyle = mix(C, i / cols);
      const x = i * gap + gap / 2;
      for (let j = 0; j <= k; j++) {
        ctx.globalAlpha = 1 - (j / (rows + 1)) * 0.55;
        ctx.beginPath(); ctx.arc(x, mid - j * gap, r, 0, 6.283); ctx.arc(x, mid + j * gap, r, 0, 6.283); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  },

  spikes(ctx, w, h, f, wv, C, st) {
    const n = Math.max(40, Math.floor(w / 5));
    const v = bands(f, n, st, 'b', 0.4);
    const base = h * 0.92;
    ctx.lineWidth = Math.max(1, (w / n) * 0.45);
    for (let i = 0; i < n; i++) {
      const x = (i + 0.5) * (w / n);
      const jitter = 0.65 + 0.35 * Math.abs(Math.sin(i * 12.9898));
      const bh = Math.max(2, v[i] * h * 0.88 * jitter);
      const g = ctx.createLinearGradient(0, base, 0, base - bh);
      g.addColorStop(0, rgba(C[0].startsWith('#') ? C[0] : '#ffffff', 0.25)); g.addColorStop(1, mix(C, i / n));
      ctx.strokeStyle = g;
      ctx.beginPath(); ctx.moveTo(x, base); ctx.lineTo(x, base - bh); ctx.stroke();
    }
  },

  silk(ctx, w, h, f, wv, C, st) {
    const v = bands(f, 32, st);
    st.t = (st.t || 0) + 0.035;
    const mid = h / 2, strands = 9, steps = Math.max(60, Math.floor(w / 6));
    ctx.lineWidth = 1.3;
    for (let s = 0; s < strands; s++) {
      ctx.strokeStyle = mix(C, s / (strands - 1));
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      for (let k = 0; k <= steps; k++) {
        const x = k / steps;
        const e = v[Math.min(31, Math.floor(x * 32))] * taper(x);
        const y = mid + Math.sin(x * Math.PI * 6 + st.t + s * 0.7) * e * h * 0.45 * (0.4 + 0.6 * Math.cos(s * 0.5 + st.t * 0.3));
        k ? ctx.lineTo(x * w, y) : ctx.moveTo(x * w, y);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 0.6; ctx.strokeStyle = mix(C, 0.5);
    ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(w, mid); ctx.stroke(); ctx.globalAlpha = 1;
  },

  harmonic(ctx, w, h, f, wv, C, st) {
    const hills = 6;
    const v = bands(f, hills, st, 'b', 0.7);
    const base = h * 0.82, steps = Math.max(80, Math.floor(w / 4));
    ctx.lineWidth = 1.2;
    for (let i = 0; i < hills; i++) {
      const cx = (i + 0.5) / hills, sig = 0.055, amp = Math.max(0.04, v[i]) * h * 0.75;
      ctx.strokeStyle = mix(C, i / (hills - 1));
      for (let l = 0; l < 6; l++) {
        const a = amp * (1 - l * 0.15);
        ctx.globalAlpha = 1 - l * 0.12;
        ctx.beginPath();
        for (let k = 0; k <= steps; k++) {
          const x = k / steps;
          if (Math.abs(x - cx) > sig * 4) continue;
          const y = base - a * Math.exp(-((x - cx) ** 2) / (2 * (sig * (1 - l * 0.08)) ** 2));
          ctx.lineTo(x * w, y);
        }
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1; ctx.fillStyle = hGrad(ctx, w, C); ctx.fillRect(0, base, w, 1.5);
  },

  blob(ctx, w, h, f, wv, C, st) {
    const n = 26;
    const v = bands(f, n, st, 'b', 0.7);
    const mid = h / 2;
    const layer = (scale, color, alpha) => {
      const top = [], bot = [];
      for (let i = 0; i <= n; i++) {
        const x = i / n, e = (v[Math.min(n - 1, i)] * 0.85 + 0.04) * taper(x) * scale;
        top.push([x * w, mid - e * h * 0.48]);
        bot.push([x * w, mid + e * h * 0.48]);
      }
      ctx.beginPath(); smoothPath(ctx, top);
      const rb = bot.reverse(); ctx.lineTo(rb[0][0], rb[0][1]);
      for (let i = 1; i < rb.length - 1; i++) { const xc = (rb[i][0] + rb[i + 1][0]) / 2, yc = (rb[i][1] + rb[i + 1][1]) / 2; ctx.quadraticCurveTo(rb[i][0], rb[i][1], xc, yc); }
      ctx.closePath();
      ctx.globalAlpha = alpha; ctx.fillStyle = color; ctx.fill();
    };
    layer(1.0, hGrad(ctx, w, [...C].reverse()), 0.55);
    layer(0.7, hGrad(ctx, w, C), 0.9);
    ctx.globalAlpha = 1;
  },

  mountains(ctx, w, h, f, wv, C, st) {
    const n = 16;
    const v = bands(f, n * 2, st, 'b', 0.75);
    const layers = [[0, 0.95, 0.5], [1, 0.7, 0.75]];
    for (const [li, scale, alpha] of layers) {
      const pts = [];
      for (let i = 0; i <= n; i++) {
        const val = v[Math.min(v.length - 1, i * 2 + li)];
        pts.push([(i / n) * w, h * 0.95 - (0.12 + val * 0.8) * h * scale]);
      }
      const col = li ? C[C.length - 1] : C[0];
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, rgba(col.startsWith('#') ? col : '#ffffff', alpha)); g.addColorStop(1, rgba(col.startsWith('#') ? col : '#ffffff', 0.05));
      ctx.beginPath(); ctx.moveTo(0, h);
      pts.forEach((p) => ctx.lineTo(p[0], p[1]));
      ctx.lineTo(w, h); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
      ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
      ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.stroke();
    }
  },

  rings(ctx, w, h, f, wv, C, st) {
    const n = 48;
    const v = bands(f, n, st, 'b', 0.7);
    st.t = (st.t || 0) + 0.01;
    const cx = w / 2, cy = h / 2, R = Math.min(w, h) * 0.47, rings = 9;
    ctx.lineWidth = 1.4;
    for (let r = 0; r < rings; r++) {
      const rr = R * (0.18 + 0.82 * (r / (rings - 1)));
      ctx.strokeStyle = mix(C, r / (rings - 1));
      ctx.beginPath();
      for (let k = 0; k <= n; k++) {
        const a = (k / n) * Math.PI * 2 + st.t * (r % 2 ? 1 : -1);
        const d = v[k % n] * 0.35 * (r / rings + 0.3) + 0.06 * Math.sin(a * 3 + st.t * 4 + r);
        const rad = rr * (1 + d) * 0.85;
        const x = cx + Math.cos(a) * rad * (w > h * 1.6 ? 1.6 : 1), y = cy + Math.sin(a) * rad;
        k ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.closePath(); ctx.stroke();
    }
  },

  scope(ctx, w, h, f, wv, C, st) {
    ctx.save();
    ctx.lineWidth = 2; ctx.strokeStyle = hGrad(ctx, w, C); ctx.shadowBlur = 10; ctx.shadowColor = C[0];
    ctx.beginPath();
    const n = wv.length;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * w, y = h / 2 + ((wv[i] - 128) / 128) * h * 0.45 * taper(i / (n - 1));
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.stroke(); ctx.restore();
  },
};

export function drawViz(ctx, w, h, style, freq, wave, colors, state) {
  ctx.clearRect(0, 0, w, h);
  if (!freq) return;
  (draw[style] || draw['mirror-bars'])(ctx, w, h, freq, wave || new Uint8Array(128).fill(128), colors, state);
}

export { level };

// Fit a canvas' backing store to its CSS size (for crisp drawing).
const sizes = new WeakMap();
const ro = new ResizeObserver((es) => { for (const e of es) sizes.set(e.target, [e.contentRect.width, e.contentRect.height]); });
export function fitCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  // Sizes come from a ResizeObserver so drawing never forces a layout pass.
  if (!sizes.has(canvas)) { ro.observe(canvas); sizes.set(canvas, [canvas.clientWidth, canvas.clientHeight]); }
  const [w, h] = sizes.get(canvas);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

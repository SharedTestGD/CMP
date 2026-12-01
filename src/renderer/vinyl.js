// Vinyl styles: everything about how the dot-matrix record looks.
// Shared by the main process (defaults / migration), the player and the bar.
//
//   pattern   'art' (album art dots) | 'grooves' (vinyl grooves) | 'solid'
//   density   dots across the radius
//   speed     normal spin while playing, rad/s (negative = counter-clockwise, 0 = still)
//   hole / label   sizes as a fraction of the radius
//   rimWidth  outer rim thickness in dots (0 = none)
//   zones     per-area colour and brightness (0 = hidden, 1 = normal, up to 2 = brighter)
//   rings     circular bands: { r (fraction of radius), width (dots), brightness (0 = gap), color }
//   cuts      wedge-shaped breaks: { angle (deg), width (deg), inner, outer (fractions of radius) }

const C = '#eaf7ff';
const zone = (color = C, brightness = 1) => ({ color, brightness });

export const ZONES = [
  ['rim', 'outer rim'],
  ['surface', 'record surface'],
  ['labelRing', 'label ring'],
  ['label', 'center label'],
  ['holeRim', 'hole rim'],
];

export const DEFAULT_VINYL = Object.freeze({
  name: 'Default Vinyl',
  pattern: 'art',
  density: 34,
  speed: 0.9,
  hole: 0.16,
  label: 0.3,
  rimWidth: 1,
  zones: { rim: zone(), surface: zone(), labelRing: zone(), label: zone(), holeRim: zone() },
  rings: [{ r: 0.62, width: 1, brightness: 0.35, color: C }],
  cuts: [],
});

export const ORIGINAL_VINYL = Object.freeze({
  ...DEFAULT_VINYL,
  name: 'Original Vinyl',
  cuts: [{ angle: 142, width: 31, inner: 0.315, outer: 1 }], // the chipped wedge
});

export const BUILTIN_VINYLS = [DEFAULT_VINYL, ORIGINAL_VINYL];

export const MIN_DENSITY = 4, MAX_DENSITY = 160;
const clamp = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
const hex = (v, d) => (/^#[0-9a-f]{6}$/i.test(v || '') ? v : d);

// Fill gaps / fix bad values so a hand-edited or older style can't break drawing.
export function normalizeVinyl(v) {
  const d = DEFAULT_VINYL;
  v = v && typeof v === 'object' ? v : {};
  const zones = {};
  for (const [k] of ZONES) zones[k] = { color: hex(v.zones?.[k]?.color, d.zones[k].color), brightness: clamp(v.zones?.[k]?.brightness, 0, 2, 1) };
  return {
    name: String(v.name || 'Custom').slice(0, 40),
    pattern: ['art', 'grooves', 'solid'].includes(v.pattern) ? v.pattern : d.pattern,
    // shape values can be typed past the sliders; these are only the limits
    // where the disc stops making sense (or, for density, stays smooth)
    density: Math.round(clamp(v.density, MIN_DENSITY, MAX_DENSITY, d.density)),
    speed: clamp(v.speed, -4, 4, d.speed),
    hole: clamp(v.hole, 0, 1, d.hole),
    label: clamp(v.label, 0, 1, d.label),
    rimWidth: clamp(v.rimWidth, 0, MAX_DENSITY, d.rimWidth),
    zones,
    rings: (Array.isArray(v.rings) ? v.rings : d.rings).slice(0, 12).map((r) => ({
      r: clamp(r.r, 0, 1, 0.6), width: clamp(r.width, 0.5, 8, 1), brightness: clamp(r.brightness, 0, 2, 0.35), color: hex(r.color, C),
    })),
    cuts: (Array.isArray(v.cuts) ? v.cuts : []).slice(0, 12).map((c) => ({
      angle: clamp(c.angle, 0, 360, 0) % 360, width: clamp(c.width, 1, 360, 30), inner: clamp(c.inner, 0, 1, 0.3), outer: clamp(c.outer, 0, 1, 1),
    })),
  };
}

// Same look? (names ignored) — used to show "modified" next to the preset name.
export function sameVinyl(a, b) {
  const strip = (v) => JSON.stringify({ ...normalizeVinyl(v), name: '' });
  return strip(a) === strip(b);
}

// Each built-in colour theme has its own vinyl: Default Vinyl painted in that
// theme's colours. These are applied with the theme and never listed as presets.
export function themeVinyl(themeName, c) {
  const v = structuredClone(DEFAULT_VINYL);
  v.name = `${themeName} theme`;
  v.zones.rim.color = c.accent;
  v.zones.surface.color = c.fg;
  v.zones.labelRing.color = c.accent;
  v.zones.label.color = c.fg;
  v.zones.holeRim.color = c.accent;
  for (const g of v.rings) g.color = c.fg;
  return normalizeVinyl(v);
}

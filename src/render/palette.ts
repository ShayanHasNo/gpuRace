/** gpuRace master palette: one cohesive ~40 colour set used by every renderer and the DOM kit. */

export const PAL = {
  // backgrounds (dark blue-black)
  void: '#07090f',
  bg0: '#0b1018',
  bg1: '#111a26',
  bg2: '#18242f',
  bg3: '#213140',
  // silicon greens / teals
  si0: '#0f2b2a',
  si1: '#154240',
  si2: '#1d5f52',
  si3: '#2a8366',
  si4: '#43b07a',
  si5: '#7fdc9a',
  teal: '#2fb8b0',
  tealHi: '#8ff0e0',
  // copper / gold
  cu0: '#3b2418',
  cu1: '#6b3d22',
  cu2: '#a8602d',
  cu3: '#d98a3d',
  au: '#f0c45a',
  auHi: '#fbe69b',
  // warm heat ramp
  heat0: '#5a1f3a',
  heat1: '#9a2e48',
  heat2: '#d64550',
  heat3: '#f2753a',
  heat4: '#ffb03b',
  heat5: '#fff0a0',
  // cool voltage ramp
  volt0: '#14234f',
  volt1: '#1f3f8a',
  volt2: '#2e6cc4',
  volt3: '#3fa0e6',
  volt4: '#7fd4f5',
  volt5: '#d4f6ff',
  // UI neutrals
  ink0: '#2b3846',
  ink1: '#44566a',
  ink2: '#6b7f94',
  ink3: '#98aabb',
  ink4: '#c8d4de',
  white: '#f2f7fa',
  // accents
  good: '#5fd97a',
  warn: '#ffc83d',
  bad: '#ff4f5e',
  info: '#4fb0ff',
  violet: '#9a7cf0',
  magenta: '#e060b0',
} as const;

export type PalName = keyof typeof PAL;

export function hex2rgb(hex: string): [number, number, number] {
  let h = hex.startsWith('#') ? hex.slice(1) : hex;
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** Alias matching the "hex → [r,g,b]" spec. */
export const hexToRgb = hex2rgb;

export function rgb2hex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return '#' + ((1 << 24) | (c(r) << 16) | (c(g) << 8) | c(b)).toString(16).slice(1);
}
export const rgbToHex = rgb2hex;

/** amount in -1..1: negative darkens toward black-blue, positive lightens toward white. */
export function shade(color: string, amount: number): string {
  const [r, g, b] = hex2rgb(color);
  if (amount >= 0) return rgb2hex(r + (255 - r) * amount, g + (255 - g) * amount, b + (255 - b) * amount);
  const k = 1 + amount;
  return rgb2hex(r * k * 0.96, g * k, b * k * 1.04);
}

export function mix(a: string, b: string, t: number): string {
  const x = hex2rgb(a), y = hex2rgb(b);
  return rgb2hex(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t);
}

export function alpha(color: string, a: number): string {
  const [r, g, b] = hex2rgb(color);
  return `rgba(${r},${g},${b},${a})`;
}

function stepRamp(stops: string[], t: number): string {
  const c = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
  return stops[Math.min(stops.length - 1, Math.floor(c * stops.length))]!;
}

export const HEAT_STOPS = [PAL.bg2, PAL.heat0, PAL.heat1, PAL.heat2, PAL.heat3, PAL.heat4, PAL.heat5];
export const COOL_STOPS = [PAL.bg2, PAL.volt0, PAL.volt1, PAL.volt2, PAL.volt3, PAL.volt4, PAL.volt5];
export const CONGESTION_STOPS = [PAL.si2, PAL.si4, PAL.au, PAL.heat3, PAL.heat2, PAL.magenta];

/** Quantised ramps, t in 0..1. */
export const heatColor = (t: number) => stepRamp(HEAT_STOPS, t);
export const coolColor = (t: number) => stepRamp(COOL_STOPS, t);
export const congestionColor = (t: number) => stepRamp(CONGESTION_STOPS, t);

export const RAMP_STOPS = { heat: HEAT_STOPS, cool: COOL_STOPS, congestion: CONGESTION_STOPS } as const;

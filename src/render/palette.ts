/**
 * gpuRace master palette, used by every renderer and the DOM kit.
 * PCB colourway: solder-mask greens, copper and gold, silkscreen off-white. Deliberately low
 * contrast and desaturated so long sessions are easy on the eyes; no pure black or white.
 */

export const PAL = {
  // backgrounds (solder-mask green)
  void: '#12201b',
  bg0: '#172a23',
  bg1: '#1d342b',
  bg2: '#244034',
  bg3: '#2d4f40',
  // silicon greens / teals
  si0: '#1f3d33',
  si1: '#285043',
  si2: '#336752',
  si3: '#428262',
  si4: '#5e9f77',
  si5: '#8fbf98',
  teal: '#4f9c94',
  tealHi: '#9fd0c4',
  // copper / gold
  cu0: '#3f2e22',
  cu1: '#6a4a30',
  cu2: '#9a6a3e',
  cu3: '#c08a52',
  au: '#d4b468',
  auHi: '#e8d6a0',
  // warm heat ramp
  heat0: '#5c3040',
  heat1: '#8a4048',
  heat2: '#b85a50',
  heat3: '#d08050',
  heat4: '#dca860',
  heat5: '#eadcaa',
  // cool voltage ramp
  volt0: '#23384a',
  volt1: '#2f5068',
  volt2: '#40708c',
  volt3: '#5a94ac',
  volt4: '#8cbccb',
  volt5: '#c8e0e2',
  // UI neutrals (silkscreen)
  ink0: '#35493f',
  ink1: '#4b6356',
  ink2: '#6f8a7b',
  ink3: '#98ad9f',
  ink4: '#c0cfc2',
  white: '#e2e8d8',
  // accents
  good: '#7cc086',
  warn: '#d9b45a',
  bad: '#d0685f',
  info: '#6aa6c4',
  violet: '#9486c4',
  magenta: '#c078a4',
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

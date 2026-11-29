/**
 * The night megacity. Layered, parallaxed, cached.
 *
 * Layers, back to front (each is an offscreen canvas that wraps horizontally):
 *   sky      screen-space gradient, dithered ramp                       (no parallax)
 *   clouds   low cloud lit from below, drifting                         (0.05 + drift)
 *   far      hazy silhouettes, sparse lights                            (0.10)
 *   mid      dense blocks, window grids, antennas, stacks, billboards   (0.20)
 *   block    wide towers with setbacks and floor bands                  (0.30)
 *   transit  elevated rail viaduct (a train crosses now and then)       (0.40)
 *   mega     a few huge cut-off megastructures: skybridges, vertical
 *            glyph signs, big billboards, LED edges                     (0.56)
 *   fog      pink/cyan volumetric haze where the city meets the railing (screen space)
 * Everything static is baked once per (w,h). Per frame we blit the layers and draw only the
 * animated lights: blinking windows, beacons, billboards (scrolling patterns), the train,
 * drones, aircraft, searchlights and sign flicker.
 */
import { NIGHT, hex2rgb } from '../../render/palette';
import { canvas, hash2, noise, mix, vnoise, type Ctx } from './util';

// ---- small helpers ------------------------------------------------------------------
type RNG = () => number;
function rng(seed: number): RNG {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const bay = (x: number, y: number) => (BAYER[((y & 3) << 2) | (x & 3)]! + 0.5) / 16;
const mod = (a: number, n: number) => ((a % n) + n) % n;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const rgba = (hex: string, a: number) => { const [r, g, b] = hex2rgb(hex); return `rgba(${r},${g},${b},${a})`; };

function Rr(c: Ctx, x: number, y: number, w: number, h: number, col: string) {
  c.fillStyle = col;
  c.fillRect(x, y, w, h);
}

/** Periodic-in-x value noise. */
const vn = (x: number, y: number, px: number, seed: number) => vnoise(x, y, px, 1 << 20, seed);

/** Dithered colour ramp: t in 0..1 picks between stops with an ordered dither. */
function rampPick(stops: number[][], t: number, x: number, y: number): number[] {
  const v = clamp01(t) * (stops.length - 1);
  const i = Math.floor(v);
  const f = v - i;
  return stops[Math.min(stops.length - 1, f > bay(x, y) ? i + 1 : i)]!;
}

// ---- layer types --------------------------------------------------------------------
interface Blink { x: number; y: number; w: number; h: number; col: string; per: number; ph: number; duty: number }
interface Beacon { x: number; y: number; per: number; ph: number; halo: string }
interface Panel { x: number; y: number; w: number; h: number; pat: HTMLCanvasElement; ph: number; spd: number }
interface Sign { x: number; y: number; w: number; h: number }
interface Layer {
  cv: HTMLCanvasElement; Lw: number; par: number;
  blinks: Blink[]; beacons: Beacon[]; panels: Panel[]; signs: Sign[];
}
function newLayer(Lw: number, h: number, par: number): { L: Layer; c: Ctx } {
  const { cv, c } = canvas(Lw, h);
  return { L: { cv, Lw, par, blinks: [], beacons: [], panels: [], signs: [] }, c };
}

const WIN_WARM = [NIGHT.amberHi, NIGHT.amber, '#ffcf6a', '#ff9b3a', '#ffe8b8'];
const WIN_COOL = [NIGHT.cyan, NIGHT.cyanHi, '#6aa8ff', '#9fe8ff', '#4fd0ff'];
const WIN_NEON = [NIGHT.pink, NIGHT.pinkHi, NIGHT.cyan, '#c07aff', NIGHT.amberHi];
const SCHEMES = [WIN_WARM, WIN_WARM, WIN_COOL, WIN_NEON];
const THEMES: string[][] = [
  [NIGHT.pink, NIGHT.cyan, NIGHT.violet],
  [NIGHT.amber, NIGHT.pink, '#ff6a3a'],
  [NIGHT.acid, NIGHT.cyan, '#1fae8a'],
  [NIGHT.cyan, NIGHT.blue, NIGHT.violet],
];

function halo(c: Ctx, x: number, y: number, w: number, h: number, col: string, a: number, steps: number) {
  for (let k = steps; k >= 1; k--) {
    c.fillStyle = rgba(col, a * (1 - (k - 1) / steps) * 0.55);
    c.fillRect(x - k, y - k, w + k * 2, h + k * 2);
  }
}
function glowDot(c: Ctx, x: number, y: number, r: number, col: string, a: number) {
  for (let k = r; k >= 1; k--) {
    c.fillStyle = rgba(col, a * (1 - k / (r + 1)));
    c.fillRect(x - k, y - k, k * 2 + 1, k * 2 + 1);
  }
}

/** Vertical dithered gradient overlay: alpha 0 at y0, aMax at y1 (stepped). */
function hazeBand(c: Ctx, Lw: number, y0: number, y1: number, col: string, aMax: number, steps = 6) {
  const [r, g, b] = hex2rgb(col);
  const hh = Math.max(1, y1 - y0);
  const id = c.createImageData(Lw, hh);
  for (let y = 0; y < hh; y++) {
    const t = Math.pow(y / hh, 1.5) * steps;
    for (let x = 0; x < Lw; x++) {
      const lv = Math.floor(t) + (t - Math.floor(t) > bay(x, y) ? 1 : 0);
      const i = (y * Lw + x) * 4;
      id.data[i] = r; id.data[i + 1] = g; id.data[i + 2] = b;
      id.data[i + 3] = Math.round((lv / steps) * aMax * 255);
    }
  }
  const t = canvas(Lw, hh);
  t.c.putImageData(id, 0, 0);
  c.drawImage(t.cv, 0, y0);
}

// ---- buildings ------------------------------------------------------------------------
interface BCfg {
  body: string; rim: string | null; grid: [number, number]; win: [number, number]; litP: number;
  cols: string[]; maxTiers: number; blinkP: number; roof: boolean; beaconP: number; hz?: number;
}

/** Draw one building (idempotent per seed so the wrapped copy matches). reg registers blinkers. */
function building(c: Ctx, L: Layer, reg: boolean, seed: number, x: number, w: number, top: number, bottom: number, cfg: BCfg) {
  const r = rng(seed);
  const nT = 1 + Math.floor(r() * cfg.maxTiers);
  const ins = Math.max(2, Math.round(w * 0.1));
  let y0 = top;
  const [gw, gh] = cfg.grid, [ww, wh] = cfg.win;
  const bodyHi = mix(cfg.body, '#8a60c8', 0.16);
  const bodyLo = mix(cfg.body, '#000000', 0.25);
  const winDark = mix(cfg.body, '#6a58c0', 0.13);
  let topX = x, topW = w;
  for (let t = 0; t < nT; t++) {
    const wt = w - 2 * ins * (nT - 1 - t);
    if (wt < 6) continue;
    const xt = x + ins * (nT - 1 - t);
    const y1 = t === nT - 1 ? bottom : y0 + Math.round((bottom - top) * (0.1 + r() * 0.16));
    Rr(c, xt, y0, wt, y1 - y0, cfg.body);
    Rr(c, xt, y0, wt, 1, bodyHi);
    Rr(c, xt + wt - 1, y0, 1, y1 - y0, bodyLo);
    if (cfg.rim) Rr(c, xt, y0, 1, y1 - y0, mix(cfg.body, cfg.rim, 0.42));
    else Rr(c, xt, y0, 1, y1 - y0, bodyHi);
    if (t === 0) { topX = xt; topW = wt; }
    // facade windows
    const rowBias = (j: number) => noise(j, seed, 41);
    for (let j = 0, wy = y0 + 2; wy + wh < y1 - 1; j++, wy += gh) {
      const rb = rowBias(j + Math.floor(wy / 31) * 0);
      for (let i = 0, wx = xt + 2; wx + ww < xt + wt - 1; i++, wx += gw) {
        const n = noise(i, j + (t * 37), seed);
        const dens = cfg.litP * (0.25 + rb * 1.5);
        if (n < dens) {
          const col = cfg.cols[hash2(i >> 1, (j >> 1) + t * 5, seed) % cfg.cols.length]!;
          if (reg && n < cfg.blinkP * dens) {
            Rr(c, wx, wy, ww, wh, winDark);
            L.blinks.push({ x: wx, y: wy, w: ww, h: wh, col, per: 360 + (hash2(i, j, seed) % 900), ph: hash2(j, i, seed) % 1200, duty: 0.45 + noise(i, j, seed + 3) * 0.4 });
          } else Rr(c, wx, wy, ww, wh, col);
        } else if (n < dens + 0.4) Rr(c, wx, wy, ww, wh, winDark);
      }
    }
    y0 = y1;
  }
  // rooftop
  if (cfg.roof) {
    const cx = topX + Math.floor(topW / 2);
    const k = Math.floor(r() * 6);
    const rc = mix(cfg.body, '#6a58c0', 0.25);
    if (k <= 1) { // antenna with beacon
      const hh = 6 + Math.floor(r() * 14);
      Rr(c, cx, top - hh, 1, hh, rc);
      if (hh > 9) Rr(c, cx - 1, top - Math.floor(hh * 0.6), 3, 1, rc);
      if (reg) L.beacons.push({ x: cx, y: top - hh, per: 90 + Math.floor(r() * 90), ph: Math.floor(r() * 180), halo: rgba(NIGHT.beacon, 0.35) });
      Rr(c, cx, top - hh, 1, 1, mix(cfg.body, NIGHT.beacon, 0.55));
    } else if (k === 2) { // cooling stacks
      const sw = 3 + (hash2(seed, 1, 1) & 1);
      for (let s = 0; s < 2; s++) {
        const sx = topX + 2 + s * (sw + 2), sh = 3 + Math.floor(r() * 4);
        if (sx + sw > topX + topW) break;
        Rr(c, sx, top - sh, sw, sh, rc); Rr(c, sx, top - sh, sw, 1, mix(rc, '#fff', 0.2));
        Rr(c, sx + 1, top - sh + 2, sw - 2, 1, mix(cfg.body, '#000', 0.4));
        if (cfg.hz !== undefined) Rr(c, sx, top - sh - 1, sw, 1, rgba(NIGHT.amber, 0.35));
      }
    } else if (k === 3) { // crown spikes
      for (let s = 0; s < 3; s++) { const sx = topX + 1 + Math.floor((topW - 3) * s / 2); Rr(c, sx, top - 4 - s % 2 * 3, 1, 4 + s % 2 * 3, rc); }
    } else if (k === 4) { // neon roof outline
      const col = r() < 0.5 ? NIGHT.pink : NIGHT.cyan;
      Rr(c, topX, top - 1, topW, 1, col);
      Rr(c, topX, top - 2, topW, 1, rgba(col, 0.3));
      if (reg) L.beacons.push({ x: topX + topW - 1, y: top - 2, per: 140 + Math.floor(r() * 80), ph: Math.floor(r() * 200), halo: rgba(NIGHT.beacon, 0.3) });
    } else { // dish
      Rr(c, cx - 2, top - 3, 5, 1, rc); Rr(c, cx - 1, top - 4, 3, 1, rc); Rr(c, cx, top - 2, 1, 2, rc);
    }
  }
  if (reg && cfg.beaconP > 0 && r() < cfg.beaconP) L.beacons.push({ x: x + Math.floor(w / 2) + 1, y: top - 1, per: 100 + Math.floor(r() * 100), ph: Math.floor(r() * 200), halo: rgba(NIGHT.beacon, 0.3) });
}

function wrapCalls(Lw: number, x: number, w: number, fn: (xx: number, reg: boolean) => void) {
  fn(x, true);
  if (x + w + 12 > Lw) fn(x - Lw, false);
  if (x < 12) fn(x + Lw, false);
}

function towerLayer(Lw: number, h: number, par: number, seed: number, o: {
  body: string; hz: string; hzA: number; hzTop: number; count: number; w: [number, number]; ht: [number, number];
  grid: [number, number]; win: [number, number]; litP: number; blinkP: number; tiers: number; roof: boolean; beaconP: number;
}): Layer {
  const { L, c } = newLayer(Lw, h, par);
  const r = rng(seed);
  let x = 0;
  const step = Lw / o.count;
  for (let i = 0; i < o.count; i++) {
    const w = Math.round(lerp(o.w[0], o.w[1], r()));
    const ht = Math.round(h * lerp(o.ht[0], o.ht[1], Math.pow(r(), 1.3)));
    const scheme = SCHEMES[Math.floor(r() * SCHEMES.length)]!;
    const rims = [null, NIGHT.pink, NIGHT.cyan, NIGHT.violet];
    const rim = rims[Math.floor(r() * rims.length)]!;
    const bs = Math.floor(r() * 1e9);
    const body = mix(o.body, '#2a1460', r() * 0.18);
    wrapCalls(Lw, Math.round(x), w, (xx, reg) => building(c, L, reg, bs, xx, w, h - ht, h, {
      body, rim, grid: o.grid, win: o.win, litP: o.litP, cols: scheme, maxTiers: o.tiers, blinkP: o.blinkP, roof: o.roof, beaconP: o.beaconP, hz: undefined,
    }));
    x += step * (0.6 + r() * 0.8);
    if (x > Lw) x -= Lw;
  }
  hazeBand(c, Lw, Math.round(h * (1 - o.hzTop)), h, o.hz, o.hzA);
  return L;
}

// ---- billboard patterns ---------------------------------------------------------------
function panelPattern(pw: number, theme: string[], style: number, r: RNG): HTMLCanvasElement {
  const P = 60;
  const { cv, c } = canvas(Math.max(1, pw), P);
  const a = theme[0]!, b = theme[1]!, d = theme[2]!;
  if (style === 0) {
    for (let y = 0; y < P; y++) {
      const t = 0.5 + 0.5 * Math.sin((y / P) * Math.PI * 2);
      const q = Math.round(t * 4) / 4;
      Rr(c, 0, y, pw, 1, mix(mix(a, d, 0.35), b, q));
    }
    for (let i = 0; i < 7; i++) Rr(c, Math.floor(r() * pw * 0.6), Math.floor(r() * P), Math.floor(pw * (0.3 + r() * 0.6)), 2, rgba('#ffffff', 0.55));
  } else if (style === 1) {
    for (let y = 0; y < P; y++) for (let x = 0; x < pw; x++) {
      const s = (x + y) % 10;
      c.fillStyle = s < 4 ? a : s < 5 ? '#ffffff' : mix(b, d, 0.5);
      c.fillRect(x, y, 1, 1);
    }
  } else {
    for (let by = 0; by < P / 4; by++) for (let bx = 0; bx < Math.ceil(pw / 4); bx++) {
      const n = r();
      Rr(c, bx * 4, by * 4, 4, 4, n < 0.4 ? mix('#10082a', a, 0.3) : n < 0.7 ? b : n < 0.9 ? d : '#ffffff');
    }
    Rr(c, 1, 10, pw - 2, 3, a); Rr(c, 1, 34, pw - 2, 2, b);
  }
  for (let y = 0; y < P; y += 2) Rr(c, 0, y, pw, 1, 'rgba(8,4,24,0.16)'); // scanlines
  return cv;
}

function addPanel(c: Ctx, L: Layer, r: RNG, x: number, y: number, w: number, h: number, frameCol: string) {
  const theme = THEMES[Math.floor(r() * THEMES.length)]!;
  halo(c, x, y, w, h, theme[0]!, 0.35, 4);
  Rr(c, x - 1, y - 1, w + 2, h + 2, frameCol);
  Rr(c, x, y, w, h, '#150a30');
  L.panels.push({ x, y, w, h, pat: panelPattern(w, theme, Math.floor(r() * 3), r), ph: Math.floor(r() * 60), spd: (r() < 0.5 ? -1 : 1) * (0.12 + r() * 0.3) });
}

// ---- glyph signage --------------------------------------------------------------------
const SEGS: [number, number, number, number][] = [ // x,y,w,h in a 5x7 cell
  [0, 0, 5, 1], [0, 3, 5, 1], [0, 6, 5, 1], [0, 0, 1, 4], [4, 0, 1, 4], [0, 3, 1, 4], [4, 3, 1, 4],
];
function glyph(c: Ctx, x: number, y: number, col: string, r: RNG) {
  let n = 0;
  const hi = mix(col, '#ffffff', 0.5);
  for (let i = 0; i < SEGS.length; i++) {
    if (r() < 0.5) { const s = SEGS[i]!; Rr(c, x + s[0], y + s[1], s[2], s[3], col); n++; }
  }
  if (n < 3) { Rr(c, x, y + 3, 5, 1, col); Rr(c, x + 2, y, 1, 7, col); }
  if (r() < 0.35) { Rr(c, x + 1, y + 1, 1, 1, hi); Rr(c, x + 2, y + 2, 1, 1, hi); Rr(c, x + 3, y + 1, 1, 1, hi); }
  Rr(c, x + 2, y + 3, 1, 1, hi);
}
function verticalSign(c: Ctx, L: Layer, r: RNG, x: number, y: number, cells: number, col: string) {
  const w = 7, h = cells * 9 + 2;
  halo(c, x - 1, y, w + 2, h, col, 0.5, 5);
  Rr(c, x - 1, y - 1, w + 2, h + 2, '#07041a');
  Rr(c, x, y, w, h, '#0e0626');
  for (let i = 0; i < cells; i++) glyph(c, x + 1, y + 1 + i * 9, col, r);
  Rr(c, x - 1, y - 1, w + 2, 1, mix(col, '#07041a', 0.3));
  L.signs.push({ x: x - 1, y: y - 1, w: w + 2, h: h + 2 });
}

// ---- megastructures ---------------------------------------------------------------------
function mega(c: Ctx, L: Layer, reg: boolean, seed: number, x: number, w: number, top: number, bottom: number, signCol: string) {
  const r = rng(seed);
  const body = NIGHT.towerNear;
  const hi = mix(body, '#7a50c0', 0.22);
  const dk = mix(body, '#000000', 0.4);
  const cols = r() < 0.5 ? WIN_WARM : WIN_NEON;
  let y0 = top;
  const nT = 2 + Math.floor(r() * 2);
  const tiers: { x: number; w: number; y0: number; y1: number }[] = [];
  for (let t = 0; t < nT; t++) {
    const inset = (nT - 1 - t) * (5 + Math.floor(r() * 5));
    const y1 = t === nT - 1 ? bottom : Math.max(y0 + 14, y0 + Math.round((bottom - top) * (0.25 + r() * 0.15)));
    tiers.push({ x: x + inset, w: w - inset * 2, y0, y1 });
    y0 = y1;
  }
  for (const [ti, tr] of tiers.entries()) {
    const ty0 = Math.max(0, tr.y0);
    Rr(c, tr.x, ty0, tr.w, tr.y1 - ty0, body);
    // pilasters and slab lines
    for (let px = tr.x + 3; px < tr.x + tr.w - 2; px += 8) { Rr(c, px, ty0, 1, tr.y1 - ty0, hi); Rr(c, px + 1, ty0, 1, tr.y1 - ty0, dk); }
    for (let py = ty0 + 3; py < tr.y1; py += 7) Rr(c, tr.x, py, tr.w, 1, dk);
    // windows in bays
    for (let j = 0, wy = ty0 + 4; wy + 2 < tr.y1; j++, wy += 7) {
      for (let i = 0, wx = tr.x + 4; wx + 3 < tr.x + tr.w - 1; i++, wx += 8) {
        const n = noise(i, j + ti * 17, seed);
        const rb = noise(j, seed, 9);
        if (n < 0.1 + rb * 0.4) {
          const col = cols[hash2(i, j >> 1, seed) % cols.length]!;
          if (reg && n < 0.03) {
            Rr(c, wx, wy, 3, 2, mix(body, '#6a58c0', 0.15));
            L.blinks.push({ x: wx, y: wy, w: 3, h: 2, col, per: 500 + (hash2(i, j, seed) % 1200), ph: hash2(j, i, seed) % 1500, duty: 0.5 });
          } else { Rr(c, wx, wy, 3, 2, col); Rr(c, wx, wy + 2, 3, 1, rgba(col, 0.25)); }
        } else if (n < 0.75) Rr(c, wx, wy, 3, 2, mix(body, '#6a58c0', 0.12));
      }
    }
    Rr(c, tr.x, ty0, tr.w, 1, hi);
    Rr(c, tr.x, ty0, 1, tr.y1 - ty0, mix(body, signCol, 0.45));
    Rr(c, tr.x + tr.w - 1, ty0, 1, tr.y1 - ty0, dk);
    // setback ledge
    if (ti > 0) Rr(c, tr.x - 1, ty0, tr.w + 2, 2, mix(body, '#8a60d0', 0.3));
    // LED edge line
    if (ti === 0 || r() < 0.5) {
      const lx = tr.x + tr.w - 3;
      for (let py = ty0 + 2; py < tr.y1 - 1; py++) if ((py & 3) !== 3) { c.fillStyle = rgba(signCol, 0.55 + 0.25 * ((py >> 3) & 1)); c.fillRect(lx, py, 1, 1); }
    }
  }
  // rooftop gear if the top is visible
  if (top > 4) {
    const t0 = tiers[0]!;
    const cx = t0.x + (t0.w >> 1);
    Rr(c, cx, top - 18, 1, 18, hi); Rr(c, cx - 2, top - 12, 5, 1, hi);
    if (reg) L.beacons.push({ x: cx, y: top - 18, per: 110, ph: seed % 200, halo: rgba(NIGHT.beacon, 0.4) });
    Rr(c, cx, top - 18, 1, 1, NIGHT.beacon);
    Rr(c, t0.x + 2, top - 4, 6, 4, hi); Rr(c, t0.x + 3, top - 3, 4, 1, dk);
  }
  // billboard and vertical sign
  const mainT = tiers[tiers.length - 1]!;
  if (reg) {
    const bh = 24 + Math.floor(r() * 8), bw = 16 + Math.floor(r() * 5);
    const by = Math.max(top, 6) + 18 + Math.floor(r() * 20);
    const bx = mainT.x + 6 + Math.floor(r() * Math.max(1, mainT.w - bw - 22));
    addPanel(c, L, r, bx, by, bw, bh, '#04020f');
    const sx = mainT.x + mainT.w - 10;
    verticalSign(c, L, r, sx, Math.max(top, 2) + 10 + Math.floor(r() * 18), 4 + Math.floor(r() * 3), signCol);
    // base glow wash
  }
}

function megaLayer(Lw: number, h: number, seed: number): Layer {
  const { L, c } = newLayer(Lw, h, 0.56);
  const r = rng(seed);
  const slots = 3;
  const spots: { x: number; w: number; top: number; col: string }[] = [];
  const sigCols = [NIGHT.pink, NIGHT.cyan, NIGHT.amber, NIGHT.acid, NIGHT.pink];
  for (let i = 0; i < slots; i++) {
    const w = 64 + Math.floor(r() * 40);
    const x = Math.round((i + 0.12 + r() * 0.35) * (Lw / slots));
    const top = i === 1 ? Math.round(h * 0.18) : -10;
    spots.push({ x, w, top, col: sigCols[i % sigCols.length]! });
  }
  // skybridges first (behind towers), between neighbours
  for (let i = 0; i < slots; i++) {
    const a = spots[i]!, b = spots[(i + 1) % slots]!;
    const bx = b.x + (i + 1 === slots ? Lw : 0);
    const gap = bx - (a.x + a.w);
    if (gap > 6 && gap < 110) {
      const by = Math.round(h * (0.42 + r() * 0.1));
      const x0 = a.x + a.w - 2;
      const draw = (off: number) => {
        Rr(c, x0 + off, by, gap + 4, 6, '#0c0724');
        Rr(c, x0 + off, by, gap + 4, 1, mix('#0c0724', NIGHT.violet, 0.4));
        for (let k = 3; k < gap; k += 4) Rr(c, x0 + off + k, by + 2, 2, 2, k % 8 === 3 ? NIGHT.amberHi : NIGHT.cyanHi);
        Rr(c, x0 + off + (gap >> 1), by + 6, 2, 9, '#0c0724');
      };
      draw(0); if (x0 + gap + 4 > Lw) draw(-Lw);
    }
  }
  spots.forEach((s, i) => {
    const seedI = seed * 7 + i * 131;
    wrapCalls(Lw, s.x, s.w, (xx, reg) => mega(c, L, reg, seedI, xx, s.w, s.top, h, s.col));
  });
  hazeBand(c, Lw, Math.round(h * 0.55), h, NIGHT.pink, 0.34, 7);
  hazeBand(c, Lw, Math.round(h * 0.8), h, NIGHT.cyan, 0.12, 5);
  return L;
}

function transitLayer(Lw: number, h: number): Layer {
  const { L, c } = newLayer(Lw, h, 0.4);
  const by = Math.round(h * 0.66);
  const deck = '#120a2c';
  // pylons
  for (let x = 20; x < Lw; x += 76) {
    Rr(c, x, by + 4, 4, h - by - 4, '#0e0824'); Rr(c, x, by + 4, 1, h - by - 4, '#2a1a58');
    Rr(c, x - 3, by + 4, 10, 2, '#0e0824');
  }
  // deck, rails, underside lights
  Rr(c, 0, by, Lw, 4, deck);
  Rr(c, 0, by, Lw, 1, mix(deck, NIGHT.cyan, 0.5));
  Rr(c, 0, by + 3, Lw, 1, '#07041a');
  for (let x = 2; x < Lw; x += 6) Rr(c, x, by + 4, 1, 1, NIGHT.cyanHi);
  // catenary masts and wire
  for (let x = 6; x < Lw; x += 19) { Rr(c, x, by - 7, 1, 7, '#1c1240'); Rr(c, x, by - 7, 3, 1, '#1c1240'); }
  Rr(c, 0, by - 6, Lw, 1, rgba(NIGHT.cyan, 0.25));
  // a lit station canopy
  const sx = 300;
  Rr(c, sx, by - 10, 70, 2, '#1c1240'); Rr(c, sx, by - 10, 70, 1, mix('#1c1240', NIGHT.amber, 0.5));
  for (let k = 3; k < 70; k += 5) Rr(c, sx + k, by - 8, 2, 1, NIGHT.amberHi);
  for (let k = 2; k < 70; k += 11) Rr(c, sx + k, by - 8, 1, 8, '#1c1240');
  halo(c, sx, by - 10, 70, 2, NIGHT.amber, 0.25, 3);
  hazeBand(c, Lw, Math.round(h * 0.7), h, NIGHT.pink, 0.25, 5);
  return L;
}

// ---- sky and clouds -------------------------------------------------------------------
const SKY_STOPS = [NIGHT.sky0, NIGHT.sky1, NIGHT.sky2, NIGHT.sky3, NIGHT.sky4, NIGHT.sky5, NIGHT.sky6, NIGHT.sky7, NIGHT.skyGlow].map(hex2rgb);

function skyCanvas(w: number, h: number): HTMLCanvasElement {
  const { cv, c } = canvas(w, h);
  const id = c.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    const t = Math.pow(y / Math.max(1, h - 1), 1.9);
    for (let x = 0; x < w; x++) {
      const p = rampPick(SKY_STOPS, t, x, y);
      const i = (y * w + x) * 4;
      id.data[i] = p[0]!; id.data[i + 1] = p[1]!; id.data[i + 2] = p[2]!; id.data[i + 3] = 255;
    }
  }
  c.putImageData(id, 0, 0);
  return cv;
}

function cloudDensity(x: number, y: number, Lc: number, h: number): number {
  const px = Lc / 64;
  const d = 0.55 * vn(x / 64, y / 17, px, 71) + 0.3 * vn(x / 32, y / 9, px * 2, 72) + 0.15 * vn(x / 16, y / 5, px * 4, 73);
  const t = y / h;
  const env = Math.max(0, 1 - Math.abs(t - 0.4) / 0.4);
  return d * (0.55 + env * 0.75);
}
function cloudCanvas(Lc: number, h: number): HTMLCanvasElement {
  const { cv, c } = canvas(Lc, h);
  const id = c.createImageData(Lc, h);
  const THR = 0.5;
  const base0 = hex2rgb('#1a0d40'), base1 = hex2rgb('#5a1a78');
  const pink = hex2rgb(NIGHT.pink), amber = hex2rgb('#ff8a64');
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < Lc; x++) {
      const d = cloudDensity(x, y, Lc, h);
      if (d <= THR) continue;
      const a = clamp01((d - THR) / 0.18);
      const q = Math.floor(a * 4 + bay(x, y)) / 4;
      if (q <= 0) continue;
      const ty = y / h;
      let col = [lerp(base0[0], base1[0], ty), lerp(base0[1], base1[1], ty), lerp(base0[2], base1[2], ty)];
      const below2 = cloudDensity(x, y + 2, Lc, h) < THR;
      const below5 = cloudDensity(x, y + 5, Lc, h) < THR;
      if (below2) col = [lerp(pink[0], amber[0], 0.5), lerp(pink[1], amber[1], 0.5), lerp(pink[2], amber[2], 0.5)];
      else if (below5) col = [lerp(col[0]!, pink[0], 0.55), lerp(col[1]!, pink[1], 0.55), lerp(col[2]!, pink[2], 0.55)];
      else col = [lerp(col[0]!, pink[0], 0.12 + ty * 0.2), lerp(col[1]!, pink[1], 0.12 + ty * 0.2), lerp(col[2]!, pink[2], 0.12 + ty * 0.2)];
      const i = (y * Lc + x) * 4;
      id.data[i] = col[0]!; id.data[i + 1] = col[1]!; id.data[i + 2] = col[2]!; id.data[i + 3] = q * 235;
    }
  }
  c.putImageData(id, 0, 0);
  return cv;
}

function fogCanvas(w: number, h: number): HTMLCanvasElement {
  const hf = Math.max(8, Math.round(h * 0.4));
  const { cv, c } = canvas(w, hf);
  const id = c.createImageData(w, hf);
  const pk = hex2rgb(NIGHT.pink), vi = hex2rgb('#8a3cff'), cy = hex2rgb(NIGHT.cyan);
  const colX: number[][] = [];
  for (let x = 0; x < w; x++) {
    const u = vn(x / 60, 3, 4096, 91) * 0.6 + vn(x / 17, 5, 4096, 92) * 0.4;
    colX.push(u < 0.5
      ? [lerp(pk[0], vi[0], u * 2), lerp(pk[1], vi[1], u * 2), lerp(pk[2], vi[2], u * 2)]
      : [lerp(vi[0], cy[0], (u - 0.5) * 2), lerp(vi[1], cy[1], (u - 0.5) * 2), lerp(vi[2], cy[2], (u - 0.5) * 2)]);
  }
  const steps = 7;
  for (let y = 0; y < hf; y++) {
    const t = Math.pow(y / hf, 1.7) * steps;
    for (let x = 0; x < w; x++) {
      const lv = Math.floor(t) + (t - Math.floor(t) > bay(x, y) ? 1 : 0);
      const i = (y * w + x) * 4, col = colX[x]!;
      id.data[i] = col[0]!; id.data[i + 1] = col[1]!; id.data[i + 2] = col[2]!;
      id.data[i + 3] = Math.round((lv / steps) * 0.5 * 255);
    }
  }
  c.putImageData(id, 0, 0);
  return cv;
}

// ---- state ----------------------------------------------------------------------------
interface Drone { x: number; y: number; spd: number; per: number; ph: number; col: string }
interface Skyline {
  w: number; h: number; sky: HTMLCanvasElement; cloud: HTMLCanvasElement; Lc: number;
  far: Layer; mid: Layer; block: Layer; transit: Layer; mega: Layer; fog: HTMLCanvasElement;
  drones: Drone[]; trainPhase: number; trainBy: number;
}
const built = new Map<string, Skyline>();

function buildSkyline(w: number, h: number): Skyline {
  const Lc = 512;
  const far = towerLayer(512, h, 0.10, 1101, {
    body: NIGHT.towerFar, hz: '#9a3aa0', hzA: 0.62, hzTop: 0.8, count: 30, w: [9, 22], ht: [0.34, 0.66],
    grid: [3, 3], win: [1, 1], litP: 0.11, blinkP: 0.0, tiers: 2, roof: true, beaconP: 0.2,
  });
  const mid = towerLayer(576, h, 0.20, 2202, {
    body: NIGHT.towerMid, hz: '#7a2a98', hzA: 0.42, hzTop: 0.7, count: 19, w: [14, 30], ht: [0.36, 0.78],
    grid: [3, 4], win: [2, 2], litP: 0.3, blinkP: 0.1, tiers: 3, roof: true, beaconP: 0.3,
  });
  const block = towerLayer(640, h, 0.30, 3303, {
    body: NIGHT.towerBlock, hz: '#8a2a8a', hzA: 0.3, hzTop: 0.6, count: 12, w: [22, 44], ht: [0.45, 0.9],
    grid: [4, 4], win: [2, 2], litP: 0.34, blinkP: 0.08, tiers: 3, roof: true, beaconP: 0.4,
  });
  // billboards on mid/block towers
  for (const [L, seed, n] of [[mid, 55, 5], [block, 66, 4]] as const) {
    const r = rng(seed);
    const c = L.cv.getContext('2d')!;
    for (let i = 0; i < n; i++) {
      const bw = L === mid ? 7 : 10, bh = L === mid ? 16 : 22;
      const bx = Math.floor((i + 0.2 + r() * 0.6) * (L.Lw / n));
      const by = Math.round(h * (0.36 + r() * 0.2));
      addPanel(c, L, r, bx, by, bw, bh, '#08041a');
    }
  }
  const transit = transitLayer(608, h);
  const mg = megaLayer(704, h, 4404);
  // drones, aircraft
  const r = rng(77);
  const drones: Drone[] = [];
  for (let i = 0; i < 9; i++) drones.push({ x: r() * Lc, y: h * (0.12 + r() * 0.4), spd: (r() < 0.5 ? -1 : 1) * (0.05 + r() * 0.16), per: 50 + Math.floor(r() * 50), ph: Math.floor(r() * 100), col: r() < 0.5 ? NIGHT.beacon : NIGHT.cyanHi });
  return {
    w, h, sky: skyCanvas(w, h), cloud: cloudCanvas(Lc, h), Lc, far, mid, block, transit, mega: mg, fog: fogCanvas(w, h),
    drones, trainPhase: 0, trainBy: Math.round(h * 0.66),
  };
}

// ---- per-frame ------------------------------------------------------------------------
function blit(ctx: Ctx, cv: HTMLCanvasElement, x: number, y: number, w: number, off: number) {
  const Lw = cv.width, hh = cv.height;
  let dx = 0, sx = mod(off, Lw);
  while (dx < w) {
    const n = Math.min(Lw - sx, w - dx);
    ctx.drawImage(cv, sx, 0, n, hh, x + dx, y, n, hh);
    dx += n; sx = 0;
  }
}

function overlays(ctx: Ctx, L: Layer, x: number, y: number, w: number, camX: number, tick: number) {
  const Lw = L.Lw;
  const off = mod(Math.floor(camX * L.par), Lw);
  // blinking windows
  const bl = L.blinks;
  for (let i = 0; i < bl.length; i++) {
    const b = bl[i]!;
    if (((tick + b.ph) % b.per) >= b.per * b.duty) continue;
    let sx = mod(b.x - off, Lw);
    if (sx > w) continue;
    ctx.fillStyle = b.col;
    for (; sx < w; sx += Lw) ctx.fillRect(x + sx, y + b.y, b.w, b.h);
  }
  // billboards
  const pn = L.panels;
  for (let i = 0; i < pn.length; i++) {
    const p = pn[i]!;
    let sx = mod(p.x - off, Lw);
    const P = p.pat.height;
    const sy = mod(Math.floor(tick * p.spd + p.ph), P);
    const n1 = Math.min(p.h, P - sy);
    for (; sx < w + p.w; sx += Lw) {
      const dx = x + sx;
      if (sx + p.w < 0) continue;
      ctx.drawImage(p.pat, 0, sy, p.w, n1, dx, y + p.y, p.w, n1);
      if (n1 < p.h) ctx.drawImage(p.pat, 0, 0, p.w, p.h - n1, dx, y + p.y + n1, p.w, p.h - n1);
    }
  }
  // beacons (out of phase)
  const bc = L.beacons;
  for (let i = 0; i < bc.length; i++) {
    const b = bc[i]!;
    const ph = (tick + b.ph) % b.per;
    if (ph >= 16) continue;
    let sx = mod(b.x - off, Lw);
    for (; sx < w; sx += Lw) {
      ctx.fillStyle = b.halo; ctx.fillRect(x + sx - 1, y + b.y - 1, 3, 3);
      ctx.fillStyle = NIGHT.beacon; ctx.fillRect(x + sx, y + b.y, 1, 1);
      if (ph < 8) { ctx.fillStyle = '#ffd0d0'; ctx.fillRect(x + sx, y + b.y, 1, 1); }
    }
  }
  // sign flicker
  const sg = L.signs;
  for (let i = 0; i < sg.length; i++) {
    const s = sg[i]!;
    const k = Math.floor(tick / 5);
    const hv = hash2(k, i, 13) % 61;
    if (hv > 1) continue;
    ctx.fillStyle = hv === 0 ? 'rgba(8,4,24,0.7)' : 'rgba(8,4,24,0.35)';
    let sx = mod(s.x - off, Lw);
    for (; sx < w; sx += Lw) ctx.fillRect(x + sx + 1, y + s.y + 1, s.w - 2, s.h - 2);
  }
}

function drawTrain(ctx: Ctx, S: Skyline, x: number, y: number, w: number, camX: number, tick: number) {
  const L = S.transit, Lw = L.Lw, off = mod(Math.floor(camX * L.par), Lw);
  const period = Lw + 1500;
  const head = (tick * 1.15 + S.trainPhase) % period;
  const cars = 6, len = 14;
  const by = y + S.trainBy;
  for (let k = 0; k < cars; k++) {
    const cx = Math.floor(head - k * (len + 1)) - len;
    if (cx > Lw + 20 || cx < -len - 2) continue;
    let sx = mod(cx - off, Lw);
    for (sx -= Lw; sx < w; sx += Lw) {
      if (sx + len < 0) continue;
      const X = x + sx;
      ctx.fillStyle = '#241a4c'; ctx.fillRect(X, by - 5, len, 5);
      ctx.fillStyle = k === 0 ? NIGHT.cyan : '#4a3a8a'; ctx.fillRect(X, by - 5, len, 1);
      ctx.fillStyle = k & 1 ? NIGHT.amberHi : NIGHT.white;
      for (let q = 1; q < len - 1; q += 3) ctx.fillRect(X + q, by - 4, 2, 2);
      ctx.fillStyle = 'rgba(255,230,180,0.18)'; ctx.fillRect(X - 1, by - 6, len + 2, 7);
      if (k === 0) { ctx.fillStyle = '#ffffff'; ctx.fillRect(X + len - 1, by - 3, 1, 1); ctx.fillStyle = 'rgba(200,250,255,0.28)'; ctx.fillRect(X + len, by - 4, 6, 3); ctx.fillRect(X + len, by - 3, 11, 1); }
    }
  }
}

function drawSky(ctx: Ctx, S: Skyline, x: number, y: number, w: number, camX: number, tick: number) {
  // drones and aircraft
  const Lc = S.Lc, off = camX * 0.06;
  for (let i = 0; i < S.drones.length; i++) {
    const d = S.drones[i]!;
    const lx = mod(d.x + tick * d.spd - off, Lc);
    const on = ((tick + d.ph) % d.per) < 5;
    for (let sx = lx; sx < w; sx += Lc) {
      ctx.fillStyle = 'rgba(220,230,255,0.22)'; ctx.fillRect(x + Math.floor(sx) - (d.spd > 0 ? 2 : -1), y + Math.floor(d.y), 2, 1);
      ctx.fillStyle = on ? d.col : 'rgba(150,160,210,0.5)'; ctx.fillRect(x + Math.floor(sx), y + Math.floor(d.y), 1, 1);
    }
  }
  // two aircraft crossing slowly
  for (let a = 0; a < 2; a++) {
    const per = 3400 + a * 1300, sp = 0.28 + a * 0.1;
    const lx = ((tick * sp + a * 700) % per) - 20 - off * 0.3;
    const ay = y + Math.floor(S.h * (0.09 + a * 0.12));
    const sx = x + Math.floor(lx);
    if (sx < x - 6 || sx > x + w) continue;
    ctx.fillStyle = 'rgba(255,40,60,0.9)'; ctx.fillRect(sx, ay, 1, 1);
    ctx.fillStyle = 'rgba(80,255,150,0.9)'; ctx.fillRect(sx + 4, ay, 1, 1);
    if ((tick % 70) < 3) { ctx.fillStyle = '#fff'; ctx.fillRect(sx + 2, ay - 1, 1, 1); }
  }
}

function drawBeams(ctx: Ctx, S: Skyline, x: number, y: number, w: number, camX: number, tick: number) {
  const h = S.h, baseY = Math.round(h * 0.62);
  const Lw = 512, off = mod(camX * 0.1, Lw);
  for (let b = 0; b < 2; b++) {
    const bx = mod((b === 0 ? 130 : 390) - off, Lw);
    const ang = Math.sin(tick * 0.0042 + b * 2.4) * 0.5 + (b === 0 ? 0.18 : -0.12);
    const col = b === 0 ? 'rgba(160,230,255,0.10)' : 'rgba(255,170,230,0.09)';
    ctx.fillStyle = col;
    for (let sx = bx; sx < w + 80; sx += Lw) {
      for (let yy = 0; yy < baseY; yy += 2) {
        const dy = baseY - yy;
        const cx = sx + dy * ang;
        const hw = 1 + dy * 0.035;
        ctx.fillRect(x + Math.floor(cx - hw), y + yy, Math.ceil(hw * 2), 2);
      }
    }
  }
}

export function renderSkyline(ctx: Ctx, x: number, y: number, w: number, h: number, camX: number, tick: number): void {
  w = Math.round(w); h = Math.round(h);
  if (w <= 0 || h <= 0) return;
  const key = `${w}x${h}`;
  let S = built.get(key);
  if (!S) {
    if (built.size > 3) built.clear();
    S = buildSkyline(w, h);
    built.set(key, S);
  }
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.drawImage(S.sky, x, y);
  blit(ctx, S.cloud, x, y, w, camX * 0.05 + tick * 0.012);
  drawSky(ctx, S, x, y, w, camX, tick);
  drawBeams(ctx, S, x, y, w, camX, tick);
  for (const L of [S.far, S.mid, S.block, S.transit, S.mega]) {
    blit(ctx, L.cv, x, y, w, Math.floor(camX * L.par));
    overlays(ctx, L, x, y, w, camX, tick);
    if (L === S.transit) drawTrain(ctx, S, x, y, w, camX, tick);
  }
  const fy = y + h - S.fog.height;
  ctx.globalAlpha = 0.92 + 0.08 * Math.sin(tick * 0.02);
  ctx.drawImage(S.fog, x, fy);
  ctx.globalAlpha = 1;
  ctx.restore();
}

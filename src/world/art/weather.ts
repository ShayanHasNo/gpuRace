/**
 * Rain, puddle ripples and light pools.
 *
 * Rain: scrolling pre-rendered streak tiles at three depths (cached per depth and density
 * level), so a frame is a handful of drawImage calls and nothing is allocated.
 * Ripples: a grid of cells, each running its own ring cycle; rings are cached sprites.
 * Glow: stepped, Bayer-dithered radial falloff baked per (tone, radius) and drawn with alpha.
 */
import type { LightTone } from '../types';
import { NIGHT, WARM, hex2rgb } from '../../render/palette';
import { canvas, hash2, noise, type Ctx } from './util';
import { isWater } from './floors';

const mod = (a: number, n: number) => ((a % n) + n) % n;
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const bay = (x: number, y: number) => (BAYER[((y & 3) << 2) | (x & 3)]! + 0.5) / 16;

// ---- rain -------------------------------------------------------------------------------
interface Depth { size: number; len: number; slope: number; alpha: number; col: string; vx: number; vy: number; count: number; gust: number }
// slope = px of horizontal drift per px of fall (rain leans to the right)
const DEPTHS: Depth[] = [
  { size: 224, len: 3, slope: 0.22, alpha: 0.22, col: NIGHT.rainFar, vx: 0.34, vy: 1.5, count: 70, gust: 0.4 },
  { size: 192, len: 5, slope: 0.25, alpha: 0.38, col: NIGHT.rain, vx: 0.62, vy: 2.6, count: 40, gust: 0.7 },
  { size: 160, len: 8, slope: 0.28, alpha: 0.5, col: '#d6e6ff', vx: 1.1, vy: 4.2, count: 20, gust: 1 },
];
const LEVELS = 4;
const rainTiles = new Map<string, HTMLCanvasElement>();

function rainTile(d: number, lv: number): HTMLCanvasElement {
  const key = `${d}:${lv}`;
  let t = rainTiles.get(key);
  if (t) return t;
  const D = DEPTHS[d]!;
  const { cv, c } = canvas(D.size, D.size);
  const [r, g, b] = hex2rgb(D.col);
  const n = Math.round(D.count * (lv + 1) / LEVELS);
  for (let i = 0; i < n; i++) {
    const x0 = hash2(i, d, 100 + lv * 0) % D.size, y0 = hash2(i, d, 101) % D.size;
    const a = D.alpha * (0.6 + 0.4 * noise(i, d, 102));
    for (let k = 0; k < D.len; k++) {
      const fade = k === 0 ? 0.5 : k === D.len - 1 ? 0.45 : 1;
      c.fillStyle = `rgba(${r},${g},${b},${(a * fade).toFixed(3)})`;
      c.fillRect(mod(Math.round(x0 + k * D.slope), D.size), mod(y0 + k, D.size), 1, 1);
    }
  }
  rainTiles.set(key, cv);
  t = cv;
  return t;
}

function tileFill(ctx: Ctx, t: HTMLCanvasElement, x: number, y: number, w: number, h: number, ox: number, oy: number) {
  const S = t.width;
  let sy = mod(oy, S), dy = 0;
  while (dy < h) {
    const nh = Math.min(S - sy, h - dy);
    let sx = mod(ox, S), dx = 0;
    while (dx < w) {
      const nw = Math.min(S - sx, w - dx);
      ctx.drawImage(t, sx, sy, nw, nh, x + dx, y + dy, nw, nh);
      dx += nw; sx = 0;
    }
    dy += nh; sy = 0;
  }
}

export function renderRain(ctx: Ctx, x: number, y: number, w: number, h: number, intensity: number, tick: number): void {
  if (intensity <= 0 || w <= 0 || h <= 0) return;
  const lv = Math.max(0, Math.min(LEVELS - 1, Math.ceil(intensity * LEVELS) - 1));
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  // wind gusts: a slow, uneven push added to the horizontal scroll
  const gust = 10 * Math.sin(tick * 0.006) + 5 * Math.sin(tick * 0.0023 + 1.3) + 3 * Math.sin(tick * 0.017);
  for (let d = 0; d < DEPTHS.length; d++) {
    const D = DEPTHS[d]!;
    ctx.globalAlpha = Math.min(1, 0.55 + intensity * 0.6);
    // streaks move down and to the right: scroll the tile up and to the left
    tileFill(ctx, rainTile(d, lv), x, y, w, h, Math.floor(-(tick * D.vx) - gust * D.gust - x), Math.floor(-(tick * D.vy) - y));
  }
  ctx.globalAlpha = 1;
  ctx.restore();
}

// ---- puddle ripples ---------------------------------------------------------------------
const RING_MAX = 8;
let rings: HTMLCanvasElement[] | null = null;
function ringSprites(): HTMLCanvasElement[] {
  if (rings) return rings;
  rings = [];
  for (let r = 1; r <= RING_MAX; r++) {
    const w = r * 2 + 3, h = Math.ceil(r) + 3;
    const { cv, c } = canvas(w, h);
    const cx = r + 1, cy = Math.floor(h / 2);
    const steps = 6 + r * 6;
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const px = Math.round(cx + Math.cos(a) * r), py = Math.round(cy + Math.sin(a) * r * 0.5);
      const front = Math.sin(a) > 0; // near arc brighter
      c.fillStyle = front ? 'rgba(200,225,255,0.95)' : 'rgba(150,180,235,0.6)';
      c.fillRect(px, py, 1, 1);
    }
    rings.push(cv);
  }
  return rings;
}

const CELL_W = 22, CELL_H = 13;

export function renderPuddles(ctx: Ctx, x: number, y: number, w: number, h: number, intensity: number, tick: number): void {
  if (intensity <= 0 || w <= 0 || h <= 0) return;
  const R = ringSprites();
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  const c0 = Math.floor(x / CELL_W), c1 = Math.floor((x + w - 1) / CELL_W);
  const r0 = Math.floor(y / CELL_H), r1 = Math.floor((y + h - 1) / CELL_H);
  const t = Math.floor(tick);
  for (let cy = r0; cy <= r1; cy++) {
    for (let cx = c0; cx <= c1; cx++) {
      const hc = hash2(cx, cy, 700);
      if ((hc & 255) / 255 > 0.1 + intensity * 0.55) continue;
      const per = 70 + (hc >>> 8) % 70;
      const ph = (hc >>> 16) % per;
      const age = (t + ph) % per;
      const cyc = Math.floor((t + ph) / per);
      // pick a spot in the cell that is actually water (three tries)
      let px = 0, py = 0, ok = false;
      for (let k = 0; k < 3; k++) {
        const hh = hash2(cx * 31 + k, cy * 17 + cyc, 701);
        px = cx * CELL_W + 4 + (hh % (CELL_W - 8));
        py = cy * CELL_H + 3 + ((hh >>> 8) % (CELL_H - 6));
        if (isWater(px, py)) { ok = true; break; }
      }
      if (!ok) continue;
      if (px < x || px >= x + w || py < y || py >= y + h) continue;
      // splash: three droplets arc up in the first frames
      if (age < 7) {
        ctx.fillStyle = 'rgba(225,238,255,0.9)';
        const up = age < 4 ? age : 7 - age;
        ctx.fillRect(px - 1 - (age >> 2), py - up - 1, 1, 1);
        ctx.fillRect(px + 1 + (age >> 2), py - up - 1, 1, 1);
        ctx.fillRect(px, py - up - 2, 1, 1);
      }
      // expanding ring, fading out; a second, smaller ring follows
      const life = 1 - age / per;
      const rr = Math.min(RING_MAX, 1 + Math.floor(age / 7));
      const spr = R[rr - 1]!;
      ctx.globalAlpha = Math.min(1, life * 1.6) * (0.55 + 0.4 * intensity);
      ctx.drawImage(spr, px - rr - 1, py - (spr.height >> 1));
      if (age > 8) {
        const r2 = Math.min(RING_MAX, 1 + Math.floor((age - 8) / 8));
        const s2 = R[r2 - 1]!;
        ctx.globalAlpha *= 0.6;
        ctx.drawImage(s2, px - r2 - 1, py - (s2.height >> 1));
      }
      ctx.globalAlpha = 1;
    }
  }
  ctx.restore();
}

// ---- glow -------------------------------------------------------------------------------
const TONES: Record<LightTone, { core: string; edge: string; max: number }> = {
  warm: { core: WARM.lampHi, edge: WARM.lamp, max: 0.8 },
  screen: { core: '#e8f4ff', edge: '#8fc0ff', max: 0.7 },
  'neon-pink': { core: '#ffc0e0', edge: NIGHT.pink, max: 0.85 },
  'neon-cyan': { core: '#d0fbff', edge: NIGHT.cyan, max: 0.85 },
  'neon-amber': { core: '#ffe9b0', edge: NIGHT.amber, max: 0.85 },
};
const glowCache = new Map<string, HTMLCanvasElement>();
const SPRITE_MAX = 150;

function glowSprite(tone: LightTone, radius: number): HTMLCanvasElement {
  const key = `${tone}:${radius}`;
  let s = glowCache.get(key);
  if (s) return s;
  const R = radius, S = R * 2 + 1;
  const { cv, c } = canvas(S, S);
  const id = c.createImageData(S, S);
  const T = TONES[tone];
  const core = hex2rgb(T.core), edge = hex2rgb(T.edge);
  const STEPS = 7;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const d = Math.hypot(x - R, y - R) / R;
      if (d >= 1) continue;
      const f = Math.pow(1 - d, 2.1) * STEPS;
      const lv = Math.floor(f) + (f - Math.floor(f) > bay(x, y) ? 1 : 0);
      if (lv <= 0) continue;
      const k = Math.min(1, lv / STEPS);
      const m = Math.max(0, (k - 0.55) / 0.45); // core whitening
      const i = (y * S + x) * 4;
      id.data[i] = edge[0] + (core[0] - edge[0]) * m;
      id.data[i + 1] = edge[1] + (core[1] - edge[1]) * m;
      id.data[i + 2] = edge[2] + (core[2] - edge[2]) * m;
      id.data[i + 3] = Math.round(k * T.max * 255);
    }
  }
  c.putImageData(id, 0, 0);
  glowCache.set(key, cv);
  s = cv;
  return s;
}

export function renderGlow(ctx: Ctx, cx: number, cy: number, radius: number, tone: LightTone, strength: number): void {
  if (radius < 2 || strength <= 0) return;
  const r = Math.min(SPRITE_MAX, Math.round(radius));
  const spr = glowSprite(tone, r);
  const scale = radius / r;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.globalAlpha = Math.min(1, strength);
  const S = spr.width * scale;
  ctx.drawImage(spr, Math.round(cx - S / 2), Math.round(cy - S / 2), Math.round(S), Math.round(S));
  ctx.restore();
}

/** Shared pixel helpers for the world art. */
import { PAL, shade, mix, alpha } from '../../render/palette';
import { makeCanvas } from '../../render/sprite';

export type Ctx = CanvasRenderingContext2D;
export { PAL, shade, mix, alpha, makeCanvas };

export function R(c: Ctx, x: number, y: number, w: number, h: number, col: string): void {
  if (w <= 0 || h <= 0) return;
  c.fillStyle = col;
  c.fillRect(x, y, w, h);
}
export function P(c: Ctx, x: number, y: number, col: string): void {
  c.fillStyle = col;
  c.fillRect(x, y, 1, 1);
}
/** Filled pixel disc (rows). */
export function disc(c: Ctx, cx: number, cy: number, r: number, col: string): void {
  c.fillStyle = col;
  for (let y = -r; y <= r; y++) {
    const w = Math.round(Math.sqrt(Math.max(0, r * r + r * 0.6 - y * y)));
    c.fillRect(cx - w, cy + y, w * 2 + 1, 1);
  }
}
/** Bresenham line. */
export function line(c: Ctx, x0: number, y0: number, x1: number, y1: number, col: string): void {
  c.fillStyle = col;
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (let i = 0; i < 400; i++) {
    c.fillRect(x0, y0, 1, 1);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}

export function ihash(n: number): number {
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return (n ^ (n >>> 16)) >>> 0;
}
export function hash2(x: number, y: number, seed = 0): number {
  return ihash(Math.imul(x | 0, 73856093) ^ Math.imul(y | 0, 19349663) ^ Math.imul(seed + 1, 83492791));
}
/** Pixel noise 0..1. */
export function noise(x: number, y: number, seed = 0): number {
  return (hash2(x, y, seed) & 0xffff) / 0xffff;
}
/** Value noise, smooth, periodic in x (px lattice cells) and y (py cells). */
export function vnoise(x: number, y: number, px: number, py: number, seed = 0): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const m = (a: number, n: number) => ((a % n) + n) % n;
  const a = noise(m(xi, px), m(yi, py), seed), b = noise(m(xi + 1, px), m(yi, py), seed);
  const c = noise(m(xi, px), m(yi + 1, py), seed), d = noise(m(xi + 1, px), m(yi + 1, py), seed);
  const t = a + (b - a) * sx, u = c + (d - c) * sx;
  return t + (u - t) * sy;
}
export function strHash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ihash(h);
}

/** Blank canvas with a 2D context. */
export function canvas(w: number, h: number): { cv: HTMLCanvasElement; c: Ctx } {
  const cv = makeCanvas(w, h);
  const c = cv.getContext('2d')!;
  c.imageSmoothingEnabled = false;
  return { cv, c };
}

/** Soft contact shadow under furniture. */
export function groundShadow(c: Ctx, x: number, y: number, w: number): void {
  R(c, x + 1, y, w - 1, 1, alpha(PAL.void, 0.34));
  R(c, x + 2, y + 1, w - 3, 1, alpha(PAL.void, 0.16));
}

/**
 * Block with a visible top face and a front face (3/4 view). Returns nothing; the top is
 * lit on its first row and left edge, the front is darker with a base line.
 */
export function box3d(c: Ctx, x: number, y: number, w: number, topH: number, frontH: number, top: string, front: string): void {
  R(c, x, y, w, topH, top);
  R(c, x, y, w, 1, shade(top, 0.16));
  R(c, x, y, 1, topH, shade(top, 0.07));
  R(c, x + w - 1, y, 1, topH, shade(top, -0.1));
  R(c, x, y + topH, w, frontH, front);
  R(c, x, y + topH, w, 1, shade(front, -0.25));
  R(c, x, y + topH + frontH - 1, w, 1, shade(front, -0.3));
  R(c, x, y + topH + 1, 1, frontH - 2, shade(front, 0.08));
  R(c, x + w - 1, y + topH + 1, 1, frontH - 2, shade(front, -0.16));
}

// Derived tones, all from PAL.
export const T = {
  woodTop: mix(PAL.cu2, PAL.cu1, 0.35),
  woodFront: mix(PAL.cu1, PAL.cu0, 0.35),
  woodDark: mix(PAL.cu1, PAL.cu0, 0.7),
  steel: mix(PAL.ink2, PAL.ink1, 0.4),
  steelHi: PAL.ink3,
  steelDk: PAL.ink0,
  case: mix(PAL.bg1, PAL.ink0, 0.5),
  caseDk: mix(PAL.void, PAL.bg0, 0.5),
  paper: mix(PAL.white, PAL.ink4, 0.45),
  pcb: mix(PAL.si2, PAL.si1, 0.4),
  pcbHi: PAL.si3,
  screenOff: mix(PAL.bg0, PAL.volt0, 0.5),
  screenOn: mix(PAL.volt0, PAL.bg1, 0.35),
};

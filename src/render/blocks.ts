/**
 * Block, link and die-background renderers: chip-microphotography reinterpreted as pixel art.
 *
 * Coordinates are world pixels = cell * cellPx. drawBlock/drawLink draw at the block's own x,y.
 * `tick` is a frame counter (~60 per second). Static art is cached per parameter set; only the
 * subtle animation (shimmer, pulses, lights) is drawn each frame.
 */
import type { Block, Link, FixedFn, UnitKind, ComputeBlock, FixedBlock, CacheBlock, MemCtlBlock, RouterBlock, SchedulerBlock, ClockBlock, BlockKind } from '../sim/types';
import { PAL, shade, mix } from './palette';
import { makeCanvas, cachedSprite } from './sprite';

type Ctx = CanvasRenderingContext2D;
export type Facing = 'top' | 'bottom' | 'left' | 'right';

export interface BlockState {
  util?: number;
  tempC?: number;
  selected?: boolean;
  invalid?: boolean;
  /** Die size in cells; lets memctl pads face the nearest die edge. */
  dieW?: number;
  dieH?: number;
}

/** Accent colour per block kind (for UI chips, legends, etc.). */
export const BLOCK_ACCENT: Record<BlockKind, string> = {
  compute: PAL.si4, fixed: PAL.violet, cache: PAL.volt3, memctl: PAL.au,
  router: PAL.info, scheduler: PAL.magenta, clock: PAL.tealHi, power: PAL.cu3,
};

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------
const R = (c: Ctx, x: number, y: number, w: number, h: number, col: string) => {
  if (w <= 0 || h <= 0) return;
  c.fillStyle = col; c.fillRect(x, y, w, h);
};
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
function ihash(n: number): number {
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b); n = Math.imul(n ^ (n >>> 16), 0x45d9f3b); return (n ^ (n >>> 16)) >>> 0;
}
function shash(s: string): number { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }

function circlePts(cx: number, cy: number, r: number): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  let x = r, y = 0, err = 1 - r;
  while (x >= y) {
    pts.push([cx + x, cy + y], [cx + y, cy + x], [cx - y, cy + x], [cx - x, cy + y], [cx - x, cy - y], [cx - y, cy - x], [cx + y, cy - x], [cx + x, cy - y]);
    y++;
    if (err < 0) err += 2 * y + 1; else { x--; err += 2 * (y - x) + 1; }
  }
  return pts;
}
function circleOutline(c: Ctx, cx: number, cy: number, r: number, col: string) {
  c.fillStyle = col; for (const [x, y] of circlePts(cx, cy, r)) c.fillRect(x, y, 1, 1);
}
function disc(c: Ctx, cx: number, cy: number, r: number, col: string) {
  c.fillStyle = col;
  for (let y = -r; y <= r; y++) { const hw = Math.floor(Math.sqrt(r * r + r * 0.8 - y * y)); c.fillRect(cx - hw, cy + y, hw * 2 + 1, 1); }
}
function linePts(x0: number, y0: number, x1: number, y1: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    out.push([x0, y0]);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
  return out;
}

/** Proportional integer allocation with a minimum each; drops the smallest shares if space is short. */
function allocate(total: number, shares: number[], min: number): { idx: number[]; sizes: number[] } {
  let idx = shares.map((_, i) => i);
  while (idx.length > 1 && idx.length * min > total) {
    let sm = 0; for (let k = 1; k < idx.length; k++) if (shares[idx[k]!]! < shares[idx[sm]!]!) sm = k;
    idx = idx.filter((_, k) => k !== sm);
  }
  const sizes = idx.map(() => min);
  const rest = Math.max(0, total - min * idx.length);
  const sum = idx.reduce((a, i) => a + shares[i]!, 0) || 1;
  const raw = idx.map((i) => (shares[i]! / sum) * rest);
  const fl = raw.map(Math.floor);
  let left = rest - fl.reduce((a, b) => a + b, 0);
  const order = raw.map((v, k) => [v - Math.floor(v), k] as const).sort((a, b) => b[0] - a[0]);
  for (const [, k] of order) { if (left <= 0) break; fl[k]!++; left--; }
  return { idx, sizes: sizes.map((s, k) => s + fl[k]!) };
}

/** Beveled body: dark outline with cut corners, lit top/left, shaded bottom/right. */
function bodyFrame(c: Ctx, W: number, H: number, base: string, edge: string = PAL.void) {
  R(c, 0, 0, W, H, edge);
  c.clearRect(0, 0, 1, 1); c.clearRect(W - 1, 0, 1, 1); c.clearRect(0, H - 1, 1, 1); c.clearRect(W - 1, H - 1, 1, 1);
  R(c, 1, 1, W - 2, H - 2, base);
  const hi = shade(base, 0.32), lo = shade(base, -0.45);
  R(c, 1, 1, W - 2, 1, hi); R(c, 1, 1, 1, H - 2, hi);
  R(c, 2, H - 2, W - 3, 1, lo); R(c, W - 2, 2, 1, H - 3, lo);
}

// ---------------------------------------------------------------------------
// animation data attached to cached art
// ---------------------------------------------------------------------------
interface Track { x: number; y: number; w: number; h: number; steps: number; vertical?: boolean; rev?: boolean; phase: number; color: string }
interface Led { x: number; y: number; w: number; h: number; color: string }
interface Art {
  cv: HTMLCanvasElement;
  tracks: Track[];
  leds: Led[];
  kind: BlockKind;
  /** kind-specific data for custom animation */
  x?: any;
}
const artCache = new Map<string, Art>();

function newArt(W: number, H: number, kind: BlockKind): { art: Art; c: Ctx } {
  const cv = makeCanvas(W, H);
  const c = cv.getContext('2d')!;
  c.imageSmoothingEnabled = false;
  return { art: { cv, tracks: [], leds: [], kind }, c };
}

// ---------------------------------------------------------------------------
// COMPUTE: datapath stripes. Bands = unit mix, columns = pipeline stages.
// ---------------------------------------------------------------------------
const UNIT_COLORS: Record<UnitKind, string> = { alu: PAL.si4, fp: PAL.teal, vec: PAL.au, tex: PAL.violet, bp: PAL.magenta };
const UNIT_ORDER: UnitKind[] = ['alu', 'fp', 'vec', 'tex', 'bp'];

function artCompute(b: ComputeBlock, cellPx: number): Art {
  const W = b.w * cellPx, H = b.h * cellPx;
  const { art, c } = newArt(W, H, 'compute');
  bodyFrame(c, W, H, PAL.si1);
  const ix = 2, iy = 2, iw = W - 4, ih = H - 4;
  R(c, ix, iy, iw, ih, shade(PAL.si1, -0.5));
  // front-end / issue strip
  const fw = cellPx >= 24 ? 6 : 4;
  R(c, ix, iy, fw, ih, shade(PAL.si2, -0.35));
  R(c, ix + fw, iy, 1, ih, PAL.void);
  const nb = clamp(b.issueWidth, 1, Math.floor(ih / 2));
  for (let i = 0; i < nb; i++) {
    const y = iy + 1 + Math.floor((i * (ih - 2)) / nb);
    R(c, ix + 1, y, fw - 2, 1, i % 2 ? PAL.si5 : PAL.si3);
  }
  // datapath
  const dx = ix + fw + 1, dw = iw - fw - 1;
  const present = UNIT_ORDER.filter((u) => (b.units[u] ?? 0) > 0);
  const shares = present.map((u) => b.units[u]);
  const al = allocate(ih, shares, 3);
  let y = iy;
  const n = clamp(b.pipelineDepth, 2, Math.max(2, Math.floor(dw / 2)));
  al.idx.forEach((pi, bi) => {
    const unit = present[pi]!;
    const col = UNIT_COLORS[unit];
    const bh = al.sizes[bi]!;
    const last = bi === al.idx.length - 1;
    const h = last ? iy + ih - y : bh;
    const bandH = Math.max(1, h - (last ? 0 : 1));
    const rh = bandH >= 6 ? 2 : 1;
    for (let i = 0; i < n; i++) {
      const x0 = dx + Math.floor((i * dw) / n), x1 = dx + Math.floor(((i + 1) * dw) / n);
      const cw = x1 - x0, gap = cw >= 3 ? 1 : 0;
      for (let r = 0; r * rh < bandH; r++) {
        const hh = Math.min(rh, bandH - r * rh);
        const odd = (i + r) & 1;
        R(c, x0, y + r * rh, cw - gap, hh, odd ? shade(col, -0.32) : shade(col, -0.58));
        if (cw - gap >= 2 && hh >= 1) R(c, x0 + (odd ? 1 : 0), y + r * rh, 1, 1, odd ? col : shade(col, 0.25));
      }
    }
    art.tracks.push({ x: dx, y, w: dw, h: bandH, steps: n, phase: bi * 3, color: shade(col, 0.55) });
    y += h;
  });
  return art;
}

// ---------------------------------------------------------------------------
// FIXED: one motif per fn
// ---------------------------------------------------------------------------
const FIXED_BASE: Record<FixedFn, string> = { tex: '#2a1f55', rt: PAL.cu0, mat: PAL.volt0, ras: PAL.heat0 };

function artFixed(b: FixedBlock, cellPx: number): Art {
  const W = b.w * cellPx, H = b.h * cellPx;
  const { art, c } = newArt(W, H, 'fixed');
  const base = FIXED_BASE[b.fn];
  bodyFrame(c, W, H, base);
  const ix = 2, iy = 2, iw = W - 4, ih = H - 4 - 3;
  R(c, ix, iy, iw, ih, shade(base, -0.45));
  switch (b.fn) {
    case 'tex': {
      const ts = cellPx >= 24 ? 3 : 2;
      const nx = Math.floor(iw / ts), ny = Math.floor(ih / ts);
      const ox = ix + Math.floor((iw - nx * ts) / 2), oy = iy + Math.floor((ih - ny * ts) / 2);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const t = (i / Math.max(1, nx - 1)) * 0.6 + (j / Math.max(1, ny - 1)) * 0.4;
        let col = mix(PAL.violet, PAL.magenta, t);
        col = shade(col, ((i + j) & 1) ? -0.15 : -0.5);
        R(c, ox + i * ts, oy + j * ts, ts, ts, col);
        if (((i + j) & 1) === 0) R(c, ox + i * ts, oy + j * ts, 1, 1, shade(col, 0.45));
      }
      art.x = { ox, oy, nx, ny, ts };
      break;
    }
    case 'rt': {
      const boxCols = [PAL.au, PAL.cu3, PAL.cu2, PAL.cu2];
      const leaves: Array<[number, number, number, number]> = [];
      const split = (x: number, y: number, w: number, h: number, d: number, seed: number) => {
        c.strokeStyle = 'rgba(0,0,0,0)';
        const col = boxCols[Math.min(d, 3)]!;
        R(c, x, y, w, 1, col); R(c, x, y + h - 1, w, 1, col); R(c, x, y, 1, h, col); R(c, x + w - 1, y, 1, h, col);
        if (d >= 3 || w < 6 || h < 6) { leaves.push([x, y, w, h]); return; }
        const horiz = w >= h;
        const f = 0.4 + (ihash(seed + d * 7) % 20) / 50;
        if (horiz) { const a = Math.max(3, Math.min(w - 3, Math.round(w * f))); split(x, y, a, h, d + 1, seed * 3 + 1); split(x + a - 1, y, w - a + 1, h, d + 1, seed * 3 + 2); }
        else { const a = Math.max(3, Math.min(h - 3, Math.round(h * f))); split(x, y, w, a, d + 1, seed * 3 + 1); split(x, y + a - 1, w, h - a + 1, d + 1, seed * 3 + 2); }
      };
      split(ix, iy, iw, ih, 0, 11);
      for (const [x, y, w, h] of leaves) { // triangles inside leaves
        if (w >= 5 && h >= 5) { R(c, x + 2, y + h - 3, 1, 1, PAL.auHi); R(c, x + w - 3, y + h - 3, 1, 1, PAL.auHi); R(c, x + Math.floor(w / 2), y + 2, 1, 1, PAL.auHi); }
      }
      const pts = linePts(ix + 1, iy + ih - 2, ix + iw - 2, iy + 1);
      c.globalAlpha = 0.5; c.fillStyle = PAL.tealHi; for (const [x, y] of pts) c.fillRect(x, y, 1, 1); c.globalAlpha = 1;
      art.x = { ray: pts };
      break;
    }
    case 'mat': {
      const cs = cellPx >= 24 ? 4 : 3, pitch = cs + 1;
      const nx = Math.max(1, Math.floor((iw - 1) / pitch)), ny = Math.max(1, Math.floor((ih - 1) / pitch));
      const ox = ix + Math.floor((iw - nx * pitch + 1) / 2), oy = iy + Math.floor((ih - ny * pitch + 1) / 2);
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const x = ox + i * pitch, y = oy + j * pitch;
          R(c, x, y, cs, cs, PAL.volt1); R(c, x, y, cs, 1, PAL.volt2);
          const m = Math.floor(cs / 2);
          R(c, x + m, y + 1, 1, cs - 1, PAL.volt5); R(c, x + (cs === 3 ? 0 : 1), y + m + (cs === 3 ? 0 : 0), cs - (cs === 3 ? 0 : 2), 1, PAL.volt4);
          if (i < nx - 1) R(c, x + cs, y + m, 1, 1, PAL.volt3);
          if (j < ny - 1) R(c, x + m, y + cs, 1, 1, PAL.volt3);
        }
        art.tracks.push({ x: ox, y: oy + j * pitch, w: nx * pitch, h: cs, steps: nx, phase: j, color: PAL.volt5 });
      }
      break;
    }
    case 'ras': {
      const ps = 2;
      const nx = Math.floor(iw / ps), ny = Math.floor(ih / ps);
      const vx = [0.08, 0.92, 0.4], vy = [0.88, 0.62, 0.1];
      const X = vx.map((v) => v * nx), Y = vy.map((v) => v * ny);
      const edge = (ax: number, ay: number, bx: number, by: number, px: number, py: number) => (px - ax) * (by - ay) - (py - ay) * (bx - ax);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const px = i + 0.5, py = j + 0.5;
        const e0 = edge(X[0]!, Y[0]!, X[1]!, Y[1]!, px, py), e1 = edge(X[1]!, Y[1]!, X[2]!, Y[2]!, px, py), e2 = edge(X[2]!, Y[2]!, X[0]!, Y[0]!, px, py);
        const inside = (e0 <= 0 && e1 <= 0 && e2 <= 0) || (e0 >= 0 && e1 >= 0 && e2 >= 0);
        const x = ix + i * ps, y = iy + j * ps;
        if (inside) {
          const t = 1 - j / ny;
          const col = [PAL.heat1, PAL.heat2, PAL.heat3, PAL.heat4][Math.min(3, Math.floor(t * 4))]!;
          R(c, x, y, ps, ps, ((i + j) & 1) ? col : shade(col, -0.18));
        } else if ((i + j) % 4 === 0) R(c, x, y, 1, 1, shade(PAL.heat1, -0.2));
      }
      art.tracks.push({ x: ix, y: iy, w: iw, h: ih, steps: ny, vertical: true, phase: 0, color: PAL.heat5 });
      break;
    }
  }
  // pipeline-stage ticks along the bottom
  const nt = clamp(b.pipelineDepth, 2, Math.floor(iw / 2));
  const ty = H - 4;
  R(c, ix, ty, iw, 1, shade(base, -0.6));
  for (let i = 0; i < nt; i++) R(c, ix + Math.floor((i * iw) / nt), ty, 1, 2, i % 4 === 0 ? PAL.ink4 : PAL.ink2);
  return art;
}

// ---------------------------------------------------------------------------
// CACHE: dense array, banks scale with associativity
// ---------------------------------------------------------------------------
const CELL_TINTS = [PAL.volt3, PAL.teal, PAL.violet, PAL.si4];

function artCache2(b: CacheBlock, cellPx: number): Art {
  const W = b.w * cellPx, H = b.h * cellPx;
  const { art, c } = newArt(W, H, 'cache');
  const tint = b.cell === 'sram' ? PAL.volt3 : b.cell === 'edram' ? PAL.teal : CELL_TINTS[shash(b.cell) % CELL_TINTS.length]!;
  const base = shade(mix(PAL.volt0, PAL.si1, 0.4), -0.1);
  bodyFrame(c, W, H, base);
  const ix = 2, iy = 2, iw = W - 4, ih = H - 4;
  R(c, ix, iy, iw, ih, PAL.void);
  const a = Math.max(1, b.assoc);
  const lg = Math.round(Math.log2(a));
  let cols = Math.pow(2, Math.ceil(lg / 2)), rows = Math.pow(2, Math.floor(lg / 2));
  // limit to space: each bank >= 6px
  while (cols > 1 && iw / cols < 7) cols /= 2;
  while (rows > 1 && ih / rows < 7) rows /= 2;
  const gap = 1;
  let bi = 0;
  for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
    const x0 = ix + Math.floor((q * iw) / cols), x1 = ix + Math.floor(((q + 1) * iw) / cols) - (q < cols - 1 ? gap : 0);
    const y0 = iy + Math.floor((r * ih) / rows), y1 = iy + Math.floor(((r + 1) * ih) / rows) - (r < rows - 1 ? gap : 0);
    const bw = x1 - x0, bh = y1 - y0;
    R(c, x0, y0, bw, bh, shade(tint, -0.78));
    // row decoder strip
    const dw = bw >= 8 ? 2 : 1;
    R(c, x0, y0, dw, bh, shade(PAL.ink0, -0.1));
    for (let y = y0 + 1; y < y0 + bh; y += 2) R(c, x0, y, dw, 1, PAL.ink1);
    // sense-amp strip
    const sh = bh >= 8 ? 2 : 0;
    if (sh) { R(c, x0 + dw, y1 - sh, bw - dw, sh, shade(PAL.ink0, -0.1)); for (let x = x0 + dw; x < x1; x += 2) R(c, x, y1 - sh, 1, 1, PAL.ink2); }
    // bit cell array: 2x2 cells, tighter mesh for higher assoc
    const ax = x0 + dw, ay = y0, aw = bw - dw, ah = bh - sh;
    const density = a >= 8 ? 1 : 0;
    for (let y = 0; y < ah; y += 2) for (let x = 0; x < aw; x += 2) {
      const on = ((x >> 1) + (y >> 1)) & 1;
      const w2 = Math.min(2, aw - x), h2 = Math.min(2, ah - y);
      R(c, ax + x, ay + y, w2, h2, on ? shade(tint, -0.55) : shade(tint, -0.68));
      if (!density || on) R(c, ax + x, ay + y, 1, 1, ((ihash(x * 31 + y * 17 + bi) & 7) === 0) ? tint : shade(tint, -0.25));
    }
    // wordline every 4 rows (lightens with way count)
    if (a <= 2) for (let y = 3; y < ah; y += 4) R(c, ax, ay + y, aw, 1, shade(tint, -0.6));
    art.tracks.push({ x: ax, y: ay, w: aw, h: ah, steps: Math.max(2, Math.floor(ah / 2)), vertical: true, phase: bi * 3, color: shade(tint, 0.6) });
    art.leds.push({ x: x1 - 2, y: y0 + 1, w: 1, h: 1, color: PAL.good });
    bi++;
  }
  return art;
}

// ---------------------------------------------------------------------------
// MEMCTL: PHY pad fingers facing the nearest die edge
// ---------------------------------------------------------------------------
function mapRect(f: Facing, W: number, H: number, x: number, y: number, w: number, h: number): [number, number, number, number] {
  const m = (px: number, py: number): [number, number] => f === 'top' ? [px, py] : f === 'bottom' ? [px, H - py] : f === 'left' ? [py, px] : [W - py, px];
  const [ax, ay] = m(x, y), [bx, by] = m(x + w, y + h);
  return [Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay)];
}

function artMemctl(b: MemCtlBlock, cellPx: number, facing: Facing): Art {
  const W = b.w * cellPx, H = b.h * cellPx;
  const { art, c: out } = newArt(W, H, 'memctl');
  const swap = facing === 'left' || facing === 'right';
  const lw = swap ? H : W, lh = swap ? W : H; // local (facing-top) size
  const loc = makeCanvas(lw, lh);
  const c = loc.getContext('2d')!;
  const base = mix(PAL.cu0, PAL.bg2, 0.35);
  bodyFrame(c, lw, lh, base);
  const ix = 2, iw = lw - 4;
  const padD = Math.min(cellPx >= 24 ? 7 : 5, Math.floor(lh / 2) - 1);
  // pad ring zone
  R(c, ix, 2, iw, padD, shade(PAL.cu0, -0.4));
  const pitch = cellPx >= 24 ? 5 : 4, pw = pitch - 1;
  const np = Math.max(1, Math.floor(iw / pitch));
  const ox = ix + Math.floor((iw - np * pitch + 1) / 2);
  const tracks: Track[] = [];
  const ly0 = 2 + padD + 1;
  for (let i = 0; i < np; i++) {
    const x = ox + i * pitch;
    R(c, x, 2, pw, padD - 1, PAL.au); R(c, x, 2, pw, 1, PAL.auHi); R(c, x, 2 + padD - 2, pw, 1, PAL.cu3);
    R(c, x + 1, 3, 1, 1, PAL.white);
    // trace to logic
    const cx = x + Math.floor(pw / 2);
    R(c, cx, 2 + padD - 1, 1, 2, PAL.cu2);
    tracks.push({ x: cx, y: 2 + padD - 1, w: 1, h: 2, steps: 2, vertical: true, phase: i, color: PAL.auHi });
  }
  // PHY serialisers (small cells) and controller core
  const phyH = Math.min(6, Math.max(2, Math.floor((lh - ly0 - 2) / 3)));
  R(c, ix, ly0, iw, phyH, shade(PAL.cu1, -0.3));
  for (let i = 0; i < np; i++) { const x = ox + i * pitch; R(c, x, ly0, pw, phyH, shade(PAL.cu2, -0.2)); for (let y = ly0; y < ly0 + phyH; y += 2) R(c, x, y, pw, 1, shade(PAL.cu2, -0.45)); }
  const cy0 = ly0 + phyH + 1, ch = lh - 2 - cy0;
  if (ch > 1) {
    R(c, ix, cy0, iw, ch, shade(PAL.cu0, -0.2));
    // command queues + scheduler logic: grid of 2x2 cells
    for (let y = 0; y < ch; y += 2) for (let x = 0; x < iw; x += 2) {
      const v = ihash(x * 13 + y * 7 + 5) & 7;
      R(c, ix + x, cy0 + y, Math.min(2, iw - x), Math.min(2, ch - y), v < 3 ? shade(PAL.cu1, 0.05) : v < 6 ? shade(PAL.cu1, -0.3) : PAL.cu2);
    }
    // central bus strip
    if (ch >= 5) { R(c, ix, cy0 + Math.floor(ch / 2), iw, 1, PAL.cu3); }
  }
  // compose into final with transform
  out.save();
  if (facing === 'bottom') out.setTransform(1, 0, 0, -1, 0, H);
  else if (facing === 'left') out.setTransform(0, 1, 1, 0, 0, 0);
  else if (facing === 'right') out.setTransform(0, 1, -1, 0, W, 0);
  out.drawImage(loc, 0, 0);
  out.restore();
  for (const t of tracks) {
    const [x, y, w, h] = mapRect(facing, W, H, t.x, t.y, t.w, t.h);
    art.tracks.push({ ...t, x, y, w, h, vertical: !swap, rev: facing === 'bottom' || facing === 'right' ? false : false });
  }
  art.x = { facing };
  return art;
}

// ---------------------------------------------------------------------------
// ROUTER: crossbar
// ---------------------------------------------------------------------------
function artRouter(b: RouterBlock, cellPx: number): Art {
  const W = b.w * cellPx, H = b.h * cellPx;
  const { art, c } = newArt(W, H, 'router');
  const base = mix(PAL.volt0, PAL.violet, 0.18);
  bodyFrame(c, W, H, base);
  const ix = 2, iy = 2, iw = W - 4, ih = H - 4;
  R(c, ix, iy, iw, ih, shade(base, -0.55));
  const m = cellPx >= 24 ? 6 : 4; // port buffer margin
  const gx = ix + m, gy = iy + m, gw = iw - 2 * m, gh = ih - 2 * m;
  const pr = 4;
  const nv = Math.max(2, Math.floor(gw / pr) + 1), nh = Math.max(2, Math.floor(gh / pr) + 1);
  const sx = nv > 1 ? gw / (nv - 1) : 0, sy = nh > 1 ? gh / (nh - 1) : 0;
  const xs = Array.from({ length: nv }, (_, i) => Math.round(gx + i * sx));
  const ys = Array.from({ length: nh }, (_, j) => Math.round(gy + j * sy));
  for (const y of ys) R(c, ix + 1, y, iw - 2, 1, shade(PAL.violet, -0.5));
  for (const x of xs) R(c, x, iy + 1, 1, ih - 2, shade(PAL.info, -0.45));
  // crosspoints
  for (const y of ys) for (const x of xs) R(c, x - 1, y - 1, 3, 3, shade(PAL.violet, -0.35)), R(c, x, y, 1, 1, shade(PAL.violet, 0.2));
  // port buffers: stacks of tiny cells on each edge, bufferDepth sets how many are filled
  const nb = clamp(b.bufferDepth, 1, 32);
  const fillN = (len: number) => Math.max(1, Math.round((Math.log2(nb) / 5) * Math.floor(len / 3)));
  const edgeBuf = (horizontal: boolean, fixed: number, len0: number, len: number) => {
    const slots = Math.floor(len / 3), fill = Math.min(slots, fillN(len));
    for (let i = 0; i < slots; i++) {
      const p = len0 + 1 + i * 3;
      const col = i < fill ? PAL.violet : shade(PAL.violet, -0.65);
      if (horizontal) { R(c, p, fixed, 2, 2, col); R(c, p, fixed, 2, 1, i < fill ? shade(col, 0.4) : col); }
      else { R(c, fixed, p, 2, 2, col); R(c, fixed, p, 1, 2, i < fill ? shade(col, 0.4) : col); }
    }
  };
  edgeBuf(true, iy + 1, ix, iw); edgeBuf(true, iy + ih - 3, ix, iw);
  edgeBuf(false, ix + 1, iy, ih); edgeBuf(false, ix + iw - 3, iy, ih);
  art.x = { xs, ys, arb: b.arbitration };
  return art;
}

// ---------------------------------------------------------------------------
// SCHEDULER: queue ladder with dispatch fan-out
// ---------------------------------------------------------------------------
const POLICY_COLOR: Record<string, string> = { static: PAL.ink3, roundrobin: PAL.magenta, worksteal: PAL.teal, deadline: PAL.heat3, tiled: PAL.violet };
function artScheduler(b: SchedulerBlock, cellPx: number): Art {
  const W = b.w * cellPx, H = b.h * cellPx;
  const { art, c } = newArt(W, H, 'scheduler');
  const acc = POLICY_COLOR[b.policy] ?? PAL.magenta;
  const base = mix(PAL.bg2, PAL.magenta, 0.2);
  bodyFrame(c, W, H, base);
  const ix = 2, iy = 2, iw = W - 4, ih = H - 4;
  R(c, ix, iy, iw, ih, shade(base, -0.55));
  const out = Math.min(8, Math.floor(iw / 4)); // dispatch fan-out width
  const lw = iw - out - 1;
  const rails = Math.max(1, Math.round(cellPx / 12));
  R(c, ix, iy, rails, ih, PAL.ink1); R(c, ix + lw - rails, iy, rails, ih, PAL.ink1);
  const rows = Math.max(2, Math.floor((ih - 1) / 3));
  const fillRows = Math.max(1, Math.round(rows * (0.35 + 0.65 * (Math.log2(clamp(b.queueDepth, 4, 256)) - 2) / 6)));
  const slotW = 3, slots = Math.max(1, Math.floor((lw - 2 * rails - 1) / slotW));
  for (let r = 0; r < rows; r++) {
    const y = iy + 1 + r * 3;
    R(c, ix + rails, y + 1, lw - 2 * rails, 1, shade(PAL.ink0, 0.1)); // rung
    const full = r >= rows - fillRows; // queue fills from the bottom
    for (let s = 0; s < slots; s++) {
      const x = ix + rails + 1 + s * slotW;
      if (full && ((ihash(r * 17 + s * 5 + 3) & 3) !== 0 || s === 0)) {
        const tok = b.policy === 'tiled' ? (s & 1 ? acc : shade(acc, -0.3)) : (ihash(r * 3 + s) & 1 ? acc : shade(acc, 0.25));
        R(c, x, y, 2, 2, tok); R(c, x, y, 2, 1, shade(tok, 0.35));
      } else R(c, x, y, 2, 2, shade(PAL.ink0, -0.1));
    }
    art.tracks.push({ x: ix + rails + 1, y, w: slots * slotW, h: 2, steps: slots, rev: true, phase: r * 2, color: PAL.white });
  }
  // fan-out arrows to the right
  const fx = ix + lw + 1;
  const cy = iy + Math.floor(ih / 2);
  const nf = clamp(Math.floor(ih / 6), 1, 4);
  for (let i = 0; i < nf; i++) {
    const ty = Math.round(iy + 2 + ((i + 0.5) * (ih - 4)) / nf);
    for (const [x, y] of linePts(fx, cy, fx + out - 3, ty)) R(c, x, y, 1, 1, acc);
    R(c, fx + out - 3, ty, 3, 1, acc); R(c, fx + out - 2, ty - 1, 1, 3, shade(acc, 0.3));
  }
  R(c, fx - 1, cy - 1, 2, 3, PAL.white);
  art.x = { rows, rungX: ix + rails, rungW: lw - 2 * rails, iy, acc };
  return art;
}

// ---------------------------------------------------------------------------
// CLOCK: ring oscillator
// ---------------------------------------------------------------------------
function artClock(b: ClockBlock, cellPx: number): Art {
  const W = b.w * cellPx, H = b.h * cellPx;
  const { art, c } = newArt(W, H, 'clock');
  const base = mix(PAL.si0, PAL.bg2, 0.3);
  bodyFrame(c, W, H, base);
  const ix = 2, iy = 2, iw = W - 4, ih = H - 4;
  R(c, ix, iy, iw, ih, shade(base, -0.5));
  // faint dotted grid
  for (let y = iy + 1; y < iy + ih; y += 3) for (let x = ix + 1; x < ix + iw; x += 3) R(c, x, y, 1, 1, shade(PAL.si1, 0.05));
  const cx = Math.floor(W / 2), cy = Math.floor(H / 2);
  const r = Math.max(3, Math.floor(Math.min(iw, ih) / 2) - 2);
  // squarish wave rails if block is wide/tall
  if (iw > ih + 6) for (let x = ix + 1; x < cx - r - 1; x++) { const hi = ((x >> 2) & 1) === 0; R(c, x, cy + (hi ? -2 : 2), 1, 1, PAL.si3); R(c, x, cy + 2, 1, 0, PAL.si3); }
  if (iw > ih + 6) for (let x = cx + r + 2; x < ix + iw - 1; x++) { const hi = ((x >> 2) & 1) === 0; R(c, x, cy + (hi ? -2 : 2), 1, 1, PAL.si3); }
  if (ih > iw + 6) for (let y = iy + 1; y < cy - r - 1; y++) { const hi = ((y >> 2) & 1) === 0; R(c, cx + (hi ? -2 : 2), y, 1, 1, PAL.si3); }
  if (ih > iw + 6) for (let y = cy + r + 2; y < iy + ih - 1; y++) { const hi = ((y >> 2) & 1) === 0; R(c, cx + (hi ? -2 : 2), y, 1, 1, PAL.si3); }
  circleOutline(c, cx, cy, r, PAL.si3);
  circleOutline(c, cx, cy, r - 1, PAL.si1);
  // 12 inverter nodes around the ring
  const nodes: Array<[number, number]> = [];
  const N = 12;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2 - Math.PI / 2;
    const nx = Math.round(cx + Math.cos(a) * r), ny = Math.round(cy + Math.sin(a) * r);
    nodes.push([nx, ny]);
    R(c, nx - 1, ny - 1, 3, 3, shade(PAL.teal, -0.55)); R(c, nx, ny, 1, 1, PAL.teal);
  }
  // crystal in the middle
  const cr = Math.max(1, Math.floor(r / 3));
  R(c, cx - cr - 1, cy - cr - 1, cr * 2 + 3, cr * 2 + 3, PAL.cu1);
  R(c, cx - cr, cy - cr, cr * 2 + 1, cr * 2 + 1, PAL.au); R(c, cx - cr, cy - cr, cr * 2 + 1, 1, PAL.auHi); R(c, cx - cr, cy - cr, 1, cr * 2 + 1, PAL.auHi);
  R(c, cx - cr, cy + cr, cr * 2 + 1, 1, PAL.cu3);
  art.x = { cx, cy, r, nodes };
  return art;
}

// ---------------------------------------------------------------------------
// POWER: bump array with copper tint
// ---------------------------------------------------------------------------
function artPower(b: Block, cellPx: number): Art {
  const W = b.w * cellPx, H = b.h * cellPx;
  const { art, c } = newArt(W, H, 'power');
  const base = mix(PAL.cu0, PAL.bg2, 0.25);
  bodyFrame(c, W, H, base);
  const ix = 2, iy = 2, iw = W - 4, ih = H - 4;
  R(c, ix, iy, iw, ih, shade(base, -0.3));
  const r = cellPx >= 24 ? 3 : 2;
  const pitch = r * 2 + (cellPx >= 24 ? 3 : 2);
  const nx = Math.max(1, Math.floor(iw / pitch)), ny = Math.max(1, Math.floor(ih / pitch));
  const ox = ix + Math.floor((iw - nx * pitch) / 2) + Math.floor(pitch / 2), oy = iy + Math.floor((ih - ny * pitch) / 2) + Math.floor(pitch / 2);
  // metal straps between bump rows/cols
  for (let j = 0; j < ny; j++) R(c, ix, oy + j * pitch, iw, 1, shade(PAL.cu1, -0.1));
  for (let i = 0; i < nx; i++) R(c, ox + i * pitch, iy, 1, ih, shade(PAL.cu1, -0.25));
  let k = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const cx = ox + i * pitch, cy = oy + j * pitch;
    const vdd = (i + j) & 1;
    const body = vdd ? PAL.au : PAL.cu3;
    disc(c, cx + 1, cy + 1, r, PAL.void);
    disc(c, cx, cy, r, vdd ? PAL.cu3 : PAL.cu2);
    disc(c, cx, cy, Math.max(1, r - 1), body);
    R(c, cx - r + 1 + (r > 2 ? 0 : 0), cy - r + 1, 1, 1, vdd ? PAL.white : PAL.auHi);
    if (r >= 3) R(c, cx - 1, cy - r + 1, 2, 1, vdd ? PAL.auHi : PAL.au);
    if (vdd && (ihash(k * 7) & 3) === 0) art.leds.push({ x: cx - 1, y: cy - 1, w: 2, h: 2, color: PAL.white });
    k++;
  }
  return art;
}

// ---------------------------------------------------------------------------
// art lookup
// ---------------------------------------------------------------------------
function facingFor(b: Block, s: BlockState): Facing {
  if (s.dieW === undefined || s.dieH === undefined) return 'top';
  const d: Array<[Facing, number]> = [['top', b.y], ['left', b.x], ['right', s.dieW - (b.x + b.w)], ['bottom', s.dieH - (b.y + b.h)]];
  d.sort((a, c) => a[1] - c[1]);
  return d[0]![0];
}

function artKey(b: Block, cellPx: number, facing: Facing): string {
  const head = `${b.kind}|${b.w}x${b.h}|${cellPx}|`;
  switch (b.kind) {
    case 'compute': return head + `${b.pipelineDepth}|${b.issueWidth}|${UNIT_ORDER.map((u) => (b.units[u] ?? 0).toFixed(2)).join(',')}`;
    case 'fixed': return head + `${b.fn}|${b.pipelineDepth}`;
    case 'cache': return head + `${b.assoc}|${b.lineBytes}|${b.cell}`;
    case 'memctl': return head + facing;
    case 'router': return head + `${b.arbitration}|${b.bufferDepth}`;
    case 'scheduler': return head + `${b.policy}|${b.queueDepth}`;
    case 'clock': return head + b.tech;
    case 'power': return head;
  }
}

function getArt(b: Block, cellPx: number, facing: Facing): Art {
  const key = artKey(b, cellPx, facing);
  let a = artCache.get(key);
  if (a) return a;
  if (artCache.size > 400) artCache.clear();
  switch (b.kind) {
    case 'compute': a = artCompute(b, cellPx); break;
    case 'fixed': a = artFixed(b, cellPx); break;
    case 'cache': a = artCache2(b, cellPx); break;
    case 'memctl': a = artMemctl(b, cellPx, facing); break;
    case 'router': a = artRouter(b, cellPx); break;
    case 'scheduler': a = artScheduler(b, cellPx); break;
    case 'clock': a = artClock(b, cellPx); break;
    case 'power': a = artPower(b, cellPx); break;
  }
  artCache.set(key, a);
  return a;
}

// ---------------------------------------------------------------------------
// dynamic layer
// ---------------------------------------------------------------------------
const patterns = new Map<string, CanvasPattern>();
function ditherPattern(ctx: Ctx, color: string, kind: 'q1' | 'q2' | 'q3' | 'diag'): CanvasPattern {
  const key = kind + color;
  let p = patterns.get(key);
  if (p) return p;
  const s = kind === 'diag' ? 4 : 2;
  const cv = makeCanvas(s, s); const c = cv.getContext('2d')!;
  c.fillStyle = color;
  const px: Array<[number, number]> = kind === 'q1' ? [[0, 0]] : kind === 'q2' ? [[0, 0], [1, 1]] : kind === 'q3' ? [[0, 0], [1, 1], [1, 0]] : [[0, 0], [1, 1], [2, 2], [3, 3]];
  for (const [x, y] of px) c.fillRect(x, y, 1, 1);
  p = ctx.createPattern(cv, 'repeat')!;
  patterns.set(key, p);
  return p;
}

function animate(c: Ctx, art: Art, W: number, H: number, tick: number, util: number) {
  const t = tick / 60;
  const a = 0.15 + 0.85 * util;
  const speed = 2 + 14 * a;
  c.save();
  c.beginPath(); c.rect(1, 1, W - 2, H - 2); c.clip();
  for (const tr of art.tracks) {
    const pos = Math.floor(t * speed + tr.phase);
    const dir = tr.rev ? -1 : 1;
    for (let k = 0; k < 3; k++) {
      const step = (((pos - k * dir) % tr.steps) + tr.steps) % tr.steps;
      const s0 = Math.floor((step * (tr.vertical ? tr.h : tr.w)) / tr.steps), s1 = Math.floor(((step + 1) * (tr.vertical ? tr.h : tr.w)) / tr.steps);
      c.globalAlpha = [0.7, 0.38, 0.16][k]! * (0.35 + 0.65 * a);
      c.fillStyle = tr.color;
      if (tr.vertical) c.fillRect(tr.x, tr.y + s0, tr.w, Math.max(1, s1 - s0));
      else c.fillRect(tr.x + s0, tr.y, Math.max(1, s1 - s0), tr.h);
    }
  }
  c.globalAlpha = 1;
  const slot = Math.floor(t * (2 + 6 * a));
  art.leds.forEach((l, i) => {
    const h = ihash(slot * 131 + i * 17 + 3) & 255;
    if (h / 255 < 0.1 + 0.65 * a) { c.globalAlpha = 0.9; R(c, l.x, l.y, l.w, l.h, l.color); }
  });
  c.globalAlpha = 1;
  const x = art.x;
  switch (art.kind) {
    case 'fixed':
      if (x?.ray) { // rt: ray packets travel the line
        const pts = x.ray as Array<[number, number]>;
        const p = Math.floor(t * (10 + 30 * a)) % pts.length;
        for (let k = 0; k < 4; k++) { const q = pts[(p - k + pts.length) % pts.length]!; c.globalAlpha = 1 - k * 0.25; R(c, q[0], q[1], 1, 1, k === 0 ? PAL.white : PAL.tealHi); }
        c.globalAlpha = 1;
      } else if (x?.nx) { // tex: bilinear sample footprint wanders over texels
        const { ox, oy, nx, ny, ts } = x;
        const s = Math.floor(t * (1.5 + 4 * a));
        const i = ihash(s * 7 + 1) % Math.max(1, nx - 1), j = ihash(s * 13 + 5) % Math.max(1, ny - 1);
        const fx = ox + i * ts, fy = oy + j * ts, fw = ts * 2, fh = ts * 2;
        R(c, fx, fy, fw, 1, PAL.white); R(c, fx, fy + fh - 1, fw, 1, PAL.white); R(c, fx, fy, 1, fh, PAL.white); R(c, fx + fw - 1, fy, 1, fh, PAL.white);
      }
      break;
    case 'router': {
      const { xs, ys, arb } = x as { xs: number[]; ys: number[]; arb: string };
      const n = Math.min(xs.length, ys.length);
      const rate = 1 + 5 * a;
      for (let i = 0; i < n; i++) {
        let j: number;
        if (arb === 'roundrobin') j = (i + Math.floor(t * rate)) % ys.length;
        else if (arb === 'priority') j = i === 0 ? 0 : (ihash(Math.floor(t * rate) * 5 + i) % ys.length);
        else j = (i * 2 + Math.floor(t * rate * 0.5)) % ys.length;
        const xx = xs[i % xs.length]!, yy = ys[j]!;
        const on = (ihash(Math.floor(t * rate) + i * 3) & 255) / 255 < 0.25 + 0.7 * a;
        if (on) { R(c, xx - 1, yy - 1, 3, 3, PAL.info); R(c, xx, yy, 1, 1, PAL.white); }
      }
      break;
    }
    case 'scheduler': {
      const { rows, rungX, rungW, iy, acc } = x as { rows: number; rungX: number; rungW: number; iy: number; acc: string };
      const r = Math.floor(t * (2 + 6 * a)) % rows;
      c.globalAlpha = 0.5; R(c, rungX, iy + 1 + r * 3 + 1, rungW, 1, acc); c.globalAlpha = 1;
      R(c, rungX - 1, iy + 1 + r * 3, 1, 2, PAL.white);
      break;
    }
    case 'clock': {
      const { cx, cy, r, nodes } = x as { cx: number; cy: number; r: number; nodes: Array<[number, number]> };
      const idx = Math.floor(t * (4 + 10 * a)) % nodes.length;
      for (let k = 0; k < 3; k++) {
        const n = nodes[(idx - k + nodes.length) % nodes.length]!;
        c.globalAlpha = [1, 0.55, 0.25][k]!; R(c, n[0] - 1, n[1] - 1, 3, 3, k === 0 ? PAL.tealHi : PAL.teal);
      }
      const ph = (t * (0.8 + 0.8 * a)) % 1;
      c.globalAlpha = (1 - ph) * 0.8;
      circleOutline(c, cx, cy, Math.max(1, Math.round(ph * (r - 2))), PAL.au);
      c.globalAlpha = 1;
      break;
    }
  }
  c.restore();
}

/** Draws a block at its own x,y (cells * cellPx). Supports cellPx 12, 16, 24 (others work too). */
export function drawBlock(ctx: Ctx, block: Block, cellPx: number, tick: number, state: BlockState = {}) {
  const W = block.w * cellPx, H = block.h * cellPx;
  const util = clamp(state.util ?? 0.5, 0, 1);
  const art = getArt(block, cellPx, block.kind === 'memctl' ? facingFor(block, state) : 'top');
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.translate(block.x * cellPx, block.y * cellPx);
  ctx.drawImage(art.cv, 0, 0);
  animate(ctx, art, W, H, tick, util);
  // activity LED, top-right
  const led = util > 0.66 ? PAL.good : util > 0.33 ? PAL.warn : util > 0.04 ? PAL.heat3 : PAL.ink1;
  R(ctx, W - 4, 2, 2, 2, PAL.void); R(ctx, W - 4, 2, 1, 1, led); R(ctx, W - 3, 2, 1, 2, shade(led, -0.25)); R(ctx, W - 4, 3, 1, 1, shade(led, -0.25));
  // temperature tint
  if (state.tempC !== undefined && state.tempC > 60) {
    const lv = clamp((state.tempC - 60) / 55, 0, 1);
    const col = lv > 0.66 ? PAL.heat4 : lv > 0.33 ? PAL.heat3 : PAL.heat2;
    ctx.globalAlpha = 0.6;
    ctx.fillStyle = ditherPattern(ctx, col, lv > 0.7 ? 'q3' : lv > 0.35 ? 'q2' : 'q1');
    ctx.fillRect(1, 1, W - 2, H - 2);
    ctx.globalAlpha = 1;
  }
  if (state.invalid) {
    const blink = (Math.floor(tick / 24) & 1) === 0;
    ctx.globalAlpha = blink ? 0.75 : 0.45;
    ctx.fillStyle = ditherPattern(ctx, PAL.bad, 'diag');
    ctx.fillRect(1, 1, W - 2, H - 2);
    ctx.globalAlpha = 1;
    R(ctx, -1, -1, W + 2, 1, PAL.bad); R(ctx, -1, H, W + 2, 1, PAL.bad); R(ctx, -1, 0, 1, H, PAL.bad); R(ctx, W, 0, 1, H, PAL.bad);
    R(ctx, 0, 0, W, 1, shade(PAL.bad, 0.3)); R(ctx, 0, H - 1, W, 1, shade(PAL.bad, 0.3)); R(ctx, 0, 0, 1, H, shade(PAL.bad, 0.3)); R(ctx, W - 1, 0, 1, H, shade(PAL.bad, 0.3));
  }
  if (state.selected) {
    const pulse = (Math.floor(tick / 18) & 1) === 0;
    const o = pulse ? PAL.white : PAL.auHi;
    R(ctx, -1, -1, W + 2, 1, PAL.au); R(ctx, -1, H, W + 2, 1, PAL.au); R(ctx, -1, 0, 1, H, PAL.au); R(ctx, W, 0, 1, H, PAL.au);
    R(ctx, 0, 0, W, 1, o); R(ctx, 0, H - 1, W, 1, o); R(ctx, 0, 0, 1, H, o); R(ctx, W - 1, 0, 1, H, o);
    const k = 3;
    for (const [cx, cy, sx, sy] of [[-2, -2, 1, 1], [W + 1, -2, -1, 1], [-2, H + 1, 1, -1], [W + 1, H + 1, -1, -1]] as const) {
      R(ctx, sx > 0 ? cx : cx - k + 1, cy, k, 1, PAL.white); R(ctx, cx, sy > 0 ? cy : cy - k + 1, 1, k, PAL.white);
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// LINKS
// ---------------------------------------------------------------------------
export function linkThickness(lanes: number): number {
  return clamp(2 + Math.round(Math.log2(Math.max(1, lanes))), 2, 8);
}

/** L-shaped route (horizontal first, then vertical) from block centre to block centre. */
export function drawLink(ctx: Ctx, link: Link, from: Block, to: Block, cellPx: number, tick: number, util = 0.5) {
  const ax = Math.floor((from.x + from.w / 2) * cellPx), ay = Math.floor((from.y + from.h / 2) * cellPx);
  const bx = Math.floor((to.x + to.w / 2) * cellPx), by = Math.floor((to.y + to.h / 2) * cellPx);
  const th = linkThickness(link.lanes), hf = Math.floor(th / 2);
  const t = tick / 60;
  const u = clamp(util, 0, 1);
  const optical = link.medium === 'optical';
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  const hx0 = Math.min(ax, bx) - hf, hx1 = Math.max(ax, bx) + (th - hf);
  const vy0 = Math.min(ay, by) - hf, vy1 = Math.max(ay, by) + (th - hf);
  const layer = (grow: number, col: string, alpha = 1) => {
    ctx.globalAlpha = alpha; ctx.fillStyle = col;
    ctx.fillRect(hx0 - grow, ay - hf - grow, hx1 - hx0 + grow * 2, th + grow * 2);
    ctx.fillRect(bx - hf - grow, vy0 - grow, th + grow * 2, vy1 - vy0 + grow * 2);
    ctx.globalAlpha = 1;
  };
  const dx = Math.sign(bx - ax) || 1, dy = Math.sign(by - ay) || 1;
  const L1 = Math.abs(bx - ax), L2 = Math.abs(by - ay), L = L1 + L2;
  if (optical) {
    const pulse = 0.5 + 0.5 * Math.sin(t * 3);
    layer(3, PAL.teal, 0.1 + 0.06 * pulse);
    layer(2, PAL.teal, 0.18 + 0.06 * pulse);
    layer(1, PAL.void);
    layer(0, PAL.volt0);
    // core
    const cth = Math.max(1, th - 2), ch = Math.floor(cth / 2);
    ctx.fillStyle = PAL.teal;
    ctx.fillRect(Math.min(ax, bx) - ch, ay - ch, L1 + cth, cth);
    ctx.fillRect(bx - ch, Math.min(ay, by) - ch, cth, L2 + cth);
    ctx.fillStyle = PAL.tealHi; ctx.globalAlpha = 0.7;
    ctx.fillRect(Math.min(ax, bx) - ch, ay - ch, L1 + cth, 1);
    ctx.fillRect(bx - ch, Math.min(ay, by) - ch, 1, L2 + cth);
    ctx.globalAlpha = 1;
  } else {
    layer(1, PAL.void);
    layer(0, PAL.cu2);
    // top/left highlight and bottom/right shade
    ctx.fillStyle = PAL.cu3;
    ctx.fillRect(hx0, ay - hf, hx1 - hx0, 1); ctx.fillRect(bx - hf, vy0, 1, vy1 - vy0);
    ctx.fillStyle = PAL.cu1;
    ctx.fillRect(hx0, ay - hf + th - 1, hx1 - hx0, 1); ctx.fillRect(bx - hf + th - 1, vy0, 1, vy1 - vy0);
    // lane separators for fat buses
    if (th >= 5) {
      ctx.fillStyle = PAL.cu1;
      for (let i = hx0 + 2; i < hx1; i += 4) ctx.fillRect(i, ay - hf + 1, 1, th - 2);
      for (let j = vy0 + 2; j < vy1; j += 4) ctx.fillRect(bx - hf + 1, j, th - 2, 1);
    }
  }
  // packets
  if (L > 0) {
    const n = Math.max(1, Math.round(L / (optical ? 20 : 14)));
    const speed = (optical ? 55 : 22) * (0.4 + 0.9 * u);
    const shown = Math.max(1, Math.ceil(n * (0.25 + 0.75 * u)));
    const pl = optical ? 5 : 2, pth = Math.max(1, th - 2);
    for (let k = 0; k < shown; k++) {
      const s = (((t * speed + (k * L) / n) % L) + L) % L;
      let px: number, py: number, horiz: boolean;
      if (s < L1) { px = ax + dx * s; py = ay; horiz = true; } else { px = bx; py = ay + dy * (s - L1); horiz = false; }
      const hw = Math.floor(pth / 2);
      const col = optical ? PAL.white : PAL.auHi;
      const body = optical ? PAL.tealHi : PAL.au;
      if (horiz) {
        const x0 = dx > 0 ? Math.floor(px) - pl + 1 : Math.floor(px);
        ctx.fillStyle = body; ctx.fillRect(x0, ay - hw, pl, pth);
        ctx.fillStyle = col; ctx.fillRect(dx > 0 ? x0 + pl - 1 : x0, ay - hw, 1, pth);
      } else {
        const y0 = dy > 0 ? Math.floor(py) - pl + 1 : Math.floor(py);
        ctx.fillStyle = body; ctx.fillRect(bx - hw, y0, pth, pl);
        ctx.fillStyle = col; ctx.fillRect(bx - hw, dy > 0 ? y0 + pl - 1 : y0, pth, 1);
      }
    }
  }
  // end caps (vias)
  for (const [x, y] of [[ax, ay], [bx, by]] as const) {
    const s = th + 2, h = Math.floor(s / 2);
    ctx.fillStyle = PAL.void; ctx.fillRect(x - h - 1, y - h - 1, s + 2, s + 2);
    ctx.fillStyle = optical ? PAL.teal : PAL.au; ctx.fillRect(x - h, y - h, s, s);
    ctx.fillStyle = optical ? PAL.tealHi : PAL.auHi; ctx.fillRect(x - h, y - h, s, 1); ctx.fillRect(x - h, y - h, 1, s);
    ctx.fillStyle = optical ? PAL.volt0 : PAL.cu1; ctx.fillRect(x - h + 1, y - h + 1, s - 2, s - 2);
    ctx.fillStyle = optical ? PAL.tealHi : PAL.cu3; ctx.fillRect(x, y, 1, 1);
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// DIE BACKGROUND
// ---------------------------------------------------------------------------
export function drawDieBackground(ctx: Ctx, dieW: number, dieH: number, cellPx: number) {
  const W = dieW * cellPx, H = dieH * cellPx;
  const cv = cachedSprite(`die|${dieW}x${dieH}|${cellPx}`, () => {
    const cv = makeCanvas(W, H); const c = cv.getContext('2d')!;
    // substrate: three close dark tones with deterministic grain
    R(c, 0, 0, W, H, PAL.bg0);
    const tones = [PAL.bg0, PAL.bg0, PAL.bg0, PAL.bg1, shade(PAL.bg0, 0.12), shade(PAL.bg0, -0.2)];
    for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
      const h = ihash(x * 73856093 ^ y * 19349663);
      const v = tones[h % tones.length]!;
      if (v !== PAL.bg0) R(c, x, y, h & 0x100 ? 2 : 1, 1, v);
    }
    // faint metal-layer routing lines
    for (let y = 3; y < H; y += 6) { c.globalAlpha = 0.25; R(c, 0, y, W, 1, PAL.bg2); c.globalAlpha = 1; }
    // cell grid: dotted at cell corners, lines every cell, stronger every 4
    for (let i = 0; i <= dieW; i++) {
      const x = Math.min(W - 1, i * cellPx);
      c.globalAlpha = i % 4 === 0 ? 0.9 : 0.45;
      R(c, x, 0, 1, H, i % 4 === 0 ? PAL.bg3 : PAL.bg2);
    }
    for (let j = 0; j <= dieH; j++) {
      const y = Math.min(H - 1, j * cellPx);
      c.globalAlpha = j % 4 === 0 ? 0.9 : 0.45;
      R(c, 0, y, W, 1, j % 4 === 0 ? PAL.bg3 : PAL.bg2);
    }
    c.globalAlpha = 1;
    for (let j = 0; j <= dieH; j++) for (let i = 0; i <= dieW; i++) R(c, Math.min(W - 2, i * cellPx), Math.min(H - 2, j * cellPx), 2, 2, (i % 4 === 0 && j % 4 === 0) ? PAL.ink1 : PAL.bg3);
    // pad ring: little pads around the perimeter (inside the die edge), gold with dark pocket
    const pad = (x: number, y: number, w: number, h: number) => { R(c, x - 1, y - 1, w + 2, h + 2, PAL.void); R(c, x, y, w, h, PAL.cu1); R(c, x, y, w, 1, PAL.cu2); };
    const pp = Math.max(6, Math.round(cellPx / 2));
    for (let x = pp; x < W - pp - 2; x += pp) { pad(x, 3, 3, 2); pad(x, H - 5, 3, 2); }
    for (let y = pp; y < H - pp - 2; y += pp) { pad(3, y, 2, 3); pad(W - 5, y, 2, 3); }
    // seal ring + scribe line
    R(c, 0, 0, W, 1, PAL.void); R(c, 0, H - 1, W, 1, PAL.void); R(c, 0, 0, 1, H, PAL.void); R(c, W - 1, 0, 1, H, PAL.void);
    const seal = PAL.cu1;
    R(c, 1, 1, W - 2, 1, seal); R(c, 1, H - 2, W - 2, 1, seal); R(c, 1, 1, 1, H - 2, seal); R(c, W - 2, 1, 1, H - 2, seal);
    c.globalAlpha = 0.6;
    for (let x = 2; x < W - 2; x += 4) { R(c, x, 2, 2, 1, PAL.cu2); R(c, x, H - 3, 2, 1, PAL.cu2); }
    for (let y = 2; y < H - 2; y += 4) { R(c, 2, y, 1, 2, PAL.cu2); R(c, W - 3, y, 1, 2, PAL.cu2); }
    c.globalAlpha = 1;
    // corner alignment marks
    for (const [cx, cy] of [[8, 8], [W - 9, 8], [8, H - 9], [W - 9, H - 9]] as const) { R(c, cx - 3, cy, 7, 1, PAL.ink1); R(c, cx, cy - 3, 1, 7, PAL.ink1); R(c, cx, cy, 1, 1, PAL.au); }
    // chamfered corner (die notch) top-left
    R(c, 0, 0, 1, 1, PAL.void);
    return cv;
  });
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(cv, 0, 0);
}

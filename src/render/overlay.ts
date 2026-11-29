/** Per-cell heat-map overlays with ordered dithering between quantised ramp steps, plus a legend. */
import { PAL, hex2rgb } from './palette';
import { drawText } from './font';
import { makeCanvas } from './sprite';

type Ctx = CanvasRenderingContext2D;
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const STEPS = 7;

const colorMemo = new Map<string, [number, number, number]>();
function parse(col: string): [number, number, number] {
  let v = colorMemo.get(col);
  if (v) return v;
  if (col.startsWith('#')) v = hex2rgb(col);
  else {
    const m = col.match(/[\d.]+/g) ?? ['0', '0', '0'];
    v = [Number(m[0]), Number(m[1]), Number(m[2])];
  }
  colorMemo.set(col, v);
  return v;
}

interface CacheEntry { sig: string; ramp: unknown; cv: HTMLCanvasElement }
const cache = new WeakMap<Float32Array, CacheEntry>();

/**
 * Draws a heat-map for a w*h row-major grid. Each cell is cellPx square at (0,0)-origin world coords.
 * Between the STEPS quantised ramp colours a 4x4 Bayer dither blends neighbouring steps.
 */
export function drawOverlay(ctx: Ctx, values: Float32Array, w: number, h: number, cellPx: number, ramp: (t: number) => string, min: number, max: number, alpha: number) {
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum = (sum * 31 + Math.round(values[i]! * 64)) | 0;
  const sig = `${w}x${h}|${cellPx}|${min}|${max}|${sum}`;
  let e = cache.get(values);
  if (!e || e.sig !== sig || e.ramp !== ramp) {
    const W = w * cellPx, H = h * cellPx;
    const cv = e?.cv && e.cv.width === W && e.cv.height === H ? e.cv : makeCanvas(W, H);
    const c = cv.getContext('2d')!;
    const img = c.createImageData(W, H);
    const d = img.data;
    const span = max - min || 1;
    const lut: Array<[number, number, number]> = [];
    for (let k = 0; k <= STEPS; k++) lut.push(parse(ramp(Math.min(1, (k + 0.001) / STEPS))));
    for (let cy = 0; cy < h; cy++) for (let cx = 0; cx < w; cx++) {
      const t = Math.max(0, Math.min(1, (values[cy * w + cx]! - min) / span));
      const f = t * STEPS;
      const lo = Math.min(STEPS - 1, Math.floor(f));
      const frac = f - lo;
      const A = lut[lo]!, B = lut[lo + 1]!;
      for (let py = 0; py < cellPx; py++) for (let px = 0; px < cellPx; px++) {
        const X = cx * cellPx + px, Y = cy * cellPx + py;
        const useB = frac > (BAYER4[(Y & 3) * 4 + (X & 3)]! + 0.5) / 16;
        const col = useB ? B : A;
        const o = (Y * W + X) * 4;
        d[o] = col[0]; d[o + 1] = col[1]; d[o + 2] = col[2]; d[o + 3] = 255;
      }
    }
    c.putImageData(img, 0, 0);
    e = { sig, ramp, cv };
    cache.set(values, e);
  }
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.globalAlpha = alpha;
  ctx.drawImage(e.cv, 0, 0);
  ctx.restore();
}

export interface LegendOpts {
  label?: string;
  /** Formats the min/max numbers. */
  format?: (v: number) => string;
  /** Width of the bar in px (default 64). */
  width?: number;
}

/** Small horizontal legend: dithered gradient bar, framed, with min/max numbers. Returns its size. */
export function drawLegend(ctx: Ctx, x: number, y: number, ramp: (t: number) => string, min: number, max: number, opts: LegendOpts = {}): { w: number; h: number } {
  const fmt = opts.format ?? ((v: number) => String(Math.round(v)));
  const bw = opts.width ?? 64, bh = 6;
  const lab = opts.label ?? '';
  const th = lab ? 9 : 0;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = PAL.void;
  ctx.fillRect(x - 2, y - 2, bw + 4, bh + 4 + 9 + th);
  ctx.fillStyle = PAL.ink1;
  ctx.fillRect(x - 1, y - 1 + 0, bw + 2, bh + 2);
  if (lab) drawText(ctx, lab, x, y, { color: PAL.ink4 });
  const by = y + th;
  for (let i = 0; i < bw; i++) {
    const f = (i / bw) * STEPS, lo = Math.min(STEPS - 1, Math.floor(f)), frac = f - lo;
    const A = ramp(Math.min(1, (lo + 0.001) / STEPS)), B = ramp(Math.min(1, (lo + 1.001) / STEPS));
    for (let j = 0; j < bh; j++) {
      ctx.fillStyle = frac > (BAYER4[(j & 3) * 4 + (i & 3)]! + 0.5) / 16 ? B : A;
      ctx.fillRect(x + i, by + j, 1, 1);
    }
  }
  ctx.fillStyle = PAL.ink1;
  ctx.fillRect(x - 1, by - 1, bw + 2, 1); ctx.fillRect(x - 1, by + bh, bw + 2, 1); ctx.fillRect(x - 1, by, 1, bh); ctx.fillRect(x + bw, by, 1, bh);
  drawText(ctx, fmt(min), x, by + bh + 2, { color: PAL.ink3 });
  drawText(ctx, fmt(max), x + bw, by + bh + 2, { color: PAL.ink3, align: 'right' });
  ctx.restore();
  return { w: bw + 4, h: bh + 4 + 9 + th };
}

/**
 * Image-processing workloads: convolution, resampling, colour conversion, thresholding,
 * alpha blending and histogram equalisation, all on procedurally generated RGBA test images.
 *
 * Every workload really computes its output on typed arrays and is checked against an
 * independent double-precision implementation. Images are 8-bit RGBA on the way in and out;
 * the working precision decides how the arithmetic in between is done (fp32, fp16 rounding,
 * or int8 fixed-point), and how many bytes the memory trace sees per channel.
 *
 * Common structure (see matmul.ts): an `account()` helper reports regions, operation counts
 * and parallel structure for run() and count() alike, so the two cannot drift apart.
 * Memory is reported only when the probe is tracing.
 *
 * Validation tolerances are in 8-bit output levels (max absolute difference, RGBA):
 *   fp32 1 (a result that falls on a rounding boundary may land one level apart),
 *   fp16 2 (half-precision weights and results), int8 3-4 (fixed-point kernels and weights).
 */
import type { Precision } from '../../sim/types';
import { makeRng } from '../../sim/rng';
import { BYTES, isInteger, roundArray, roundTo } from '../precision';
import type { ParamSpec, Probe, RealWorkload, Validation } from '../types';

// ---------------------------------------------------------------------------------------------
// Shared constants and helpers
// ---------------------------------------------------------------------------------------------

/** Convolution and resampling work on tiles of this many pixels per edge. */
const TILE = 32;
/** Streaming workloads work on chunks of this many consecutive pixels. */
const CHUNK = 256;
/** Largest image (in pixels) that is really computed and checked. */
const EXEC_PIXELS = 1 << 20;
/** Largest image (in pixels) whose memory accesses are traced (128 x 128). */
const TRACE_PIXELS = 1 << 14;

const DIMS = [64, 128, 256, 512, 1024, 2048, 4096];

export type ImagePattern = 'scene' | 'noise' | 'checker' | 'text-like';

const PATTERN_CHOICES = [
  { value: 'scene', label: 'Scene (sky, shapes, texture)' },
  { value: 'noise', label: 'Noise' },
  { value: 'checker', label: 'Checkerboard' },
  { value: 'text-like', label: 'Text-like (sharp edges)' },
];

const dimParams = (): ParamSpec[] => [
  { key: 'width', label: 'Width', help: 'Image width in pixels. Only about a million pixels are really computed; the rest is counted.', kind: 'int', values: DIMS, default: 512 },
  { key: 'height', label: 'Height', help: 'Image height in pixels.', kind: 'int', values: DIMS, default: 512 },
];

const patternParam = (key = 'pattern', label = 'Image'): ParamSpec => ({
  key,
  label,
  help: 'Which generated test image is processed. Sharp edges and noise stress data-dependent steps; smooth scenes do not.',
  kind: 'choice',
  choices: PATTERN_CHOICES,
  default: key === 'pattern' ? 'scene' : 'checker',
});

/** Shrink w x h (keeping the aspect ratio) until w * h * growth <= maxPx. */
function fitDims(w: number, h: number, maxPx: number, minDim: number, growth = 1): [number, number] {
  const area = w * h * growth;
  if (area <= maxPx) return [w, h];
  const f = Math.sqrt(maxPx / area);
  return [Math.max(minDim, Math.floor(w * f)), Math.max(minDim, Math.floor(h * f))];
}

const clampi = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Max absolute difference in output levels against the reference. */
function validateLevels(out: ArrayLike<number>, ref: ArrayLike<number>, tol: number): Validation {
  if (out.length !== ref.length) {
    return { pass: false, maxError: Infinity, meanError: Infinity, tolerance: tol, detail: 'Output has the wrong size.' };
  }
  let max = 0;
  let sum = 0;
  for (let i = 0; i < ref.length; i++) {
    const e = Math.abs(out[i] - ref[i]);
    if (e > max) max = e;
    sum += e;
  }
  const pass = Number.isFinite(max) && max <= tol;
  return {
    pass,
    maxError: max,
    meanError: ref.length ? sum / ref.length : 0,
    tolerance: tol,
    detail: `max difference ${max} level${max === 1 ? '' : 's'} ${pass ? 'within' : 'exceeds'} ${tol}`,
  };
}

const levelTol = (p: Precision, t: { fp32: number; fp16: number; int8: number }): number =>
  p === 'fp16' ? t.fp16 : isInteger(p) ? t.int8 : t.fp32;

/** Fast integer hash to [0, 1). */
function hash2(x: number, y: number, s: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(s | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// ---------------------------------------------------------------------------------------------
// Test image generator
// ---------------------------------------------------------------------------------------------

/** Deterministic RGBA test image. */
export function testImage(width: number, height: number, seed: number, pattern: ImagePattern | string): Uint8ClampedArray {
  const img = new Uint8ClampedArray(width * height * 4);
  const m = Math.min(width, height);
  const rng = makeRng(seed * 7919 + 13);
  if (pattern === 'noise') {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4;
        img[o] = hash2(x, y, seed * 4) * 256;
        img[o + 1] = hash2(x, y, seed * 4 + 1) * 256;
        img[o + 2] = hash2(x, y, seed * 4 + 2) * 256;
        img[o + 3] = 255;
      }
    }
  } else if (pattern === 'checker') {
    const cell = Math.max(2, Math.round(m / 16));
    const c1 = [rng.int(170, 255), rng.int(170, 255), rng.int(170, 255)];
    const c2 = [rng.int(0, 90), rng.int(0, 90), rng.int(0, 90)];
    for (let y = 0; y < height; y++) {
      const ry = Math.floor(y / cell);
      for (let x = 0; x < width; x++) {
        const c = (ry + Math.floor(x / cell)) & 1 ? c1 : c2;
        const o = (y * width + x) * 4;
        img[o] = c[0];
        img[o + 1] = c[1];
        img[o + 2] = c[2];
        img[o + 3] = 255;
      }
    }
  } else if (pattern === 'text-like') {
    const paper = [rng.int(225, 250), rng.int(225, 250), rng.int(215, 245)];
    const ink = [rng.int(5, 40), rng.int(5, 40), rng.int(5, 40)];
    for (let i = 0; i < width * height; i++) {
      img[i * 4] = paper[0];
      img[i * 4 + 1] = paper[1];
      img[i * 4 + 2] = paper[2];
      img[i * 4 + 3] = 255;
    }
    const fill = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = Math.max(0, y0); y < Math.min(height, y1); y++) {
        for (let x = Math.max(0, x0); x < Math.min(width, x1); x++) {
          const o = (y * width + x) * 4;
          img[o] = ink[0];
          img[o + 1] = ink[1];
          img[o + 2] = ink[2];
        }
      }
    };
    const lh = Math.max(8, Math.round(height / 28));
    const gw = Math.max(4, Math.round(lh * 0.6));
    const th = Math.max(1, Math.round(lh / 8));
    for (let ly = Math.round(lh * 0.5); ly + lh < height; ly += lh + Math.max(2, lh >> 1)) {
      for (let gx = Math.round(gw * 0.5); gx + gw < width; gx += gw + Math.max(1, gw >> 2)) {
        if (rng.next() < 0.15) continue;
        const strokes = rng.int(2, 4);
        for (let s = 0; s < strokes; s++) {
          switch (rng.int(0, 5)) {
            case 0: fill(gx, ly, gx + th, ly + lh); break;
            case 1: fill(gx + gw - th, ly, gx + gw, ly + lh); break;
            case 2: fill(gx + (gw >> 1), ly, gx + (gw >> 1) + th, ly + lh); break;
            case 3: fill(gx, ly, gx + gw, ly + th); break;
            case 4: fill(gx, ly + (lh >> 1), gx + gw, ly + (lh >> 1) + th); break;
            default: fill(gx, ly + lh - th, gx + gw, ly + lh); break;
          }
        }
      }
    }
  } else {
    // 'scene': gradient sky, ground, shaded spheres, striped boxes, fine texture everywhere.
    const horizon = height * 0.65;
    const tint = rng.next();
    const circles = Array.from({ length: 4 }, () => ({
      cx: rng.next() * width,
      cy: (0.25 + 0.5 * rng.next()) * height,
      r: (0.07 + 0.13 * rng.next()) * m,
      col: [rng.int(60, 255), rng.int(60, 255), rng.int(60, 255)],
    }));
    const rects = Array.from({ length: 2 }, () => {
      const x0 = rng.next() * width * 0.7;
      const y0 = (0.35 + 0.4 * rng.next()) * height;
      return { x0, y0, x1: x0 + (0.1 + 0.2 * rng.next()) * width, y1: y0 + (0.08 + 0.15 * rng.next()) * height, col: [rng.int(80, 255), rng.int(40, 200), rng.int(40, 200)] };
    });
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let r: number;
        let g: number;
        let b: number;
        if (y < horizon) {
          const t = y / horizon;
          r = 50 + (170 + 60 * tint) * t * t;
          g = 100 + 90 * t;
          b = 210 - 50 * t;
        } else {
          const t = (y - horizon) / Math.max(1, height - horizon);
          r = 70 - 30 * t;
          g = 120 - 40 * t;
          b = 50 - 20 * t;
        }
        for (let i = 0; i < rects.length; i++) {
          const q = rects[i];
          if (x >= q.x0 && x < q.x1 && y >= q.y0 && y < q.y1) {
            const k = (x >> 2) & 1 ? 0.8 : 1;
            r = q.col[0] * k;
            g = q.col[1] * k;
            b = q.col[2] * k;
          }
        }
        for (let i = 0; i < circles.length; i++) {
          const c = circles[i];
          const dx = (x - c.cx) / c.r;
          const dy = (y - c.cy) / c.r;
          const d2 = dx * dx + dy * dy;
          if (d2 < 1) {
            const nz = Math.sqrt(1 - d2);
            const shade = 0.25 + 0.75 * Math.max(0, -0.5 * dx - 0.5 * dy + 0.7 * nz);
            r = c.col[0] * shade;
            g = c.col[1] * shade;
            b = c.col[2] * shade;
          }
        }
        const tex = (hash2(x, y, seed) - 0.5) * 18;
        const o = (y * width + x) * 4;
        img[o] = r + tex;
        img[o + 1] = g + tex;
        img[o + 2] = b + tex;
        img[o + 3] = 255;
      }
    }
  }
  return img;
}

function toGrayRgba(src: ArrayLike<number>, stride: number, n: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const v = src[i * stride];
    out[i * 4] = v;
    out[i * 4 + 1] = v;
    out[i * 4 + 2] = v;
    out[i * 4 + 3] = 255;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Shared config types
// ---------------------------------------------------------------------------------------------

interface BaseCfg extends Record<string, number | string> {
  width: number;
  height: number;
  pattern: string;
}

const imageExec = <C extends BaseCfg>(cfg: C): C => {
  const [w, h] = fitDims(cfg.width, cfg.height, EXEC_PIXELS, 16);
  return w === cfg.width && h === cfg.height ? cfg : { ...cfg, width: w, height: h };
};
const imageTrace = <C extends BaseCfg>(cfg: C): C => {
  const [w, h] = fitDims(cfg.width, cfg.height, TRACE_PIXELS, TILE);
  return w === cfg.width && h === cfg.height ? cfg : { ...cfg, width: w, height: h };
};

const chunksOf = (n: number) => Math.ceil(n / CHUNK);

// ---------------------------------------------------------------------------------------------
// 1. Convolution
// ---------------------------------------------------------------------------------------------

interface ConvCfg extends BaseCfg {
  kernel: string;
  mode: string;
}

interface KernelSpec {
  k: number;
  kind: 'plain' | 'sobel' | 'emboss';
  /** k x k kernel (row-major). For Sobel, the horizontal-gradient kernel. */
  full: number[];
  /** Second kernel (vertical gradient) for Sobel. */
  full2?: number[];
  /** 1-D factor when the 2-D kernel is its outer product. */
  sep?: number[];
}

function gaussian1d(k: number, sigma: number): number[] {
  const r = (k - 1) / 2;
  const w = Array.from({ length: k }, (_, i) => Math.exp(-((i - r) * (i - r)) / (2 * sigma * sigma)));
  const s = w.reduce((a, b) => a + b, 0);
  return w.map((v) => v / s);
}

const outer = (v: number[]): number[] => v.flatMap((a) => v.map((b) => a * b));

function kernelSpec(name: string): KernelSpec {
  switch (name) {
    case 'box3':
    case 'box5':
    case 'box7': {
      const k = Number(name.slice(3));
      const sep = new Array<number>(k).fill(1 / k);
      return { k, kind: 'plain', sep, full: outer(sep) };
    }
    case 'gauss5': {
      const sep = gaussian1d(5, 1.0);
      return { k: 5, kind: 'plain', sep, full: outer(sep) };
    }
    case 'gauss9': {
      const sep = gaussian1d(9, 2.0);
      return { k: 9, kind: 'plain', sep, full: outer(sep) };
    }
    case 'sharpen':
      return { k: 3, kind: 'plain', full: [0, -1, 0, -1, 5, -1, 0, -1, 0] };
    case 'sobel':
      return { k: 3, kind: 'sobel', full: [-1, 0, 1, -2, 0, 2, -1, 0, 1], full2: [-1, -2, -1, 0, 0, 0, 1, 2, 1] };
    default:
      return { k: 3, kind: 'emboss', full: [-2, -1, 0, -1, 1, 1, 0, 1, 2] };
  }
}

const isSeparable = (cfg: ConvCfg): boolean => cfg.mode === 'separable' && !!kernelSpec(cfg.kernel).sep;

function convAccount(cfg: ConvCfg, precision: Precision, probe: Probe) {
  const n = cfg.width * cfg.height;
  const bytes = n * 4 * BYTES[precision];
  const spec = kernelSpec(cfg.kernel);
  const sep = isSeparable(cfg);
  const regions = {
    src: probe.region('source', bytes),
    tmp: sep ? probe.region('intermediate', bytes) : -1,
    dst: probe.region('result', bytes),
  };
  const taps = sep ? 2 * spec.k : spec.kind === 'sobel' ? 2 * spec.k * spec.k : spec.k * spec.k;
  const extra = sep ? 2 : (spec.kind === 'sobel' ? 3 : spec.kind === 'emboss' ? 1 : 0) + 1;
  // Three colour channels are filtered; alpha is carried through.
  probe.ops('vec', n * 3 * (taps + extra));
  probe.ops('alu', n * 3 * (sep ? 4 : spec.k + 1));
  probe.tasks(Math.ceil(cfg.width / TILE) * Math.ceil(cfg.height / TILE));
  probe.ilp(sep ? 4 : 6);
  return regions;
}

/** Fixed-point weights: the largest power-of-two scale that keeps every weight in int8. */
function fixedPoint(w: number[]): { w: Float64Array; scale: number } {
  let peak = 0;
  for (const v of w) peak = Math.max(peak, Math.abs(v));
  let shift = 0;
  while (peak * 2 ** (shift + 1) <= 127 && shift < 20) shift++;
  const f = 2 ** shift;
  return { w: Float64Array.from(w, (v) => Math.round(v * f)), scale: 1 / f };
}

function prepWeights(w: number[], precision: Precision): { w: Float64Array; scale: number } {
  if (isInteger(precision)) return fixedPoint(w);
  return { w: Float64Array.from(roundArray(w, precision)), scale: 1 };
}

type Plane = Float32Array | Uint8ClampedArray;

function rowFull(P: Uint8Array, PW: number, w: Float64Array, k: number, y: number, x0: number, x1: number, F: Float32Array, W: number, scale: number, bias: number): void {
  for (let x = x0; x < x1; x++) {
    const o = (y * W + x) * 4;
    for (let c = 0; c < 3; c++) {
      let acc = 0;
      for (let ky = 0; ky < k; ky++) {
        let idx = ((y + ky) * PW + x) * 4 + c;
        const kb = ky * k;
        for (let kx = 0; kx < k; kx++, idx += 4) acc += P[idx] * w[kb + kx];
      }
      F[o + c] = acc * scale + bias;
    }
  }
}

function rowSobel(P: Uint8Array, PW: number, w: Float64Array, w2: Float64Array, k: number, y: number, x0: number, x1: number, F: Float32Array, W: number, scale: number): void {
  for (let x = x0; x < x1; x++) {
    const o = (y * W + x) * 4;
    for (let c = 0; c < 3; c++) {
      let a = 0;
      let b = 0;
      for (let ky = 0; ky < k; ky++) {
        let idx = ((y + ky) * PW + x) * 4 + c;
        const kb = ky * k;
        for (let kx = 0; kx < k; kx++, idx += 4) {
          const p = P[idx];
          a += p * w[kb + kx];
          b += p * w2[kb + kx];
        }
      }
      F[o + c] = Math.sqrt(a * a + b * b) * scale;
    }
  }
}

/** Horizontal pass of a separable kernel; P is the edge-padded source. */
function rowH(P: Uint8Array, PW: number, w: Float64Array, k: number, y: number, r: number, x0: number, x1: number, T: Plane, W: number, scale: number): void {
  for (let x = x0; x < x1; x++) {
    const o = (y * W + x) * 4;
    for (let c = 0; c < 3; c++) {
      let acc = 0;
      let idx = ((y + r) * PW + x) * 4 + c;
      for (let kx = 0; kx < k; kx++, idx += 4) acc += P[idx] * w[kx];
      T[o + c] = acc * scale;
    }
  }
}

/** Vertical pass: `rows` holds the byte offset of each of the k (edge-clamped) source rows. */
function rowV(T: Plane, rows: Int32Array, w: Float64Array, k: number, x0: number, x1: number, F: Float32Array, outRow: number, scale: number): void {
  for (let x = x0; x < x1; x++) {
    const o = outRow + x * 4;
    for (let c = 0; c < 3; c++) {
      let acc = 0;
      for (let ky = 0; ky < k; ky++) acc += T[rows[ky] + x * 4 + c] * w[ky];
      F[o + c] = acc * scale;
    }
  }
}

function pad(src: Uint8ClampedArray, W: number, H: number, r: number): { P: Uint8Array; PW: number } {
  const PW = W + 2 * r;
  const P = new Uint8Array(PW * (H + 2 * r) * 4);
  for (let py = 0; py < H + 2 * r; py++) {
    const sy = clampi(py - r, 0, H - 1);
    for (let px = 0; px < PW; px++) {
      const sx = clampi(px - r, 0, W - 1);
      const o = (py * PW + px) * 4;
      const s = (sy * W + sx) * 4;
      P[o] = src[s];
      P[o + 1] = src[s + 1];
      P[o + 2] = src[s + 2];
      P[o + 3] = src[s + 3];
    }
  }
  return { P, PW };
}

function finish(F: Float32Array, src: Uint8ClampedArray | null, precision: Precision): Uint8ClampedArray {
  const G = precision === 'fp16' ? roundArray(F, 'fp16') : F;
  const out = new Uint8ClampedArray(F.length);
  for (let i = 0; i < out.length; i++) out[i] = G[i];
  if (src) for (let i = 3; i < out.length; i += 4) out[i] = src[i];
  return out;
}

export const convolve: RealWorkload<ConvCfg, Uint8ClampedArray, Uint8ClampedArray> = {
  id: 'convolve',
  name: 'Image convolution',
  family: 'image',
  version: 1,
  description:
    'Slides a small kernel (blur, sharpen, edge detection, emboss) over every pixel of an image, in 32 x 32 tiles. Each output needs k x k multiply-accumulates over rows of neighbours, so it stresses vector throughput and how well a few image rows stay in cache; a separable kernel trades arithmetic for an extra memory pass.',
  unit: 'image',
  floatingPoint: true,
  // Tiles and kernels keep their size as the image grows; only the amount of work scales.
  traceStretch: () => 1,
  precisions: ['fp32', 'fp16', 'int8'],
  params: [
    ...dimParams(),
    patternParam(),
    {
      key: 'kernel',
      label: 'Kernel',
      help: 'The filter: box and Gaussian blurs of increasing size, sharpen, Sobel edge magnitude, or emboss. Larger kernels do more arithmetic per pixel.',
      kind: 'choice',
      choices: [
        { value: 'box3', label: 'Box blur 3x3' },
        { value: 'box5', label: 'Box blur 5x5' },
        { value: 'box7', label: 'Box blur 7x7' },
        { value: 'gauss5', label: 'Gaussian 5x5' },
        { value: 'gauss9', label: 'Gaussian 9x9' },
        { value: 'sharpen', label: 'Sharpen' },
        { value: 'sobel', label: 'Sobel edges' },
        { value: 'emboss', label: 'Emboss' },
      ],
      default: 'gauss5',
    },
    {
      key: 'mode',
      label: 'Method',
      help: 'Separable runs two 1-D passes (2k taps per pixel, but an extra pass through memory). Applies to box and Gaussian only; other kernels always run in full.',
      kind: 'choice',
      choices: [
        { value: 'full', label: 'Full 2-D' },
        { value: 'separable', label: 'Separable (2 passes)' },
      ],
      default: 'full',
    },
  ],

  generateInput: (cfg, seed) => testImage(cfg.width, cfg.height, seed, cfg.pattern),
  execConfig: imageExec,
  traceConfig: imageTrace,
  count: (cfg, precision, probe) => void convAccount(cfg, precision, probe),

  run(input, cfg, precision, probe) {
    const W = cfg.width;
    const H = cfg.height;
    const reg = convAccount(cfg, precision, probe);
    const eb = BYTES[precision];
    const px = 4 * eb;
    const tr = probe.tracing;
    const spec = kernelSpec(cfg.kernel);
    const k = spec.k;
    const r = (k - 1) >> 1;
    const { P, PW } = pad(input, W, H, r);
    const F = new Float32Array(W * H * 4);

    if (isSeparable(cfg)) {
      const { w, scale } = prepWeights(spec.sep!, precision);
      let T: Plane = isInteger(precision) ? new Uint8ClampedArray(W * H * 4) : new Float32Array(W * H * 4);
      // Pass 1: horizontal, tile by tile.
      for (let ty = 0; ty < H; ty += TILE) {
        for (let tx = 0; tx < W; tx += TILE) {
          const tw = Math.min(TILE, W - tx);
          for (let y = ty; y < Math.min(H, ty + TILE); y++) {
            rowH(P, PW, w, k, y, r, tx, tx + tw, T, W, scale);
            if (tr) {
              const xa = Math.max(0, tx - r);
              const xb = Math.min(W, tx + tw + r);
              probe.run(reg.src, (y * W + xa) * px, (xb - xa) * px, 'vec');
              probe.run(reg.tmp, (y * W + tx) * px, tw * px, 'vec');
            }
          }
        }
      }
      if (precision === 'fp16') T = roundArray(T, 'fp16') as Float32Array;
      // Pass 2: vertical, tile by tile.
      const rows = new Int32Array(k);
      for (let ty = 0; ty < H; ty += TILE) {
        for (let tx = 0; tx < W; tx += TILE) {
          const tw = Math.min(TILE, W - tx);
          for (let y = ty; y < Math.min(H, ty + TILE); y++) {
            for (let ky = 0; ky < k; ky++) rows[ky] = clampi(y + ky - r, 0, H - 1) * W * 4;
            rowV(T, rows, w, k, tx, tx + tw, F, y * W * 4, scale);
            if (tr) {
              for (let ky = 0; ky < k; ky++) probe.run(reg.tmp, (clampi(y + ky - r, 0, H - 1) * W + tx) * px, tw * px, 'vec');
              probe.run(reg.dst, (y * W + tx) * px, tw * px, 'vec');
            }
          }
        }
      }
    } else {
      const a = prepWeights(spec.full, precision);
      const b = spec.full2 ? prepWeights(spec.full2, precision) : a;
      const bias = spec.kind === 'emboss' ? 128 : 0;
      for (let ty = 0; ty < H; ty += TILE) {
        for (let tx = 0; tx < W; tx += TILE) {
          const tw = Math.min(TILE, W - tx);
          for (let y = ty; y < Math.min(H, ty + TILE); y++) {
            if (spec.kind === 'sobel') rowSobel(P, PW, a.w, b.w, k, y, tx, tx + tw, F, W, a.scale);
            else rowFull(P, PW, a.w, k, y, tx, tx + tw, F, W, a.scale, bias);
            if (tr) {
              const xa = Math.max(0, tx - r);
              const xb = Math.min(W, tx + tw + r);
              for (let ky = 0; ky < k; ky++) probe.run(reg.src, (clampi(y + ky - r, 0, H - 1) * W + xa) * px, (xb - xa) * px, 'vec');
              probe.run(reg.dst, (y * W + tx) * px, tw * px, 'vec');
            }
          }
        }
      }
    }
    return finish(F, input, precision);
  },

  reference(input, cfg) {
    const W = cfg.width;
    const H = cfg.height;
    const spec = kernelSpec(cfg.kernel);
    const k = spec.k;
    const r = (k - 1) >> 1;
    const out = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        for (let c = 0; c < 3; c++) {
          let a = 0;
          let b = 0;
          for (let ky = 0; ky < k; ky++) {
            for (let kx = 0; kx < k; kx++) {
              const p = input[(clampi(y + ky - r, 0, H - 1) * W + clampi(x + kx - r, 0, W - 1)) * 4 + c];
              a += p * spec.full[ky * k + kx];
              if (spec.full2) b += p * spec.full2[ky * k + kx];
            }
          }
          out[(y * W + x) * 4 + c] = spec.kind === 'sobel' ? Math.sqrt(a * a + b * b) : spec.kind === 'emboss' ? a + 128 : a;
        }
        out[(y * W + x) * 4 + 3] = input[(y * W + x) * 4 + 3];
      }
    }
    return out;
  },

  validate: (out, ref, p) => validateLevels(out, ref, levelTol(p, { fp32: 1, fp16: 2, int8: 4 })),

  visual(input, output, cfg) {
    return { kind: 'images', width: cfg.width, height: cfg.height, source: input, result: output, caption: `${cfg.kernel} ${isSeparable(cfg) ? 'separable' : 'full'} convolution` };
  },
};

// ---------------------------------------------------------------------------------------------
// 2. Bilinear resize
// ---------------------------------------------------------------------------------------------

interface ResizeCfg extends BaseCfg {
  scale: string;
}

const outDims = (cfg: ResizeCfg): [number, number] => {
  const s = Number(cfg.scale);
  return [Math.max(1, Math.round(cfg.width * s)), Math.max(1, Math.round(cfg.height * s))];
};

function resizeAccount(cfg: ResizeCfg, precision: Precision, probe: Probe) {
  const [ow, oh] = outDims(cfg);
  const n = ow * oh;
  const eb = BYTES[precision];
  const regions = {
    src: probe.region('source', cfg.width * cfg.height * 4 * eb),
    dst: probe.region('result', n * 4 * eb),
  };
  // One filtered RGBA sample = 4 texel fetches; coordinate maths; output conversion.
  probe.ops('tex', 4 * n);
  probe.ops('alu', 6 * n);
  probe.ops('vec', 3 * n);
  probe.tasks(Math.ceil(ow / TILE) * Math.ceil(oh / TILE));
  probe.ilp(4);
  return regions;
}

/** Taps for one axis: lower and upper source index and the fractional weight. */
function axisTaps(out: number, src: number, s: number, precision: Precision) {
  const i0 = new Int32Array(out);
  const i1 = new Int32Array(out);
  const f = new Float64Array(out);
  for (let o = 0; o < out; o++) {
    const p = clampi((o + 0.5) / s - 0.5, 0, src - 1);
    const a = Math.floor(p);
    i0[o] = a;
    i1[o] = Math.min(a + 1, src - 1);
    f[o] = isInteger(precision) ? Math.round((p - a) * 256) : p - a;
  }
  return { i0, i1, f: isInteger(precision) ? f : Float64Array.from(roundArray(f, precision)) };
}

export const resize: RealWorkload<ResizeCfg, Uint8ClampedArray, Uint8ClampedArray> = {
  id: 'resize',
  name: 'Bilinear resize',
  family: 'image',
  version: 1,
  description:
    'Resamples an image to a new size, blending the four nearest source pixels per output pixel. This is filtered texture sampling: it leans on texture units, and shrinking makes the source reads scattered while enlarging reads them in runs.',
  unit: 'image',
  floatingPoint: true,
  // Tiles and kernels keep their size as the image grows; only the amount of work scales.
  traceStretch: () => 1,
  precisions: ['fp32', 'fp16', 'int8'],
  params: [
    ...dimParams(),
    patternParam(),
    {
      key: 'scale',
      label: 'Scale',
      help: 'Output size relative to the source, per axis. Below 1 skips source pixels; above 1 makes more output than input.',
      kind: 'choice',
      choices: [
        { value: '0.25', label: '0.25x' },
        { value: '0.5', label: '0.5x' },
        { value: '2', label: '2x' },
        { value: '4', label: '4x' },
      ],
      default: '0.5',
    },
  ],

  generateInput: (cfg, seed) => testImage(cfg.width, cfg.height, seed, cfg.pattern),
  execConfig(cfg) {
    const s = Number(cfg.scale);
    const [w, h] = fitDims(cfg.width, cfg.height, EXEC_PIXELS, 16, Math.max(1, s * s));
    return w === cfg.width && h === cfg.height ? cfg : { ...cfg, width: w, height: h };
  },
  traceConfig(cfg) {
    const s = Number(cfg.scale);
    const [w, h] = fitDims(cfg.width, cfg.height, TRACE_PIXELS, 16, Math.max(1, s * s));
    return w === cfg.width && h === cfg.height ? cfg : { ...cfg, width: w, height: h };
  },
  count: (cfg, precision, probe) => void resizeAccount(cfg, precision, probe),

  run(input, cfg, precision, probe) {
    const W = cfg.width;
    const H = cfg.height;
    const s = Number(cfg.scale);
    const [ow, oh] = outDims(cfg);
    const reg = resizeAccount(cfg, precision, probe);
    const eb = BYTES[precision];
    const px = 4 * eb;
    const tr = probe.tracing;
    const ax = axisTaps(ow, W, s, precision);
    const ay = axisTaps(oh, H, s, precision);
    const int = isInteger(precision);
    const F = new Float32Array(ow * oh * 4);
    const scattered = s <= 0.5;

    for (let ty = 0; ty < oh; ty += TILE) {
      for (let tx = 0; tx < ow; tx += TILE) {
        const x1 = Math.min(ow, tx + TILE);
        for (let y = ty; y < Math.min(oh, ty + TILE); y++) {
          const r0 = ay.i0[y] * W;
          const r1 = ay.i1[y] * W;
          const fy = ay.f[y];
          for (let x = tx; x < x1; x++) {
            const a = (r0 + ax.i0[x]) * 4;
            const b = (r0 + ax.i1[x]) * 4;
            const c = (r1 + ax.i0[x]) * 4;
            const d = (r1 + ax.i1[x]) * 4;
            const fx = ax.f[x];
            const o = (y * ow + x) * 4;
            if (int) {
              for (let ch = 0; ch < 3; ch++) {
                const top = input[a + ch] * (256 - fx) + input[b + ch] * fx;
                const bot = input[c + ch] * (256 - fx) + input[d + ch] * fx;
                F[o + ch] = (top * (256 - fy) + bot * fy) / 65536;
              }
            } else {
              for (let ch = 0; ch < 3; ch++) {
                const top = input[a + ch] + (input[b + ch] - input[a + ch]) * fx;
                const bot = input[c + ch] + (input[d + ch] - input[c + ch]) * fx;
                F[o + ch] = top + (bot - top) * fy;
              }
            }
            F[o + 3] = 255;
            if (tr && scattered) {
              probe.touch(reg.src, a * eb, px, 'tex');
              probe.touch(reg.src, b * eb, px, 'tex');
              probe.touch(reg.src, c * eb, px, 'tex');
              probe.touch(reg.src, d * eb, px, 'tex');
            }
          }
          if (tr) {
            if (!scattered) {
              const xa = ax.i0[tx];
              const xb = ax.i1[x1 - 1];
              probe.run(reg.src, (r0 + xa) * px, (xb - xa + 1) * px, 'tex');
              probe.run(reg.src, (r1 + xa) * px, (xb - xa + 1) * px, 'tex');
            }
            probe.run(reg.dst, (y * ow + tx) * px, (x1 - tx) * px, 'vec');
          }
        }
      }
    }
    return finish(F, null, precision);
  },

  reference(input, cfg) {
    const W = cfg.width;
    const H = cfg.height;
    const s = Number(cfg.scale);
    const [ow, oh] = outDims(cfg);
    const out = new Uint8ClampedArray(ow * oh * 4);
    for (let y = 0; y < oh; y++) {
      const sy = Math.min(Math.max((y + 0.5) / s - 0.5, 0), H - 1);
      const y0 = Math.floor(sy);
      const y1 = Math.min(y0 + 1, H - 1);
      for (let x = 0; x < ow; x++) {
        const sx = Math.min(Math.max((x + 0.5) / s - 0.5, 0), W - 1);
        const x0 = Math.floor(sx);
        const x1 = Math.min(x0 + 1, W - 1);
        for (let c = 0; c < 3; c++) {
          const p00 = input[(y0 * W + x0) * 4 + c];
          const p10 = input[(y0 * W + x1) * 4 + c];
          const p01 = input[(y1 * W + x0) * 4 + c];
          const p11 = input[(y1 * W + x1) * 4 + c];
          const top = p00 * (1 - (sx - x0)) + p10 * (sx - x0);
          const bot = p01 * (1 - (sx - x0)) + p11 * (sx - x0);
          out[(y * ow + x) * 4 + c] = top * (1 - (sy - y0)) + bot * (sy - y0);
        }
        out[(y * ow + x) * 4 + 3] = 255;
      }
    }
    return out;
  },

  validate: (out, ref, p) => validateLevels(out, ref, levelTol(p, { fp32: 1, fp16: 2, int8: 3 })),

  visual(input, output, cfg) {
    const [ow, oh] = outDims(cfg);
    return { kind: 'images', width: cfg.width, height: cfg.height, source: input, result: output, outWidth: ow, outHeight: oh, caption: `bilinear resample x${cfg.scale}` };
  },
};

// ---------------------------------------------------------------------------------------------
// 3. Colour conversion
// ---------------------------------------------------------------------------------------------

interface ColorCfg extends BaseCfg {
  gamma: string;
}

function colorAccount(cfg: ColorCfg, precision: Precision, probe: Probe) {
  const n = cfg.width * cfg.height;
  const eb = BYTES[precision];
  const gamma = cfg.gamma === 'on';
  const regions = {
    src: probe.region('RGB', n * 4 * eb),
    lut: gamma ? probe.region('gamma table', 256 * eb) : -1,
    dst: probe.region('YCbCr', n * 4 * eb),
  };
  // 9 multiply-accumulates, 2 offsets and 3 conversions per pixel.
  probe.ops('vec', 14 * n);
  probe.ops('alu', (gamma ? 5 : 2) * n);
  probe.tasks(chunksOf(n));
  probe.ilp(8);
  return regions;
}

const gammaTable = (): Float64Array => Float64Array.from({ length: 256 }, (_, v) => 255 * Math.pow(v / 255, 1 / 2.2));

export const colorConvert: RealWorkload<ColorCfg, Uint8ClampedArray, Uint8ClampedArray> = {
  id: 'colorConvert',
  name: 'Colour conversion',
  family: 'image',
  version: 1,
  description:
    'Converts every pixel from RGB to YCbCr (optionally through a gamma lookup table first). Each pixel is independent and read once, so it is a pure streaming job limited by memory bandwidth and vector throughput, with almost no cache reuse.',
  unit: 'image',
  floatingPoint: true,
  // Tiles and kernels keep their size as the image grows; only the amount of work scales.
  traceStretch: () => 1,
  precisions: ['fp32', 'fp16', 'int8'],
  params: [
    ...dimParams(),
    patternParam(),
    {
      key: 'gamma',
      label: 'Gamma table',
      help: 'On: each channel first goes through a 256-entry gamma lookup table (three small table reads per pixel).',
      kind: 'choice',
      choices: [
        { value: 'off', label: 'Off' },
        { value: 'on', label: 'On (gamma 2.2)' },
      ],
      default: 'off',
    },
  ],

  generateInput: (cfg, seed) => testImage(cfg.width, cfg.height, seed, cfg.pattern),
  execConfig: imageExec,
  traceConfig: imageTrace,
  count: (cfg, precision, probe) => void colorAccount(cfg, precision, probe),

  run(input, cfg, precision, probe) {
    const n = cfg.width * cfg.height;
    const reg = colorAccount(cfg, precision, probe);
    const eb = BYTES[precision];
    const px = 4 * eb;
    const tr = probe.tracing;
    const gamma = cfg.gamma === 'on';
    const int = isInteger(precision);
    const full = gammaTable();
    // The table in the working format.
    const lut: ArrayLike<number> = int ? Uint8Array.from(full, (v) => Math.round(v)) : roundArray(full, precision);
    // Matrix coefficients in the working format (Q8 integers for int8).
    const co = int ? [77, 150, 29, -43, -85, 128, 128, -107, -21] : Array.from(roundArray([0.299, 0.587, 0.114, -0.168736, -0.331264, 0.5, 0.5, -0.418688, -0.081312], precision));
    const F = new Float32Array(n * 4);
    for (let s = 0; s < n; s += CHUNK) {
      const e = Math.min(n, s + CHUNK);
      for (let i = s; i < e; i++) {
        const o = i * 4;
        let r = input[o];
        let g = input[o + 1];
        let b = input[o + 2];
        if (gamma) {
          r = lut[r];
          g = lut[g];
          b = lut[b];
        }
        if (int) {
          F[o] = (co[0] * r + co[1] * g + co[2] * b + 128) >> 8;
          F[o + 1] = ((co[3] * r + co[4] * g + co[5] * b + 128) >> 8) + 128;
          F[o + 2] = ((co[6] * r + co[7] * g + co[8] * b + 128) >> 8) + 128;
        } else {
          F[o] = co[0] * r + co[1] * g + co[2] * b;
          F[o + 1] = 128 + co[3] * r + co[4] * g + co[5] * b;
          F[o + 2] = 128 + co[6] * r + co[7] * g + co[8] * b;
        }
        F[o + 3] = 255;
      }
      if (tr) {
        probe.run(reg.src, s * px, (e - s) * px, 'vec');
        if (gamma) {
          for (let i = s; i < e; i++) {
            probe.touch(reg.lut, input[i * 4] * eb, eb, 'alu');
            probe.touch(reg.lut, input[i * 4 + 1] * eb, eb, 'alu');
            probe.touch(reg.lut, input[i * 4 + 2] * eb, eb, 'alu');
          }
        }
        probe.run(reg.dst, s * px, (e - s) * px, 'vec');
      }
    }
    return finish(F, input, precision);
  },

  reference(input, cfg) {
    const n = cfg.width * cfg.height;
    const out = new Uint8ClampedArray(n * 4);
    const tab = gammaTable();
    for (let i = 0; i < n; i++) {
      let r = input[i * 4];
      let g = input[i * 4 + 1];
      let b = input[i * 4 + 2];
      if (cfg.gamma === 'on') {
        r = tab[r];
        g = tab[g];
        b = tab[b];
      }
      out[i * 4] = 0.299 * r + 0.587 * g + 0.114 * b;
      out[i * 4 + 1] = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      out[i * 4 + 2] = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
      out[i * 4 + 3] = input[i * 4 + 3];
    }
    return out;
  },

  validate: (out, ref, p) => validateLevels(out, ref, levelTol(p, { fp32: 1, fp16: 2, int8: 3 })),

  visual(input, output, cfg) {
    // The result is drawn as its luma plane (the Y channel of the real output).
    return { kind: 'images', width: cfg.width, height: cfg.height, source: input, result: toGrayRgba(output, 4, cfg.width * cfg.height), caption: 'RGB to YCbCr: luma channel' };
  },
};

// ---------------------------------------------------------------------------------------------
// 4. Threshold
// ---------------------------------------------------------------------------------------------

interface ThresholdCfg extends BaseCfg {
  threshold: number;
}

interface ThresholdOut {
  /** 255 where luma > threshold, else 0 (RGBA, alpha 255). */
  mask: Uint8ClampedArray;
  /** Luma per pixel as computed at the working precision. */
  luma: Float32Array | Float64Array;
  threshold: number;
  /** Pixels above the threshold. */
  taken: number;
}

function thresholdAccount(cfg: ThresholdCfg, precision: Precision, probe: Probe) {
  const n = cfg.width * cfg.height;
  const eb = BYTES[precision];
  const regions = { src: probe.region('source', n * 4 * eb), dst: probe.region('mask', n * 4 * eb) };
  probe.ops('vec', 3 * n);
  probe.ops('alu', 2 * n);
  probe.tasks(chunksOf(n));
  probe.ilp(4);
  return regions;
}

export const threshold: RealWorkload<ThresholdCfg, Uint8ClampedArray, ThresholdOut> = {
  id: 'threshold',
  name: 'Luminance threshold',
  family: 'image',
  version: 1,
  description:
    'Computes each pixel\'s brightness and turns it black or white depending on whether it is above a cutoff. The arithmetic is trivial; the data-dependent branch per pixel is what hurts, especially on noisy images where the outcome is close to a coin flip.',
  unit: 'image',
  floatingPoint: true,
  // Tiles and kernels keep their size as the image grows; only the amount of work scales.
  traceStretch: () => 1,
  precisions: ['fp32', 'fp16', 'int8'],
  params: [
    ...dimParams(),
    patternParam(),
    { key: 'threshold', label: 'Threshold', help: 'Brightness cutoff, 0-255. Near the image\'s median the branch is least predictable.', kind: 'int', values: [32, 64, 96, 128, 160, 192, 224], default: 128 },
  ],

  generateInput: (cfg, seed) => testImage(cfg.width, cfg.height, seed, cfg.pattern),
  execConfig: imageExec,
  traceConfig: imageTrace,

  count(cfg, precision, probe) {
    thresholdAccount(cfg, precision, probe);
    // The taken count depends on the pixels, which are not generated here: estimate it from a
    // small image of the same pattern. run() reports the true count.
    const n = cfg.width * cfg.height;
    const sw = Math.min(cfg.width, 128);
    const sh = Math.min(cfg.height, 128);
    const img = testImage(sw, sh, 1, cfg.pattern);
    let above = 0;
    for (let i = 0; i < sw * sh; i++) if (0.299 * img[i * 4] + 0.587 * img[i * 4 + 1] + 0.114 * img[i * 4 + 2] > cfg.threshold) above++;
    probe.branches(n, Math.round((above / (sw * sh)) * n));
  },

  run(input, cfg, precision, probe) {
    const n = cfg.width * cfg.height;
    const reg = thresholdAccount(cfg, precision, probe);
    const px = 4 * BYTES[precision];
    const int = isInteger(precision);
    const co = Array.from(roundArray([0.299, 0.587, 0.114], precision));
    let luma: Float32Array = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      luma[i] = int ? (77 * input[o] + 150 * input[o + 1] + 29 * input[o + 2] + 128) >> 8 : co[0] * input[o] + co[1] * input[o + 1] + co[2] * input[o + 2];
    }
    if (precision === 'fp16') luma = roundArray(luma, 'fp16') as Float32Array;
    const mask = new Uint8ClampedArray(n * 4);
    let taken = 0;
    const t = cfg.threshold;
    for (let i = 0; i < n; i++) {
      const hit = luma[i] > t;
      if (hit) taken++;
      const v = hit ? 255 : 0;
      mask[i * 4] = v;
      mask[i * 4 + 1] = v;
      mask[i * 4 + 2] = v;
      mask[i * 4 + 3] = 255;
    }
    probe.branches(n, taken);
    if (probe.tracing) {
      for (let s = 0; s < n; s += CHUNK) {
        const e = Math.min(n, s + CHUNK);
        probe.run(reg.src, s * px, (e - s) * px, 'vec');
        probe.run(reg.dst, s * px, (e - s) * px, 'alu');
      }
    }
    return { mask, luma, threshold: t, taken };
  },

  reference(input, cfg) {
    const n = cfg.width * cfg.height;
    const luma = new Float64Array(n);
    const mask = new Uint8ClampedArray(n * 4);
    let taken = 0;
    for (let i = 0; i < n; i++) {
      luma[i] = 0.299 * input[i * 4] + 0.587 * input[i * 4 + 1] + 0.114 * input[i * 4 + 2];
      const hit = luma[i] > cfg.threshold;
      if (hit) taken++;
      mask[i * 4] = mask[i * 4 + 1] = mask[i * 4 + 2] = hit ? 255 : 0;
      mask[i * 4 + 3] = 255;
    }
    return { mask, luma, threshold: cfg.threshold, taken };
  },

  validate(out, ref, precision): Validation {
    // Luma may differ by the precision's error; a pixel may land on the other side of the
    // threshold only if the reference luma is within that error of it.
    const tol = precision === 'fp16' ? 0.75 : isInteger(precision) ? 1.5 : 0.01;
    if (out.mask.length !== ref.mask.length) return { pass: false, maxError: Infinity, meanError: Infinity, tolerance: tol, detail: 'Output has the wrong size.' };
    let maxErr = 0;
    let sum = 0;
    let flips = 0;
    let badFlips = 0;
    let taken = 0;
    for (let i = 0; i < ref.luma.length; i++) {
      const e = Math.abs(out.luma[i] - ref.luma[i]);
      if (!(e <= maxErr)) maxErr = e;
      sum += e;
      const hit = out.mask[i * 4] === 255;
      if (hit) taken++;
      if (hit !== out.luma[i] > ref.threshold) badFlips++;
      if (out.mask[i * 4] !== ref.mask[i * 4]) {
        flips++;
        if (Math.abs(ref.luma[i] - ref.threshold) > tol) badFlips++;
      }
    }
    const pass = Number.isFinite(maxErr) && maxErr <= tol && badFlips === 0 && taken === out.taken;
    return {
      pass,
      maxError: maxErr,
      meanError: ref.luma.length ? sum / ref.luma.length : 0,
      tolerance: tol,
      detail: pass
        ? `luma within ${tol} levels; ${flips} pixel${flips === 1 ? '' : 's'} on the threshold boundary differ`
        : `${badFlips} pixel${badFlips === 1 ? '' : 's'} wrong or luma error ${maxErr.toFixed(3)} above ${tol}`,
    };
  },

  visual(input, output, cfg) {
    return { kind: 'images', width: cfg.width, height: cfg.height, source: input, result: output.mask, caption: `luminance above ${cfg.threshold}: ${output.taken} of ${cfg.width * cfg.height} pixels` };
  },
};

// ---------------------------------------------------------------------------------------------
// 5. Alpha blend
// ---------------------------------------------------------------------------------------------

interface BlendCfg extends BaseCfg {
  other: string;
  mask: string;
}

interface BlendInput {
  a: Uint8ClampedArray;
  b: Uint8ClampedArray;
  /** One alpha byte per pixel. */
  mask: Uint8Array;
}

function makeMask(w: number, h: number, seed: number, shape: string): Uint8Array {
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v: number;
      if (shape === 'ramp') v = (255 * x) / Math.max(1, w - 1);
      else if (shape === 'radial') {
        const dx = (x - w / 2) / (w / 2);
        const dy = (y - h / 2) / (h / 2);
        v = 255 * Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy));
      } else v = hash2(x, y, seed + 99) * 256;
      m[y * w + x] = v;
    }
  }
  return m;
}

function blendAccount(cfg: BlendCfg, precision: Precision, probe: Probe) {
  const n = cfg.width * cfg.height;
  const eb = BYTES[precision];
  const regions = {
    a: probe.region('image A', n * 4 * eb),
    b: probe.region('image B', n * 4 * eb),
    mask: probe.region('alpha mask', n * eb),
    dst: probe.region('result', n * 4 * eb),
  };
  probe.ops('vec', 7 * n);
  probe.ops('alu', 2 * n);
  probe.tasks(chunksOf(n));
  probe.ilp(8);
  return regions;
}

export const alphaBlend: RealWorkload<BlendCfg, BlendInput, Uint8ClampedArray> = {
  id: 'alphaBlend',
  name: 'Alpha blend',
  family: 'image',
  version: 1,
  description:
    'Mixes two images using a per-pixel alpha mask, as when compositing layers. Three streams are read and one written for a handful of arithmetic operations per pixel, so memory bandwidth, not arithmetic, sets the speed.',
  unit: 'image',
  floatingPoint: true,
  // Tiles and kernels keep their size as the image grows; only the amount of work scales.
  traceStretch: () => 1,
  precisions: ['fp32', 'fp16', 'int8'],
  params: [
    ...dimParams(),
    patternParam('pattern', 'Image A'),
    patternParam('other', 'Image B'),
    {
      key: 'mask',
      label: 'Alpha mask',
      help: 'Shape of the blend weights: a left-to-right ramp, a soft disc, or random per pixel.',
      kind: 'choice',
      choices: [
        { value: 'ramp', label: 'Ramp' },
        { value: 'radial', label: 'Radial' },
        { value: 'noise', label: 'Noise' },
      ],
      default: 'radial',
    },
  ],

  generateInput: (cfg, seed) => ({
    a: testImage(cfg.width, cfg.height, seed, cfg.pattern),
    b: testImage(cfg.width, cfg.height, seed + 1, cfg.other),
    mask: makeMask(cfg.width, cfg.height, seed, cfg.mask),
  }),
  execConfig: imageExec,
  traceConfig: imageTrace,
  count: (cfg, precision, probe) => void blendAccount(cfg, precision, probe),

  run(input, cfg, precision, probe) {
    const n = cfg.width * cfg.height;
    const reg = blendAccount(cfg, precision, probe);
    const eb = BYTES[precision];
    const px = 4 * eb;
    const int = isInteger(precision);
    const { a, b, mask } = input;
    // Alpha weights in the working format (a table, so no per-pixel call).
    const alphaTab = int ? new Float64Array(256) : Float64Array.from(roundArray(Float64Array.from({ length: 256 }, (_, m) => m / 255), precision));
    const F = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const m = mask[i];
      if (int) {
        for (let c = 0; c < 3; c++) {
          const t = a[o + c] * m + b[o + c] * (255 - m) + 128;
          F[o + c] = (t + (t >> 8)) >> 8;
        }
      } else {
        const al = alphaTab[m];
        for (let c = 0; c < 3; c++) F[o + c] = b[o + c] + (a[o + c] - b[o + c]) * al;
      }
      F[o + 3] = 255;
    }
    if (probe.tracing) {
      for (let s = 0; s < n; s += CHUNK) {
        const e = Math.min(n, s + CHUNK);
        probe.run(reg.a, s * px, (e - s) * px, 'vec');
        probe.run(reg.b, s * px, (e - s) * px, 'vec');
        probe.run(reg.mask, s * eb, (e - s) * eb, 'vec');
        probe.run(reg.dst, s * px, (e - s) * px, 'vec');
      }
    }
    return finish(F, null, precision);
  },

  reference(input, cfg) {
    const n = cfg.width * cfg.height;
    const out = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
      const al = input.mask[i] / 255;
      for (let c = 0; c < 3; c++) out[i * 4 + c] = input.a[i * 4 + c] * al + input.b[i * 4 + c] * (1 - al);
      out[i * 4 + 3] = 255;
    }
    return out;
  },

  validate: (out, ref, p) => validateLevels(out, ref, levelTol(p, { fp32: 1, fp16: 2, int8: 1 })),

  visual(input, output, cfg) {
    return { kind: 'images', width: cfg.width, height: cfg.height, source: input.a, result: output, caption: `blend of ${cfg.pattern} over ${cfg.other}, ${cfg.mask} mask` };
  },
};

// ---------------------------------------------------------------------------------------------
// 6. Histogram equalisation
// ---------------------------------------------------------------------------------------------

function histAccount(cfg: BaseCfg, precision: Precision, probe: Probe) {
  const n = cfg.width * cfg.height;
  const eb = BYTES[precision];
  const regions = {
    src: probe.region('source', n * 4 * eb),
    hist: probe.region('histogram', 256 * 4),
    lut: probe.region('remap table', 256 * eb),
    dst: probe.region('result', n * 4 * eb),
  };
  // Pass 1: luma (3) and a bin increment (2 integer ops) per pixel. Prefix sum over 256 bins,
  // then 3 ops per bin to build the table. Pass 2: luma again, table lookup and store.
  probe.ops('vec', 6 * n + 3 * 256);
  probe.ops('alu', 4 * n + 256);
  probe.serial(256);
  probe.tasks(chunksOf(n));
  probe.ilp(3);
  return regions;
}

const lumaInt = (r: number, g: number, b: number) => (77 * r + 150 * g + 29 * b + 128) >> 8;

export const histogramEqualize: RealWorkload<BaseCfg, Uint8ClampedArray, Uint8ClampedArray> = {
  id: 'histogramEqualize',
  name: 'Histogram equalisation',
  family: 'image',
  version: 1,
  description:
    'Stretches an image\'s contrast: count how many pixels have each brightness (a 256-bin histogram), run a prefix sum over the bins, then remap every pixel through the resulting table. The histogram is scattered, data-dependent table traffic and the prefix sum is serial, so it rewards fast small-table access and punishes wide, deep pipelines.',
  unit: 'image',
  floatingPoint: false,
  // Tiles and kernels keep their size as the image grows; only the amount of work scales.
  traceStretch: () => 1,
  precisions: ['fp32', 'fp16', 'int8'],
  params: [...dimParams(), patternParam()],

  generateInput: (cfg, seed) => testImage(cfg.width, cfg.height, seed, cfg.pattern),
  execConfig: imageExec,
  traceConfig: imageTrace,
  count: (cfg, precision, probe) => void histAccount(cfg, precision, probe),

  run(input, cfg, precision, probe) {
    const n = cfg.width * cfg.height;
    const reg = histAccount(cfg, precision, probe);
    const eb = BYTES[precision];
    const px = 4 * eb;
    const tr = probe.tracing;
    const hist = new Uint32Array(256);
    // Pass 1: histogram.
    for (let s = 0; s < n; s += CHUNK) {
      const e = Math.min(n, s + CHUNK);
      if (tr) probe.run(reg.src, s * px, (e - s) * px, 'vec');
      for (let i = s; i < e; i++) {
        const o = i * 4;
        const y = lumaInt(input[o], input[o + 1], input[o + 2]);
        hist[y]++;
        if (tr) probe.touch(reg.hist, y * 4, 4, 'alu');
      }
    }
    // Serial prefix sum over the bins, then the remap table.
    if (tr) probe.run(reg.hist, 0, 1024, 'alu');
    const cdf = new Float64Array(256);
    let acc = 0;
    let cmin = -1;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      cdf[v] = acc;
      if (cmin < 0 && hist[v] > 0) cmin = acc;
    }
    const denom = n - cmin;
    const lut = new Float32Array(256);
    if (denom <= 0) {
      for (let v = 0; v < 256; v++) lut[v] = v;
    } else if (isInteger(precision)) {
      for (let v = 0; v < 256; v++) lut[v] = Math.floor(((cdf[v] - cmin) * 255 + (denom >> 1)) / denom);
    } else {
      const scale = Math.fround(255 / denom);
      for (let v = 0; v < 256; v++) lut[v] = Math.fround((cdf[v] - cmin) * scale);
      if (precision === 'fp16') for (let v = 0; v < 256; v++) lut[v] = roundTo(lut[v], 'fp16');
    }
    if (tr) probe.run(reg.lut, 0, 256 * eb, 'alu');
    // Pass 2: remap.
    const out = new Uint8ClampedArray(n * 4);
    for (let s = 0; s < n; s += CHUNK) {
      const e = Math.min(n, s + CHUNK);
      if (tr) probe.run(reg.src, s * px, (e - s) * px, 'vec');
      for (let i = s; i < e; i++) {
        const o = i * 4;
        const y = lumaInt(input[o], input[o + 1], input[o + 2]);
        const v = lut[y];
        out[o] = v;
        out[o + 1] = v;
        out[o + 2] = v;
        out[o + 3] = 255;
        if (tr) probe.touch(reg.lut, y * eb, eb, 'alu');
      }
      if (tr) probe.run(reg.dst, s * px, (e - s) * px, 'vec');
    }
    return out;
  },

  reference(input, cfg) {
    const n = cfg.width * cfg.height;
    const y = new Int32Array(n);
    const count = new Float64Array(256);
    for (let i = 0; i < n; i++) {
      y[i] = Math.floor((77 * input[i * 4] + 150 * input[i * 4 + 1] + 29 * input[i * 4 + 2] + 128) / 256);
      count[y[i]] += 1;
    }
    const cdf = new Float64Array(256);
    for (let v = 0; v < 256; v++) cdf[v] = (v ? cdf[v - 1] : 0) + count[v];
    let cmin = 0;
    for (let v = 0; v < 256; v++) {
      if (count[v] > 0) {
        cmin = cdf[v];
        break;
      }
    }
    const out = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
      const v = n - cmin > 0 ? (255 * (cdf[y[i]] - cmin)) / (n - cmin) : y[i];
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v;
      out[i * 4 + 3] = 255;
    }
    return out;
  },

  validate: (out, ref, p) => validateLevels(out, ref, levelTol(p, { fp32: 1, fp16: 2, int8: 1 })),

  visual(input, output, cfg) {
    return { kind: 'images', width: cfg.width, height: cfg.height, source: input, result: output, caption: 'histogram equalisation of the luma channel' };
  },
};

export const IMAGE_WORKLOADS: RealWorkload[] = [
  convolve as unknown as RealWorkload,
  resize as unknown as RealWorkload,
  colorConvert as unknown as RealWorkload,
  threshold as unknown as RealWorkload,
  alphaBlend as unknown as RealWorkload,
  histogramEqualize as unknown as RealWorkload,
];

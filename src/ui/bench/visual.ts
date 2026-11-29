/** Draws a workload's real data (`Prepared.visual`) on crisp-pixel canvases. */
import type { MatrixView, Visual } from '../../workloads/types';
import { PAL, hex2rgb, alpha } from '../../render/palette';
import { h } from '../kit/kit';
import { sig3 } from './format';

export interface VisualEl { el: HTMLElement; destroy(): void }

const RAMP = [PAL.bg1, PAL.si0, PAL.si1, PAL.si2, PAL.si3, PAL.si4, PAL.si5, PAL.auHi].map(hex2rgb);

/** Smooth muted sequential ramp, t in 0..1 -> [r,g,b]. */
export function ramp(t: number): [number, number, number] {
  const c = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(c));
  const f = c - i, a = RAMP[i], b = RAMP[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

/** Average |value| over blocks so the grid is at most `max` cells on a side. */
export function downsampleAbs(m: MatrixView, max: number): { rows: number; cols: number; data: Float64Array } {
  const fr = Math.max(1, Math.ceil(m.rows / max)), fc = Math.max(1, Math.ceil(m.cols / max));
  const rows = Math.ceil(m.rows / fr), cols = Math.ceil(m.cols / fc);
  const out = new Float64Array(rows * cols), cnt = new Float64Array(rows * cols);
  for (let i = 0; i < m.rows; i++) {
    const r = Math.floor(i / fr);
    for (let j = 0; j < m.cols; j++) {
      const k = r * cols + Math.floor(j / fc);
      out[k] += Math.abs(m.data[i * m.cols + j]);
      cnt[k]++;
    }
  }
  for (let k = 0; k < out.length; k++) out[k] = cnt[k] ? out[k] / cnt[k] : 0;
  return { rows, cols, data: out };
}

function canvasPx(w: number, hgt: number, cssW: number, cssH: number, cls = 'bl-pix'): HTMLCanvasElement {
  const c = h('canvas', { class: cls, width: w, height: hgt });
  c.style.width = `${Math.round(cssW)}px`; c.style.height = `${Math.round(cssH)}px`;
  return c;
}

const reducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------------------
// matrices
// ---------------------------------------------------------------------------

const GRID_MAX = 64;
const BOX = 136;

function heatCanvas(m: MatrixView): { canvas: HTMLCanvasElement; k: number; ds: ReturnType<typeof downsampleAbs>; max: number } {
  const ds = downsampleAbs(m, GRID_MAX);
  const k = Math.max(1, Math.floor(BOX / Math.max(ds.rows, ds.cols)));
  const cv = canvasPx(ds.cols * k, ds.rows * k, ds.cols * k, ds.rows * k);
  const ctx = cv.getContext('2d')!;
  // Normalise by the 98th percentile so a few large values do not wash the map out.
  const sorted = Float64Array.from(ds.data).sort();
  const max = sorted[Math.floor(sorted.length * 0.98)] || sorted[sorted.length - 1] || 1;
  const img = ctx.createImageData(ds.cols * k, ds.rows * k);
  for (let r = 0; r < ds.rows; r++) for (let c = 0; c < ds.cols; c++) {
    const [R, G, B] = ramp(ds.data[r * ds.cols + c] / max);
    for (let y = 0; y < k; y++) for (let x = 0; x < k; x++) {
      const o = ((r * k + y) * ds.cols * k + c * k + x) * 4;
      img.data[o] = R; img.data[o + 1] = G; img.data[o + 2] = B; img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return { canvas: cv, k, ds, max };
}

function drawTileGrid(ctx: CanvasRenderingContext2D, n: number, t: number, wpx: number, hpx: number) {
  if (t <= 0 || t >= n) return;
  const step = (t / n) * wpx;
  if (step < 4) return;
  ctx.fillStyle = alpha(PAL.void, 0.55);
  for (let e = t; e < n; e += t) {
    const x = Math.round((e / n) * wpx), y = Math.round((e / n) * hpx);
    ctx.fillRect(x, 0, 1, hpx); ctx.fillRect(0, y, wpx, 1);
  }
}

function matricesVisual(v: Extract<Visual, { kind: 'matrices' }>): VisualEl {
  const n = v.c.rows;
  const t = v.tile > 0 ? Math.min(v.tile, n) : 0;
  const T = t > 0 ? Math.ceil(n / t) : 1;
  const parts = (['a', 'b', 'c'] as const).map((key) => {
    const m = v[key];
    const hc = heatCanvas(m);
    const W = hc.canvas.width, H = hc.canvas.height;
    const base = hc.canvas.getContext('2d')!;
    drawTileGrid(base, m.rows, t, W, H);
    const over = canvasPx(W, H, W, H, 'bl-pix bl-over');
    const label = key === 'a' ? 'A' : key === 'b' ? 'B' : 'C = A × B';
    const ds = hc.ds;
    const sub = ds.rows < m.rows ? `${m.rows}×${m.cols} (shown ${ds.rows}×${ds.cols}, mean |x|)` : `${m.rows}×${m.cols}`;
    const el = h('figure', { class: 'bl-fig' },
      h('div', { class: 'bl-stack', style: `width:${W}px;height:${H}px` }, hc.canvas, over),
      h('figcaption', { style: `max-width:${Math.max(W, 136)}px` }, h('b', null, label), ` ${sub}`, h('br'), `|x| scale 0 … ${sig3(hc.max)}`));
    return { el, over, W, H };
  });

  const rowMode = t === 0;
  const steps = rowMode ? Math.min(n, 192) : T * T;
  const withK = !rowMode && T * T * T <= 400;
  const total = withK ? T * T * T : steps;
  const cycleMs = Math.max(3000, Math.min(16000, total * (withK ? 160 : 110)));
  const status = h('div', { class: 'bl-sweep-status' });
  const caption = rowMode
    ? `Untiled: each row of C is produced from one row of A and all of B, ${n} rows in order.`
    : `Tile ${t}×${t}: C has ${T}×${T} tiles, computed row by row; each tile sums ${T} products of an A tile and a B tile. The highlight follows that real order.`;

  const [pa, pb, pc] = parts;
  let raf = 0, start = performance.now(), last = -1, destroyed = false;
  const frame = (now: number) => {
    if (destroyed) return;
    raf = requestAnimationFrame(frame);
    if (!pc.over.isConnected) return;
    const tt = ((now - start) % (cycleMs + 1200)) / cycleMs;
    const s = Math.min(total - 1, Math.floor(Math.min(1, tt) * total));
    if (s === last) return;
    last = s;
    paint(s, tt >= 1);
  };
  const box = (ctx: CanvasRenderingContext2D, W: number, H: number, r0: number, c0: number, rs: number, cs: number, col: string, fill = 0) => {
    const x = Math.round((c0 / n) * W), y = Math.round((r0 / n) * H);
    const x1 = Math.round(((c0 + cs) / n) * W), y1 = Math.round(((r0 + rs) / n) * H);
    if (fill) { ctx.fillStyle = alpha(col, fill); ctx.fillRect(x, y, Math.max(1, x1 - x), Math.max(1, y1 - y)); }
    ctx.fillStyle = col;
    ctx.fillRect(x, y, Math.max(1, x1 - x), 1); ctx.fillRect(x, Math.max(y, y1 - 1), Math.max(1, x1 - x), 1);
    ctx.fillRect(x, y, 1, Math.max(1, y1 - y)); ctx.fillRect(Math.max(x, x1 - 1), y, 1, Math.max(1, y1 - y));
  };
  const paint = (s: number, done: boolean) => {
    const ca = pa.over.getContext('2d')!, cb = pb.over.getContext('2d')!, cc = pc.over.getContext('2d')!;
    for (const [c, p] of [[ca, pa], [cb, pb], [cc, pc]] as const) c.clearRect(0, 0, p.W, p.H);
    if (rowMode) {
      const per = n / steps;
      const i = Math.floor(s * per), rows = Math.max(1, Math.round(per));
      cc.fillStyle = alpha(PAL.au, 0.16); cc.fillRect(0, 0, pc.W, Math.round((i / n) * pc.H));
      box(cc, pc.W, pc.H, i, 0, rows, n, PAL.auHi);
      box(ca, pa.W, pa.H, i, 0, rows, n, PAL.auHi);
      box(cb, pb.W, pb.H, 0, 0, n, n, PAL.au);
      status.textContent = done ? `All ${n} rows done.` : `Row ${i + 1} of ${n}`;
      return;
    }
    const tileIdx = withK ? Math.floor(s / T) : s;
    const k0 = withK ? s % T : -1;
    const i0 = Math.floor(tileIdx / T), j0 = tileIdx % T;
    // Finished tiles of C.
    cc.fillStyle = alpha(PAL.au, 0.16);
    for (let q = 0; q < (done ? T * T : tileIdx); q++) {
      const qi = Math.floor(q / T), qj = q % T;
      const x = Math.round(((qj * t) / n) * pc.W), y = Math.round(((qi * t) / n) * pc.H);
      const x1 = Math.round((Math.min(n, (qj + 1) * t) / n) * pc.W), y1 = Math.round((Math.min(n, (qi + 1) * t) / n) * pc.H);
      cc.fillRect(x, y, x1 - x, y1 - y);
    }
    if (done) { status.textContent = `All ${T * T} tiles of C done.`; return; }
    const sz = (o: number) => Math.min(t, n - o);
    box(cc, pc.W, pc.H, i0 * t, j0 * t, sz(i0 * t), sz(j0 * t), PAL.auHi, 0.18);
    if (withK) {
      box(ca, pa.W, pa.H, i0 * t, 0, sz(i0 * t), n, PAL.au);
      box(cb, pb.W, pb.H, 0, j0 * t, n, sz(j0 * t), PAL.au);
      box(ca, pa.W, pa.H, i0 * t, k0 * t, sz(i0 * t), sz(k0 * t), PAL.auHi, 0.22);
      box(cb, pb.W, pb.H, k0 * t, j0 * t, sz(k0 * t), sz(j0 * t), PAL.auHi, 0.22);
      status.textContent = `C tile (${i0 + 1}, ${j0 + 1}) of ${T}×${T}, step ${k0 + 1}/${T}`;
    } else {
      box(ca, pa.W, pa.H, i0 * t, 0, sz(i0 * t), n, PAL.auHi, 0.12);
      box(cb, pb.W, pb.H, 0, j0 * t, n, sz(j0 * t), PAL.auHi, 0.12);
      status.textContent = `C tile (${i0 + 1}, ${j0 + 1}) of ${T}×${T}`;
    }
  };
  if (reducedMotion()) paint(total - 1, true); else raf = requestAnimationFrame(frame);

  const el = h('div', { class: 'bl-visual' },
    h('div', { class: 'bl-figs' }, ...parts.map((p) => p.el)),
    h('div', { class: 'bl-caption' }, caption, ' ', status));
  return { el, destroy: () => { destroyed = true; cancelAnimationFrame(raf); } };
}

// ---------------------------------------------------------------------------
// images
// ---------------------------------------------------------------------------

/** RGBA, RGB or single-channel bytes -> RGBA ImageData-ready array. */
export function toRGBA(src: Uint8ClampedArray, w: number, hgt: number): Uint8ClampedArray {
  const n = w * hgt;
  const ch = n > 0 ? Math.round(src.length / n) : 4;
  if (ch === 4) return src.length === n * 4 ? src : Uint8ClampedArray.from({ length: n * 4 }, (_, i) => src[i] ?? 255);
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    if (ch === 3) { out[i * 4] = src[i * 3]; out[i * 4 + 1] = src[i * 3 + 1]; out[i * 4 + 2] = src[i * 3 + 2]; }
    else { const v = src[i * ch] ?? 0; out[i * 4] = v; out[i * 4 + 1] = v; out[i * 4 + 2] = v; }
    out[i * 4 + 3] = 255;
  }
  return out;
}

function imageCanvas(data: Uint8ClampedArray, w: number, hgt: number, box = 256): HTMLCanvasElement {
  const W = Math.max(1, w), H = Math.max(1, hgt);
  const k = Math.max(1, Math.floor(box / Math.max(W, H)));
  const fit = Math.min(1, box / Math.max(W * k, H * k));
  const cv = canvasPx(W, H, W * k * fit, H * k * fit);
  const ctx = cv.getContext('2d')!;
  const rgba = toRGBA(data, W, H);
  const img = ctx.createImageData(W, H);
  img.data.set(rgba.subarray(0, W * H * 4));
  ctx.putImageData(img, 0, 0);
  return cv;
}

function figure(c: HTMLElement, label: string, sub: string) {
  return h('figure', { class: 'bl-fig' }, c, h('figcaption', null, h('b', null, label), ` ${sub}`));
}

// ---------------------------------------------------------------------------
// vectors, points, bars
// ---------------------------------------------------------------------------

function strip(data: ArrayLike<number>, color: string, width = 560, height = 46): HTMLCanvasElement {
  const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
  const cv = canvasPx(width * dpr, height * dpr, width, height);
  const ctx = cv.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = PAL.bg0; ctx.fillRect(0, 0, width, height);
  const n = data.length;
  if (!n) return cv;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) { const v = data[i]; if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
  if (!Number.isFinite(lo)) return cv;
  if (hi - lo < 1e-12) { hi = lo + 1; lo -= 1; }
  lo = Math.min(lo, 0); hi = Math.max(hi, 0);
  const Y = (v: number) => Math.round(2 + (1 - (v - lo) / (hi - lo)) * (height - 4));
  const y0 = Y(0);
  ctx.fillStyle = PAL.ink1; ctx.fillRect(0, y0, width, 1);
  const cols = Math.min(width, n);
  const cw = width / cols;
  ctx.fillStyle = color;
  for (let c = 0; c < cols; c++) {
    const a = Math.floor((c * n) / cols), b = Math.max(a + 1, Math.floor(((c + 1) * n) / cols));
    let mn = Infinity, mx = -Infinity;
    for (let i = a; i < b; i++) { const v = data[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
    const ya = Y(Math.max(mx, 0)), yb = Y(Math.min(mn, 0));
    ctx.fillRect(Math.floor(c * cw), ya, Math.max(1, Math.floor(cw) - (cw >= 3 ? 1 : 0)), Math.max(1, yb - ya));
  }
  return cv;
}

function rangeOf(d: ArrayLike<number>): string {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < d.length; i++) { if (d[i] < lo) lo = d[i]; if (d[i] > hi) hi = d[i]; }
  return d.length ? `${d.length} values, ${sig3(lo)} … ${sig3(hi)}` : 'empty';
}

function scatter(x: Float32Array, y: Float32Array, size = 280): HTMLCanvasElement {
  const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
  const cv = canvasPx(size * dpr, size * dpr, size, size);
  const ctx = cv.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = PAL.bg0; ctx.fillRect(0, 0, size, size);
  const n = Math.min(x.length, y.length);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) { if (x[i] < x0) x0 = x[i]; if (x[i] > x1) x1 = x[i]; if (y[i] < y0) y0 = y[i]; if (y[i] > y1) y1 = y[i]; }
  const span = Math.max(x1 - x0, y1 - y0) || 1;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const s = (size - 12) / span;
  ctx.fillStyle = PAL.ink0; ctx.fillRect(0, Math.round(size / 2), size, 1); ctx.fillRect(Math.round(size / 2), 0, 1, size);
  ctx.fillStyle = n > 4000 ? alpha(PAL.si5, 0.5) : PAL.si5;
  const d = n > 2000 ? 1 : 2;
  for (let i = 0; i < n; i++) {
    const px = Math.round(size / 2 + (x[i] - cx) * s), py = Math.round(size / 2 - (y[i] - cy) * s);
    ctx.fillRect(px, py, d, d);
  }
  return cv;
}

function barChart(values: Float64Array | Uint32Array, width = 560, height = 150): HTMLCanvasElement {
  const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
  const cv = canvasPx(width * dpr, height * dpr, width, height);
  const ctx = cv.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = PAL.bg0; ctx.fillRect(0, 0, width, height);
  const n = values.length;
  if (!n) return cv;
  const cols = Math.min(n, Math.floor(width / 2));
  const agg = new Float64Array(cols);
  for (let c = 0; c < cols; c++) {
    const a = Math.floor((c * n) / cols), b = Math.max(a + 1, Math.floor(((c + 1) * n) / cols));
    let m = -Infinity; for (let i = a; i < b; i++) m = Math.max(m, values[i]); agg[c] = m;
  }
  let hi = 0; for (const v of agg) hi = Math.max(hi, v);
  hi = hi || 1;
  const cw = width / cols;
  ctx.fillStyle = PAL.ink1; ctx.fillRect(0, height - 1, width, 1);
  for (let c = 0; c < cols; c++) {
    const bh = Math.round((Math.max(0, agg[c]) / hi) * (height - 6));
    ctx.fillStyle = c % 2 ? PAL.si4 : PAL.si3;
    ctx.fillRect(Math.floor(c * cw), height - 1 - bh, Math.max(1, Math.floor(cw) - (cw >= 3 ? 1 : 0)), bh);
  }
  return cv;
}

// ---------------------------------------------------------------------------

export function workloadVisual(v: Visual): VisualEl {
  switch (v.kind) {
    case 'matrices':
      return matricesVisual(v);
    case 'images': {
      const ow = v.outWidth ?? v.width, oh = v.outHeight ?? v.height;
      const el = h('div', { class: 'bl-visual' },
        h('div', { class: 'bl-figs' },
          figure(imageCanvas(v.source, v.width, v.height), 'Source', `${v.width}×${v.height}`),
          figure(imageCanvas(v.result, ow, oh), 'Result', `${ow}×${oh}`)),
        h('div', { class: 'bl-caption' }, v.caption));
      return { el, destroy() {} };
    }
    case 'scene': {
      const el = h('div', { class: 'bl-visual' },
        h('div', { class: 'bl-figs' }, figure(imageCanvas(v.image, v.width, v.height, 320), 'Rendered', `${v.width}×${v.height}`)),
        h('div', { class: 'bl-caption' }, v.caption));
      return { el, destroy() {} };
    }
    case 'vectors': {
      const el = h('div', { class: 'bl-visual bl-strips' },
        ...v.inputs.map((x) => h('div', { class: 'bl-strip' }, h('div', { class: 'bl-strip-head' }, h('b', null, x.label), ` ${rangeOf(x.data)}`), strip(x.data, PAL.si4))),
        h('div', { class: 'bl-strip' }, h('div', { class: 'bl-strip-head' }, h('b', null, v.output.label), ` ${rangeOf(v.output.data)}`), strip(v.output.data, PAL.au)));
      return { el, destroy() {} };
    }
    case 'points': {
      const el = h('div', { class: 'bl-visual' },
        h('div', { class: 'bl-figs' }, figure(scatter(v.x, v.y), 'Points', `${Math.min(v.x.length, v.y.length)}`)),
        h('div', { class: 'bl-caption' }, v.caption));
      return { el, destroy() {} };
    }
    case 'bars': {
      const el = h('div', { class: 'bl-visual' },
        barChart(v.values),
        h('div', { class: 'bl-caption' }, `${v.caption} (${v.values.length} bars${v.values.length > 280 ? ', each column shows the largest of its group' : ''})`));
      return { el, destroy() {} };
    }
    default: {
      const k = (v as { kind?: string }).kind ?? 'unknown';
      return { el: h('div', { class: 'sc-empty' }, `No drawing for visual kind "${k}".`), destroy() {} };
    }
  }
}

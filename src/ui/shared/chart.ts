/** Pixel-style canvas charts: crisp 1px lines in palette colours, optional area fill, hover readout. */
import { PAL } from '../../render/palette';
import { h } from '../kit/kit';
import './screens.css';

export interface ChartSeries {
  name: string;
  color: string;
  data: number[];
  /** Fill the area under the line. */
  fill?: boolean;
  /** Per-series value formatter for the readout (defaults to yFormat). */
  format?: (v: number) => string;
}

export interface LineChartOpts {
  series: ChartSeries[];
  /** Label for index i on the x axis and in the hover readout. */
  xLabel: (i: number) => string;
  height?: number;
  yFormat?: (v: number) => string;
  /** Force the y axis to include zero (default true). */
  includeZero?: boolean;
  /** Target number of x labels along the axis. */
  xTicks?: number;
}

export type ChartEl = HTMLDivElement & { destroy(): void; setSeries(series: ChartSeries[]): void };

const FONT = "10px Silkscreen, 'Pixelify Sans', monospace";

/** Draw a pixel-perfect polyline: one pixel per x column, vertical runs filling steep parts. */
export function pxLine(ctx: CanvasRenderingContext2D, pts: Array<[number, number]>, color: string, baseline?: number, fillAlpha = 0.16) {
  if (!pts.length) return;
  ctx.fillStyle = color;
  let prevY: number | null = null;
  const plot = (x: number, y: number) => {
    const y0 = prevY === null ? y : prevY;
    const lo = Math.min(y0, y), hi = Math.max(y0, y);
    ctx.fillRect(x, lo, 1, hi - lo + 1);
    if (baseline !== undefined) {
      ctx.globalAlpha = fillAlpha;
      ctx.fillRect(x, hi + 1, 1, Math.max(0, baseline - hi));
      ctx.globalAlpha = 1;
    }
    prevY = y;
  };
  if (pts.length === 1) { plot(Math.round(pts[0]![0]), Math.round(pts[0]![1])); return; }
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i]!, [x1, y1] = pts[i + 1]!;
    const a = Math.round(x0), b = Math.round(x1);
    const span = Math.max(1, b - a);
    for (let x = a; x < b || (x === b && i === pts.length - 2); x++) {
      const t = (x - a) / span;
      plot(x, Math.round(y0 + (y1 - y0) * t));
    }
  }
}

function niceStep(range: number, ticks: number): number {
  const raw = range / Math.max(1, ticks);
  const mag = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
}

/** Line chart with axes, dotted gridlines and a hover readout. */
export function lineChart(opts: LineChartOpts): ChartEl {
  const height = opts.height ?? 160;
  const canvas = h('canvas', { class: 'sc-chart-canvas', style: `height:${height}px` });
  const readout = h('div', { class: 'sc-chart-readout', style: 'display:none' });
  const legend = h('div', { class: 'sc-chart-legend' });
  const root = h('div', { class: 'sc-chart' }, legend, h('div', { class: 'sc-chart-wrap' }, canvas, readout)) as ChartEl;
  let series = opts.series;
  let hover = -1;
  let destroyed = false;
  const yFormat = opts.yFormat ?? ((v: number) => String(Math.round(v)));
  const M = { l: 46, r: 8, t: 8, b: 18 };
  let geom = { w: 0, h: 0, x0: 0, x1: 0, n: 0 };

  const drawLegend = () => {
    legend.replaceChildren(...series.map((s) => h('span', { class: 'sc-legend-item' }, h('i', { style: `background:${s.color}` }), s.name)));
  };

  const draw = () => {
    if (destroyed) return;
    const w = Math.max(40, Math.floor(canvas.clientWidth));
    const hh = height;
    const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
    if (canvas.width !== w * dpr || canvas.height !== hh * dpr) { canvas.width = w * dpr; canvas.height = hh * dpr; }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, w, hh);
    ctx.fillStyle = PAL.bg0; ctx.fillRect(0, 0, w, hh);
    const n = Math.max(0, ...series.map((s) => s.data.length));
    const x0 = M.l, x1 = w - M.r, y0 = M.t, y1 = hh - M.b;
    geom = { w, h: hh, x0, x1, n };
    if (n === 0) {
      ctx.fillStyle = PAL.ink2; ctx.font = FONT; ctx.textAlign = 'center'; ctx.fillText('NO DATA', w / 2, hh / 2);
      return;
    }
    let lo = Infinity, hi = -Infinity;
    for (const s of series) for (const v of s.data) if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
    if (opts.includeZero !== false) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
    if (hi - lo < 1e-9) hi = lo + 1;
    const step = niceStep(hi - lo, 4);
    lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    const X = (i: number) => Math.round(x0 + (n <= 1 ? 0.5 : i / (n - 1)) * (x1 - x0));
    const Y = (v: number) => Math.round(y1 - ((v - lo) / (hi - lo)) * (y1 - y0));
    ctx.font = FONT; ctx.textBaseline = 'middle';
    // gridlines + y labels
    for (let v = lo; v <= hi + step * 0.01; v += step) {
      const y = Y(v);
      ctx.fillStyle = v === 0 ? PAL.ink1 : PAL.bg3;
      for (let x = x0; x <= x1; x += v === 0 ? 1 : 3) ctx.fillRect(x, y, 1, 1);
      ctx.fillStyle = PAL.ink2; ctx.textAlign = 'right'; ctx.fillText(yFormat(v), x0 - 6, y);
    }
    // x labels
    ctx.textBaseline = 'alphabetic';
    const want = Math.max(2, opts.xTicks ?? Math.floor((x1 - x0) / 90));
    const every = Math.max(1, Math.ceil(n / want));
    for (let i = 0; i < n; i += every) {
      const x = X(i);
      ctx.fillStyle = PAL.bg3; ctx.fillRect(x, y1, 1, 3);
      ctx.fillStyle = PAL.ink2; ctx.textAlign = i === 0 ? 'left' : 'center'; ctx.fillText(opts.xLabel(i), i === 0 ? Math.max(x - 2, 2) : x, hh - 4);
    }
    // axis
    ctx.fillStyle = PAL.ink1; ctx.fillRect(x0, y0, 1, y1 - y0 + 1); ctx.fillRect(x0, y1, x1 - x0 + 1, 1);
    // series
    const baseY = Y(Math.max(lo, Math.min(hi, 0)));
    for (const s of series) {
      const pts: Array<[number, number]> = [];
      s.data.forEach((v, i) => { if (Number.isFinite(v)) pts.push([X(i), Y(v)]); });
      pxLine(ctx, pts, s.color, s.fill ? baseY : undefined);
    }
    // hover
    if (hover >= 0 && hover < n) {
      const x = X(hover);
      ctx.fillStyle = PAL.ink3;
      for (let y = y0; y <= y1; y += 2) ctx.fillRect(x, y, 1, 1);
      for (const s of series) {
        const v = s.data[hover];
        if (v === undefined || !Number.isFinite(v)) continue;
        const y = Y(v);
        ctx.fillStyle = PAL.void; ctx.fillRect(x - 3, y - 3, 7, 7);
        ctx.fillStyle = s.color; ctx.fillRect(x - 2, y - 2, 5, 5);
      }
    }
  };

  const onMove = (e: MouseEvent) => {
    const r = canvas.getBoundingClientRect();
    const px = e.clientX - r.left;
    const { x0, x1, n } = geom;
    if (n === 0) return;
    const i = n <= 1 ? 0 : Math.round(((px - x0) / (x1 - x0)) * (n - 1));
    const idx = Math.max(0, Math.min(n - 1, i));
    if (idx !== hover) { hover = idx; draw(); }
    readout.replaceChildren(
      h('div', { class: 'sc-chart-readout-head' }, opts.xLabel(idx)),
      ...series.map((s) => {
        const v = s.data[idx];
        return h('div', null, h('i', { style: `background:${s.color}` }), `${s.name}: `, v === undefined ? '-' : (s.format ?? yFormat)(v));
      }));
    readout.style.display = 'block';
    const rw = readout.offsetWidth;
    const x = px + 14 + rw > geom.w ? px - rw - 14 : px + 14;
    readout.style.left = `${Math.max(0, Math.round(x))}px`;
    readout.style.top = `${Math.max(0, Math.round(e.clientY - r.top - 8))}px`;
  };
  const onLeave = () => { hover = -1; readout.style.display = 'none'; draw(); };
  canvas.addEventListener('mousemove', onMove);
  canvas.addEventListener('mouseleave', onLeave);
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => draw()) : null;
  ro?.observe(canvas);
  const fontsReady = (document as Document & { fonts?: FontFaceSet }).fonts?.ready;
  fontsReady?.then(() => draw()).catch(() => {});

  root.setSeries = (s) => { series = s; drawLegend(); draw(); };
  root.destroy = () => {
    destroyed = true;
    ro?.disconnect();
    canvas.removeEventListener('mousemove', onMove);
    canvas.removeEventListener('mouseleave', onLeave);
  };
  drawLegend();
  requestAnimationFrame(draw);
  return root;
}

export interface SparklineOpts { width?: number; height?: number; color?: string; fill?: boolean }

/** Tiny axis-less line: returns a canvas of the given CSS size. */
export function sparkline(data: number[], opts: SparklineOpts = {}): HTMLCanvasElement {
  const w = opts.width ?? 80, hh = opts.height ?? 22;
  const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
  const c = h('canvas', { class: 'sc-spark', width: w * dpr, height: hh * dpr, style: `width:${w}px;height:${hh}px` });
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = false;
  const vals = data.filter((v) => Number.isFinite(v));
  if (vals.length === 0) return c;
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 1e-9) { hi = lo + 1; }
  const n = data.length;
  const pts: Array<[number, number]> = data.map((v, i) => [
    Math.round(1 + (n <= 1 ? 0.5 : i / (n - 1)) * (w - 3)),
    Math.round(hh - 2 - ((v - lo) / (hi - lo)) * (hh - 4)),
  ]);
  pxLine(ctx, pts, opts.color ?? PAL.si4, opts.fill === false ? undefined : hh - 1);
  const last = pts[pts.length - 1]!;
  ctx.fillStyle = PAL.ink4; ctx.fillRect(last[0] - 1, last[1] - 1, 3, 3);
  return c;
}

export interface RadarSeries { name: string; color: string; values: number[] }

/** Radar chart (values 0..1 per axis) drawn with pixel lines. */
export function radarChart(labels: string[], series: RadarSeries[], size = 300): HTMLCanvasElement {
  const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
  const c = h('canvas', { class: 'sc-radar', width: size * dpr, height: size * dpr, style: `width:${size}px;height:${size}px;max-width:100%` });
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = false;
  const n = labels.length;
  const cx = Math.round(size / 2), cy = Math.round(size / 2), R = Math.round(size / 2 - 58);
  const pt = (i: number, r: number): [number, number] => {
    const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
    return [Math.round(cx + Math.cos(a) * r), Math.round(cy + Math.sin(a) * r)];
  };
  const line = (a: [number, number], b: [number, number], col: string, alpha = 1) => {
    ctx.fillStyle = col; ctx.globalAlpha = alpha;
    pxLine(ctx, a[0] <= b[0] ? [a, b] : [b, a], col);
    ctx.globalAlpha = 1;
  };
  // rings and spokes
  for (let k = 1; k <= 4; k++) {
    for (let i = 0; i < n; i++) line(pt(i, (R * k) / 4), pt((i + 1) % n, (R * k) / 4), k === 4 ? PAL.ink1 : PAL.bg3);
  }
  for (let i = 0; i < n; i++) line([cx, cy], pt(i, R), PAL.bg3);
  ctx.font = FONT; ctx.textBaseline = 'middle'; ctx.fillStyle = PAL.ink3;
  for (let i = 0; i < n; i++) {
    const [x, y] = pt(i, R + 14);
    ctx.textAlign = Math.abs(x - cx) < 6 ? 'center' : x < cx ? 'right' : 'left';
    ctx.fillText(labels[i]!.toUpperCase(), x, y);
  }
  for (const s of series) {
    const pts = s.values.map((v, i) => pt(i, R * Math.max(0.02, Math.min(1, v))));
    // translucent fill
    ctx.globalAlpha = 0.16; ctx.fillStyle = s.color; ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1;
    for (let i = 0; i < n; i++) line(pts[i]!, pts[(i + 1) % n]!, s.color);
    for (const [x, y] of pts) { ctx.fillStyle = PAL.void; ctx.fillRect(x - 2, y - 2, 5, 5); ctx.fillStyle = s.color; ctx.fillRect(x - 1, y - 1, 3, 3); }
  }
  return c;
}

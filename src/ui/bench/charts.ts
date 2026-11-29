/** Canvas XY chart with optional log axes, vertical markers and a hover readout. */
import { PAL } from '../../render/palette';
import { h } from '../kit/kit';
import { pxLine } from '../shared/chart';

export interface XYPoint { x: number; y: number }
export interface XYSeries { name: string; color: string; points: XYPoint[]; fill?: boolean; format?: (y: number) => string }
export interface XYMarker { x: number; color: string; label: string; dotted?: boolean }
export interface XYOpts {
  series: XYSeries[];
  markers?: XYMarker[];
  logX?: boolean;
  logY?: boolean;
  /** Explicit x tick positions (data units). */
  xTicks?: number[];
  xFormat: (x: number) => string;
  yFormat: (y: number) => string;
  yMin?: number;
  yMax?: number;
  height?: number;
  /** Axis captions. */
  xCaption?: string;
  yCaption?: string;
}
export type XYChartEl = HTMLDivElement & { destroy(): void };

const FONT = "12px 'Pixelify Sans', Silkscreen, monospace";
const SMALL = "10px Silkscreen, 'Pixelify Sans', monospace";

function niceStep(range: number, ticks: number): number {
  const raw = range / Math.max(1, ticks);
  const mag = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
}

export function xyChart(o: XYOpts): XYChartEl {
  const height = o.height ?? 180;
  const canvas = h('canvas', { class: 'bl-xy-canvas', style: `height:${height}px` });
  const readout = h('div', { class: 'sc-chart-readout', style: 'display:none' });
  const legend = h('div', { class: 'sc-chart-legend' },
    ...o.series.map((s) => h('span', { class: 'sc-legend-item' }, h('i', { style: `background:${s.color}` }), s.name)));
  const root = h('div', { class: 'sc-chart bl-xy' }, o.series.length > 1 ? legend : null, h('div', { class: 'sc-chart-wrap' }, canvas, readout)) as XYChartEl;
  let destroyed = false;
  let hoverPx = -1;
  let geom: { X: (x: number) => number; invX: (px: number) => number; x0: number; x1: number; w: number } | null = null;

  const tx = (v: number) => (o.logX ? Math.log(Math.max(v, 1e-30)) : v);
  const ty = (v: number) => (o.logY ? Math.log(Math.max(v, 1e-30)) : v);

  const draw = () => {
    if (destroyed) return;
    const w = Math.max(80, Math.floor(canvas.clientWidth));
    const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
    if (canvas.width !== w * dpr || canvas.height !== height * dpr) { canvas.width = w * dpr; canvas.height = height * dpr; }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = PAL.bg0; ctx.fillRect(0, 0, w, height);

    const pts = o.series.flatMap((s) => s.points).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && (!o.logX || p.x > 0) && (!o.logY || p.y > 0));
    if (!pts.length) {
      ctx.fillStyle = PAL.ink2; ctx.font = FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('NO DATA', w / 2, height / 2); return;
    }
    let xlo = Math.min(...pts.map((p) => p.x)), xhi = Math.max(...pts.map((p) => p.x));
    for (const m of o.markers ?? []) if (m.x > 0 || !o.logX) { xlo = Math.min(xlo, m.x); xhi = Math.max(xhi, m.x); }
    if (o.logX) { xlo /= 1.25; xhi *= 1.25; } else if (xhi === xlo) { xlo -= 1; xhi += 1; }
    let ylo = o.yMin ?? Math.min(...pts.map((p) => p.y)), yhi = o.yMax ?? Math.max(...pts.map((p) => p.y));
    if (o.logY) { if (yhi / ylo < 4) { ylo /= 2; yhi *= 2; } else { ylo /= 1.3; yhi *= 1.3; } }
    else { if (o.yMin === undefined) ylo = Math.min(0, ylo); if (yhi - ylo < 1e-12) yhi = ylo + 1; }

    // Marker label rows above the plot.
    ctx.font = SMALL;
    const markers = (o.markers ?? []).filter((m) => (o.logX ? m.x > 0 : true));
    const M = { l: 58, r: 12, t: 8, b: o.xCaption ? 30 : 20 };
    const X0 = M.l, X1 = w - M.r;
    const Xd = (x: number) => X0 + ((tx(x) - tx(xlo)) / (tx(xhi) - tx(xlo) || 1)) * (X1 - X0);
    // Each row remembers the right edge of its last label; a label goes in the first row it fits.
    const rows: number[] = [];
    const placed = markers.slice().sort((a, b) => a.x - b.x).map((m) => {
      const px = Math.round(Xd(m.x));
      const tw = Math.ceil(ctx.measureText(m.label).width) + 6;
      const left = Math.max(2, Math.min(w - tw - 2, px - 2));
      let r = rows.findIndex((right) => left > right + 4);
      if (r < 0) { r = rows.length; rows.push(0); }
      rows[r] = left + tw;
      return { m, px, left, r };
    });
    M.t = 8 + rows.length * 13;
    const Y0 = M.t, Y1 = height - M.b;
    const Y = (v: number) => Math.round(Y1 - ((ty(v) - ty(ylo)) / (ty(yhi) - ty(ylo) || 1)) * (Y1 - Y0));
    const X = (x: number) => Math.round(Xd(x));
    geom = { X, invX: (px) => (o.logX ? Math.exp(tx(xlo) + ((px - X0) / (X1 - X0)) * (tx(xhi) - tx(xlo))) : xlo + ((px - X0) / (X1 - X0)) * (xhi - xlo)), x0: X0, x1: X1, w };

    // y grid
    ctx.font = FONT; ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
    const yt: number[] = [];
    if (o.logY) {
      for (let k = Math.ceil(Math.log10(ylo)); k <= Math.floor(Math.log10(yhi)); k++) yt.push(Math.pow(10, k));
      if (yt.length < 2) { yt.length = 0; yt.push(ylo * 1.3, Math.sqrt(ylo * yhi), yhi / 1.3); }
    } else {
      const st = niceStep(yhi - ylo, 4);
      for (let v = Math.ceil(ylo / st) * st; v <= yhi + st * 1e-6; v += st) yt.push(v);
    }
    for (const v of yt) {
      const y = Y(v);
      ctx.fillStyle = PAL.bg3;
      for (let x = X0; x <= X1; x += 3) ctx.fillRect(x, y, 1, 1);
      ctx.fillStyle = PAL.ink2; ctx.fillText(o.yFormat(v), X0 - 5, y);
    }
    // x ticks
    ctx.textBaseline = 'alphabetic';
    const xt = o.xTicks ?? (() => { const st = niceStep(xhi - xlo, 5); const r: number[] = []; for (let v = Math.ceil(xlo / st) * st; v <= xhi; v += st) r.push(v); return r; })();
    let lastRight = -1e9;
    for (const v of xt) {
      if (v < xlo || v > xhi) continue;
      const x = X(v);
      const label = o.xFormat(v);
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = PAL.bg3; ctx.fillRect(x, Y1 + 1, 1, 3);
      if (x - tw / 2 < lastRight + 6) continue;
      ctx.fillStyle = PAL.ink2; ctx.textAlign = 'center'; ctx.fillText(label, Math.max(tw / 2 + 1, Math.min(w - tw / 2 - 1, x)), Y1 + 15);
      lastRight = x + tw / 2;
    }
    if (o.xCaption) { ctx.fillStyle = PAL.ink2; ctx.font = SMALL; ctx.textAlign = 'right'; ctx.fillText(o.xCaption, X1, height - 3); }
    if (o.yCaption) { ctx.fillStyle = PAL.ink2; ctx.font = SMALL; ctx.textAlign = 'left'; ctx.fillText(o.yCaption, 4, height - 3); }
    ctx.fillStyle = PAL.ink1; ctx.fillRect(X0, Y0, 1, Y1 - Y0 + 1); ctx.fillRect(X0, Y1, X1 - X0 + 1, 1);

    // markers
    ctx.font = SMALL; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    for (const p of placed) {
      ctx.fillStyle = p.m.color;
      const step = p.m.dotted ? 4 : 2;
      for (let y = 8 + p.r * 13 + 3; y <= Y1; y += step) ctx.fillRect(p.px, y, 1, step === 4 ? 2 : 1);
      ctx.fillStyle = PAL.bg0; ctx.fillRect(p.left - 1, 8 + p.r * 13 - 9, ctx.measureText(p.m.label).width + 6, 12);
      ctx.fillStyle = p.m.color; ctx.fillText(p.m.label, p.left + 2, 8 + p.r * 13);
    }

    // series
    for (const s of o.series) {
      const sp = s.points.filter((p) => Number.isFinite(p.y) && (!o.logX || p.x > 0) && (!o.logY || p.y > 0)).slice().sort((a, b) => a.x - b.x);
      const xy = sp.map((p) => [X(p.x), Y(p.y)] as [number, number]);
      pxLine(ctx, xy, s.color, s.fill ? Y1 - 1 : undefined, 0.12);
      for (const [x, y] of xy) { ctx.fillStyle = PAL.void; ctx.fillRect(x - 2, y - 2, 5, 5); ctx.fillStyle = s.color; ctx.fillRect(x - 1, y - 1, 3, 3); }
    }

    if (hoverPx >= X0 && hoverPx <= X1) {
      ctx.fillStyle = PAL.ink3;
      for (let y = Y0; y <= Y1; y += 2) ctx.fillRect(hoverPx, y, 1, 1);
    }
  };

  const onMove = (e: MouseEvent) => {
    if (!geom) return;
    const r = canvas.getBoundingClientRect();
    const px = e.clientX - r.left;
    hoverPx = Math.round(px);
    draw();
    const xv = geom.invX(px);
    const lines: Node[] = [h('div', { class: 'sc-chart-readout-head' }, o.xFormat(xv))];
    for (const s of o.series) {
      if (!s.points.length) continue;
      let best = s.points[0];
      for (const p of s.points) if (Math.abs(geom.X(p.x) - px) < Math.abs(geom.X(best.x) - px)) best = p;
      lines.push(h('div', null, h('i', { style: `background:${s.color}` }), `${s.name}: ${(s.format ?? o.yFormat)(best.y)} at ${o.xFormat(best.x)}`));
    }
    readout.replaceChildren(...lines);
    readout.style.display = 'block';
    const rw = readout.offsetWidth;
    readout.style.left = `${Math.max(0, Math.round(px + 14 + rw > geom.w ? px - rw - 14 : px + 14))}px`;
    readout.style.top = `${Math.max(0, Math.round(e.clientY - r.top - 10))}px`;
  };
  const onLeave = () => { hoverPx = -1; readout.style.display = 'none'; draw(); };
  canvas.addEventListener('mousemove', onMove);
  canvas.addEventListener('mouseleave', onLeave);
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => draw()) : null;
  ro?.observe(canvas);
  (document as Document & { fonts?: FontFaceSet }).fonts?.ready.then(() => draw()).catch(() => {});
  const raf = requestAnimationFrame(draw);
  root.destroy = () => {
    destroyed = true; ro?.disconnect(); cancelAnimationFrame(raf);
    canvas.removeEventListener('mousemove', onMove); canvas.removeEventListener('mouseleave', onLeave);
  };
  return root;
}

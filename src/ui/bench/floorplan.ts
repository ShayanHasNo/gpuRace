/** Small floorplan of a design with each block tinted by its measured utilisation. */
import type { Block, GpuDesign, Report } from '../../sim/types';
import { PAL, alpha, mix } from '../../render/palette';
import { drawBlock, drawDieBackground, drawLink } from '../../render/blocks';
import { makeCanvas } from '../../render/sprite';
import { h } from '../kit/kit';

const CELL = 12;

/** Utilisation tint: cool and dim when idle, warm gold when busy. */
export function utilTint(u: number): string {
  const t = Math.max(0, Math.min(1, u));
  return t < 0.5 ? mix(PAL.volt1, PAL.si4, t * 2) : mix(PAL.si4, PAL.au, (t - 0.5) * 2);
}

export function floorplan(design: GpuDesign, report: Report | null, maxPx = 260): HTMLElement {
  const W = Math.max(1, design.dieW), H = Math.max(1, design.dieH);
  const src = makeCanvas(W * CELL, H * CELL);
  const ctx = src.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  const util = new Map<string, number>();
  for (const b of report?.blocks ?? []) util.set(b.id, b.utilisation);
  const linkUtil = new Map<string, number>();
  for (const l of report?.links ?? []) linkUtil.set(`${l.a}|${l.b}`, l.utilisation);
  try {
    drawDieBackground(ctx, W, H, CELL);
    const byId = new Map<string, Block>(design.blocks.map((b) => [b.id, b]));
    for (const l of design.links) {
      const a = byId.get(l.a), b = byId.get(l.b);
      if (a && b) drawLink(ctx, l, a, b, CELL, 0, linkUtil.get(`${l.a}|${l.b}`) ?? 0.3);
    }
    for (const b of design.blocks) drawBlock(ctx, b, CELL, 0, { util: util.get(b.id) ?? 0, dieW: W, dieH: H });
    if (report) {
      for (const b of design.blocks) {
        const u = util.get(b.id) ?? 0;
        ctx.fillStyle = alpha(utilTint(u), 0.42);
        ctx.fillRect(b.x * CELL + 1, b.y * CELL + 1, b.w * CELL - 2, b.h * CELL - 2);
      }
    }
  } catch {
    ctx.fillStyle = PAL.bg1; ctx.fillRect(0, 0, src.width, src.height);
  }
  const k = Math.max(1, Math.floor(maxPx / Math.max(src.width, src.height)));
  const fit = Math.min(1, maxPx / Math.max(src.width * k, src.height * k));
  src.className = 'bl-pix bl-floor';
  src.style.width = `${Math.round(src.width * k * fit)}px`;
  src.style.height = `${Math.round(src.height * k * fit)}px`;
  // Labels as DOM overlays so they stay legible at any scale.
  const s = k * fit * CELL;
  const labels = report ? design.blocks.filter((b) => b.w * s >= 30 && b.h * s >= 16).map((b) => h('span', {
    class: 'bl-floor-label',
    style: `left:${Math.round(b.x * s) + 2}px;top:${Math.round(b.y * s) + 2}px`,
  }, `${Math.round((util.get(b.id) ?? 0) * 100)}%`)) : [];
  return h('div', { class: 'bl-floor-wrap', style: `width:${src.style.width};height:${src.style.height}` }, src, ...labels);
}

/** Legend strip for the utilisation tint. */
export function utilLegend(): HTMLElement {
  return h('div', { class: 'bl-util-legend' }, 'idle',
    ...[0, 0.2, 0.4, 0.6, 0.8, 1].map((u) => h('i', { style: `background:${utilTint(u)}` })), 'busy');
}

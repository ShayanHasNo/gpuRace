/** Small floorplan thumbnails rendered with the real block renderer. */
import type { Block, GpuDesign } from '../../sim/types';
import { PAL } from '../../render/palette';
import { makeCanvas } from '../../render/sprite';
import { drawBlock, drawLink, drawDieBackground } from '../../render/blocks';

const CELL = 12;
const cache = new Map<string, HTMLCanvasElement>();

function renderFull(design: GpuDesign): HTMLCanvasElement {
  const key = JSON.stringify([design.dieW, design.dieH, design.blocks, design.links]);
  const hit = cache.get(key);
  if (hit) return hit;
  const W = Math.max(1, design.dieW), H = Math.max(1, design.dieH);
  const cv = makeCanvas(W * CELL, H * CELL);
  const ctx = cv.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  try {
    drawDieBackground(ctx, W, H, CELL);
    const byId = new Map<string, Block>(design.blocks.map((b) => [b.id, b]));
    for (const l of design.links) {
      const a = byId.get(l.a), b = byId.get(l.b);
      if (a && b) drawLink(ctx, l, a, b, CELL, 0, 0.5);
    }
    for (const b of design.blocks) drawBlock(ctx, b, CELL, 0, { util: 0.6, dieW: W, dieH: H });
  } catch {
    ctx.fillStyle = PAL.bg1; ctx.fillRect(0, 0, cv.width, cv.height);
  }
  if (cache.size > 64) cache.clear();
  cache.set(key, cv);
  return cv;
}

/** Render a design's floorplan into a canvas whose longest side is sizePx CSS pixels. */
export function chipThumbnail(design: GpuDesign, sizePx: number): HTMLCanvasElement {
  const src = renderFull(design);
  const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
  const k = Math.min(sizePx / src.width, sizePx / src.height);
  const w = Math.max(1, Math.round(src.width * k)), hh = Math.max(1, Math.round(src.height * k));
  const out = document.createElement('canvas');
  out.width = w * dpr; out.height = hh * dpr;
  out.style.width = `${w}px`; out.style.height = `${hh}px`;
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'medium';
  ctx.drawImage(src, 0, 0, out.width, out.height);
  return out;
}

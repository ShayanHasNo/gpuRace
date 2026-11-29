import type { Dir, ObjectState, ObjectKind, WorldObject } from '../types';
import { TILE } from '../types';
import { PAL, canvas, strHash, type Ctx } from './util';
import { furniture } from './furniture';
import { equipment } from './equipment';
import { apartment } from './apartment';
import type { ObjSpec } from './spec';

const SPECS: Record<string, ObjSpec> = { ...furniture, ...equipment, ...apartment };
const PAD = 2;

interface Built { cv: HTMLCanvasElement; hi: HTMLCanvasElement | null; rise: number }
const cache = new Map<string, Built>();
const hashCache = new Map<string, number>();

function idHash(id: string): number {
  let h = hashCache.get(id);
  if (h === undefined) { h = strHash(id); hashCache.set(id, h); }
  return h;
}

function highlighted(src: HTMLCanvasElement): HTMLCanvasElement {
  const { cv, c } = canvas(src.width, src.height);
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) c.drawImage(src, dx, dy);
  c.globalCompositeOperation = 'source-in';
  c.fillStyle = PAL.au;
  c.fillRect(0, 0, cv.width, cv.height);
  c.globalCompositeOperation = 'source-over';
  c.globalAlpha = 0.9;
  c.drawImage(cv, 0, 0);
  c.globalAlpha = 1;
  c.drawImage(src, 0, 0);
  return cv;
}

function build(spec: ObjSpec, o: WorldObject, f: Dir, v: number): Built {
  const W = o.w * TILE, H = o.h * TILE;
  const rise = spec.rise(o);
  const { cv, c } = canvas(W + PAD * 2, H + rise + PAD * 2 + 2);
  c.translate(PAD, PAD + rise);
  spec.draw(c, W, H, f, v, rise);
  return { cv, hi: null, rise };
}

export function drawObjectArt(ctx: Ctx, obj: WorldObject, tick: number, state: ObjectState): void {
  const spec = SPECS[obj.kind as ObjectKind];
  if (!spec) return;
  const f: Dir = spec.facings ? (obj.facing ?? (obj.kind === 'sofa' || obj.kind === 'chair' ? 'down' : 'up')) : 'up';
  const hv = idHash(obj.id);
  const v = spec.variants && spec.variants > 1 ? hv % spec.variants : 0;
  const key = `${obj.kind}|${obj.w}x${obj.h}|${f}|${v}`;
  let b = cache.get(key);
  if (!b) { b = build(spec, obj, f, v); cache.set(key, b); }
  const px = obj.x * TILE, py = obj.y * TILE;
  ctx.imageSmoothingEnabled = false;
  let src = b.cv;
  if (state.highlighted) { if (!b.hi) b.hi = highlighted(b.cv); src = b.hi; }
  ctx.drawImage(src, px - PAD, py - b.rise - PAD);
  if (spec.anim) {
    ctx.save();
    ctx.translate(px, py);
    spec.anim(ctx, obj.w * TILE, obj.h * TILE, f, v, tick, state.active, b.rise);
    ctx.restore();
  }
}

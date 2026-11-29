/**
 * World art. All drawing is procedural, in the PCB palette (src/render/palette.ts).
 * These are placeholder bodies with the final signatures; the engine only calls this API.
 *
 * Every function draws at logical pixel coordinates on a context with smoothing off.
 */
import { PAL } from '../render/palette';
import { TILE, type Dir, type Floor, type ObjectState, type WorldObject } from './types';

type Ctx = CanvasRenderingContext2D;

/** Number of distinct character looks available to drawCharacter. */
export const LOOKS = 6;
/** Size of a character sprite in pixels. Feet are at the bottom centre. */
export const CHAR_W = 16;
export const CHAR_H = 24;

/** One floor tile at tile coordinates (tx, ty). */
export function drawFloor(ctx: Ctx, floor: Floor, tx: number, ty: number): void {
  if (floor === 'none') return;
  ctx.fillStyle = floor === 'wood' ? PAL.cu0 : floor === 'lab' ? PAL.si0 : PAL.bg2;
  ctx.fillRect(tx * TILE, ty * TILE, TILE, TILE);
}

/**
 * One wall tile. `open` says which neighbours are NOT wall (so faces and tops can be drawn):
 * bit 0 up, 1 right, 2 down, 3 left.
 */
export function drawWall(ctx: Ctx, tx: number, ty: number, open: number): void {
  ctx.fillStyle = open & 4 ? PAL.ink0 : PAL.void;
  ctx.fillRect(tx * TILE, ty * TILE, TILE, TILE);
}

/** An object, at its tile position. May draw above its footprint (tall furniture). */
export function drawObject(ctx: Ctx, obj: WorldObject, tick: number, state: ObjectState): void {
  void tick;
  ctx.fillStyle = state.highlighted ? PAL.au : obj.station ? PAL.si3 : PAL.ink1;
  ctx.fillRect(obj.x * TILE + 1, obj.y * TILE + 1, obj.w * TILE - 2, obj.h * TILE - 2);
}

/**
 * A character with feet at pixel (x, y). `frame` 0 is standing; 1..4 are walk frames.
 * `working` shows a seated/typing pose facing `dir`.
 */
export function drawCharacter(ctx: Ctx, look: number, dir: Dir, frame: number, x: number, y: number, working = false): void {
  void dir;
  void frame;
  void working;
  ctx.fillStyle = [PAL.teal, PAL.cu3, PAL.violet, PAL.info, PAL.good, PAL.magenta][look % LOOKS];
  ctx.fillRect(Math.round(x - 5), Math.round(y - 20), 10, 20);
}

/** The player's sprite uses the same poses with its own look. */
export function drawPlayer(ctx: Ctx, dir: Dir, frame: number, x: number, y: number): void {
  ctx.fillStyle = PAL.au;
  ctx.fillRect(Math.round(x - 5), Math.round(y - 20), 10, 20);
  void dir;
  void frame;
}

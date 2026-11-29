/**
 * World art. All drawing is procedural, in the PCB palette (src/render/palette.ts).
 * The engine only calls this API; the implementation lives in ./art/*.
 *
 * Every function draws at logical pixel coordinates on a context with smoothing off.
 *
 * Cache strategy: floors are periodic over 8x8 tiles and cached per (floor, tx&7, ty&7);
 * walls per (open mask, 4 texture variants); objects per (kind, footprint, facing, id-hash
 * variant) in offscreen canvases with the highlighted outline built lazily; characters per
 * (look, dir, frame, working). Only small animated overlays (screens, fans, LEDs) are drawn
 * per frame.
 */
import type { Dir, Floor, LightTone, ObjectState, WorldObject } from './types';
import { drawFloorTile } from './art/floors';
import { drawWallTile } from './art/walls';
import { drawObjectArt } from './art/objects';
import { charSprite, LOOK_DEFS, PLAYER_DEF } from './art/chars';

type Ctx = CanvasRenderingContext2D;

/** Number of distinct character looks available to drawCharacter. */
export const LOOKS = LOOK_DEFS.length;
/** Size of a character sprite in pixels. Feet are at the bottom centre. */
export const CHAR_W = 16;
export const CHAR_H = 24;

/** One floor tile at tile coordinates (tx, ty). */
export function drawFloor(ctx: Ctx, floor: Floor, tx: number, ty: number): void {
  drawFloorTile(ctx, floor, tx, ty);
}

/**
 * One wall tile. `open` says which neighbours are NOT wall (so faces and tops can be drawn):
 * bit 0 up, 1 right, 2 down, 3 left.
 */
export function drawWall(ctx: Ctx, tx: number, ty: number, open: number): void {
  drawWallTile(ctx, tx, ty, open);
}

/** An object, at its tile position. May draw above its footprint (tall furniture). */
export function drawObject(ctx: Ctx, obj: WorldObject, tick: number, state: ObjectState): void {
  drawObjectArt(ctx, obj, tick, state);
}

/**
 * A character with feet at pixel (x, y). `frame` 0 is standing; 1..4 are walk frames.
 * `working` shows a seated/typing pose facing `dir`.
 */
export function drawCharacter(ctx: Ctx, look: number, dir: Dir, frame: number, x: number, y: number, working = false): void {
  const i = ((look % LOOKS) + LOOKS) % LOOKS;
  const s = charSprite(LOOK_DEFS[i]!, `l${i}`, dir, frame, working);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(s, Math.round(x - CHAR_W / 2), Math.round(y - CHAR_H));
}

/** The player's sprite uses the same poses with its own look. */
export function drawPlayer(ctx: Ctx, dir: Dir, frame: number, x: number, y: number): void {
  const s = charSprite(PLAYER_DEF, 'player', dir, frame, false);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(s, Math.round(x - CHAR_W / 2), Math.round(y - CHAR_H));
}

// ---------------------------------------------------------------------------------------
// Atmosphere: the night city beyond the patio, the rain, and light. Placeholder bodies with
// the final signatures; all coordinates are logical pixels in world space unless noted.
// ---------------------------------------------------------------------------------------

/**
 * The night skyline, drawn into the world-space rectangle (x, y, w, h) that the map's
 * backdrop rows cover. `camX` is the camera's left edge in world pixels: use it to slide
 * distant layers more slowly than near ones (parallax). Animated by `tick` (60 per second).
 */
export function drawSkyline(ctx: Ctx, x: number, y: number, w: number, h: number, camX: number, tick: number): void {
  void camX;
  void tick;
  ctx.fillStyle = '#12101c';
  ctx.fillRect(x, y, w, h);
}

/** Rain falling through the world-space rectangle (outdoor areas and the skyline). */
export function drawRain(ctx: Ctx, x: number, y: number, w: number, h: number, intensity: number, tick: number): void {
  void ctx;
  void x;
  void y;
  void w;
  void h;
  void intensity;
  void tick;
}

/** Ripples and splashes on a wet outdoor floor rectangle. */
export function drawPuddles(ctx: Ctx, x: number, y: number, w: number, h: number, intensity: number, tick: number): void {
  void ctx;
  void x;
  void y;
  void w;
  void h;
  void intensity;
  void tick;
}

/** A soft pool of light centred on (cx, cy), radius in pixels. Drawn additively by the engine. */
export function drawGlow(ctx: Ctx, cx: number, cy: number, radius: number, tone: LightTone, strength: number): void {
  void ctx;
  void cx;
  void cy;
  void radius;
  void tone;
  void strength;
}

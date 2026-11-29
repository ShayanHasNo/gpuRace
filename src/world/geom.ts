/**
 * World geometry shared by the engine, NPCs, map validation and tests. Pure: no DOM.
 *
 * Positions are in tiles (floating point). A character's position is its feet. Its collision
 * body is a small "feet box": [x - FEET_HW, x + FEET_HW] x [y - FEET_H, y]. Because only the feet
 * collide, a character can stand directly in front of a wall or tall object and its sprite
 * overlaps what is behind it, and depth sorting decides what is drawn on top.
 */
import type { Grid, Pt } from './pathfind';
import { walkable } from './pathfind';
import type { Dir, Floor, Room, WorldMap, WorldObject } from './types';

export const FEET_HW = 0.28;
export const FEET_H = 0.25;
const EPS = 1e-4;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Objects drawn on the floor layer (never in front of a character). */
export const FLAT_KINDS = new Set<WorldObject['kind']>(['rug', 'door']);

export const DIR_VEC: Record<Dir, Pt> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

export const OPPOSITE: Record<Dir, Dir> = { up: 'down', down: 'up', left: 'right', right: 'left' };

export function tileAt(map: WorldMap, tx: number, ty: number): string {
  if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) return ' ';
  return map.tiles[ty]![tx] ?? ' ';
}

export function isWall(map: WorldMap, tx: number, ty: number): boolean {
  return tileAt(map, tx, ty) === '#';
}

/** Walkability: '.' tiles not covered by a solid object. */
export function buildGrid(map: WorldMap): Grid {
  const walk = new Uint8Array(map.width * map.height);
  for (let y = 0; y < map.height; y++) for (let x = 0; x < map.width; x++) walk[y * map.width + x] = tileAt(map, x, y) === '.' ? 1 : 0;
  for (const o of map.objects) {
    if (!o.solid) continue;
    for (let y = o.y; y < o.y + o.h; y++) for (let x = o.x; x < o.x + o.w; x++) {
      if (x >= 0 && y >= 0 && x < map.width && y < map.height) walk[y * map.width + x] = 0;
    }
  }
  return { w: map.width, h: map.height, walk };
}

/** Where a character stands on a tile: horizontally centred, feet a little below the middle. */
export function tileCenter(tx: number, ty: number): Pt {
  return { x: tx + 0.5, y: ty + 0.6 };
}

/** The tile a character's feet are on. */
export function tileOf(x: number, y: number): Pt {
  return { x: Math.floor(x), y: Math.floor(y - FEET_H / 2) };
}

/** True when the feet box at (x, y) overlaps any non-walkable tile. */
export function boxBlocked(grid: Grid, x: number, y: number, hw = FEET_HW, h = FEET_H): boolean {
  const x0 = Math.floor(x - hw), x1 = Math.floor(x + hw - 1e-9);
  const y0 = Math.floor(y - h), y1 = Math.floor(y - 1e-9);
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) if (!walkable(grid, tx, ty)) return true;
  return false;
}

export function feetBox(x: number, y: number, hw = FEET_HW, h = FEET_H): Rect {
  return { x: x - hw, y: y - h, w: hw * 2, h };
}

export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Extra blockers on top of the grid (e.g. NPC bodies), checked per candidate position. */
export type ExtraBlock = (x: number, y: number) => boolean;

export interface MoveResult {
  x: number;
  y: number;
  /** The X / Y component was stopped by the grid. */
  hitX: boolean;
  hitY: boolean;
  /** The X / Y component was stopped by an extra blocker. */
  softX: boolean;
  softY: boolean;
}

/**
 * Axis-separated movement: X first, then Y. When a component runs into a blocked tile the body is
 * placed flush against the tile edge, so it slides along walls. Moves must be smaller than one
 * tile (the engine moves at most ~0.1 tile per step). The body never ends up overlapping a blocked
 * tile if it started clear.
 */
export function moveBody(grid: Grid, x: number, y: number, dx: number, dy: number, extra?: ExtraBlock, hw = FEET_HW, h = FEET_H): MoveResult {
  const r: MoveResult = { x, y, hitX: false, hitY: false, softX: false, softY: false };
  if (dx !== 0) {
    let nx = x + dx;
    if (boxBlocked(grid, nx, y, hw, h)) {
      r.hitX = true;
      nx = dx > 0 ? Math.floor(nx + hw - 1e-9) - hw - EPS : Math.floor(nx - hw) + 1 + hw + EPS;
      if ((dx > 0 && nx < x) || (dx < 0 && nx > x) || boxBlocked(grid, nx, y, hw, h)) nx = x;
    }
    if (nx !== x && extra && extra(nx, y)) { r.softX = true; nx = x; }
    r.x = nx;
  }
  if (dy !== 0) {
    let ny = y + dy;
    if (boxBlocked(grid, r.x, ny, hw, h)) {
      r.hitY = true;
      ny = dy > 0 ? Math.floor(ny - 1e-9) - EPS : Math.floor(ny - h) + 1 + h + EPS;
      if ((dy > 0 && ny < y) || (dy < 0 && ny > y) || boxBlocked(grid, r.x, ny, hw, h)) ny = y;
    }
    if (ny !== y && extra && extra(r.x, ny)) { r.softY = true; ny = y; }
    r.y = ny;
  }
  return r;
}

/**
 * Movement with a corner assist: when a purely orthogonal move is stopped by the grid, and
 * shifting sideways by under half a tile would clear it, the body is nudged sideways. This makes
 * doorways easy to enter without pixel-perfect alignment.
 */
export function moveWithAssist(grid: Grid, x: number, y: number, dx: number, dy: number, extra?: ExtraBlock): MoveResult {
  const r = moveBody(grid, x, y, dx, dy, extra);
  const step = Math.hypot(dx, dy);
  if (dx !== 0 && dy === 0 && r.hitX && r.x === x) {
    for (const k of [0.1, 0.2, 0.3, 0.42]) {
      for (const s of [-1, 1]) {
        if (!boxBlocked(grid, x + dx, y + s * k) && !boxBlocked(grid, x, y + s * k)) {
          const n = moveBody(grid, r.x, r.y, 0, s * Math.min(step, k), extra);
          return { ...n, hitX: true, softX: r.softX };
        }
      }
    }
  } else if (dy !== 0 && dx === 0 && r.hitY && r.y === y) {
    for (const k of [0.1, 0.2, 0.3, 0.42]) {
      for (const s of [-1, 1]) {
        if (!boxBlocked(grid, x + s * k, y + dy) && !boxBlocked(grid, x + s * k, y)) {
          const n = moveBody(grid, r.x, r.y, s * Math.min(step, k), 0, extra);
          return { ...n, hitY: true, softY: r.softY };
        }
      }
    }
  }
  return r;
}

export function roomAt(map: WorldMap, tx: number, ty: number): Room | null {
  for (const r of map.rooms) if (tx >= r.x && ty >= r.y && tx < r.x + r.w && ty < r.y + r.h) return r;
  return null;
}

/** Floor to draw under a walkable tile: its room's, or a neighbouring room's for doorways. */
export function floorAt(map: WorldMap, tx: number, ty: number): Floor {
  if (tileAt(map, tx, ty) !== '.') return 'none';
  const r = roomAt(map, tx, ty);
  if (r) return r.floor;
  for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]] as const) {
    const n = roomAt(map, tx + dx, ty + dy);
    if (n) return n.floor;
  }
  return 'tile';
}

/** The `open` mask drawWall expects: bit 0 up, 1 right, 2 down, 3 left set when that neighbour is NOT wall. */
export function wallOpenMask(map: WorldMap, tx: number, ty: number): number {
  let m = 0;
  if (!isWall(map, tx, ty - 1)) m |= 1;
  if (!isWall(map, tx + 1, ty)) m |= 2;
  if (!isWall(map, tx, ty + 1)) m |= 4;
  if (!isWall(map, tx - 1, ty)) m |= 8;
  return m;
}

export interface StandSpot {
  x: number;
  y: number;
  /** Direction to face the object from this tile. */
  face: Dir;
}

/**
 * Tiles from which a character can use an object, walkable ones only. The object's front
 * (`facing`, default 'down') comes first, then the other sides, each in a fixed order.
 */
export function standSpots(grid: Grid, obj: WorldObject): StandSpot[] {
  const sides: Dir[] = [obj.facing ?? 'down', 'down', 'up', 'left', 'right'];
  const seen = new Set<string>();
  const out: StandSpot[] = [];
  for (const side of sides) {
    if (seen.has(side)) continue;
    seen.add(side);
    const tiles: Pt[] = [];
    if (side === 'down' || side === 'up') {
      const ty = side === 'down' ? obj.y + obj.h : obj.y - 1;
      // middle-out so the preferred tile is centred on the object
      const xs: number[] = [];
      for (let x = obj.x; x < obj.x + obj.w; x++) xs.push(x);
      const mid = obj.x + (obj.w - 1) / 2;
      xs.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid) || a - b);
      for (const x of xs) tiles.push({ x, y: ty });
    } else {
      const tx = side === 'right' ? obj.x + obj.w : obj.x - 1;
      for (let y = obj.y + obj.h - 1; y >= obj.y; y--) tiles.push({ x: tx, y });
    }
    for (const t of tiles) if (walkable(grid, t.x, t.y)) out.push({ ...t, face: OPPOSITE[side] });
  }
  return out;
}

export function dirFromVector(dx: number, dy: number, current: Dir): Dir {
  if (dx === 0 && dy === 0) return current;
  const ax = Math.abs(dx), ay = Math.abs(dy);
  // keep the current facing when moving diagonally and it matches one of the components
  if (ax > 0 && ay > 0 && Math.abs(ax - ay) < 0.35 * Math.max(ax, ay)) {
    if ((current === 'left' && dx < 0) || (current === 'right' && dx > 0) || (current === 'up' && dy < 0) || (current === 'down' && dy > 0)) return current;
  }
  if (ax > ay) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'down' : 'up';
}

/** Seeded PRNG (mulberry32): deterministic in tests and in NPC behaviour. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

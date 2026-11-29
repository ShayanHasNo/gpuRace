/** Player movement. Pure: no DOM. */
import { moveBody, moveWithAssist, dirFromVector, rectsOverlap, feetBox, tileCenter } from './geom';
import type { Grid, Pt } from './pathfind';
import type { Dir } from './types';

export const PLAYER_SPEED = 5; // tiles per second
/** Seconds of pushing against an employee before the player slips past them. */
export const PUSH_THROUGH = 0.35;

export interface PlayerState {
  x: number;
  y: number;
  dir: Dir;
  moving: boolean;
  /** 0 standing, 1..4 walking. */
  frame: number;
  walkT: number;
  /** Click-to-move waypoints (tiles), consumed front first. */
  path: Pt[] | null;
  /** Time spent pushing against an NPC. */
  push: number;
  /** Passing through NPCs until clear of them. */
  ghost: boolean;
  /** Seconds the ghost has been clear of every NPC. */
  ghostClear: number;
  /** Seconds without progress while following a path. */
  stuck: number;
}

export function makePlayer(x: number, y: number, dir: Dir): PlayerState {
  return { x, y, dir, moving: false, frame: 0, walkT: 0, path: null, push: 0, ghost: false, ghostClear: 0, stuck: 0 };
}

/** NPC feet boxes are a little narrower than the player's so passing in corridors is easy. */
const NPC_HW = 0.24;
const NPC_H = 0.22;

function overlapsAny(x: number, y: number, npcs: readonly Pt[]): boolean {
  const me = feetBox(x, y);
  return npcs.some((n) => rectsOverlap(me, feetBox(n.x, n.y, NPC_HW, NPC_H)));
}

/** A ghost stays a ghost until it has been clear of everyone for a moment. */
function updateGhost(p: PlayerState, dt: number, npcs: readonly Pt[]) {
  if (!p.ghost) { p.ghostClear = 0; return; }
  if (overlapsAny(p.x, p.y, npcs)) p.ghostClear = 0;
  else if ((p.ghostClear += dt) > 0.3) { p.ghost = false; p.ghostClear = 0; }
}

/**
 * Advance the player by dt. (ix, iy) is the keyboard direction (each -1..1); any keyboard input
 * cancels a click-to-move path. NPCs block softly: the player is stopped by them for
 * PUSH_THROUGH seconds of pushing and then passes through; if an NPC walks into the player,
 * the player can always move away.
 */
export function stepPlayer(p: PlayerState, ix: number, iy: number, dt: number, grid: Grid, npcs: readonly Pt[] = []): void {
  let vx = 0, vy = 0;
  if (ix !== 0 || iy !== 0) {
    p.path = null;
    const l = Math.hypot(ix, iy);
    vx = ix / l; vy = iy / l;
  } else if (p.path && p.path.length > 0) {
    const wp = tileCenter(p.path[0]!.x, p.path[0]!.y);
    const dx = wp.x - p.x, dy = wp.y - p.y;
    const d = Math.hypot(dx, dy);
    if (d < 0.04) {
      p.path.shift();
      if (p.path.length === 0) p.path = null;
    } else {
      // arrive exactly on the waypoint rather than overshooting it
      const k = Math.min(1, d / (PLAYER_SPEED * dt));
      vx = (dx / d) * k; vy = (dy / d) * k;
    }
  }

  const moving = vx !== 0 || vy !== 0;
  if (!moving) {
    p.moving = false;
    p.frame = 0;
    p.push = 0;
    updateGhost(p, dt, npcs);
    return;
  }

  const startOverlap = overlapsAny(p.x, p.y, npcs);
  // Never trap: if already overlapping someone, move freely until clear.
  const soft = p.ghost || startOverlap ? undefined : (x: number, y: number) => overlapsAny(x, y, npcs);
  const sx = vx * PLAYER_SPEED * dt, sy = vy * PLAYER_SPEED * dt;
  const r = p.path ? moveBody(grid, p.x, p.y, sx, sy, soft) : moveWithAssist(grid, p.x, p.y, sx, sy, soft);
  if (r.softX || r.softY) {
    p.push += dt;
    if (p.push >= PUSH_THROUGH) p.ghost = true;
  } else p.push = 0;

  const progressed = Math.abs(r.x - p.x) + Math.abs(r.y - p.y);
  p.x = r.x; p.y = r.y;
  updateGhost(p, dt, npcs);
  p.dir = dirFromVector(vx, vy, p.dir);
  p.moving = progressed > 1e-5;
  if (p.path) {
    p.stuck = progressed > 1e-4 ? 0 : p.stuck + dt;
    if (p.stuck > 0.8) { p.path = null; p.stuck = 0; }
  }
  if (p.moving) {
    p.walkT += dt;
    p.frame = 1 + (Math.floor(p.walkT * 9) % 4);
  } else p.frame = 0;
}


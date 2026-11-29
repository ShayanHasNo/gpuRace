/** Interaction-target selection. Pure: no DOM. */
import { DIR_VEC, type Rect } from './geom';
import type { Dir } from './types';

export const REACH = 1.3;

export interface Candidate<T = unknown> {
  id: string;
  /** Footprint (objects) or body (NPCs), in tiles. */
  rect: Rect;
  ref: T;
}

/** Nearest point of a rect to a point. */
function nearest(r: Rect, px: number, py: number): { x: number; y: number } {
  return { x: Math.max(r.x, Math.min(r.x + r.w, px)), y: Math.max(r.y, Math.min(r.y + r.h, py)) };
}

/**
 * The interactable the player is addressing: within `reach` tiles of the player's feet and
 * roughly in front of them (within about 75 degrees of the facing direction). Among those, the
 * closest wins, with a bonus for being straight ahead. Returns null when nothing qualifies.
 */
export function pickTarget<T>(px: number, py: number, facing: Dir, cands: readonly Candidate<T>[], reach = REACH): Candidate<T> | null {
  const f = DIR_VEC[facing];
  // measure from the middle of the feet box rather than the very bottom
  const ox = px, oy = py - 0.12;
  let best: Candidate<T> | null = null;
  let bestScore = Infinity;
  for (const c of cands) {
    const n = nearest(c.rect, ox, oy);
    const vx = n.x - ox, vy = n.y - oy;
    const d = Math.hypot(vx, vy);
    if (d > reach) continue;
    let dot = 1;
    if (d > 0.05) {
      dot = (vx * f.x + vy * f.y) / d;
      if (dot < 0.25) continue;
    } else {
      // touching/overlapping: require the rect's centre not to be behind us
      const cx = c.rect.x + c.rect.w / 2 - ox, cy = c.rect.y + c.rect.h / 2 - oy;
      if (cx * f.x + cy * f.y < -0.05) continue;
    }
    const score = d - 0.4 * dot;
    if (score < bestScore) { bestScore = score; best = c; }
  }
  return best;
}

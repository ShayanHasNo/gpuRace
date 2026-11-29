import type { Dir, WorldObject } from '../types';
import type { Ctx } from './util';

export interface ObjSpec {
  /** Pixels the art rises above the footprint. */
  rise: (o: WorldObject) => number;
  /** Number of id-hash variants (1 = none). */
  variants?: number;
  /** Cache separately per facing. */
  facings?: boolean;
  /** Static art; origin (0,0) is the footprint's top-left, W,H its pixel size. */
  draw: (c: Ctx, W: number, H: number, f: Dir, v: number, rise: number) => void;
  /** Per-frame animated overlay in the same coordinates. */
  anim?: (c: Ctx, W: number, H: number, f: Dir, v: number, tick: number, active: boolean, rise: number) => void;
}

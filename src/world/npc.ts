/**
 * Employee behaviour. Pure and deterministic given a seed: no DOM, no Math.random.
 *
 * Each NPC loops: work at home (facing their desk) -> walk to a haunt -> idle/chat a few
 * seconds -> walk home. Paths come from A* on the walkability grid (4-neighbour, so a body moving
 * between tile centres never touches a blocked tile). No two NPCs head for the same tile. An NPC
 * whose next tile holds the player or another NPC waits briefly, then walks through, so nobody
 * is ever stuck.
 */
import { DIR_VEC, FLAT_KINDS, OPPOSITE, dirFromVector, rng, tileAt, tileCenter, tileOf } from './geom';
import { findPath, walkable, type Grid, type Pt } from './pathfind';
import type { Dir, NpcSpec, WorldMap, WorldObject } from './types';

export type NpcMode = 'work' | 'walk' | 'idle' | 'talk';

export interface NpcActor {
  spec: NpcSpec;
  /** Feet position in tiles. */
  x: number;
  y: number;
  dir: Dir;
  mode: NpcMode;
  /** 0 standing, 1..4 walking. */
  frame: number;
  /** Seconds left in the current work/idle spell. */
  timer: number;
  /** Remaining waypoints (tiles) while walking. */
  path: Pt[];
  /** Tile this NPC is walking to or standing at. */
  target: Pt;
  /** The object at their home spot (their workstation), if any. */
  homeObj: WorldObject | null;
  /** Seconds spent waiting for the next tile to clear. */
  wait: number;
  walkT: number;
  /** Mode to return to after a conversation. */
  resume: NpcMode;
}

export const NPC_SPEED = 2.6; // tiles per second
const WAIT_LIMIT = 1.1; // seconds before walking through an obstruction

export interface NpcSimOpts {
  seed?: number;
}

export class NpcSim {
  readonly actors: NpcActor[];
  private readonly rand: () => number;

  constructor(private readonly map: WorldMap, private readonly grid: Grid, opts: NpcSimOpts = {}) {
    this.rand = rng(opts.seed ?? 1);
    this.actors = map.npcs.map((spec) => {
      const p = tileCenter(spec.home.x, spec.home.y);
      return {
        spec, x: p.x, y: p.y, dir: spec.home.facing, mode: 'work' as NpcMode, frame: 0,
        timer: 6 + this.rand() * 26, path: [], target: { x: spec.home.x, y: spec.home.y },
        homeObj: objectFacing(map, spec.home.x, spec.home.y, spec.home.facing), wait: 0, walkT: 0, resume: 'work' as NpcMode,
      };
    });
  }

  get(id: string): NpcActor | undefined {
    return this.actors.find((a) => a.spec.id === id);
  }

  /** The object each NPC is working at right now (null when away from their desk). */
  workingAt(): Map<string, WorldObject | null> {
    const m = new Map<string, WorldObject | null>();
    for (const a of this.actors) m.set(a.spec.id, isWorking(a) ? a.homeObj : null);
    return m;
  }

  /** Ids of objects someone is working at. */
  activeObjectIds(): Set<string> {
    const s = new Set<string>();
    for (const a of this.actors) if (isWorking(a) && a.homeObj) s.add(a.homeObj.id);
    return s;
  }

  /** Stop and face a point (the player) for a conversation. */
  hold(id: string, faceX: number, faceY: number) {
    const a = this.get(id);
    if (!a) return;
    if (a.mode !== 'talk') a.resume = a.mode;
    a.mode = 'talk';
    a.frame = 0;
    a.dir = dirFromVector(faceX - a.x, faceY - a.y, a.dir);
  }

  /** Let everyone in a conversation carry on. */
  releaseAll() {
    for (const a of this.actors) if (a.mode === 'talk') {
      a.mode = a.resume;
      if (a.mode === 'work') a.dir = a.spec.home.facing;
    }
  }

  /** Advance by dt seconds. `player` is the player's feet position, used for courtesy waits. */
  step(dt: number, player: Pt | null = null) {
    const playerTile = player ? tileOf(player.x, player.y) : null;
    for (const a of this.actors) {
      switch (a.mode) {
        case 'talk':
          break;
        case 'work':
        case 'idle':
          a.frame = 0;
          a.timer -= dt;
          if (a.timer <= 0) this.leave(a);
          break;
        case 'walk':
          this.walk(a, dt, playerTile);
          break;
      }
    }
  }

  private reserved(except: NpcActor): Set<string> {
    const s = new Set<string>();
    for (const b of this.actors) {
      if (b === except) continue;
      s.add(`${b.target.x},${b.target.y}`);
      s.add(`${b.spec.home.x},${b.spec.home.y}`);
      const t = tileOf(b.x, b.y);
      s.add(`${t.x},${t.y}`);
    }
    return s;
  }

  private leave(a: NpcActor) {
    const here = tileOf(a.x, a.y);
    const atHome = here.x === a.spec.home.x && here.y === a.spec.home.y;
    let dest: Pt | null = null;
    if (atHome) {
      const res = this.reserved(a);
      const free = a.spec.haunts.filter((h) => !res.has(`${h.x},${h.y}`) && walkable(this.grid, h.x, h.y));
      if (free.length > 0) dest = free[Math.floor(this.rand() * free.length)]!;
    } else {
      dest = { x: a.spec.home.x, y: a.spec.home.y };
    }
    const path = dest ? findPath(this.grid, here, dest) : null;
    if (!dest || !path) {
      // nowhere to go right now: keep doing what they were doing a little longer
      a.timer = 5 + this.rand() * 10;
      return;
    }
    a.target = dest;
    a.path = path.slice(1);
    a.mode = 'walk';
    a.wait = 0;
  }

  private walk(a: NpcActor, dt: number, playerTile: Pt | null) {
    const next = a.path[0];
    if (!next) { this.arrive(a); return; }
    const here = tileOf(a.x, a.y);
    const entering = next.x !== here.x || next.y !== here.y;
    if (entering && a.wait < WAIT_LIMIT) {
      const busy = (playerTile && playerTile.x === next.x && playerTile.y === next.y)
        || this.actors.some((b) => b !== a && (() => { const t = tileOf(b.x, b.y); return t.x === next.x && t.y === next.y; })());
      if (busy) {
        a.wait += dt;
        a.frame = 0;
        return;
      }
    }
    const goal = tileCenter(next.x, next.y);
    const dx = goal.x - a.x, dy = goal.y - a.y;
    const d = Math.hypot(dx, dy);
    const stepLen = NPC_SPEED * dt;
    if (d > 1e-6) a.dir = dirFromVector(dx, dy, a.dir);
    if (d <= stepLen) {
      a.x = goal.x; a.y = goal.y;
      a.path.shift();
      a.wait = 0;
      if (a.path.length === 0) { this.arrive(a); return; }
    } else {
      a.x += (dx / d) * stepLen;
      a.y += (dy / d) * stepLen;
    }
    a.walkT += dt;
    a.frame = 1 + (Math.floor(a.walkT * 7) % 4);
  }

  private arrive(a: NpcActor) {
    a.frame = 0;
    a.path = [];
    const atHome = a.target.x === a.spec.home.x && a.target.y === a.spec.home.y;
    if (atHome) {
      a.mode = 'work';
      a.dir = a.spec.home.facing;
      a.timer = 25 + this.rand() * 35;
    } else {
      a.mode = 'idle';
      a.timer = 4 + this.rand() * 6;
      a.dir = this.idleFacing(a);
    }
  }

  /** Face a nearby colleague who is also idle (a chat), else whatever is next to them. */
  private idleFacing(a: NpcActor): Dir {
    let best: NpcActor | null = null;
    let bd = 2.6;
    for (const b of this.actors) {
      if (b === a || b.mode !== 'idle') continue;
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      if (d < bd) { bd = d; best = b; }
    }
    if (best) {
      best.dir = dirFromVector(a.x - best.x, a.y - best.y, best.dir);
      return dirFromVector(best.x - a.x, best.y - a.y, a.dir);
    }
    const t = tileOf(a.x, a.y);
    for (const dir of ['up', 'left', 'right', 'down'] as Dir[]) if (objectFacing(this.map, t.x, t.y, dir)) return dir;
    // nothing to look at: face away from the nearest wall
    for (const dir of ['up', 'left', 'right', 'down'] as Dir[]) {
      const v = DIR_VEC[dir];
      if (tileAt(this.map, t.x + v.x, t.y + v.y) === '#') return OPPOSITE[dir];
    }
    return a.dir;
  }
}

function isWorking(a: NpcActor): boolean {
  if (a.mode !== 'work' && !(a.mode === 'talk' && a.resume === 'work')) return false;
  const t = tileOf(a.x, a.y);
  return t.x === a.spec.home.x && t.y === a.spec.home.y;
}

/** The non-flat object on the tile next to (tx, ty) in direction `dir`. */
export function objectFacing(map: WorldMap, tx: number, ty: number, dir: Dir): WorldObject | null {
  const v = DIR_VEC[dir];
  const x = tx + v.x, y = ty + v.y;
  for (const ob of map.objects) {
    if (FLAT_KINDS.has(ob.kind) || ob.kind === 'chair') continue;
    if (x >= ob.x && y >= ob.y && x < ob.x + ob.w && y < ob.y + ob.h) return ob;
  }
  return null;
}

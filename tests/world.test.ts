import { describe, expect, it } from 'vitest';
import { OFFICE, REQUIRED_STATIONS, stationCandidates, validateMap } from '../src/world/map';
import { findPath, flood, pathCost, walkable, type Grid } from '../src/world/pathfind';
import { FEET_H, FEET_HW, boxBlocked, buildGrid, feetBox, moveBody, moveWithAssist, rectsOverlap, rng, standSpots, tileCenter, tileOf, wallOpenMask } from '../src/world/geom';
import { pickTarget } from '../src/world/interact';
import { NpcSim } from '../src/world/npc';
import { makePlayer, stepPlayer, PUSH_THROUGH } from '../src/world/player';
import type { Dir, WorldMap } from '../src/world/types';

function gridFrom(rows: string[]): Grid {
  const w = rows[0]!.length, h = rows.length;
  const walk = new Uint8Array(w * h);
  rows.forEach((r, y) => { for (let x = 0; x < w; x++) walk[y * w + x] = r[x] === '.' ? 1 : 0; });
  return { w, h, walk };
}

/** Brute-force reference: corner-safe 8-neighbour shortest cost by repeated relaxation. */
function dijkstra(g: Grid, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const d = new Float64Array(g.w * g.h).fill(Infinity);
  d[a.y * g.w + a.x] = 0;
  for (let changed = true; changed;) {
    changed = false;
    for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
      if (!walkable(g, x, y)) continue;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx, ny = y + dy;
        if (!walkable(g, nx, ny)) continue;
        if (dx && dy && (!walkable(g, x + dx, y) || !walkable(g, x, y + dy))) continue;
        const c = d[y * g.w + x]! + (dx && dy ? Math.SQRT2 : 1);
        if (c < d[ny * g.w + nx]! - 1e-12) { d[ny * g.w + nx] = c; changed = true; }
      }
    }
  }
  return d[b.y * g.w + b.x]!;
}

describe('office map', () => {
  it('is valid', () => {
    expect(validateMap(OFFICE)).toEqual([]);
  });

  it('has the expected size and rooms', () => {
    expect(OFFICE.width).toBe(56);
    expect(OFFICE.height).toBe(36);
    const names = OFFICE.rooms.map((r) => r.name);
    for (const n of ['Executive Office', 'Architecture Lab', 'Computational Testing Lab', 'Research Lab', 'Software Corner', 'Conference Room', 'Break Nook']) expect(names).toContain(n);
    for (const r of OFFICE.rooms.filter((r) => r.id !== 'corridor')) expect(Math.max(r.w, r.h)).toBeLessThanOrEqual(15);
  });

  it('labels the lease doors and the architecture station', () => {
    const by = (s: string) => OFFICE.objects.find((o) => o.station === s)!;
    expect(by('hardware-lab').label).toBe('Hardware lab — for lease');
    expect(by('fab').label).toBe('Manufacturing wing — not built');
    expect(by('architecture').label).toBe('Architecture workstation');
    expect(by('hardware-lab').kind).toBe('leaseDoor');
  });

  it('validateMap catches broken maps', () => {
    const bad: WorldMap = { ...OFFICE, objects: OFFICE.objects.filter((o) => o.station !== 'research') };
    expect(validateMap(bad).some((e) => e.includes('research'))).toBe(true);
    const walled: WorldMap = { ...OFFICE, objects: [...OFFICE.objects, { id: 'x', kind: 'plant', x: 0, y: 0, w: 1, h: 1, solid: true }] };
    expect(validateMap(walled).some((e) => e.includes('overlaps wall'))).toBe(true);
    const dup: WorldMap = { ...OFFICE, objects: [...OFFICE.objects, { id: 'y', kind: 'plant', x: 34, y: 6, w: 1, h: 1, solid: true }] };
    expect(validateMap(dup).some((e) => e.includes('overlap'))).toBe(true);
  });

  it('every station has a reachable interaction tile that targets it', () => {
    const grid = buildGrid(OFFICE);
    const dist = flood(grid, OFFICE.spawn);
    const cands = stationCandidates(OFFICE);
    for (const st of REQUIRED_STATIONS) {
      const ob = OFFICE.objects.find((o) => o.station === st)!;
      const spots = standSpots(grid, ob).filter((s) => dist[s.y * OFFICE.width + s.x]! >= 0);
      expect(spots.length, st).toBeGreaterThan(0);
      const s = spots[0]!;
      const path = findPath(grid, OFFICE.spawn, s);
      expect(path, st).not.toBeNull();
      const p = tileCenter(s.x, s.y);
      expect(pickTarget(p.x, p.y, s.face, cands)?.ref.station).toBe(st);
      // facing away: nothing selected
      const away: Dir = s.face === 'up' ? 'down' : s.face === 'down' ? 'up' : s.face === 'left' ? 'right' : 'left';
      expect(pickTarget(p.x, p.y, away, cands)?.ref.station).not.toBe(st);
    }
  });

  it('marks wall faces with the open mask', () => {
    // the corridor's north wall above x=10 has floor below it
    expect(wallOpenMask(OFFICE, 10, 15) & 4).toBe(4);
    // a wall between two walls left/right and walls nowhere else vertically: outer top row
    expect(wallOpenMask(OFFICE, 10, 0) & 1).toBe(1);
  });
});

describe('pathfinding', () => {
  const g = gridFrom([
    '..........',
    '.########.',
    '.#......#.',
    '.#.####.#.',
    '...#..#...',
  ]);

  it('finds shortest 4-neighbour paths', () => {
    const p = findPath(g, { x: 0, y: 0 }, { x: 9, y: 0 })!;
    expect(p.length).toBe(10);
    expect(p[0]).toEqual({ x: 0, y: 0 });
    expect(p[p.length - 1]).toEqual({ x: 9, y: 0 });
    for (let i = 1; i < p.length; i++) expect(Math.abs(p[i]!.x - p[i - 1]!.x) + Math.abs(p[i]!.y - p[i - 1]!.y)).toBe(1);
    const q = findPath(g, { x: 0, y: 4 }, { x: 9, y: 4 })!;
    // through the box's opening at (2,3) and out at (7,3) beats going round the top (17)
    expect(q.length - 1).toBe(13);
    expect(q).toContainEqual({ x: 2, y: 2 });
  });

  it('agrees with BFS distances on the office grid', () => {
    const grid = buildGrid(OFFICE);
    const dist = flood(grid, OFFICE.spawn);
    const r = rng(3);
    let checked = 0;
    while (checked < 40) {
      const x = Math.floor(r() * grid.w), y = Math.floor(r() * grid.h);
      if (!walkable(grid, x, y) || dist[y * grid.w + x]! < 0) continue;
      const p = findPath(grid, OFFICE.spawn, { x, y })!;
      expect(p.length - 1).toBe(dist[y * grid.w + x]);
      checked++;
    }
  });

  it('diagonal paths are corner-safe and no longer than orthogonal ones', () => {
    const open = gridFrom(['.....', '.....', '..#..', '.....', '.....']);
    const p = findPath(open, { x: 0, y: 0 }, { x: 4, y: 4 }, { diagonal: true })!;
    expect(pathCost(p)).toBeCloseTo(dijkstra(open, { x: 0, y: 0 }, { x: 4, y: 4 }), 6);
    expect(pathCost(p)).toBeLessThan(8);
    for (let i = 1; i < p.length; i++) {
      const a = p[i - 1]!, b = p[i]!;
      if (a.x !== b.x && a.y !== b.y) {
        expect(walkable(open, b.x, a.y)).toBe(true);
        expect(walkable(open, a.x, b.y)).toBe(true);
      }
    }
  });

  it('returns null when blocked', () => {
    const shut = gridFrom(['..#..', '..#..', '..#..']);
    expect(findPath(shut, { x: 0, y: 0 }, { x: 4, y: 2 })).toBeNull();
    expect(findPath(shut, { x: 0, y: 0 }, { x: 2, y: 0 })).toBeNull();
    expect(findPath(shut, { x: 1, y: 1 }, { x: 1, y: 1 })).toEqual([{ x: 1, y: 1 }]);
  });
});

describe('collision', () => {
  const grid = buildGrid(OFFICE);

  it('never lets the feet box enter a wall or solid object during random movement', () => {
    const r = rng(11);
    for (let run = 0; run < 12; run++) {
      // start on a random walkable tile
      let x = 0, y = 0;
      for (;;) {
        const tx = Math.floor(r() * grid.w), ty = Math.floor(r() * grid.h);
        if (walkable(grid, tx, ty)) { const c = tileCenter(tx, ty); x = c.x; y = c.y; break; }
      }
      expect(boxBlocked(grid, x, y)).toBe(false);
      let dx = 0, dy = 0;
      for (let i = 0; i < 3000; i++) {
        if (i % 20 === 0) { dx = Math.round(r() * 2 - 1); dy = Math.round(r() * 2 - 1); }
        const l = Math.hypot(dx, dy) || 1;
        const sp = 0.02 + r() * 0.1;
        const m = (i & 1) ? moveBody(grid, x, y, (dx / l) * sp, (dy / l) * sp) : moveWithAssist(grid, x, y, (dx / l) * sp, (dy / l) * sp);
        x = m.x; y = m.y;
        if (boxBlocked(grid, x, y)) expect.fail(`run ${run} step ${i}: feet box in a wall at ${x},${y}`);
      }
    }
  });

  it('slides along walls instead of stopping', () => {
    // corridor y 16..18; push up-right against the north wall at x=10
    let x = 10.5, y = 16.6;
    for (let i = 0; i < 60; i++) { const m = moveBody(grid, x, y, 0.06, -0.06); x = m.x; y = m.y; }
    expect(y).toBeGreaterThan(16 + FEET_H - 1e-3);
    expect(y).toBeLessThan(16 + FEET_H + 0.01);
    expect(x).toBeGreaterThan(13.5);
  });

  it('stops flush against a desk and can stand in front of it', () => {
    // architecture workstation x 16..18, y 6; approach from below
    let x = 17.5, y = 8.6;
    for (let i = 0; i < 60; i++) { const m = moveBody(grid, x, y, 0, -0.08); x = m.x; y = m.y; }
    expect(y - FEET_H).toBeGreaterThanOrEqual(7);
    expect(y - FEET_H).toBeLessThan(7.01);
  });

  it('player steps never enter walls and pass through doorways with the corner assist', () => {
    const p = makePlayer(20.2, 17.6, 'up'); // slightly off the Architecture Lab door (x 20..21)
    for (let i = 0; i < 120; i++) stepPlayer(p, 0, -1, 1 / 60, grid);
    expect(p.y).toBeLessThan(15);
    expect(boxBlocked(grid, p.x, p.y)).toBe(false);
    expect(FEET_HW).toBeLessThan(0.5);
  });

  it('NPCs block softly: the player gets through after a short push', () => {
    const p = makePlayer(10.5, 17.6, 'right');
    const npc = [{ x: 11.5, y: 17.6 }];
    for (let i = 0; i < 6; i++) stepPlayer(p, 1, 0, 1 / 60, grid, npc);
    const blockedX = p.x;
    expect(blockedX).toBeLessThan(11.5 - 0.4);
    for (let i = 0; i < Math.ceil(PUSH_THROUGH * 60) + 60; i++) stepPlayer(p, 1, 0, 1 / 60, grid, npc);
    expect(p.x).toBeGreaterThan(12.2);
  });

  it('follows a click-to-move path', () => {
    const p = makePlayer(26.5, 17.6, 'down');
    p.path = findPath(grid, tileOf(p.x, p.y), { x: 17, y: 8 }, { diagonal: true });
    expect(p.path).not.toBeNull();
    for (let i = 0; i < 60 * 10 && p.path; i++) {
      stepPlayer(p, 0, 0, 1 / 60, grid);
      expect(boxBlocked(grid, p.x, p.y)).toBe(false);
    }
    expect(p.path).toBeNull();
    expect(tileOf(p.x, p.y)).toEqual({ x: 17, y: 8 });
  });
});

describe('interaction target', () => {
  it('picks the nearest thing in front, within reach', () => {
    const a = { id: 'a', rect: { x: 5, y: 5, w: 2, h: 1 }, ref: 'a' };
    const b = { id: 'b', rect: { x: 8, y: 6, w: 1, h: 1 }, ref: 'b' };
    expect(pickTarget(5.5, 6.6, 'up', [a, b])?.id).toBe('a');
    expect(pickTarget(5.5, 6.6, 'down', [a, b])).toBeNull();
    expect(pickTarget(7.5, 6.6, 'right', [a, b])?.id).toBe('b');
    expect(pickTarget(5.5, 9.6, 'up', [a, b])).toBeNull(); // too far
  });
});

describe('npc simulation', () => {
  const grid = buildGrid(OFFICE);
  const solids = OFFICE.objects.filter((o) => o.solid);

  it('runs 10 simulated minutes without leaving walkable tiles or overlapping solids', () => {
    const sim = new NpcSim(OFFICE, grid, { seed: 5 });
    const r = rng(9);
    let player = { x: 26.5, y: 17.6 };
    const visitedModes = new Set<string>();
    const targets = new Set<string>();
    for (let i = 0; i < 60 * 600; i++) {
      // a wandering player in the corridor, so courtesy waits are exercised
      if (i % 30 === 0) player = { x: 2 + r() * 50, y: 16.4 + r() * 2.4 };
      sim.step(1 / 60, player);
      const tgt = new Set<string>();
      for (const a of sim.actors) {
        visitedModes.add(a.mode);
        const where = `${a.spec.id} at ${a.x.toFixed(3)},${a.y.toFixed(3)} step ${i}`;
        if (boxBlocked(grid, a.x, a.y)) expect.fail(`feet box blocked: ${where}`);
        const t = tileOf(a.x, a.y);
        if (!walkable(grid, t.x, t.y)) expect.fail(`not on a walkable tile: ${where}`);
        const box = feetBox(a.x, a.y);
        for (const s of solids) if (rectsOverlap(box, s)) expect.fail(`overlaps ${s.id}: ${where}`);
        if (a.mode === 'walk' || a.mode === 'idle') {
          const k = `${a.target.x},${a.target.y}`;
          if (tgt.has(k)) expect.fail(`two NPCs target ${k} (step ${i})`);
          tgt.add(k);
          if (a.mode === 'idle') targets.add(`${a.spec.id}@${k}`);
        }
      }
    }
    expect(visitedModes.has('walk')).toBe(true);
    expect(visitedModes.has('idle')).toBe(true);
    expect(targets.size).toBeGreaterThan(4);
  }, 60_000);

  it('is deterministic for a seed and reports where people work', () => {
    const a = new NpcSim(OFFICE, grid, { seed: 42 });
    const b = new NpcSim(OFFICE, grid, { seed: 42 });
    for (let i = 0; i < 60 * 120; i++) { a.step(1 / 60); b.step(1 / 60); }
    expect(a.actors.map((x) => [x.x, x.y, x.mode])).toEqual(b.actors.map((x) => [x.x, x.y, x.mode]));
    const fresh = new NpcSim(OFFICE, grid, { seed: 1 });
    const w = fresh.workingAt();
    expect(w.get('ines')?.id).toBe('ws-arch-2');
    expect(w.get('dev')?.id).toBe('bench-2');
    expect(w.get('rae')?.id).toBe('ws-sw-2');
    expect(w.get('tomas')?.id).toBe('ws-res');
    expect(fresh.activeObjectIds().size).toBe(4);
  });
});

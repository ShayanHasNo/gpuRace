import { describe, expect, it } from 'vitest';
import { APARTMENT, OFFICE, REQUIRED_STATIONS, glassRowOf, stationCandidates, validateMap } from '../src/world/map';
import { flicker, pickScale } from '../src/world/engine';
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

describe('apartment map', () => {
  const grid = buildGrid(OFFICE);
  const dist = flood(grid, OFFICE.spawn);
  const reach = (x: number, y: number) => walkable(grid, x, y) && dist[y * OFFICE.width + x]! >= 0;
  const patio = OFFICE.rooms.find((r) => r.outdoor)!;
  const gy = glassRowOf(OFFICE);

  it('is valid', () => {
    expect(validateMap(OFFICE)).toEqual([]);
    expect(APARTMENT).toBe(OFFICE);
  });

  it('is a small loft: skyline band, patio, glass row, one open interior', () => {
    expect(OFFICE.width).toBeGreaterThanOrEqual(30);
    expect(OFFICE.width).toBeLessThanOrEqual(34);
    const bd = OFFICE.backdrop!;
    expect(bd).toMatchObject({ kind: 'city-night', y: 0 });
    expect(bd.rows).toBeGreaterThanOrEqual(9);
    expect(bd.rows).toBeLessThanOrEqual(10);
    expect(patio).toMatchObject({ name: 'Patio', floor: 'patio', y: bd.rows, h: 3 });
    expect(patio.w).toBeGreaterThanOrEqual(OFFICE.width * 0.7);
    expect(gy).toBe(patio.y + patio.h);
    const names = OFFICE.rooms.map((r) => r.name);
    for (const n of ['Design desk', 'Test bench', 'Research nook', "Founder's desk", 'Lounge', 'Software desk', 'Kitchenette', 'Patio']) expect(names).toContain(n);
    const interior = OFFICE.rooms.filter((r) => !r.outdoor);
    for (const r of interior) expect(r.floor === 'warmwood' || r.id === 'closet').toBe(true);
    const depth = Math.max(...interior.map((r) => r.y + r.h)) - (gy + 1);
    expect(depth).toBeGreaterThanOrEqual(14);
    expect(depth).toBeLessThanOrEqual(15);
    expect(OFFICE.darkness!).toBeGreaterThanOrEqual(0.45);
    expect(OFFICE.darkness!).toBeLessThanOrEqual(0.55);
    // spawn inside, facing the view
    expect(OFFICE.spawn.facing).toBe('up');
    expect(OFFICE.spawn.y).toBeGreaterThan(gy);
  });

  it('labels the stations and has no lease doors', () => {
    const by = (s: string) => OFFICE.objects.find((o) => o.station === s)!;
    expect(by('architecture').label).toBe('Architecture workstation');
    expect(by('handbook')).toMatchObject({ kind: 'referenceStand', label: 'Engineering handbook' });
    expect(by('testing')).toMatchObject({ kind: 'testBench', label: 'Test bench' });
    expect(by('executive')).toMatchObject({ kind: 'executiveDesk', label: "Founder's desk" });
    expect(by('conference')).toMatchObject({ kind: 'conferenceTable', label: 'Coffee table: market review' });
    expect(REQUIRED_STATIONS.slice().sort()).toEqual(['architecture', 'conference', 'executive', 'handbook', 'research', 'software', 'testing']);
    expect(OFFICE.objects.some((o) => o.kind === 'leaseDoor' || o.station === 'hardware-lab' || o.station === 'fab')).toBe(false);
    // the test bench sits by the glass
    expect(by('testing').y - gy).toBeLessThanOrEqual(2);
  });

  it('builds the glass wall with one two-tile door', () => {
    const glass = OFFICE.objects.filter((o) => o.kind === 'glassWall' || o.kind === 'glassDoor');
    for (const g of glass) expect(g.y).toBe(gy);
    const doors = glass.filter((g) => g.kind === 'glassDoor');
    expect(doors).toHaveLength(1);
    expect(doors[0]!.w).toBe(2);
    expect(doors[0]!.solid).toBe(false);
    for (let x = 0; x < OFFICE.width; x++) {
      const inDoor = x >= doors[0]!.x && x < doors[0]!.x + 2;
      expect(walkable(grid, x, gy), `glass row x=${x}`).toBe(inDoor);
    }
    for (const k of ['railing', 'planter', 'patioTable', 'patioChair', 'stringLights'] as const) expect(OFFICE.objects.some((o) => o.kind === k && o.y >= patio.y && o.y < patio.y + patio.h), k).toBe(true);
  });

  it('the patio is reachable from spawn, only through the glass door', () => {
    const door = OFFICE.objects.find((o) => o.kind === 'glassDoor')!;
    let tiles = 0;
    for (let y = patio.y; y < patio.y + patio.h; y++) for (let x = patio.x; x < patio.x + patio.w; x++) if (reach(x, y)) tiles++;
    expect(tiles).toBeGreaterThan(30);
    const p = findPath(grid, OFFICE.spawn, { x: 25, y: 12 })!;
    expect(p).not.toBeNull();
    const crossing = p.filter((t) => t.y === gy);
    expect(crossing.length).toBeGreaterThan(0);
    for (const t of crossing) expect(t.x >= door.x && t.x < door.x + door.w).toBe(true);
    // nothing in the backdrop band is walkable
    for (let y = 0; y < OFFICE.backdrop!.rows; y++) for (let x = 0; x < OFFICE.width; x++) expect(walkable(grid, x, y)).toBe(false);
  });

  it('validateMap catches broken maps', () => {
    const has = (m: WorldMap, s: string) => validateMap(m).some((e) => e.includes(s));
    expect(has({ ...OFFICE, objects: OFFICE.objects.filter((o) => o.station !== 'research') }, 'research')).toBe(true);
    expect(has({ ...OFFICE, objects: [...OFFICE.objects, { id: 'x', kind: 'plant', x: 0, y: 20, w: 1, h: 1, solid: true }] }, 'overlaps wall')).toBe(true);
    expect(has({ ...OFFICE, objects: [...OFFICE.objects, { id: 'y', kind: 'plant', x: 4, y: 15, w: 1, h: 1, solid: true }] }, 'overlap')).toBe(true);
    // walkable tile in the skyline band
    const sky = OFFICE.tiles.slice();
    sky[4] = '.' + sky[4]!.slice(1);
    expect(has({ ...OFFICE, tiles: sky }, 'backdrop row 4')).toBe(true);
    // a pane off the glass row
    expect(has({ ...OFFICE, objects: OFFICE.objects.map((o) => (o.id === 'glass-4' ? { ...o, y: 16 } : o)) }, 'not on the glass row')).toBe(true);
    // a missing pane leaves a gap that is not the door
    expect(has({ ...OFFICE, objects: OFFICE.objects.filter((o) => o.id !== 'glass-20') }, 'not a glassDoor')).toBe(true);
    // a closed door cuts the patio off
    const shut = { ...OFFICE, objects: OFFICE.objects.map((o) => (o.kind === 'glassDoor' ? { ...o, solid: true } : o)) };
    expect(has(shut, 'not reachable from spawn')).toBe(true);
    expect(has(shut, 'must be walk-through')).toBe(true);
    // lights must be inside the map
    expect(has({ ...OFFICE, lights: [...OFFICE.lights!, { x: 40, y: 3, radius: 2, tone: 'warm', strength: 0.5 }] }, 'outside the map')).toBe(true);
  });

  it('every station has a reachable interaction tile that targets it', () => {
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

  it('has warm, screen and neon light, with neon spilling through the glass', () => {
    const L = OFFICE.lights!;
    for (const o of OFFICE.objects.filter((o) => o.kind === 'floorLamp')) {
      expect(L.some((l) => l.tone === 'warm' && Math.hypot(l.x - (o.x + 0.5), l.y - (o.y + 0.5)) < 1.2), o.id).toBe(true);
    }
    const kit = OFFICE.objects.find((o) => o.kind === 'kitchenette')!;
    expect(L.some((l) => l.tone === 'warm' && l.x >= kit.x && l.x <= kit.x + kit.w && Math.abs(l.y - kit.y) < 1.5)).toBe(true);
    expect(L.some((l) => l.tone === 'screen')).toBe(true);
    const neon = L.filter((l) => l.tone.startsWith('neon'));
    expect(new Set(neon.map((l) => l.tone)).size).toBe(3);
    expect(neon.some((l) => l.y >= gy && l.y < gy + 2)).toBe(true);
    expect(neon.some((l) => l.y >= patio.y && l.y < patio.y + patio.h)).toBe(true);
    expect(L.some((l) => l.flicker)).toBe(true);
  });

  it('marks wall faces with the open mask', () => {
    // the divider wall at row 21 has floor on both sides
    expect(wallOpenMask(OFFICE, 3, 21) & 5).toBe(5);
    // the south wall has floor above it and the outside below
    expect(wallOpenMask(OFFICE, 12, 29) & 1).toBe(1);
  });

  it('NPCs keep their names and roles, and hang out at the couch, kitchenette, whiteboards and patio', () => {
    expect(OFFICE.npcs.map((n) => `${n.id}/${n.name}/${n.role}`)).toEqual(['ines/Ines Varga/architect', 'dev/Dev Okafor/test', 'rae/Rae Lindqvist/software', 'tomas/Tomas Reyes/research']);
    const haunts = OFFICE.npcs.flatMap((n) => n.haunts);
    const near = (kind: string) => haunts.some((h) => OFFICE.objects.some((o) => o.kind === kind && h.x >= o.x - 1 && h.x <= o.x + o.w && h.y >= o.y - 1 && h.y <= o.y + o.h));
    for (const k of ['sofa', 'kitchenette', 'whiteboard']) expect(near(k), k).toBe(true);
    expect(haunts.filter((h) => h.y >= patio.y && h.y < patio.y + patio.h).length).toBeGreaterThanOrEqual(2);
  });
});

describe('view scale', () => {
  it('shows about 18-22 tiles across at common sizes', () => {
    for (const [w, h] of [[1440, 900], [1280, 720], [2880, 1800], [2560, 1440], [1920, 1080]] as const) {
      const s = pickScale(w, h);
      const across = w / s / 16;
      expect(across, `${w}x${h}`).toBeGreaterThanOrEqual(17.9);
      expect(across, `${w}x${h}`).toBeLessThanOrEqual(22.6);
      expect(h / s / 16).toBeGreaterThanOrEqual(11);
    }
  });

  it('flicker is deterministic and stays in range', () => {
    for (let t = 0; t < 2000; t++) {
      const f = flicker(3, t);
      expect(f).toBe(flicker(3, t));
      expect(f).toBeGreaterThan(0.2);
      expect(f).toBeLessThanOrEqual(1);
    }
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

  it('agrees with BFS distances on the apartment grid', () => {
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
    // push up-right against the divider wall at row 21 (x 1..6) from the design desk side
    let x = 2.5, y = 22.6;
    for (let i = 0; i < 60; i++) { const m = moveBody(grid, x, y, 0.06, -0.06); x = m.x; y = m.y; }
    expect(y).toBeGreaterThan(22 + FEET_H - 1e-3);
    expect(y).toBeLessThan(22 + FEET_H + 0.01);
    expect(x).toBeGreaterThan(5.5);
  });

  it('stops flush against a desk and can stand in front of it', () => {
    // architecture workstation x 2..4, y 23; approach from below
    let x = 3.5, y = 25.6;
    for (let i = 0; i < 60; i++) { const m = moveBody(grid, x, y, 0, -0.08); x = m.x; y = m.y; }
    expect(y - FEET_H).toBeGreaterThanOrEqual(24);
    expect(y - FEET_H).toBeLessThan(24.01);
  });

  it('the glass is solid, and the corner assist slips the player through the open door', () => {
    // straight up into a pane: stopped at the glass
    const q = makePlayer(8.5, 15.6, 'up');
    for (let i = 0; i < 120; i++) stepPlayer(q, 0, -1, 1 / 60, grid);
    expect(q.y).toBeGreaterThan(14);
    // slightly off the door (x 14..15): nudged through onto the patio
    const p = makePlayer(13.9, 15.6, 'up');
    for (let i = 0; i < 120; i++) stepPlayer(p, 0, -1, 1 / 60, grid);
    expect(p.y).toBeLessThan(13);
    expect(boxBlocked(grid, p.x, p.y)).toBe(false);
    expect(FEET_HW).toBeLessThan(0.5);
  });

  it('NPCs block softly: the player gets through after a short push', () => {
    const p = makePlayer(17.5, 15.6, 'right');
    const npc = [{ x: 18.5, y: 15.6 }];
    for (let i = 0; i < 6; i++) stepPlayer(p, 1, 0, 1 / 60, grid, npc);
    const blockedX = p.x;
    expect(blockedX).toBeLessThan(18.5 - 0.4);
    for (let i = 0; i < Math.ceil(PUSH_THROUGH * 60) + 60; i++) stepPlayer(p, 1, 0, 1 / 60, grid, npc);
    expect(p.x).toBeGreaterThan(19.2);
  });

  it('follows a click-to-move path out to the patio and back to a desk', () => {
    const p = makePlayer(15.5, 18.6, 'up');
    for (const goal of [{ x: 24, y: 11 }, { x: 3, y: 24 }]) {
      p.path = findPath(grid, tileOf(p.x, p.y), goal, { diagonal: true });
      expect(p.path).not.toBeNull();
      for (let i = 0; i < 60 * 12 && p.path; i++) {
        stepPlayer(p, 0, 0, 1 / 60, grid);
        expect(boxBlocked(grid, p.x, p.y)).toBe(false);
      }
      expect(p.path).toBeNull();
      expect(tileOf(p.x, p.y)).toEqual(goal);
    }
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
    let player = { x: 15.5, y: 18.6 };
    const patioVisits = new Set<string>();
    const visitedModes = new Set<string>();
    const targets = new Set<string>();
    for (let i = 0; i < 60 * 600; i++) {
      // a wandering player in the open middle of the loft and at the door, so courtesy waits are exercised
      if (i % 30 === 0) player = r() < 0.3 ? { x: 14 + r() * 2, y: 12.4 + r() * 2.4 } : { x: 2 + r() * 26, y: 18.4 + r() * 3 };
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
          if (a.mode === 'idle' && a.target.y < 13) patioVisits.add(a.spec.id);
        }
      }
    }
    expect(visitedModes.has('walk')).toBe(true);
    expect(visitedModes.has('idle')).toBe(true);
    expect(targets.size).toBeGreaterThan(4);
    // someone stepped out onto the patio (through the door) at least once
    expect(patioVisits.size).toBeGreaterThan(0);
  }, 60_000);

  it('is deterministic for a seed and reports where people work', () => {
    const a = new NpcSim(OFFICE, grid, { seed: 42 });
    const b = new NpcSim(OFFICE, grid, { seed: 42 });
    for (let i = 0; i < 60 * 120; i++) { a.step(1 / 60); b.step(1 / 60); }
    expect(a.actors.map((x) => [x.x, x.y, x.mode])).toEqual(b.actors.map((x) => [x.x, x.y, x.mode]));
    const fresh = new NpcSim(OFFICE, grid, { seed: 1 });
    const w = fresh.workingAt();
    expect(w.get('ines')?.id).toBe('ws-arch-2');
    expect(w.get('dev')?.id).toBe('bench-scope');
    expect(w.get('rae')?.id).toBe('ws-sw-2');
    expect(w.get('tomas')?.id).toBe('ws-res');
    expect(fresh.activeObjectIds().size).toBe(4);
  });
});

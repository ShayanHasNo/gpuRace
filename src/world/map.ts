/**
 * The starting company: one compact open-plan loft apartment at night.
 *
 *   rows 0-9:    the night city (backdrop band, not walkable)
 *   rows 10-12:  the patio (outdoor, wet decking) behind a glass railing along row 10
 *   row 13:      floor-to-ceiling glass wall with an open sliding door at x 14-15
 *   rows 14-28:  the loft, zoned by furniture and rugs: Test bench | Lounge | Founder's desk
 *                across the window side; Design desk | Kitchenette | Research nook | Software
 *                desk (with a small server closet) along the back; two short divider walls at
 *                row 21 carry a whiteboard each and a neon sign
 *   row 29:      south wall with the front door (decorative)
 *
 * Wall-mounted objects (whiteboards, the neon sign) sit on wall tiles and are not solid. Furniture
 * `facing` is the side its user stands/sits on (and screens face); default 'down'.
 */
import { buildGrid, standSpots, tileAt, tileCenter, roomAt } from './geom';
import { pickTarget, type Candidate } from './interact';
import { flood, walkable } from './pathfind';
import type { Light, NpcSpec, ObjectKind, Room, StationId, WorldMap, WorldObject } from './types';

const W = 30;
const BACKDROP_ROWS = 10;
const SKY = ' '.repeat(W);
const OPEN = '#' + '.'.repeat(W - 2) + '#';

// prettier-ignore
const TILES = [
  ...Array.from({ length: BACKDROP_ROWS }, () => SKY), //  0-9  night city
  OPEN, // 10 patio (railing)
  OPEN, // 11 patio
  OPEN, // 12 patio
  OPEN, // 13 glass wall (glassWall objects, door at 14-15)
  OPEN, // 14
  OPEN, // 15
  OPEN, // 16
  OPEN, // 17
  OPEN, // 18
  OPEN, // 19
  OPEN, // 20
  '#######.........####.........#', // 21 divider walls
  OPEN, // 22
  '#........................#####', // 23 server closet top
  '#........................#...#', // 24
  '#........................#...#', // 25
  '#............................#', // 26 closet door at x 25
  '#........................#...#', // 27
  '#........................#...#', // 28
  '#######..#####################', // 29 front door at x 7-8
];

const ROOMS: Room[] = [
  { id: 'patio', name: 'Patio', x: 1, y: 10, w: 28, h: 3, floor: 'patio', outdoor: true },
  { id: 'bench', name: 'Test bench', x: 1, y: 14, w: 8, h: 7, floor: 'warmwood' },
  { id: 'lounge', name: 'Lounge', x: 9, y: 14, w: 11, h: 7, floor: 'warmwood' },
  { id: 'founder', name: "Founder's desk", x: 20, y: 14, w: 9, h: 7, floor: 'warmwood' },
  { id: 'design', name: 'Design desk', x: 1, y: 22, w: 8, h: 7, floor: 'warmwood' },
  { id: 'kitchen', name: 'Kitchenette', x: 9, y: 21, w: 5, h: 8, floor: 'warmwood' },
  { id: 'research', name: 'Research nook', x: 14, y: 22, w: 7, h: 7, floor: 'warmwood' },
  { id: 'software', name: 'Software desk', x: 21, y: 21, w: 4, h: 8, floor: 'warmwood' },
  { id: 'software', name: 'Software desk', x: 25, y: 21, w: 4, h: 2, floor: 'warmwood' },
  { id: 'closet', name: 'Server closet', x: 26, y: 24, w: 3, h: 5, floor: 'concrete' },
];

type Extra = Partial<Pick<WorldObject, 'facing' | 'station' | 'label'>>;
function o(id: string, kind: ObjectKind, x: number, y: number, w: number, h: number, solid: boolean, extra: Extra = {}): WorldObject {
  return { id, kind, x, y, w, h, solid, ...extra };
}

const GLASS_Y = 13;

const OBJECTS: WorldObject[] = [
  // ---- the glass wall: panes either side of the open sliding door ----
  ...([[1, 3], [4, 3], [7, 3], [10, 4], [16, 4], [20, 3], [23, 3], [26, 3]] as const).map(([x, w]) => o(`glass-${x}`, 'glassWall', x, GLASS_Y, w, 1, true)),
  o('glass-door', 'glassDoor', 14, GLASS_Y, 2, 1, false),

  // ---- patio ----
  ...[1, 5, 9, 13, 17, 21, 25].map((x) => o(`railing-${x}`, 'railing', x, 10, 4, 1, true)),
  o('patio-lights-w', 'stringLights', 1, 10, 14, 1, false),
  o('patio-lights-e', 'stringLights', 15, 10, 14, 1, false),
  o('patio-chair-w', 'patioChair', 4, 11, 1, 1, false, { facing: 'right' }),
  o('patio-table', 'patioTable', 5, 11, 2, 1, true),
  o('patio-chair-e', 'patioChair', 7, 11, 1, 1, false, { facing: 'left' }),
  o('patio-planter', 'planter', 20, 11, 4, 1, true),

  // ---- doors ----
  o('door-front', 'door', 7, 29, 2, 1, true),

  // ---- Test bench (by the glass) ----
  o('bench-boards', 'boardRack', 1, 14, 2, 1, true),
  o('bench-camera', 'thermalCamera', 4, 14, 1, 1, true, { facing: 'down' }),
  o('bench-shelf', 'shelf', 7, 14, 2, 1, true),
  o('bench-meter', 'powerMeter', 2, 15, 1, 1, true),
  o('bench-main', 'testBench', 3, 15, 3, 1, true, { facing: 'down', station: 'testing', label: 'Test bench' }),
  o('bench-scope', 'oscilloscope', 6, 15, 1, 1, true),
  o('bench-plant', 'plant', 1, 20, 1, 1, true),

  // ---- Lounge (in front of the door, facing the view) ----
  o('lounge-plant', 'plant', 9, 14, 1, 1, true),
  o('lounge-turntable', 'turntable', 10, 14, 2, 1, true),
  o('lounge-rug', 'rug', 10, 16, 8, 4, false),
  o('lounge-table', 'conferenceTable', 11, 17, 3, 1, true, { facing: 'down', station: 'conference', label: 'Coffee table: market review' }),
  o('lounge-beanbag', 'beanbag', 16, 17, 1, 1, true),
  o('lounge-lamp', 'floorLamp', 9, 19, 1, 1, true),
  o('lounge-sofa', 'sofa', 10, 19, 4, 1, true, { facing: 'up' }),

  // ---- Founder's desk (window corner) ----
  o('founder-plant', 'plant', 21, 14, 1, 1, true),
  o('founder-wafer', 'waferCase', 27, 14, 2, 1, true),
  o('founder-chair', 'chair', 24, 16, 1, 1, false, { facing: 'down' }),
  o('founder-lamp', 'floorLamp', 22, 17, 1, 1, true),
  o('exec-desk', 'executiveDesk', 23, 17, 3, 1, true, { facing: 'down', station: 'executive', label: "Founder's desk" }),
  o('founder-phone', 'phone', 26, 17, 1, 1, true),

  // ---- Design desk ----
  o('design-board', 'whiteboard', 2, 21, 3, 1, false),
  o('ws-arch', 'workstation', 2, 23, 3, 1, true, { facing: 'down', station: 'architecture', label: 'Architecture workstation' }),
  o('ws-arch-2', 'workstation', 6, 23, 2, 1, true, { facing: 'down' }),
  o('design-lamp', 'floorLamp', 1, 26, 1, 1, true),
  o('handbook', 'referenceStand', 5, 26, 1, 1, true, { facing: 'down', station: 'handbook', label: 'Engineering handbook' }),
  o('design-plant', 'plant', 1, 28, 1, 1, true),

  // ---- Kitchenette ----
  o('kitchen-plant', 'plant', 9, 22, 1, 1, true),
  o('kitchenette', 'kitchenette', 9, 28, 4, 1, true, { facing: 'up' }),
  o('kitchen-coffee', 'coffee', 13, 28, 1, 1, true, { facing: 'up' }),

  // ---- Research nook ----
  o('research-sign', 'neonSign', 16, 21, 1, 1, false),
  o('research-board', 'whiteboard', 17, 21, 3, 1, false),
  o('research-books', 'bookshelf', 19, 22, 2, 1, true, { facing: 'down' }),
  o('res-terminal', 'researchTerminal', 15, 24, 2, 1, true, { facing: 'down', station: 'research', label: 'Research terminal' }),
  o('ws-res', 'workstation', 19, 24, 2, 1, true, { facing: 'down' }),
  o('research-lamp', 'floorLamp', 14, 28, 1, 1, true),
  o('research-plant', 'plant', 20, 28, 1, 1, true),

  // ---- Software desk and server closet ----
  o('ws-sw', 'workstation', 22, 22, 3, 1, true, { facing: 'down', station: 'software', label: 'Software workstation' }),
  o('sw-plant', 'plant', 28, 21, 1, 1, true),
  o('ws-sw-2', 'workstation', 22, 26, 2, 1, true, { facing: 'down' }),
  o('sw-lamp', 'floorLamp', 24, 28, 1, 1, true),
  ...[26, 27, 28].map((x) => o(`srv-rack-${x}`, 'serverRack', x, 24, 1, 1, true)),
  o('srv-cabinet', 'cabinet', 28, 27, 1, 2, true),
];

const NPCS: NpcSpec[] = [
  {
    id: 'ines', name: 'Ines Varga', role: 'architect', look: 0,
    home: { x: 6, y: 24, facing: 'up' },
    haunts: [{ x: 3, y: 22 }, { x: 11, y: 27 }, { x: 14, y: 19 }, { x: 10, y: 12 }],
  },
  {
    id: 'dev', name: 'Dev Okafor', role: 'test', look: 1,
    home: { x: 6, y: 16, facing: 'up' },
    haunts: [{ x: 12, y: 27 }, { x: 16, y: 11 }, { x: 17, y: 18 }, { x: 8, y: 16 }],
  },
  {
    id: 'rae', name: 'Rae Lindqvist', role: 'software', look: 2,
    home: { x: 22, y: 27, facing: 'up' },
    haunts: [{ x: 27, y: 25 }, { x: 10, y: 27 }, { x: 17, y: 22 }, { x: 19, y: 12 }],
  },
  {
    id: 'tomas', name: 'Tomas Reyes', role: 'research', look: 3,
    home: { x: 19, y: 25, facing: 'up' },
    haunts: [{ x: 18, y: 22 }, { x: 11, y: 20 }, { x: 13, y: 27 }, { x: 25, y: 12 }],
  },
];

const L = (x: number, y: number, radius: number, tone: Light['tone'], strength: number, flicker = false): Light => (flicker ? { x, y, radius, tone, strength, flicker } : { x, y, radius, tone, strength });

const LIGHTS: Light[] = [
  // floor lamps
  L(9.5, 19.3, 4.5, 'warm', 0.85), L(22.5, 17.3, 4.5, 'warm', 0.85), L(1.5, 26.3, 4, 'warm', 0.75),
  L(14.5, 28.3, 4, 'warm', 0.75), L(24.5, 28.3, 3.5, 'warm', 0.7),
  // desks
  L(24.5, 17.8, 3, 'warm', 0.5), L(3.5, 23.8, 3, 'warm', 0.5), L(7, 23.8, 2.5, 'warm', 0.4),
  L(23.5, 22.8, 3, 'warm', 0.45), L(23, 26.8, 2.5, 'warm', 0.4), L(20, 24.8, 2.5, 'warm', 0.4),
  // kitchenette and coffee
  L(11, 27.4, 4, 'warm', 0.6), L(13.5, 28, 2, 'warm', 0.35),
  // turntable
  L(11, 14.7, 2.5, 'warm', 0.4),
  // screens
  L(4.5, 15.6, 3.5, 'screen', 0.6), L(16, 24.6, 3, 'screen', 0.55), L(3.5, 23.4, 2, 'screen', 0.4),
  L(23.5, 22.4, 2, 'screen', 0.4), L(27, 25, 3, 'screen', 0.55),
  // neon spilling in through the glass
  L(6, 13.6, 5, 'neon-pink', 0.5, true), L(20, 13.6, 5.5, 'neon-cyan', 0.45), L(26.5, 13.4, 4, 'neon-amber', 0.4),
  // and across the patio
  L(11, 11, 4.5, 'neon-pink', 0.45), L(24, 11, 4.5, 'neon-cyan', 0.4, true), L(3, 11, 3.5, 'neon-amber', 0.35),
  // patio string lights
  L(6, 10.8, 3, 'warm', 0.35), L(14, 10.8, 3, 'warm', 0.35), L(22, 10.8, 3, 'warm', 0.35),
  // the neon sign in the research nook
  L(16.5, 21.9, 3, 'neon-pink', 0.5),
];

export const OFFICE: WorldMap = {
  width: W,
  height: TILES.length,
  tiles: TILES,
  rooms: ROOMS,
  objects: OBJECTS,
  npcs: NPCS,
  backdrop: { kind: 'city-night', y: 0, rows: BACKDROP_ROWS, rain: 0.7 },
  lights: LIGHTS,
  darkness: 0.5,
  spawn: { x: 15, y: 18, facing: 'up' },
};

/** The same map under the name the new direction uses. */
export const APARTMENT = OFFICE;

export const REQUIRED_STATIONS: StationId[] = ['architecture', 'testing', 'research', 'executive', 'conference', 'software', 'handbook'];

/** Station objects as interaction candidates. */
export function stationCandidates(map: WorldMap): Candidate<WorldObject>[] {
  return map.objects.filter((ob) => ob.station).map((ob) => ({ id: ob.id, rect: { x: ob.x, y: ob.y, w: ob.w, h: ob.h }, ref: ob }));
}

const isGlass = (ob: WorldObject) => ob.kind === 'glassWall' || ob.kind === 'glassDoor';

/**
 * The glass row: the row the glass objects stand on, else the row just south of the outdoor
 * area, else -1 when the map has neither.
 */
export function glassRowOf(map: WorldMap): number {
  const g = map.objects.find(isGlass);
  if (g) return g.y;
  const out = map.rooms.filter((r) => r.outdoor);
  if (out.length) return Math.max(...out.map((r) => r.y + r.h));
  return -1;
}

/**
 * Checks a map for the invariants the engine relies on. Returns human-readable problems
 * (empty when valid).
 */
export function validateMap(map: WorldMap): string[] {
  const errs: string[] = [];
  if (map.tiles.length !== map.height) errs.push(`tiles has ${map.tiles.length} rows, expected ${map.height}`);
  map.tiles.forEach((row, y) => {
    if (row.length !== map.width) errs.push(`row ${y} has length ${row.length}, expected ${map.width}`);
    if (/[^#. ]/.test(row)) errs.push(`row ${y} has unknown characters`);
  });
  for (const r of map.rooms) {
    if (r.x < 0 || r.y < 0 || r.x + r.w > map.width || r.y + r.h > map.height) errs.push(`room ${r.id} out of bounds`);
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) if (tileAt(map, x, y) !== '.') { errs.push(`room ${r.id} covers non-floor tile ${x},${y}`); y = r.y + r.h; break; }
  }
  const ids = new Set<string>();
  const solidOwner = new Map<number, string>();
  for (const ob of map.objects) {
    if (ids.has(ob.id)) errs.push(`duplicate object id ${ob.id}`);
    ids.add(ob.id);
    if (ob.w < 1 || ob.h < 1 || ob.x < 0 || ob.y < 0 || ob.x + ob.w > map.width || ob.y + ob.h > map.height) { errs.push(`object ${ob.id} out of bounds`); continue; }
    if (!ob.solid) continue;
    for (let y = ob.y; y < ob.y + ob.h; y++) for (let x = ob.x; x < ob.x + ob.w; x++) {
      if (tileAt(map, x, y) !== '.') errs.push(`solid object ${ob.id} overlaps wall at ${x},${y}`);
      const k = y * map.width + x;
      const prev = solidOwner.get(k);
      if (prev) errs.push(`solid objects ${prev} and ${ob.id} overlap at ${x},${y}`);
      solidOwner.set(k, ob.id);
    }
  }
  for (const st of REQUIRED_STATIONS) {
    const n = map.objects.filter((ob) => ob.station === st).length;
    if (n !== 1) errs.push(`station ${st} has ${n} objects, expected 1`);
  }

  const grid = buildGrid(map);
  if (!walkable(grid, map.spawn.x, map.spawn.y)) errs.push('spawn is not walkable');
  const dist = flood(grid, map.spawn);
  const reach = (x: number, y: number) => walkable(grid, x, y) && dist[y * map.width + x]! >= 0;
  const cands = stationCandidates(map);
  for (const ob of map.objects) {
    if (!ob.station) continue;
    const spots = standSpots(grid, ob).filter((s) => reach(s.x, s.y));
    if (spots.length === 0) { errs.push(`station ${ob.station} (${ob.id}) has no reachable interaction tile`); continue; }
    const s = spots[0]!;
    const p = tileCenter(s.x, s.y);
    const t = pickTarget(p.x, p.y, s.face, cands);
    if (t?.ref !== ob) errs.push(`from ${s.x},${s.y} facing ${s.face} the target is ${t?.id ?? 'nothing'}, not ${ob.id}`);
  }
  const npcTiles = new Set<string>();
  for (const n of map.npcs) {
    if (!reach(n.home.x, n.home.y)) errs.push(`npc ${n.id} home is not walkable/reachable`);
    if (npcTiles.has(`${n.home.x},${n.home.y}`)) errs.push(`npc ${n.id} shares a home tile`);
    npcTiles.add(`${n.home.x},${n.home.y}`);
    for (const h of n.haunts) if (!reach(h.x, h.y)) errs.push(`npc ${n.id} haunt ${h.x},${h.y} is not walkable/reachable`);
    if (!roomAt(map, n.home.x, n.home.y)) errs.push(`npc ${n.id} home is outside every room`);
  }

  // ---- backdrop: the skyline band holds nothing walkable ----
  const bd = map.backdrop;
  if (bd) {
    if (bd.rows < 1 || bd.y < 0 || bd.y + bd.rows > map.height) errs.push('backdrop rows out of bounds');
    if (bd.rain < 0 || bd.rain > 1) errs.push(`backdrop rain ${bd.rain} outside 0..1`);
    for (let y = Math.max(0, bd.y); y < Math.min(map.height, bd.y + bd.rows); y++) {
      for (let x = 0; x < map.width; x++) if (walkable(grid, x, y) || tileAt(map, x, y) === '.') { errs.push(`backdrop row ${y} has a walkable tile at ${x},${y}`); break; }
    }
    for (const ob of map.objects) if (ob.y < bd.y + bd.rows && ob.y + ob.h > bd.y) errs.push(`object ${ob.id} stands in the backdrop rows`);
  }

  // ---- glass: one row, solid panes, walk-through door, nothing else open on the row ----
  const glass = map.objects.filter(isGlass);
  const outdoor = map.rooms.filter((r) => r.outdoor);
  if (glass.length || outdoor.length) {
    const gy = glassRowOf(map);
    const doors = glass.filter((g) => g.kind === 'glassDoor');
    if (outdoor.length && doors.length === 0) errs.push('the outdoor area has no glassDoor');
    for (const g of glass) {
      if (g.y !== gy || g.h !== 1) errs.push(`${g.kind} ${g.id} is not on the glass row ${gy}`);
      if (g.kind === 'glassWall' && !g.solid) errs.push(`glassWall ${g.id} must be solid`);
      if (g.kind === 'glassDoor' && g.solid) errs.push(`glassDoor ${g.id} must be walk-through`);
    }
    if (outdoor.length && !outdoor.some((r) => r.y + r.h === gy)) errs.push(`the glass row ${gy} does not border the outdoor area`);
    for (let x = 0; x < map.width; x++) {
      if (!walkable(grid, x, gy)) continue;
      if (!doors.some((d) => x >= d.x && x < d.x + d.w && gy >= d.y && gy < d.y + d.h)) errs.push(`the glass row has an opening at ${x},${gy} that is not a glassDoor`);
    }
    // the patio is reachable from spawn, and only through the door
    for (const r of outdoor) {
      let any = false;
      for (let y = r.y; y < r.y + r.h && !any; y++) for (let x = r.x; x < r.x + r.w; x++) if (reach(x, y)) { any = true; break; }
      if (!any) errs.push(`outdoor area ${r.id} is not reachable from spawn`);
    }
    if (outdoor.length && doors.length) {
      const shut = buildGrid({ ...map, objects: map.objects.map((ob) => (ob.kind === 'glassDoor' ? { ...ob, solid: true } : ob)) });
      const d2 = flood(shut, map.spawn);
      for (const r of outdoor) {
        for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) if (walkable(shut, x, y) && d2[y * map.width + x]! >= 0) { errs.push(`outdoor area ${r.id} is reachable without the glass door (at ${x},${y})`); y = r.y + r.h; break; }
      }
    }
  }

  // ---- lights ----
  if (map.darkness !== undefined && (map.darkness < 0 || map.darkness > 1)) errs.push(`darkness ${map.darkness} outside 0..1`);
  (map.lights ?? []).forEach((l, i) => {
    if (!(l.x >= 0 && l.y >= 0 && l.x <= map.width && l.y <= map.height)) errs.push(`light ${i} at ${l.x},${l.y} is outside the map`);
    if (!(l.radius > 0)) errs.push(`light ${i} has no radius`);
    if (!(l.strength >= 0 && l.strength <= 1)) errs.push(`light ${i} strength ${l.strength} outside 0..1`);
  });
  return errs;
}

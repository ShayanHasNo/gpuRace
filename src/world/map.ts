/**
 * The starting company: one building around a central east-west corridor.
 *
 *   top band (y 1-14):    Executive Office | Architecture Lab | Computational Testing Lab | (outside)
 *   corridor (y 16-18):   Main Corridor; its north wall east of x=43 is the building edge, with
 *                         the two lease doors to space the company does not have yet
 *   bottom band (y 20-34): Conference Room | Break Nook / Supply Room | Software Corner |
 *                         Research Lab | Server Closet
 *
 * Wall-mounted objects (whiteboards, windows) sit on wall tiles and are not solid. Furniture
 * `facing` is the side its user stands/sits on (and screens face); default 'down'.
 */
import { buildGrid, standSpots, tileAt, tileCenter, roomAt } from './geom';
import { pickTarget, type Candidate } from './interact';
import { flood, walkable } from './pathfind';
import type { NpcSpec, ObjectKind, Room, StationId, WorldMap, WorldObject } from './types';

// prettier-ignore
const TILES = [
  '############################################            ', //  0
  '#............#..............#..............#            ', //  1
  '#............#..............#..............#            ', //  2
  '#............#..............#..............#            ', //  3
  '#............#..............#..............#            ', //  4
  '#............#..............#..............#            ', //  5
  '#............#..............#..............#            ', //  6
  '#............#..............#..............#            ', //  7
  '#............#..............#..............#            ', //  8
  '#............#..............#..............#            ', //  9
  '#............#..............#..............#            ', // 10
  '#............#..............#..............#            ', // 11
  '#............#..............#..............#            ', // 12
  '#............#..............#..............#            ', // 13
  '#............#..............#..............#            ', // 14
  '######..############..#############..#########..###..###', // 15
  '#......................................................#', // 16
  '#......................................................#', // 17
  '#......................................................#', // 18
  '######..########....########..###########..########..###', // 19
  '#............#........#.............#...........#......#', // 20
  '#............#........#.............#...........#......#', // 21
  '#............#........#.............#...........#......#', // 22
  '#............#........#.............#...........#......#', // 23
  '#............#........#.............#...........#......#', // 24
  '#............#........#.............#...........#......#', // 25
  '#............#........#.............#...........#......#', // 26
  '#............#........#.............#...........#......#', // 27
  '#............#..#######.............#...........#......#', // 28
  '#............#........#.............#...........#......#', // 29
  '#............#........#.............#...........#......#', // 30
  '#............#........#.............#...........#......#', // 31
  '#............#........#.............#...........#......#', // 32
  '#............#........#.............#...........#......#', // 33
  '#............#........#.............#...........#......#', // 34
  '########################################################', // 35
];

const ROOMS: Room[] = [
  { id: 'executive', name: 'Executive Office', x: 1, y: 1, w: 12, h: 14, floor: 'wood' },
  { id: 'architecture', name: 'Architecture Lab', x: 14, y: 1, w: 14, h: 14, floor: 'lab' },
  { id: 'testing', name: 'Computational Testing Lab', x: 29, y: 1, w: 14, h: 14, floor: 'lab' },
  { id: 'corridor', name: 'Main Corridor', x: 1, y: 16, w: 54, h: 3, floor: 'tile' },
  { id: 'conference', name: 'Conference Room', x: 1, y: 20, w: 12, h: 15, floor: 'wood' },
  { id: 'nook', name: 'Break Nook', x: 14, y: 20, w: 8, h: 8, floor: 'tile' },
  { id: 'supply', name: 'Supply Room', x: 14, y: 29, w: 8, h: 6, floor: 'concrete' },
  { id: 'software', name: 'Software Corner', x: 23, y: 20, w: 13, h: 15, floor: 'carpet' },
  { id: 'research', name: 'Research Lab', x: 37, y: 20, w: 11, h: 15, floor: 'carpet' },
  { id: 'servers', name: 'Server Closet', x: 49, y: 20, w: 6, h: 15, floor: 'concrete' },
];

type Extra = Partial<Pick<WorldObject, 'facing' | 'station' | 'label'>>;
function o(id: string, kind: ObjectKind, x: number, y: number, w: number, h: number, solid: boolean, extra: Extra = {}): WorldObject {
  return { id, kind, x, y, w, h, solid, ...extra };
}

const OBJECTS: WorldObject[] = [
  // doors (gaps in walls; drawn on the floor layer)
  o('door-exec', 'door', 6, 15, 2, 1, false),
  o('door-arch', 'door', 20, 15, 2, 1, false),
  o('door-test', 'door', 35, 15, 2, 1, false),
  o('door-conf', 'door', 6, 19, 2, 1, false),
  o('door-sw', 'door', 28, 19, 2, 1, false),
  o('door-res', 'door', 41, 19, 2, 1, false),
  o('door-srv', 'door', 51, 19, 2, 1, false),
  o('door-supply', 'door', 14, 28, 2, 1, false),
  // lease doors in the building's outer north wall, off the corridor
  o('lease-hw', 'leaseDoor', 46, 15, 2, 1, true, { facing: 'down', station: 'hardware-lab', label: 'Hardware lab — for lease' }),
  o('lease-fab', 'leaseDoor', 51, 15, 2, 1, true, { facing: 'down', station: 'fab', label: 'Manufacturing wing — not built' }),

  // Executive Office
  o('exec-window-1', 'window', 3, 0, 2, 1, false),
  o('exec-window-2', 'window', 8, 0, 2, 1, false),
  o('exec-plant-1', 'plant', 1, 1, 1, 1, true),
  o('exec-wafer', 'waferCase', 10, 1, 2, 1, true),
  o('exec-rug', 'rug', 4, 8, 5, 3, false),
  o('exec-chair', 'chair', 6, 5, 1, 1, false, { facing: 'down' }),
  o('exec-desk', 'executiveDesk', 5, 6, 3, 1, true, { facing: 'down', station: 'executive', label: 'Executive desk' }),
  o('exec-phone', 'phone', 8, 6, 1, 1, true),
  o('exec-sofa', 'sofa', 2, 13, 3, 1, true, { facing: 'up' }),
  o('exec-plant-2', 'plant', 12, 13, 1, 1, true),
  o('exec-bin', 'bin', 1, 7, 1, 1, true),

  // Architecture Lab
  o('arch-board', 'whiteboard', 16, 0, 3, 1, false),
  o('arch-handbook', 'referenceStand', 19, 1, 1, 1, true, { station: 'handbook', label: 'Engineering handbook' }),
  o('arch-shelf', 'shelf', 22, 1, 2, 1, true),
  o('arch-boards', 'boardRack', 25, 1, 2, 1, true),
  o('ws-arch', 'workstation', 16, 6, 3, 1, true, { facing: 'down', station: 'architecture', label: 'Architecture workstation' }),
  o('ws-arch-2', 'workstation', 21, 6, 2, 1, true, { facing: 'down' }),
  o('ws-arch-3', 'workstation', 16, 10, 2, 1, true, { facing: 'down' }),
  o('arch-printer', 'printer', 26, 10, 2, 1, true),
  o('arch-plant', 'plant', 14, 14, 1, 1, true),

  // Computational Testing Lab
  o('test-shelf', 'shelf', 29, 1, 2, 1, true),
  o('test-board', 'whiteboard', 38, 0, 3, 1, false),
  o('test-rack-1', 'serverRack', 41, 1, 1, 1, true),
  o('test-rack-2', 'serverRack', 42, 1, 1, 1, true),
  o('test-camera', 'thermalCamera', 34, 4, 1, 1, true, { facing: 'down' }),
  o('test-meter', 'powerMeter', 32, 6, 1, 1, true),
  o('bench-main', 'testBench', 33, 6, 3, 1, true, { facing: 'down', station: 'testing', label: 'Test bench' }),
  o('test-scope', 'oscilloscope', 36, 6, 1, 1, true),
  o('bench-2', 'testBench', 33, 10, 3, 1, true, { facing: 'down' }),
  o('test-cabinet', 'cabinet', 29, 14, 2, 1, true),
  o('test-bin', 'bin', 42, 14, 1, 1, true),

  // Main Corridor
  o('cor-plant-1', 'plant', 1, 16, 1, 1, true),
  o('cor-plant-2', 'plant', 54, 16, 1, 1, true),
  o('cor-bin', 'bin', 25, 16, 1, 1, true),

  // Conference Room
  o('conf-board', 'whiteboard', 2, 19, 3, 1, false),
  o('conf-board-2', 'whiteboard', 9, 19, 3, 1, false),
  o('conf-plant-1', 'plant', 1, 34, 1, 1, true),
  o('conf-plant-2', 'plant', 12, 34, 1, 1, true),
  o('conf-table', 'conferenceTable', 5, 25, 4, 2, true, { station: 'conference', label: 'Conference table' }),
  ...[5, 6, 7, 8].map((x) => o(`conf-chair-n${x}`, 'chair', x, 24, 1, 1, false, { facing: 'down' })),
  ...[5, 6, 7, 8].map((x) => o(`conf-chair-s${x}`, 'chair', x, 27, 1, 1, false, { facing: 'up' })),
  o('conf-chair-w', 'chair', 4, 25, 1, 1, false, { facing: 'right' }),
  o('conf-chair-e', 'chair', 9, 26, 1, 1, false, { facing: 'left' }),
  o('conf-cabinet', 'cabinet', 10, 33, 2, 1, true),

  // Break Nook
  o('nook-coffee', 'coffee', 14, 20, 2, 1, true),
  o('nook-plant', 'plant', 21, 20, 1, 1, true),
  o('nook-rug', 'rug', 16, 23, 4, 2, false),
  o('nook-bin', 'bin', 21, 23, 1, 1, true),
  o('nook-sofa', 'sofa', 18, 27, 3, 1, true, { facing: 'up' }),

  // Supply Room
  o('sup-printer', 'printer', 18, 29, 2, 1, true),
  o('sup-cabinet', 'cabinet', 21, 31, 1, 2, true),
  o('sup-shelf', 'shelf', 17, 34, 2, 1, true),

  // Software Corner
  o('sw-board', 'whiteboard', 24, 19, 3, 1, false),
  o('sw-board-2', 'whiteboard', 31, 19, 3, 1, false),
  o('sw-rack-1', 'serverRack', 34, 20, 1, 1, true),
  o('sw-rack-2', 'serverRack', 35, 20, 1, 1, true),
  o('ws-sw', 'workstation', 25, 24, 3, 1, true, { facing: 'down', station: 'software', label: 'Software workstation' }),
  o('ws-sw-2', 'workstation', 30, 24, 2, 1, true, { facing: 'down' }),
  o('ws-sw-3', 'workstation', 25, 28, 2, 1, true, { facing: 'down' }),
  o('ws-sw-4', 'workstation', 30, 28, 2, 1, true, { facing: 'down' }),
  o('sw-plant', 'plant', 23, 34, 1, 1, true),
  o('sw-printer', 'printer', 34, 34, 2, 1, true),

  // Research Lab
  o('res-board-1', 'whiteboard', 38, 19, 3, 1, false),
  o('res-board-2', 'whiteboard', 44, 19, 3, 1, false),
  o('res-plant', 'plant', 37, 20, 1, 1, true),
  o('res-cabinet', 'cabinet', 47, 20, 1, 1, true),
  o('res-terminal', 'researchTerminal', 40, 26, 2, 1, true, { facing: 'down', station: 'research', label: 'Research terminal' }),
  o('ws-res', 'workstation', 44, 30, 2, 1, true, { facing: 'down' }),
  o('res-shelf', 'shelf', 37, 34, 2, 1, true),
  o('res-cabinet-2', 'cabinet', 46, 34, 2, 1, true),
  o('res-plant-2', 'plant', 47, 30, 1, 1, true),

  // Server Closet
  ...[50, 51, 52, 53].map((x) => o(`srv-rack-a${x}`, 'serverRack', x, 24, 1, 1, true)),
  ...[50, 51, 52, 53].map((x) => o(`srv-rack-b${x}`, 'serverRack', x, 28, 1, 1, true)),
  o('srv-cabinet', 'cabinet', 49, 33, 1, 2, true),
];

const NPCS: NpcSpec[] = [
  {
    id: 'ines', name: 'Ines Varga', role: 'architect', look: 0,
    home: { x: 21, y: 7, facing: 'up' },
    haunts: [{ x: 17, y: 1 }, { x: 15, y: 21 }, { x: 9, y: 24 }, { x: 35, y: 11 }],
  },
  {
    id: 'dev', name: 'Dev Okafor', role: 'test', look: 1,
    home: { x: 34, y: 11, facing: 'up' },
    haunts: [{ x: 41, y: 2 }, { x: 14, y: 21 }, { x: 22, y: 7 }, { x: 39, y: 1 }],
  },
  {
    id: 'rae', name: 'Rae Lindqvist', role: 'software', look: 2,
    home: { x: 30, y: 25, facing: 'up' },
    haunts: [{ x: 25, y: 20 }, { x: 16, y: 21 }, { x: 6, y: 23 }, { x: 34, y: 21 }],
  },
  {
    id: 'tomas', name: 'Tomas Reyes', role: 'research', look: 3,
    home: { x: 44, y: 31, facing: 'up' },
    haunts: [{ x: 39, y: 20 }, { x: 45, y: 20 }, { x: 17, y: 22 }, { x: 4, y: 24 }],
  },
];

export const OFFICE: WorldMap = {
  width: 56,
  height: 36,
  tiles: TILES,
  rooms: ROOMS,
  objects: OBJECTS,
  npcs: NPCS,
  spawn: { x: 26, y: 17, facing: 'down' },
};

export const REQUIRED_STATIONS: StationId[] = ['architecture', 'testing', 'research', 'executive', 'conference', 'software', 'hardware-lab', 'fab', 'handbook'];

/** Station objects as interaction candidates. */
export function stationCandidates(map: WorldMap): Candidate<WorldObject>[] {
  return map.objects.filter((ob) => ob.station).map((ob) => ({ id: ob.id, rect: { x: ob.x, y: ob.y, w: ob.w, h: ob.h }, ref: ob }));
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
  return errs;
}

/**
 * The walkable apartment: mounts a canvas, runs a fixed 60 Hz simulation with requestAnimationFrame
 * rendering, and turns walking up to things into station callbacks. All drawing of world content
 * goes through ./art; this file owns layout, depth order, camera, atmosphere passes (skyline,
 * rain, lighting), prompt and room label.
 *
 * Render order, back to front (world space unless noted):
 *   1. margin fill (device space)          6. depth-sorted OUTDOOR pass (key <= glass row):
 *   2. skyline over the backdrop band          railing, patio furniture, patio characters
 *   3. static layer: floors + walls (cached) 7. rain over backdrop + patio
 *   4. puddles on outdoor floors             8. depth-sorted INDOOR pass: glass wall and door,
 *   5. flat objects (rugs, doors), click mark   furniture, indoor characters
 *                                            9. lighting: darkness layer with lights cut out
 *                                               (destination-out), then coloured glow (lighter)
 *                                           10. attention markers, prompt; 11. room banner (screen)
 */
import { drawText, measureText } from '../render/font';
import { PAL, alpha } from '../render/palette';
import { CHAR_H, drawCharacter, drawFloor, drawGlow, drawObject, drawPlayer, drawPuddles, drawRain, drawSkyline, drawWall } from './art';
import { FLAT_KINDS, buildGrid, floorAt, isWall, roomAt, standSpots, tileCenter, tileOf, wallOpenMask } from './geom';
import { createInput, type PointerTap } from './input';
import { REACH, pickTarget, type Candidate } from './interact';
import { glassRowOf } from './map';
import { NpcSim, type NpcActor } from './npc';
import { findPath, flood, walkable } from './pathfind';
import { makePlayer, stepPlayer } from './player';
import { TILE, type Light, type ObjectKind, type StationId, type WorldActivity, type WorldCallbacks, type WorldHandle, type WorldMap, type WorldObject } from './types';

const STEP = 1 / 60;
/** Tiles visible across the view that the integer scale aims for: close and cozy. */
const TARGET_TILES_ACROSS = 20;
const MIN_TILES_DOWN = 11;
/** Camera look-ahead (tiles) toward the window when the player faces north / is near the glass. */
const LOOK_UP = 1.6;
const NEAR_GLASS_BIAS = 0.6;
/** The glass wall's art rises over the whole patio: fade it while the player is out there. */
const GLASS_FADED = 0.38;
/** Cool night tint laid over the interior and patio (alpha comes from map.darkness). */
const NIGHT_TINT = [6, 9, 22] as const;
/** Margin colour when the view is larger than the map. */
const MARGIN = PAL.void;

/** How far (px) an object's drawing rises above its footprint; anchors the prompt and markers. */
const RISE: Partial<Record<ObjectKind, number>> = {
  workstation: 12, testBench: 12, researchTerminal: 18, executiveDesk: 8, conferenceTable: 4,
  leaseDoor: 18, serverRack: 22, shelf: 18, cabinet: 12, whiteboard: 0, boardRack: 14,
  oscilloscope: 8, thermalCamera: 14, powerMeter: 6, coffee: 10, plant: 12, sofa: 6, waferCase: 10, referenceStand: 16,
  glassWall: 34, glassDoor: 34, railing: 10, floorLamp: 24, bookshelf: 22, kitchenette: 10, patioChair: 4, patioTable: 6,
  planter: 8, stringLights: 18, neonSign: 0, beanbag: 4, turntable: 6,
};
/** Kinds powered up while a benchmark runs (when in the same room as the testing station). */
const BENCH_KINDS = new Set<ObjectKind>(['testBench', 'oscilloscope', 'thermalCamera', 'powerMeter']);

type Target = { kind: 'object'; obj: WorldObject } | { kind: 'npc'; actor: NpcActor };
type Pending = { kind: 'object'; obj: WorldObject; face: WorldObject['facing'] } | { kind: 'npc'; id: string };

interface Drawable {
  key: number;
  order: number;
  idx: number;
  draw: () => void;
}

/** Integer device-px-per-logical-px scale aiming at TARGET_TILES_ACROSS with at least MIN_TILES_DOWN. */
export function pickScale(devW: number, devH: number): number {
  let best = 1, bestScore = Infinity;
  for (let s = 1; s <= 64; s++) {
    if (s > 1 && devH / s / TILE < MIN_TILES_DOWN) break;
    const score = Math.abs(devW / s / TILE - TARGET_TILES_ACROSS);
    if (score < bestScore) { best = s; bestScore = score; }
  }
  return best;
}

/** Deterministic neon flicker: a gentle hum with the odd brief dropout. */
export function flicker(i: number, tick: number): number {
  const t = tick / 60;
  let f = 0.9 + 0.07 * Math.sin(t * 9.1 + i * 2.3) + 0.03 * Math.sin(t * 23.7 + i);
  let h = Math.imul((Math.floor(tick / 4) + i * 131) | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = (h ^ (h >>> 13)) >>> 0;
  if (h % 61 === 0) f *= 0.35;
  else if (h % 37 === 0) f *= 0.7;
  return f;
}

function objectAt(o: WorldObject, tx: number, ty: number, facing: WorldObject['facing']): boolean {
  const v = facing === 'up' ? [0, -1] : facing === 'down' ? [0, 1] : facing === 'left' ? [-1, 0] : [1, 0];
  const x = tx + v[0]!, y = ty + v[1]!;
  return !FLAT_KINDS.has(o.kind) && o.kind !== 'chair' && x >= o.x && y >= o.y && x < o.x + o.w && y < o.y + o.h;
}

export function mountWorld(root: HTMLElement, map: WorldMap, callbacks: WorldCallbacks): WorldHandle {
  const grid = buildGrid(map);
  const npcs = new NpcSim(map, grid, { seed: 7 });
  const sp = tileCenter(map.spawn.x, map.spawn.y);
  const player = makePlayer(sp.x, sp.y, map.spawn.facing);
  const reachable = flood(grid, map.spawn);
  const isReachable = (x: number, y: number) => walkable(grid, x, y) && reachable[y * map.width + x]! >= 0;

  // ---- static data -------------------------------------------------------------------------
  const mapW = map.width * TILE, mapH = map.height * TILE;
  const bd = map.backdrop ?? null;
  /** World px of the backdrop band's bottom edge (0 without a backdrop). */
  const skyBottom = bd ? (bd.y + bd.rows) * TILE : 0;
  /** Depth keys at or above this row are outdoors (drawn before the rain); -1 = no outdoors. */
  const glassRow = glassRowOf(map);
  const outdoorRooms = map.rooms.filter((r) => r.outdoor);
  const outdoorBottom = glassRow >= 0 ? glassRow * TILE : skyBottom;
  const rain = bd?.rain ?? 0;
  const lights: readonly Light[] = map.lights ?? [];
  const darkness = Math.max(0, Math.min(1, map.darkness ?? 0));
  const glassIds = new Set(map.objects.filter((o) => o.kind === 'glassWall' || o.kind === 'glassDoor').map((o) => o.id));
  let glassAlpha = 1;
  const glassGoal = () => (glassRow >= 0 && player.y < glassRow + 1 ? GLASS_FADED : 1);
  const flatObjs = map.objects.filter((o) => FLAT_KINDS.has(o.kind));
  const sortedObjs = map.objects.filter((o) => !FLAT_KINDS.has(o.kind));
  const stationObjs = map.objects.filter((o) => o.station);
  const stationCands: Candidate<Target>[] = stationObjs.map((o) => ({ id: o.id, rect: { x: o.x, y: o.y, w: o.w, h: o.h }, ref: { kind: 'object', obj: o } }));
  const testingObj = stationObjs.find((o) => o.station === 'testing');
  const benchRoom = testingObj ? roomAt(map, testingObj.x, testingObj.y) : null;
  /** Objects that can be powered (an employee's desk, bench equipment): get a little fill light when active. */
  const activeObjs = map.objects.filter((o) => BENCH_KINDS.has(o.kind) || map.npcs.some((n) => objectAt(o, n.home.x, n.home.y, n.home.facing)));
  const benchObjs = new Set(map.objects.filter((o) => BENCH_KINDS.has(o.kind) && benchRoom && roomAt(map, o.x, o.y) === benchRoom).map((o) => o.id));

  // ---- canvas ------------------------------------------------------------------------------
  const canvas = document.createElement('canvas');
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.imageRendering = 'pixelated';
  canvas.style.touchAction = 'none';
  canvas.setAttribute('aria-label', 'Apartment. Move with WASD or arrow keys, E to use, or tap to walk.');
  root.appendChild(canvas);
  // read-only probe for automated checks (not part of the WorldHandle contract)
  (canvas as unknown as { worldProbe: () => unknown }).worldProbe = () => ({
    npcs: npcs.actors.map((a) => `${a.spec.id}:${a.x.toFixed(2)},${a.y.toFixed(2)}:${a.mode}`).join(' '), x: player.x, y: player.y, dir: player.dir, room: roomId, outdoor: roomOutdoor, paused, scale, view: [Math.round(viewW), Math.round(viewH)], path: player.path?.length ?? 0, pending: pending?.kind ?? null, camX: Math.round(camX), camY: Math.round(camY), cssPerPx: scale / dpr,
    target: target ? (target.kind === 'object' ? target.obj.id : `npc:${target.actor.spec.id}`) : null,
  });
  // debug: layers to skip, for profiling from automated checks (not part of the WorldHandle contract)
  const skip = new Set<string>();
  (canvas as unknown as { worldDebug: { skip: Set<string> } }).worldDebug = { skip };
  const out = canvas.getContext('2d', { alpha: false })!;
  // The whole frame is composed at logical resolution (one canvas pixel per art pixel) and blown
  // up once with nearest-neighbour scaling: identical pixels to drawing at device scale, at a
  // fraction of the raster cost, and the lighting layers composite 1:1.
  const sceneCv = document.createElement('canvas');
  const ctx = sceneCv.getContext('2d', { alpha: false })!;
  let scale = 1; // device pixels per logical pixel
  let viewW = 0, viewH = 0; // logical px
  let dpr = 1;

  // Static layer: floors and walls. Wall art never rises above its own tile and characters and
  // objects only draw upward from their feet/footprint, so nothing sorted can ever need to pass
  // behind a wall tile: walls are baked here instead of being sorted every frame. The backdrop
  // rows stay transparent so the skyline shows through.
  const floorCache = document.createElement('canvas');
  floorCache.width = mapW;
  floorCache.height = mapH;
  {
    const fc = floorCache.getContext('2d')!;
    fc.imageSmoothingEnabled = false;
    fc.fillStyle = MARGIN;
    for (let ty = 0; ty < map.height; ty++) for (let tx = 0; tx < map.width; tx++) {
      const inSky = bd && ty >= bd.y && ty < bd.y + bd.rows;
      if (isWall(map, tx, ty)) drawWall(fc, tx, ty, wallOpenMask(map, tx, ty));
      else {
        const f = floorAt(map, tx, ty);
        if (f !== 'none') drawFloor(fc, f, tx, ty);
        else if (!inSky) fc.fillRect(tx * TILE, ty * TILE, TILE, TILE);
      }
    }
  }

  // Lighting layers, in logical pixels of the view; reused every frame.
  const darkCv = document.createElement('canvas');
  const dc = darkCv.getContext('2d')!;
  const glowCv = document.createElement('canvas');
  const gc = glowCv.getContext('2d')!;
  /** Soft round alpha mask used to cut light out of the darkness. */
  const mask = document.createElement('canvas');
  mask.width = mask.height = 64;
  {
    const m = mask.getContext('2d')!;
    const g = m.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(0.35, 'rgba(0,0,0,0.8)');
    g.addColorStop(0.7, 'rgba(0,0,0,0.3)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    m.fillStyle = g;
    m.fillRect(0, 0, 64, 64);
  }
  function sizeLayers() {
    const w = Math.ceil(viewW) + 2, h = Math.ceil(viewH) + 2;
    if (darkCv.width !== w || darkCv.height !== h) { darkCv.width = glowCv.width = sceneCv.width = w; darkCv.height = glowCv.height = sceneCv.height = h; }
  }

  function fit() {
    dpr = window.devicePixelRatio || 1;
    const cssW = root.clientWidth || window.innerWidth;
    const cssH = root.clientHeight || window.innerHeight;
    const devW = Math.max(1, Math.round(cssW * dpr));
    const devH = Math.max(1, Math.round(cssH * dpr));
    scale = pickScale(devW, devH);
    const s = scale;
    if (canvas.width !== devW) canvas.width = devW;
    if (canvas.height !== devH) canvas.height = devH;
    viewW = devW / s;
    viewH = devH / s;
    sizeLayers();
    clampCamera();
    if (paused) render();
  }

  // ---- camera ------------------------------------------------------------------------------
  let camX = 0, camY = 0;
  /** Eased upward look-ahead in tiles (negative = north), so the city is on screen more often. */
  let lookBias = 0;
  function lookGoal() {
    let b = player.dir === 'up' ? -LOOK_UP : 0;
    if (glassRow >= 0 && player.y < glassRow + 5) b -= NEAR_GLASS_BIAS;
    return b;
  }
  const camTarget = () => ({ x: player.x * TILE - viewW / 2, y: (player.y - 0.7 + lookBias) * TILE - viewH / 2 });
  function clampCamera() {
    // the skyline band is part of the map, so clamping to the map lets the city into view
    camX = mapW <= viewW ? (mapW - viewW) / 2 : Math.max(0, Math.min(mapW - viewW, camX));
    camY = mapH <= viewH ? (mapH - viewH) / 2 : Math.max(0, Math.min(mapH - viewH, camY));
  }
  function snapCamera() { lookBias = lookGoal(); glassAlpha = glassGoal(); const t = camTarget(); camX = t.x; camY = t.y; clampCamera(); }

  // ---- state -------------------------------------------------------------------------------
  const input = createInput(canvas);
  let paused = false;
  let destroyed = false;
  let raf = 0;
  let last = 0;
  let acc = 0;
  let tick = 0;
  let time = 0;
  let target: Target | null = null;
  let pending: Pending | null = null;
  let activity: WorldActivity = { benchRunning: false, attention: [] };
  const visitedList: StationId[] = [];
  let roomId: string | null = null;
  let roomOutdoor = false;
  let roomLabel: { name: string; t: number } | null = null;
  let clickMark: { x: number; y: number; t: number } | null = null;

  function npcCands(): Candidate<Target>[] {
    return npcs.actors.map((a) => ({ id: `npc:${a.spec.id}`, rect: { x: a.x - 0.35, y: a.y - 0.75, w: 0.7, h: 0.75 }, ref: { kind: 'npc', actor: a } as Target }));
  }
  function computeTarget(): Target | null {
    const t = pickTarget(player.x, player.y, player.dir, [...stationCands, ...npcCands()], REACH);
    return t ? t.ref : null;
  }

  function interact(t: Target) {
    pending = null;
    player.path = null;
    if (t.kind === 'object') {
      const st = t.obj.station!;
      if (!visitedList.includes(st)) visitedList.push(st);
      callbacks.onInteract(st, t.obj);
    } else {
      npcs.hold(t.actor.spec.id, player.x, player.y);
      callbacks.onTalk(t.actor.spec);
    }
  }

  function updateRoom() {
    const t = tileOf(player.x, player.y);
    const r = roomAt(map, t.x, t.y);
    if (r && r.id !== roomId) {
      roomId = r.id;
      roomOutdoor = !!r.outdoor;
      roomLabel = { name: r.name, t: 0 };
    }
  }

  // ---- click / tap to move -----------------------------------------------------------------
  function walkTo(tx: number, ty: number): boolean {
    const from = tileOf(player.x, player.y);
    const path = findPath(grid, from, { x: tx, y: ty }, { diagonal: true });
    if (!path) return false;
    player.path = path;
    player.stuck = 0;
    return true;
  }
  function bestSpot(obj: WorldObject) {
    const occupied = new Set(npcs.actors.map((a) => { const t = tileOf(a.x, a.y); return `${t.x},${t.y}`; }));
    const spots = standSpots(grid, obj).filter((s) => isReachable(s.x, s.y));
    const free = spots.filter((s) => !occupied.has(`${s.x},${s.y}`));
    const list = free.length ? free : spots;
    // prefer the front (standSpots order), break ties by distance to the player
    return list.slice().sort((a, b) => {
      const fa = a.face === spots[0]?.face ? 0 : 1, fb = b.face === spots[0]?.face ? 0 : 1;
      const da = Math.hypot(a.x + 0.5 - player.x, a.y + 0.6 - player.y), db = Math.hypot(b.x + 0.5 - player.x, b.y + 0.6 - player.y);
      return fa - fb || da - db;
    })[0];
  }
  function handleTap(tap: PointerTap) {
    const r = canvas.getBoundingClientRect();
    const lx = ((tap.clientX - r.left) * dpr) / scale + Math.round(camX);
    const ly = ((tap.clientY - r.top) * dpr) / scale + Math.round(camY);
    const wx = lx / TILE, wy = ly / TILE;
    // employees first (they stand in front of furniture)
    for (const a of npcs.actors) {
      if (Math.abs(wx - a.x) < 0.5 && wy <= a.y + 0.1 && wy >= a.y - CHAR_H / TILE) {
        if (target?.kind === 'npc' && target.actor === a) { interact(target); return; }
        const t = tileOf(a.x, a.y);
        const around = [[0, 1], [0, -1], [-1, 0], [1, 0]].map(([dx, dy]) => ({ x: t.x + dx!, y: t.y + dy! })).filter((p) => isReachable(p.x, p.y));
        around.sort((p, q) => Math.hypot(p.x + 0.5 - player.x, p.y + 0.6 - player.y) - Math.hypot(q.x + 0.5 - player.x, q.y + 0.6 - player.y));
        if (around[0] && walkTo(around[0].x, around[0].y)) { pending = { kind: 'npc', id: a.spec.id }; clickMark = null; }
        return;
      }
    }
    for (const o of stationObjs) {
      const rise = (RISE[o.kind] ?? 8) / TILE;
      if (wx >= o.x && wx < o.x + o.w && wy >= o.y - rise && wy < o.y + o.h) {
        if (target?.kind === 'object' && target.obj === o) { interact(target); return; }
        const s = bestSpot(o);
        if (s && walkTo(s.x, s.y)) { pending = { kind: 'object', obj: o, face: s.face }; clickMark = null; }
        return;
      }
    }
    const tx = Math.floor(wx), ty = Math.floor(wy);
    if (isReachable(tx, ty) && walkTo(tx, ty)) {
      pending = null;
      clickMark = { x: tx, y: ty, t: 0 };
    }
  }

  function resolvePending() {
    if (!pending || player.path) return;
    const p = pending;
    pending = null;
    if (p.kind === 'object') {
      if (p.face) player.dir = p.face;
      const t = computeTarget();
      if (t && t.kind === 'object' && t.obj === p.obj) { target = t; interact(t); }
    } else {
      const a = npcs.get(p.id);
      if (!a) return;
      const d = Math.hypot(a.x - player.x, a.y - player.y);
      if (d < 1.8) {
        const dx = a.x - player.x, dy = a.y - player.y;
        player.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
        interact({ kind: 'npc', actor: a });
      }
    }
  }

  // ---- simulation --------------------------------------------------------------------------
  function step(dt: number) {
    tick++;
    time += dt;
    const ax = input.axis();
    if (ax.x !== 0 || ax.y !== 0) pending = null;
    stepPlayer(player, ax.x, ax.y, dt, grid, npcs.actors);
    npcs.step(dt, player);
    for (const a of npcs.actors) if (a.mode === 'talk' && Math.hypot(a.x - player.x, a.y - player.y) > 2.5) npcs.releaseAll();
    updateRoom();
    target = computeTarget();
    resolvePending();
    if (paused || destroyed) return;
    if (input.takeAction() && target) interact(target);
  }

  function frame(now: number) {
    if (paused || destroyed) return;
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.25, Math.max(0, (now - last) / 1000));
    last = now;
    acc += dt;
    for (const tap of input.takeTaps()) { handleTap(tap); if (paused || destroyed) break; }
    let n = 0;
    while (!paused && !destroyed && acc >= STEP && n < 8) { step(STEP); acc -= STEP; n++; }
    if (n >= 8) acc = 0;
    if (destroyed) return;
    activity = callbacks.activity();
    // ease the camera toward the player
    lookBias += (lookGoal() - lookBias) * (1 - Math.exp(-dt * 2.5));
    glassAlpha += (glassGoal() - glassAlpha) * (1 - Math.exp(-dt * 6));
    const t = camTarget();
    const k = 1 - Math.exp(-dt * 8);
    camX += (t.x - camX) * k;
    camY += (t.y - camY) * k;
    clampCamera();
    if (roomLabel) roomLabel.t += dt;
    if (clickMark) { clickMark.t += dt; if (clickMark.t > 0.6 || !player.path) clickMark = null; }
    render();
  }

  // ---- rendering ---------------------------------------------------------------------------
  function render() {
    if (destroyed) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = MARGIN;
    ctx.fillRect(0, 0, sceneCv.width, sceneCv.height);
    const cx = Math.round(camX), cy = Math.round(camY);
    const vw = Math.ceil(viewW), vh = Math.ceil(viewH);
    ctx.setTransform(1, 0, 0, 1, -cx, -cy);
    ctx.imageSmoothingEnabled = false;

    // the city: fills the backdrop band, widened to the view so margins above/beside it are sky
    const skyX = Math.min(0, cx), skyX1 = Math.max(mapW, cx + vw);
    const skyY = bd ? Math.min(bd.y * TILE, cy) : 0;
    if (bd && skyBottom > cy && skyY < cy + vh && !skip.has('sky')) drawSkyline(ctx, skyX, skyY, skyX1 - skyX, skyBottom - skyY, cx, tick);

    // static layer (floors + walls), then wet floor and flat objects
    if (!skip.has('floor')) ctx.drawImage(floorCache, 0, 0);
    if (rain > 0 && !skip.has('rain')) for (const r of outdoorRooms) drawPuddles(ctx, r.x * TILE, r.y * TILE, r.w * TILE, r.h * TILE, rain, tick);
    const active = npcs.activeObjectIds();
    const state = (o: WorldObject) => ({
      active: active.has(o.id) || (activity.benchRunning && benchObjs.has(o.id)),
      highlighted: target?.kind === 'object' && target.obj === o,
    });
    const tx0 = Math.floor(cx / TILE) - 1, tx1 = Math.ceil((cx + viewW) / TILE) + 1;
    const ty0 = Math.floor(cy / TILE) - 1, ty1 = Math.ceil((cy + viewH) / TILE) + 3;
    const inView = (o: WorldObject) => o.x + o.w >= tx0 && o.x <= tx1 && o.y + o.h >= ty0 && o.y <= ty1;
    for (const o of flatObjs) if (inView(o)) drawObject(ctx, o, tick, state(o));
    if (clickMark) {
      const a = 1 - clickMark.t / 0.6;
      ctx.fillStyle = alpha(PAL.ink3, 0.5 * a);
      const mx = clickMark.x * TILE, my = clickMark.y * TILE;
      ctx.fillRect(mx + 4, my + 7, 8, 1);
      ctx.fillRect(mx + 7, my + 4, 1, 8);
    }

    // depth-sorted pass: objects and characters by bottom edge, split at the glass
    const list: Drawable[] = [];
    let idx = 0;
    for (const o of sortedObjs) {
      if (!inView(o)) continue;
      const draw = glassIds.has(o.id) && glassAlpha < 1
        ? () => { ctx.globalAlpha = glassAlpha; drawObject(ctx, o, tick, state(o)); ctx.globalAlpha = 1; }
        : () => drawObject(ctx, o, tick, state(o));
      list.push({ key: o.y + o.h, order: 1, idx: idx++, draw });
    }
    for (const a of npcs.actors) {
      const working = a.mode === 'work' || (a.mode === 'talk' && a.resume === 'work');
      list.push({ key: a.y, order: 2, idx: idx++, draw: () => drawCharacter(ctx, a.spec.look, a.dir, a.frame, Math.round(a.x * TILE), Math.round(a.y * TILE), working) });
    }
    list.push({ key: player.y, order: 2, idx: idx++, draw: () => drawPlayer(ctx, player.dir, player.frame, Math.round(player.x * TILE), Math.round(player.y * TILE)) });
    list.sort((a, b) => a.key - b.key || a.order - b.order || a.idx - b.idx);
    let i = 0;
    // outdoors: everything whose base is on or north of the glass row's top edge
    if (glassRow >= 0) for (; i < list.length && list[i]!.key <= glassRow; i++) list[i]!.draw();
    // rain over the city and the patio; never over the interior (clipped at the glass row)
    if (rain > 0 && outdoorBottom > cy && !skip.has('rain')) drawRain(ctx, skyX, skyY, skyX1 - skyX, outdoorBottom - skyY, rain, tick);
    for (; i < list.length; i++) if (!skip.has('objects')) list[i]!.draw();

    if (!skip.has('light')) renderLighting(cx, cy, active);

    // attention markers
    for (const o of stationObjs) {
      if (!o.station || !activity.attention.includes(o.station)) continue;
      if (target?.kind === 'object' && target.obj === o) continue;
      const mx = Math.round((o.x + o.w / 2) * TILE);
      const my = Math.round(o.y * TILE - (RISE[o.kind] ?? 8) - 6 + Math.sin(time * 2.2));
      drawMarker(mx, my);
    }

    // interaction prompt
    if (target && !paused) {
      if (target.kind === 'object') {
        const o = target.obj;
        drawPrompt(o.label ?? o.station ?? o.kind, Math.round((o.x + o.w / 2) * TILE), Math.round(o.y * TILE - (RISE[o.kind] ?? 8) - 3));
      } else {
        const a = target.actor;
        drawPrompt(`Talk to ${a.spec.name}`, Math.round(a.x * TILE), Math.round(a.y * TILE - CHAR_H - 3));
      }
    }

    // screen space: room name
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (roomLabel) {
      const t = roomLabel.t;
      const a = t < 0.35 ? t / 0.35 : t < 2.4 ? 1 : t < 3.2 ? 1 - (t - 2.4) / 0.8 : 0;
      if (a > 0) {
        const text = roomLabel.name.toUpperCase();
        const m = measureText(text);
        const x = 8, y = Math.floor(viewH) - 8 - (m.h + 8);
        ctx.globalAlpha = a;
        ctx.fillStyle = alpha(PAL.bg0, 0.85);
        ctx.fillRect(x, y, m.w + 14, m.h + 8);
        ctx.fillStyle = PAL.au;
        ctx.fillRect(x, y, 2, m.h + 8);
        drawText(ctx, text, x + 8, y + 4, { color: PAL.ink4 });
        ctx.globalAlpha = 1;
      }
    }
    if (paused) {
      ctx.fillStyle = alpha(PAL.void, 0.4);
      ctx.fillRect(0, 0, sceneCv.width, sceneCv.height);
    }

    out.setTransform(1, 0, 0, 1, 0, 0);
    out.imageSmoothingEnabled = false;
    out.drawImage(sceneCv, 0, 0, sceneCv.width * scale, sceneCv.height * scale);
  }

  /**
   * Night lighting. Two view-sized offscreen layers in logical pixels:
   *  - darkness: a cool tint at `map.darkness` alpha over everything south of the skyline band;
   *    each light (and a personal fill around the player, the current target and active
   *    equipment) is cut out of it with a soft alpha mask under 'destination-out';
   *  - glow: drawGlow per light, accumulated with 'lighter', clipped to the same region.
   * The darkness layer is composited normally, then the glow layer with 'lighter', 1:1 onto
   * the logical-resolution scene.
   */
  function renderLighting(cx: number, cy: number, active: Set<string>) {
    if (darkness <= 0 && lights.length === 0) return;
    const w = darkCv.width, h = darkCv.height;
    const top = Math.max(0, Math.min(h, skyBottom - cy));
    const vx0 = cx, vy0 = cy, vx1 = cx + w, vy1 = cy + h;
    const visible = (x: number, y: number, r: number) => x + r > vx0 && x - r < vx1 && y + r > vy0 && y - r < vy1;

    // darkness with holes
    dc.setTransform(1, 0, 0, 1, 0, 0);
    dc.globalCompositeOperation = 'source-over';
    dc.globalAlpha = 1;
    dc.clearRect(0, 0, w, h);
    dc.fillStyle = `rgba(${NIGHT_TINT[0]},${NIGHT_TINT[1]},${NIGHT_TINT[2]},${darkness})`;
    dc.fillRect(0, top, w, h - top);
    dc.setTransform(1, 0, 0, 1, -cx, -cy);
    dc.globalCompositeOperation = 'destination-out';
    const cut = (x: number, y: number, r: number, a: number) => {
      if (a <= 0 || !visible(x, y, r)) return;
      dc.globalAlpha = Math.min(1, a);
      dc.drawImage(mask, x - r, y - r, r * 2, r * 2);
    };
    const glows: Array<[number, number, number, Light['tone'], number]> = [];
    lights.forEach((l, li) => {
      const x = l.x * TILE, y = l.y * TILE, r = l.radius * TILE;
      if (!visible(x, y, r)) return;
      const s = l.strength * (l.flicker ? flicker(li, tick) : 1);
      cut(x, y, r, s * 1.1);
      glows.push([x, y, r, l.tone, s]);
    });
    // never lose the player, what they are about to use, or equipment someone is working at
    cut(player.x * TILE, player.y * TILE - 10, 2.6 * TILE, 0.55);
    if (target) {
      if (target.kind === 'object') { const o = target.obj; cut((o.x + o.w / 2) * TILE, (o.y + o.h / 2) * TILE - 4, (Math.max(o.w, o.h) / 2 + 1.6) * TILE, 0.6); }
      else cut(target.actor.x * TILE, target.actor.y * TILE - 10, 1.8 * TILE, 0.5);
    }
    for (const o of activeObjs) if (active.has(o.id) || (activity.benchRunning && benchObjs.has(o.id))) {
      const x = (o.x + o.w / 2) * TILE, y = (o.y + o.h / 2) * TILE - 4, r = (o.w / 2 + 1.2) * TILE;
      cut(x, y, r, 0.35);
      if (activity.benchRunning && benchObjs.has(o.id)) glows.push([x, y, r, 'screen', 0.35 + 0.05 * Math.sin(time * 6 + o.x)]);
    }

    // coloured glow
    gc.setTransform(1, 0, 0, 1, 0, 0);
    gc.globalCompositeOperation = 'source-over';
    gc.globalAlpha = 1;
    gc.clearRect(0, 0, w, h);
    gc.setTransform(1, 0, 0, 1, -cx, -cy);
    gc.globalCompositeOperation = 'lighter';
    for (const [x, y, r, tone, s] of glows) drawGlow(gc, x, y, r, tone, s);
    gc.setTransform(1, 0, 0, 1, 0, 0);
    gc.globalCompositeOperation = 'source-over';
    gc.globalAlpha = 1;
    if (top > 0) gc.clearRect(0, 0, w, top);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    if (!skip.has('dark')) ctx.drawImage(darkCv, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    if (!skip.has('glow')) ctx.drawImage(glowCv, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.setTransform(1, 0, 0, 1, -cx, -cy);
  }

  function drawPrompt(label: string, ax: number, anchorY: number) {
    // sit above both the object and the player's head, so neither is covered
    const bottomY = Math.min(anchorY, Math.round(player.y * TILE) - CHAR_H - 3);
    const m = measureText(label);
    const keyW = 9, h = 13;
    const w = 3 + keyW + 5 + m.w + 5;
    let x = Math.round(ax - w / 2);
    let y = bottomY - h;
    const cx = Math.round(camX), cy = Math.round(camY);
    x = Math.max(cx + 2, Math.min(cx + Math.floor(viewW) - w - 2, x));
    y = Math.max(cy + 2, y);
    ctx.fillStyle = alpha(PAL.bg0, 0.92);
    ctx.fillRect(x + 1, y, w - 2, h);
    ctx.fillRect(x, y + 1, w, h - 2);
    ctx.fillStyle = PAL.ink1;
    ctx.fillRect(x + 1, y + h, w - 2, 1);
    // key cap
    ctx.fillStyle = PAL.ink0;
    ctx.fillRect(x + 3, y + 2, keyW, h - 4);
    ctx.fillStyle = PAL.ink1;
    ctx.fillRect(x + 3, y + h - 3, keyW, 1);
    drawText(ctx, 'E', x + 3 + 2, y + 3, { color: PAL.auHi });
    drawText(ctx, label, x + 3 + keyW + 5, y + 3, { color: PAL.ink4 });
    // small pointer under the chip
    ctx.fillStyle = PAL.ink1;
    const px = Math.max(x + 3, Math.min(x + w - 4, ax));
    ctx.fillRect(px - 1, y + h + 1, 3, 1);
    ctx.fillRect(px, y + h + 2, 1, 1);
  }

  function drawMarker(x: number, y: number) {
    // small gold diamond with a soft rim
    ctx.fillStyle = alpha(PAL.bg0, 0.7);
    ctx.fillRect(x - 3, y - 1, 7, 3);
    ctx.fillRect(x - 1, y - 3, 3, 7);
    ctx.fillStyle = PAL.au;
    ctx.fillRect(x - 2, y, 5, 1);
    ctx.fillRect(x, y - 2, 1, 5);
    ctx.fillRect(x - 1, y - 1, 3, 3);
    ctx.fillStyle = PAL.auHi;
    ctx.fillRect(x, y - 1, 1, 1);
  }

  // ---- lifecycle ---------------------------------------------------------------------------
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => fit()) : null;
  ro?.observe(root);
  const onResize = () => fit();
  window.addEventListener('resize', onResize);

  function start() {
    last = performance.now();
    acc = 0;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(frame);
  }

  fit();
  snapCamera();
  updateRoom();
  activity = callbacks.activity();
  render();
  start();

  return {
    pause() {
      if (destroyed || paused) return;
      paused = true;
      input.setEnabled(false);
      player.path = null;
      player.moving = false;
      player.frame = 0;
      pending = null;
      cancelAnimationFrame(raf);
      render();
    },
    resume() {
      if (destroyed || !paused) return;
      paused = false;
      input.release();
      input.setEnabled(true);
      npcs.releaseAll();
      start();
    },
    travel(station: StationId) {
      if (destroyed) return;
      const o = stationObjs.find((s) => s.station === station);
      if (!o) return;
      const s = bestSpot(o);
      if (!s) return;
      const p = tileCenter(s.x, s.y);
      player.x = p.x;
      player.y = p.y;
      player.dir = s.face;
      player.path = null;
      player.ghost = true; // in case an employee is standing nearby
      pending = null;
      snapCamera();
      updateRoom();
      target = computeTarget();
      render();
    },
    visited() {
      return visitedList.slice();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(raf);
      input.destroy();
      ro?.disconnect();
      window.removeEventListener('resize', onResize);
      canvas.remove();
    },
  };
}

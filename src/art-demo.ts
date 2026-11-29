/** Gallery for the world art. Open /art-demo.html. Everything at 3x integer scale. */
import { PAL } from './render/palette';
import { drawText } from './render/font';
import { drawFloor, drawWall, drawObject, drawCharacter, drawPlayer, drawSkyline, drawRain, drawPuddles, drawGlow, LOOKS } from './world/art';
import { TILE, type Dir, type Floor, type LightTone, type ObjectKind, type WorldObject } from './world/types';

const SCALE = 3;
const LW = 640;
const cv = document.getElementById('c') as HTMLCanvasElement;
type Op = (ctx: CanvasRenderingContext2D, tick: number) => void;
const ops: Op[] = [];
let y = 4;

const label = (text: string, x: number, yy: number, color: string = PAL.ink3) => ops.push((c) => { drawText(c, text, x, yy, { color, outline: PAL.void }); });
const heading = (text: string) => {
  y += 6;
  ops.push(((yy) => (c: CanvasRenderingContext2D) => {
    c.fillStyle = PAL.bg1; c.fillRect(0, yy, LW, 11);
    drawText(c, text, 6, yy + 2, { color: PAL.auHi });
  })(y));
  y += 15;
};


// ---- night city --------------------------------------------------------------------
const SKY_H = 160;
heading('NIGHT CITY: skyline 640x160, slow camera pan, rain over it');
const skyY = y;
ops.push((c, tick) => {
  const camX = 220 + 220 * Math.sin(tick * 0.0025);
  drawSkyline(c, 0, skyY, 640, SKY_H, camX, tick);
  drawRain(c, 0, skyY, 640, SKY_H, 0.8, tick);
});
y += SKY_H + 6;

// ---- apartment mock scene -----------------------------------------------------------
heading('APARTMENT: skyline, wet patio, glass wall, warm interior (lit like the engine would)');
const SC_W = 30, SC_H = 26, SCX = 80;
const mockY = y;
const scO = (id: string, kind: ObjectKind, x: number, yy: number, w: number, h: number, facing?: Dir): WorldObject => ({ id, kind, x, y: yy, w, h, solid: true, facing });
const patioObjs: WorldObject[] = [
  scO('r0', 'railing', 0, 9, 30, 1),
  scO('pl-a', 'planter', 1, 10, 3, 1), scO('pl-b', 'planter', 25, 10, 4, 1),
  scO('tb-a', 'patioTable', 8, 12, 1, 1), scO('ch-a', 'patioChair', 7, 12, 1, 1, 'right'), scO('ch-b', 'patioChair', 9, 12, 1, 1, 'left'),
  scO('tb-b', 'patioTable', 19, 12, 1, 1), scO('ch-c', 'patioChair', 19, 11, 1, 1, 'down'), scO('ch-d', 'patioChair', 21, 12, 1, 1, 'left'),
  scO('pl-c', 'planter', 13, 11, 4, 1),
  scO('sl-a', 'stringLights', 0, 10, 30, 1),
];
const wallObjs: WorldObject[] = [
  scO('gw-a', 'glassWall', 0, 16, 6, 1), scO('gw-b', 'glassWall', 6, 16, 6, 1), scO('gd', 'glassDoor', 12, 16, 2, 1),
  scO('gw-c', 'glassWall', 14, 16, 6, 1), scO('gw-d', 'glassWall', 20, 16, 6, 1), scO('gw-e', 'glassWall', 26, 16, 4, 1),
];
const inObjs: WorldObject[] = [
  scO('fl-a', 'floorLamp', 2, 17, 1, 1), scO('bs-a', 'bookshelf', 4, 17, 2, 1), scO('ns-a', 'neonSign', 16, 17, 2, 1),
  scO('ws-a', 'workstation', 8, 19, 2, 1, 'up'), scO('chair-a', 'chair', 9, 20, 1, 1, 'up'),
  scO('ws-b', 'workstation', 10, 19, 2, 1, 'up'),
  scO('ki-a', 'kitchenette', 20, 17, 3, 1), scO('tt-a', 'turntable', 24, 17, 2, 1), scO('bs-b', 'bookshelf', 27, 17, 1, 1), scO('pt-a', 'plant', 28, 17, 1, 1),
  scO('rug-a', 'rug', 13, 20, 5, 3), scO('sofa-a', 'sofa', 14, 22, 3, 1, 'down'), scO('bb-a', 'beanbag', 2, 21, 1, 1), scO('bb-b', 'beanbag', 4, 22, 1, 1),
  scO('fl-b', 'floorLamp', 18, 22, 1, 1), scO('pt-b', 'plant', 1, 24, 1, 1), scO('cf', 'coffee', 22, 21, 1, 1),
  scO('sh-a', 'shelf', 26, 22, 2, 1), scO('bs-c', 'bookshelf', 24, 24, 2, 1),
].sort((a, b) => (a.kind === 'rug' ? -1 : b.kind === 'rug' ? 1 : a.y + a.h - (b.y + b.h)));
const interior = document.createElement('canvas');
interior.width = SC_W * TILE; interior.height = SC_H * TILE;
const ictx = interior.getContext('2d')!;
const lit = { active: true, highlighted: false }, idle = { active: false, highlighted: false };
const glows: [number, number, number, LightTone, number][] = [
  [46, 269, 66, 'warm', 0.85], [316, 369, 56, 'warm', 0.6], [344, 256, 46, 'warm', 0.75], [376, 269, 40, 'warm', 0.35], [150, 302, 38, 'screen', 0.6],
  [264, 278, 50, 'neon-pink', 0.75],
  [60, 176, 28, 'warm', 0.3], [150, 174, 28, 'warm', 0.3], [250, 176, 28, 'warm', 0.3], [350, 174, 28, 'warm', 0.3], [440, 176, 28, 'warm', 0.3],
  [96, 208, 90, 'neon-cyan', 0.3], [380, 204, 100, 'neon-pink', 0.3], [232, 198, 70, 'neon-amber', 0.2],
  [118, 300, 74, 'neon-cyan', 0.22], [372, 308, 80, 'neon-pink', 0.2],
];
ops.push((c, tick) => {
  c.save(); c.translate(SCX, mockY);
  c.save(); c.beginPath(); c.rect(0, 0, SC_W * TILE, SC_H * TILE); c.clip();
  drawSkyline(c, 0, 0, SC_W * TILE, 144, 200 + 160 * Math.sin(tick * 0.003), tick);
  for (let ty = 9; ty < 17; ty++) for (let tx = 0; tx < SC_W; tx++) drawFloor(c, 'patio', tx, ty);
  for (const o of patioObjs) drawObject(c, o, tick, idle);
  drawPuddles(c, 0, 160, SC_W * TILE, 112, 0.8, tick);
  drawRain(c, 0, 0, SC_W * TILE, 272, 0.8, tick);
  for (const o of wallObjs) drawObject(c, o, tick, idle);
  // interior on its own layer: floor and furniture, darkened, then composited
  ictx.clearRect(0, 0, interior.width, interior.height);
  for (let ty = 17; ty < SC_H; ty++) for (let tx = 0; tx < SC_W; tx++) drawFloor(ictx, 'warmwood', tx, ty);
  for (const o of inObjs) drawObject(ictx, o, tick, o.kind === 'workstation' ? lit : idle);
  ictx.globalCompositeOperation = 'source-atop'; ictx.fillStyle = 'rgba(14,8,30,0.5)'; ictx.fillRect(0, 0, interior.width, interior.height);
  ictx.globalCompositeOperation = 'source-over';
  c.drawImage(interior, 0, 0);
  // light, additively
  c.globalCompositeOperation = 'lighter';
  for (const [gx, gy, gr, gt, gs] of glows) drawGlow(c, gx, gy, gr, gt, gs * (gt.startsWith('neon') ? 0.9 + 0.1 * Math.sin(tick * 0.11 + gx) : 1));
  c.globalCompositeOperation = 'source-over';
  c.restore();
  c.restore();
});
y += SC_H * TILE + 6;

// ---- floors ----------------------------------------------------------------
heading('FLOORS (8x4 patches)');
{
  const floors: Floor[] = ['carpet', 'wood', 'lab', 'tile', 'concrete', 'cleanroom', 'warmwood', 'patio'];
  floors.forEach((f, i) => {
    const px = 6 + (i % 4) * 158, py = y + Math.floor(i / 4) * 84;
    ops.push((c) => {
      for (let ty = 0; ty < 4; ty++) for (let tx = 0; tx < 9; tx++) { c.save(); c.translate(px, py); drawFloor(c, f, tx, ty); c.restore(); }
    });
    label(f, px, py + 66);
  });
  ops.push((c, tick) => { c.save(); c.beginPath(); c.rect(6 + 3 * 158, y + 84, 9 * TILE, 4 * TILE); c.clip(); drawPuddles(c, 6 + 3 * 158, y + 84, 9 * TILE, 4 * TILE, 0.8, tick); c.restore(); });
  y += 2 * 84;
}

// ---- walls -----------------------------------------------------------------
heading('WALLS: a small building (shell, partition, door, window)');
const room = [
  '##############',
  '#......#.....#',
  '#......#.....#',
  '#......#.....#',
  '#............#',
  '#......#.....#',
  '###..#########',
];
const solid = (x: number, yy: number) => (room[yy]?.[x] ?? ' ') === '#';
{
  const ox = 8, oy = y + 4;
  const wallObjs: WorldObject[] = [
    { id: 'w1', kind: 'window', x: 2, y: 0, w: 2, h: 1, solid: false },
    { id: 'w2', kind: 'window', x: 9, y: 0, w: 1, h: 1, solid: false },
    { id: 'd1', kind: 'door', x: 3, y: 6, w: 1, h: 1, solid: false },
  ];
  ops.push((c, tick) => {
    c.save(); c.translate(ox, oy);
    for (let ty = 0; ty < room.length; ty++) for (let tx = 0; tx < room[0]!.length; tx++) {
      if (solid(tx, ty)) {
        const open = (!solid(tx, ty - 1) ? 1 : 0) | (!solid(tx + 1, ty) ? 2 : 0) | (!solid(tx, ty + 1) ? 4 : 0) | (!solid(tx - 1, ty) ? 8 : 0);
        drawWall(c, tx, ty, open);
      } else drawFloor(c, tx < 7 && ty < 5 ? 'carpet' : ty < 5 ? 'wood' : 'tile', tx, ty);
    }
    for (const o of wallObjs) drawObject(c, o, tick, { active: false, highlighted: false });
    c.restore();
  });
  // some wall pieces in isolation (open masks)
  const sx = 8 + 14 * TILE + 12;
  const masks = [4, 5, 1, 12, 6, 0, 7, 15];
  masks.forEach((m, i) => {
    const px = sx + (i % 4) * 36, py = oy + Math.floor(i / 4) * 40;
    ops.push((c) => { c.save(); c.translate(px, py); drawWall(c, 0, 0, m); c.restore(); });
    label('m' + m, px, py + 18);
  });
  y += room.length * TILE + 12;
}

// ---- objects ---------------------------------------------------------------
heading('OBJECTS: idle | highlighted | active');
const SIZES: Record<ObjectKind, [number, number]> = {
  executiveDesk: [3, 2], desk: [2, 1], workstation: [2, 1], chair: [1, 1], testBench: [3, 2], oscilloscope: [1, 1],
  thermalCamera: [1, 1], powerMeter: [1, 1], researchTerminal: [2, 1], whiteboard: [2, 1], conferenceTable: [4, 2],
  serverRack: [1, 1], phone: [1, 1], plant: [1, 1], shelf: [2, 1], cabinet: [1, 1], printer: [1, 1], coffee: [1, 1],
  sofa: [2, 1], glassWall: [6, 1], glassDoor: [2, 1], railing: [4, 1], floorLamp: [1, 1], bookshelf: [2, 1], kitchenette: [3, 1], patioChair: [1, 1], patioTable: [1, 1], planter: [3, 1], stringLights: [4, 1], neonSign: [2, 1], beanbag: [1, 1], turntable: [2, 1], waferCase: [1, 1], boardRack: [2, 1], door: [1, 1], leaseDoor: [1, 1], window: [2, 1], rug: [3, 2], bin: [1, 1], referenceStand: [1, 1],
};
const EXTRA: Partial<Record<ObjectKind, number>> = { glassWall: 40, glassDoor: 40, kitchenette: 14, bookshelf: 12, floorLamp: 22, railing: 0 };
const PATIO_KINDS: ObjectKind[] = ['railing', 'patioChair', 'patioTable', 'planter'];
const GLASS_KINDS: ObjectKind[] = ['glassWall', 'glassDoor', 'railing'];
const WARM_KINDS: ObjectKind[] = ['floorLamp', 'bookshelf', 'kitchenette', 'stringLights', 'neonSign', 'beanbag', 'turntable', 'glassWall', 'glassDoor'];
let n = 0;
function objectRow(kind: ObjectKind, sub = '', size?: [number, number], facing?: Dir, id?: string) {
  const [w, h] = size ?? SIZES[kind];
  const cellW = w * TILE + 10;
  const extra = EXTRA[kind] ?? 0;
  const rowH = h * TILE + 50 + extra;
  if (y + rowH > 0) { /* always */ }
  const floor: Floor = PATIO_KINDS.includes(kind) ? 'patio' : WARM_KINDS.includes(kind) ? 'warmwood' : kind === 'testBench' || kind === 'oscilloscope' || kind === 'powerMeter' || kind === 'thermalCamera' ? 'lab' : kind === 'serverRack' || kind === 'boardRack' ? 'concrete' : kind === 'executiveDesk' || kind === 'conferenceTable' ? 'wood' : 'carpet';
  return { w, h, cellW, rowH, floor, kind, sub, facing, id: id ?? `${kind}-${n++}`, extra };
}
{
  type Row = ReturnType<typeof objectRow>;
  const list: Row[] = [];
  const kinds = Object.keys(SIZES) as ObjectKind[];
  for (const k of kinds) list.push(objectRow(k));
  list.push(objectRow('serverRack', '1x2', [1, 2], undefined, 'rackB'));
  for (const f of ['up', 'down', 'left', 'right'] as Dir[]) list.push(objectRow('chair', f, undefined, f));
  for (const f of ['down', 'left', 'right'] as Dir[]) list.push(objectRow('sofa', f, f === 'down' ? [2, 1] : [1, 2], f));
  list.push(objectRow('workstation', 'down', undefined, 'down'));
  for (const f of ['down', 'left', 'right'] as Dir[]) list.push(objectRow('thermalCamera', f, undefined, f));
  for (const id of ['p1', 'p2', 'p3', 'p4']) list.push(objectRow('plant', id, undefined, undefined, id));
  for (const id of ['wb1', 'wb2', 'wb3', 'wb4', 'wb5']) list.push(objectRow('whiteboard', id, undefined, undefined, id));
  list.push(objectRow('rug', 'b', [3, 2], undefined, 'rugB')); list.push(objectRow('shelf', 'b', [1, 1], undefined, 'shB'));
  list.push(objectRow('cabinet', '2x1', [2, 1], undefined, 'cabB')); list.push(objectRow('desk', 'b', undefined, undefined, 'deskB'));
  list.push(objectRow('bin', 'b', undefined, undefined, 'binB'));
  list.push(objectRow('referenceStand', '2x1', [2, 1], undefined, 'refB'));
  list.push(objectRow('bookshelf', '1x1', [1, 1], undefined, 'bsB')); list.push(objectRow('bookshelf', 'c', [2, 1], undefined, 'bsC'));
  list.push(objectRow('glassWall', '2', [2, 1], undefined, 'gw2')); list.push(objectRow('railing', '2', [2, 1], undefined, 'rl2'));
  list.push(objectRow('kitchenette', '2x1', [2, 1], undefined, 'kiB')); list.push(objectRow('stringLights', '6', [6, 1], undefined, 'sl6'));
  for (const f of ['up', 'down', 'left', 'right'] as Dir[]) list.push(objectRow('patioChair', f, undefined, f));
  for (const id of ['fl2', 'bb2', 'bb3', 'ns2', 'ns3', 'pl2', 'pl3']) list.push(objectRow(id.startsWith('fl') ? 'floorLamp' : id.startsWith('bb') ? 'beanbag' : id.startsWith('ns') ? 'neonSign' : 'planter', id, undefined, undefined, id));
  // flow layout: each row item is 3 cells (idle, highlighted, active)
  let x = 6, lineY = y, lineH = 0;
  for (const r of list) {
    const groupW = r.cellW * 3 + 6;
    if (x + groupW > LW) { x = 6; lineY += lineH; lineH = 0; }
    const gx = x, gy = lineY;
    const objTop = gy + 34 + r.extra;
    ops.push((c) => {
      c.fillStyle = PAL.bg0; c.fillRect(gx - 2, gy, groupW, r.rowH - 4);
      drawText(c, r.sub ? `${r.kind} ${r.sub}` : r.kind, gx, gy + 2, { color: PAL.ink3, outline: PAL.void });
    });
    for (let s = 0; s < 3; s++) {
      const cx = gx + s * r.cellW + 3;
      const obj: WorldObject = { id: r.id, kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, solid: true, facing: r.facing };
      ops.push((c, tick) => {
        c.save(); c.translate(cx, objTop);
        if (GLASS_KINDS.includes(r.kind)) {
          // something to see through the glass: the night skyline behind the object
          c.save(); c.beginPath(); c.rect(-2, -60, r.w * TILE + 4, 60 + r.h * TILE + 2); c.clip();
          drawSkyline(c, -40, r.h * TILE - 150, 480, 144, 90, tick); drawRain(c, -2, -60, r.w * TILE + 4, 60 + r.h * TILE, 0.8, tick); c.restore();
          for (let ty = 0; ty < r.h; ty++) for (let tx = 0; tx < r.w; tx++) drawFloor(c, 'patio', tx, ty);
          for (let tx = 0; tx < r.w; tx++) drawFloor(c, r.kind === 'railing' ? 'patio' : 'warmwood', tx, r.h);
        } else for (let ty = -1; ty < r.h + 1; ty++) for (let tx = 0; tx < r.w + 1; tx++) { drawFloor(c, r.floor, tx, ty); }
        obj.x = 0; obj.y = 0;
        drawObject(c, obj, tick, { active: s === 2, highlighted: s === 1 });
        c.restore();
      });
    }
    x += groupW + 4;
    lineH = Math.max(lineH, r.rowH);
  }
  y = lineY + lineH + 4;
}

// ---- characters ------------------------------------------------------------
heading('CHARACTERS: standing | walking | working (down up left right)');
{
  const dirs: Dir[] = ['down', 'up', 'left', 'right'];
  const rows = LOOKS + 1;
  for (let r = 0; r < rows; r++) {
    const ry = y + r * 34;
    const player = r === LOOKS;
    ops.push((c) => { c.fillStyle = r & 1 ? PAL.bg0 : PAL.bg1; c.fillRect(0, ry, LW, 33); });
    label(player ? 'player' : 'look ' + r, 6, ry + 12);
    const draw = (d: Dir, fr: number, px: number, working: boolean, c: CanvasRenderingContext2D) => {
      if (player) drawPlayer(c, d, fr, px, ry + 30); else drawCharacter(c, r, d, fr, px, ry + 30, working);
    };
    dirs.forEach((d, i) => {
      ops.push((c) => draw(d, 0, 78 + i * 20, false, c));
      ops.push((c, tick) => draw(d, 1 + (Math.floor(tick / 9) & 3), 178 + i * 20, false, c));
      ops.push((c, tick) => {
        // a chair-height desk edge so the seated pose reads
        c.fillStyle = PAL.cu1; c.fillRect(278 + i * 24 - 6, ry + 24, 12, 1);
        if (!player) draw(d, Math.floor(tick / 12) & 1, 278 + i * 24, true, c);
        else drawPlayer(c, d, 0, 278 + i * 24, ry + 30);
      });
    });
  }
  y += rows * 34 + 4;
}

// ---- boot --------------------------------------------------------------------
const LH = y + 4;
cv.width = LW * SCALE; cv.height = LH * SCALE;
cv.style.width = `${LW * SCALE}px`; cv.style.height = `${LH * SCALE}px`;
const ctx = cv.getContext('2d')!;
let tick = 0;
let paused = false;
function frame() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = PAL.void; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
  ctx.imageSmoothingEnabled = false;
  for (const op of ops) op(ctx, tick);
  if (!paused) tick++;
  requestAnimationFrame(frame);
}
frame();
(window as unknown as { __tick: () => number }).__tick = () => tick;

const w = window as unknown as Record<string, unknown>;
w.__setTick = (t: number) => { tick = t; paused = true; };
w.__sections = { skyY, mockY, scale: SCALE, scx: SCX, scW: SC_W * TILE, scH: SC_H * TILE, skyH: SKY_H };
/** Frame cost of skyline + rain + puddles at 1440x900 (logical 480x300 at 3x), measured over 300 frames. */
w.__bench = () => {
  const bc = document.createElement('canvas'); bc.width = 1440; bc.height = 900;
  const b = bc.getContext('2d')!;
  b.setTransform(3, 0, 0, 3, 0, 0); b.imageSmoothingEnabled = false;
  const frames = 300; let total = 0, record = 0;
  for (let i = -20; i < frames; i++) {
    const t0 = performance.now();
    drawSkyline(b, 0, 0, 480, 144, 150 + i * 0.7, i + 1000);
    drawRain(b, 0, 0, 480, 300, 0.8, i + 1000);
    drawPuddles(b, 0, 144, 480, 48, 0.8, i + 1000);
    const t1 = performance.now();
    b.getImageData(0, 0, 1, 1); // force the raster
    const t2 = performance.now();
    if (i >= 0) { record += t1 - t0; total += t2 - t0; }
  }
  return { recordMs: record / frames, totalMs: total / frames };
};

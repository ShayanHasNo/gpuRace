/** Gallery for the world art. Open /art-demo.html. Everything at 3x integer scale. */
import { PAL } from './render/palette';
import { drawText } from './render/font';
import { drawFloor, drawWall, drawObject, drawCharacter, drawPlayer, LOOKS } from './world/art';
import { TILE, type Dir, type Floor, type ObjectKind, type WorldObject } from './world/types';

const SCALE = 3;
const LW = 480;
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

// ---- floors ----------------------------------------------------------------
heading('FLOORS (6x4 patches)');
{
  const floors: Floor[] = ['carpet', 'wood', 'lab', 'tile', 'concrete', 'cleanroom'];
  floors.forEach((f, i) => {
    const px = 6 + (i % 3) * 158, py = y + Math.floor(i / 3) * 84;
    ops.push((c) => {
      for (let ty = 0; ty < 4; ty++) for (let tx = 0; tx < 6; tx++) { c.save(); c.translate(px, py); drawFloor(c, f, tx, ty); c.restore(); }
    });
    label(f, px, py + 66);
  });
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
  sofa: [2, 1], waferCase: [1, 1], boardRack: [2, 1], door: [1, 1], leaseDoor: [1, 1], window: [2, 1], rug: [3, 2], bin: [1, 1], referenceStand: [1, 1],
};
let n = 0;
function objectRow(kind: ObjectKind, sub = '', size?: [number, number], facing?: Dir, id?: string) {
  const [w, h] = size ?? SIZES[kind];
  const cellW = w * TILE + 10;
  const rowH = h * TILE + 50;
  if (y + rowH > 0) { /* always */ }
  const floor: Floor = kind === 'testBench' || kind === 'oscilloscope' || kind === 'powerMeter' || kind === 'thermalCamera' ? 'lab' : kind === 'serverRack' || kind === 'boardRack' ? 'concrete' : kind === 'executiveDesk' || kind === 'conferenceTable' ? 'wood' : 'carpet';
  return { w, h, cellW, rowH, floor, kind, sub, facing, id: id ?? `${kind}-${n++}` };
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
  // flow layout: each row item is 3 cells (idle, highlighted, active)
  let x = 6, lineY = y, lineH = 0;
  for (const r of list) {
    const groupW = r.cellW * 3 + 6;
    if (x + groupW > LW) { x = 6; lineY += lineH; lineH = 0; }
    const gx = x, gy = lineY;
    const objTop = gy + 34;
    ops.push((c) => {
      c.fillStyle = PAL.bg0; c.fillRect(gx - 2, gy, groupW, r.rowH - 4);
      drawText(c, r.sub ? `${r.kind} ${r.sub}` : r.kind, gx, gy + 2, { color: PAL.ink3, outline: PAL.void });
    });
    for (let s = 0; s < 3; s++) {
      const cx = gx + s * r.cellW + 3;
      const obj: WorldObject = { id: r.id, kind: r.kind, x: 0, y: 0, w: r.w, h: r.h, solid: true, facing: r.facing };
      ops.push((c, tick) => {
        c.save(); c.translate(cx, objTop);
        for (let ty = -1; ty < r.h + 1; ty++) for (let tx = 0; tx < r.w + 1; tx++) { drawFloor(c, r.floor, tx, ty); }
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
function frame() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = PAL.void; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
  ctx.imageSmoothingEnabled = false;
  for (const op of ops) op(ctx, tick);
  tick++;
  requestAnimationFrame(frame);
}
frame();
(window as unknown as { __tick: () => number }).__tick = () => tick;

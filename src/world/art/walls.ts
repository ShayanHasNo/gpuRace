import { TILE } from '../types';
import { PAL, shade, mix, canvas, noise, R, P, type Ctx } from './util';

const capShell = mix(PAL.ink1, PAL.ink2, 0.35);
const capPart = mix(PAL.ink2, PAL.ink3, 0.3);
const faceShell = mix(PAL.si2, PAL.ink1, 0.38);
const facePart = mix(PAL.si3, PAL.ink2, 0.35);

/** Paint a wall tile into a 16x16 canvas context. open: bit0 up, 1 right, 2 down, 3 left. */
export function paintWall(c: Ctx, open: number, vx = 0): void {
  const up = !!(open & 1), right = !!(open & 2), down = !!(open & 4), left = !!(open & 8);
  // thin partitions are open on both north and south; shell walls border the outside
  const part = up && down;
  const cap = part ? capPart : capShell;
  const face = part ? facePart : faceShell;
  if (!down) {
    // top view only
    R(c, 0, 0, TILE, TILE, cap);
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const n = noise(x + vx * 16, y, 31);
      if (n < 0.07) P(c, x, y, shade(cap, 0.05));
      else if (n > 0.95) P(c, x, y, shade(cap, -0.06));
    }
    if (up) R(c, 0, 0, TILE, 1, shade(cap, 0.18));
    if (left) R(c, 0, 0, 1, TILE, shade(cap, 0.14));
    if (right) R(c, TILE - 1, 0, 1, TILE, shade(cap, -0.22));
    if (up && left) P(c, 0, 0, shade(cap, 0.28));
    return;
  }
  const capH = up ? 3 : 0;
  R(c, 0, 0, TILE, TILE, face);
  // plaster, subtle tone and speckle
  for (let y = capH; y < 13; y++) for (let x = 0; x < TILE; x++) {
    const n = noise(x + vx * 16, y, 32);
    if (n < 0.06) P(c, x, y, shade(face, 0.04));
    else if (n > 0.96) P(c, x, y, shade(face, -0.05));
  }
  R(c, 0, capH, TILE, 1, shade(face, 0.07));
  // wainscot / panelling
  if (part) {
    R(c, 0, 9, TILE, 1, mix(PAL.au, face, 0.55)); // thin gold trim line
    R(c, 0, 10, TILE, 3, shade(face, -0.05));
  } else {
    R(c, 0, 9, TILE, 1, shade(face, 0.2));
    R(c, 0, 10, TILE, 3, shade(face, -0.16));
    R(c, 0, 10, TILE, 1, shade(face, -0.28));
    for (let x = 0; x < TILE; x += 8) R(c, x, 11, 1, 2, shade(face, -0.26));
  }
  // vertical panel seam at tile edge
  R(c, 0, capH + 1, 1, 8 - capH, shade(face, -0.1));
  // skirting board (wood)
  R(c, 0, 13, TILE, 1, mix(PAL.cu2, PAL.cu1, 0.5));
  R(c, 0, 14, TILE, 1, PAL.cu1);
  R(c, 0, 15, TILE, 1, mix(PAL.cu1, PAL.cu0, 0.7));
  if (up) {
    R(c, 0, 0, TILE, 3, cap);
    R(c, 0, 0, TILE, 1, shade(cap, 0.18));
    R(c, 0, 2, TILE, 1, shade(cap, -0.2));
    R(c, 0, 3, TILE, 1, shade(face, -0.35));
  } else {
    R(c, 0, 0, TILE, 1, shade(face, -0.38)); // top view of wall above continues; mark the edge
  }
  if (left) { R(c, 0, 0, 1, 13, shade(face, 0.12)); R(c, 0, 0, 1, capH, shade(cap, 0.24)); }
  if (right) { R(c, TILE - 1, 0, 1, 13, shade(face, -0.25)); R(c, TILE - 1, 0, 1, capH, shade(cap, -0.25)); }
}

const cache = new Map<string, HTMLCanvasElement>();
export function drawWallTile(ctx: Ctx, tx: number, ty: number, open: number): void {
  const vx = (tx + ty * 3) & 3;
  const key = `${open & 15}:${vx}`;
  let s = cache.get(key);
  if (!s) { const { cv, c } = canvas(TILE, TILE); paintWall(c, open & 15, vx); s = cv; cache.set(key, s); }
  ctx.drawImage(s, tx * TILE, ty * TILE);
}

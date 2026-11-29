import type { Floor } from '../types';
import { TILE } from '../types';
import { PAL, shade, mix, canvas, noise, hash2, R, P, type Ctx } from './util';

/** Floors are periodic over 8x8 tiles (128 px) so they tile seamlessly and vary by position. */
const cache = new Map<string, HTMLCanvasElement>();

const base = {
  carpet: mix(PAL.bg2, PAL.bg3, 0.4),
  wood: mix(PAL.cu1, PAL.cu0, 0.45),
  lab: mix(PAL.ink1, PAL.si1, 0.5),
  tile: mix(PAL.ink1, PAL.cu0, 0.25),
  concrete: mix(PAL.ink0, PAL.bg2, 0.35),
  cleanroom: mix(PAL.ink1, PAL.volt1, 0.32),
};

function pix(c: Ctx, x: number, y: number, col: string) { P(c, x, y, col); }

function buildFloor(floor: Exclude<Floor, 'none'>, lx: number, ly: number): HTMLCanvasElement {
  const { cv, c } = canvas(TILE, TILE);
  const tv = (hash2(lx, ly, 5) & 255) / 255 - 0.5; // per-tile tonal drift
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const gx = lx * TILE + x, gy = ly * TILE + y;
      const n = noise(gx, gy, 3);
      let col: string;
      switch (floor) {
        case 'carpet': {
          const b = shade(base.carpet, tv * 0.05);
          col = ((gx >> 1) + (gy >> 1)) & 1 ? b : shade(b, -0.045);
          if ((gx + gy) % 4 === 0 && n > 0.5) col = shade(b, -0.1);
          if (n < 0.08) col = shade(b, 0.07);
          else if (n > 0.94) col = shade(b, -0.12);
          break;
        }
        case 'wood': {
          const r = gy >> 2, yy = gy & 3;
          const off = hash2(r, 1, 9) % 32;
          const px = (gx + off) & 31;
          const plank = (gx + off) >> 5;
          const pt = ((hash2(plank & 3, r, 7) & 255) / 255 - 0.5) * 0.12;
          const b = shade(base.wood, pt + tv * 0.03);
          col = b;
          if (yy === 3) col = shade(b, -0.28);
          else if (px === 0) col = shade(b, -0.3);
          else if (yy === 0) col = shade(b, 0.05);
          else if (noise(px >> 2, r * 4 + yy, 11) < 0.16) col = shade(b, 0.07);
          else if (noise(px >> 3, r, 12) < 0.12 && yy === 2) col = shade(b, -0.07);
          break;
        }
        case 'lab': {
          const b = shade(base.lab, tv * 0.04);
          col = b;
          if (x === 0 || y === 0) col = shade(b, -0.13);
          else if (x === 1 || y === 1) col = shade(b, 0.045);
          else if (n < 0.1) col = shade(b, 0.06);
          else if (n > 0.92) col = shade(b, -0.06);
          break;
        }
        case 'tile': {
          const b = shade(base.tile, (((gx >> 3) + (gy >> 3)) & 1 ? 0.025 : -0.025) + tv * 0.03);
          col = b;
          if ((gx & 7) === 0 || (gy & 7) === 0) col = shade(b, -0.2);
          else if ((gx & 7) === 1 || (gy & 7) === 1) col = shade(b, 0.05);
          else if (n < 0.06) col = shade(b, 0.05);
          break;
        }
        case 'concrete': {
          const b = shade(base.concrete, tv * 0.05);
          col = b;
          if (n < 0.14) col = shade(b, 0.05);
          else if (n > 0.85) col = shade(b, -0.06);
          if ((gx & 31) === 0 || (gy & 31) === 0) col = shade(b, -0.22);
          else if ((gx & 31) === 1 || (gy & 31) === 1) col = shade(b, 0.03);
          break;
        }
        case 'cleanroom': {
          const b = shade(base.cleanroom, tv * 0.03);
          col = b;
          if (x === 0 || y === 0) col = shade(b, -0.22);
          else if (x === 1 || y === 1) col = shade(b, 0.07);
          else {
            const rowBlock = (y - 2) >> 2;
            const hx = (x - 2 + (rowBlock & 1 ? 2 : 0)) & 3;
            const hy = (y - 2) & 3;
            if (hx < 2 && hy < 2) col = hx === 1 && hy === 1 ? shade(b, 0.1) : shade(b, -0.42);
            else if (n < 0.05) col = shade(b, 0.04);
          }
          break;
        }
      }
      pix(c, x, y, col);
    }
  }
  // details
  const hv = hash2(lx, ly, 21);
  if (floor === 'lab' && hv % 11 === 0) {
    // grounding point: brass stud in a ring
    R(c, 6, 6, 4, 4, shade(PAL.cu1, -0.2));
    R(c, 7, 7, 2, 2, PAL.cu3);
    P(c, 7, 7, PAL.auHi);
  }
  if (floor === 'concrete' && hv % 13 === 1) {
    let x = 3 + (hv >> 8) % 8, y = 0;
    for (; y < TILE; y++) { P(c, x, y, shade(base.concrete, -0.3)); if (noise(x, y, 4) > 0.5) x += noise(y, x, 6) > 0.5 ? 1 : -1; x = Math.max(0, Math.min(15, x)); }
  }
  if (floor === 'concrete' && hv % 17 === 2) {
    R(c, 5, 6, 6, 4, shade(base.concrete, -0.07));
    R(c, 6, 5, 4, 6, shade(base.concrete, -0.07));
  }
  if (floor === 'tile' && hv % 19 === 3) R(c, 2 + (hv >> 9) % 8, 2, 2, 1, shade(base.tile, 0.05));
  return cv;
}

export function drawFloorTile(ctx: Ctx, floor: Floor, tx: number, ty: number): void {
  if (floor === 'none') return;
  const lx = ((tx % 8) + 8) % 8, ly = ((ty % 8) + 8) % 8;
  const key = `${floor}:${lx}:${ly}`;
  let s = cache.get(key);
  if (!s) { s = buildFloor(floor, lx, ly); cache.set(key, s); }
  ctx.drawImage(s, tx * TILE, ty * TILE);
}

import type { Floor } from '../types';
import { TILE } from '../types';
import { PAL, shade, mix, canvas, noise, hash2, vnoise, R, P, type Ctx } from './util';
import { NIGHT, WARM } from '../../render/palette';

/** Floors are periodic over 8x8 tiles (128 px) so they tile seamlessly and vary by position. */
const cache = new Map<string, HTMLCanvasElement>();

const base = {
  carpet: mix(PAL.bg2, PAL.bg3, 0.4),
  wood: mix(PAL.cu1, PAL.cu0, 0.45),
  lab: mix(PAL.ink1, PAL.si1, 0.5),
  tile: mix(PAL.ink1, PAL.cu0, 0.25),
  concrete: mix(PAL.ink0, PAL.bg2, 0.35),
  cleanroom: mix(PAL.ink1, PAL.volt1, 0.32),
  warmwood: WARM.honey,
};

/**
 * Standing water on the patio, a global function of world pixels with period 128 (the floor
 * period) so puddles run across tile edges and drawPuddles can put ripples only on water.
 */
export function waterLevel(gx: number, gy: number): number {
  const x = ((gx % 128) + 128) % 128, y = ((gy % 128) + 128) % 128;
  return 0.7 * vnoise(x / 16, y / 8, 8, 16, 61) + 0.3 * vnoise(x / 8, y / 4, 16, 32, 62);
}
export const WATER_THR = 0.585;
export const isWater = (gx: number, gy: number) => waterLevel(gx, gy) > WATER_THR;

const NEON_HUES = [NIGHT.pink, NIGHT.cyan, NIGHT.amber, NIGHT.violet];
function patioPixel(gx: number, gy: number, tv: number): string {
  const row = gy >> 3, yy = gy & 7;
  const off = hash2(row, 4, 9) % 32;
  const px = (gx + off) & 31, plank = (gx + off) >> 5;
  const pt = ((hash2(plank & 3, row, 7) & 255) / 255 - 0.5) * 0.1;
  let deck = shade(NIGHT.deck, pt + tv * 0.04);
  const n = noise(gx, gy, 3);
  let groove = false;
  if (yy === 7 || px === 0) { deck = shade(NIGHT.deck, -0.55); groove = true; }
  else if (yy === 0) deck = shade(deck, 0.12);
  else if (noise(px >> 2, row * 8 + yy, 15) < 0.14) deck = shade(deck, 0.07);
  const lvl = waterLevel(gx, gy);
  if (lvl <= WATER_THR) {
    // wet deck: faint sheen, rare glints in neon tones
    if (!groove && n > 0.975) return mix(deck, NEON_HUES[hash2(gx >> 3, gy >> 3, 4) % 3]!, 0.5);
    if (!groove && yy === 1) return mix(deck, NIGHT.deckHi, 0.5);
    return deck;
  }
  // standing water: dark mirror with smeared vertical neon streaks
  const depth = Math.min(1, (lvl - WATER_THR) / 0.1);
  let w = mix(NIGHT.water, NIGHT.waterHi, 0.25 + 0.2 * noise(gx >> 1, gy >> 1, 8));
  if (groove) w = mix(w, deck, 0.55);
  const huePos = vnoise(((gx % 128) + 128) % 128 / 24, 0.5, 6, 2, 63);
  const hue = huePos < 0.4 ? NIGHT.pink : huePos < 0.75 ? NIGHT.cyan : huePos < 0.9 ? NIGHT.amber : NIGHT.violet;
  const colStrong = noise(gx, 1, 32) < 0.34;
  const colFaint = noise(gx >> 1, 2, 33) < 0.5;
  const smear = noise(gx, gy >> 1, 34) < (colStrong ? 0.8 : 0.4);
  if (smear && (colStrong || colFaint)) {
    const k = (colStrong ? 0.62 : 0.26) * (0.55 + 0.45 * depth);
    w = mix(w, hue, k);
    if (colStrong && noise(gx, gy, 35) > 0.9) w = mix(w, '#ffffff', 0.35);
  }
  // rim: lighter lip on the north edge, darker south edge
  if (!isWater(gx, gy - 1)) w = mix(w, NIGHT.steel, 0.35);
  else if (!isWater(gx, gy + 1)) w = shade(w, -0.3);
  return w;
}


function pix(c: Ctx, x: number, y: number, col: string) { P(c, x, y, col); }

function buildFloor(floor: Exclude<Floor, 'none'>, lx: number, ly: number): HTMLCanvasElement {
  const { cv, c } = canvas(TILE, TILE);
  const tv = (hash2(lx, ly, 5) & 255) / 255 - 0.5; // per-tile tonal drift
  if (floor === 'patio') {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) P(c, x, y, patioPixel(lx * TILE + x, ly * TILE + y, tv));
    return cv;
  }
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
        case 'warmwood': {
          const r = gy >> 3, yy = gy & 7;
          const off = hash2(r, 2, 19) % 32;
          const px = (gx + off) & 31;
          const plank = (gx + off) >> 5;
          const ph = hash2(plank & 3, r, 17);
          const pt = ((ph & 255) / 255 - 0.5) * 0.14;
          const b = shade(base.warmwood, pt + tv * 0.03);
          col = b;
          if (yy === 7) col = shade(b, -0.38);
          else if (px === 0) col = shade(b, -0.34);
          else if (yy === 0) col = shade(b, 0.1);
          else {
            const g = noise(px >> 2, r * 8 + yy, 21);
            if (g < 0.2) col = shade(b, -0.07);
            else if (g > 0.86) col = shade(b, 0.06);
            else if (yy === 3 && noise(px >> 3, r, 22) < 0.3) col = shade(b, -0.045);
            if ((ph >> 9) % 7 === 0 && Math.abs(px - 14) <= 2 && (yy === 3 || yy === 4) && Math.abs(px - 14) + Math.abs(yy - 3.5) < 3) col = shade(b, -0.24);
            if (n > 0.975) col = shade(b, 0.12); // scuff
          }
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

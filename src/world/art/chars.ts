import type { Dir } from '../types';
import { PAL, shade, mix, alpha, canvas, R, P, type Ctx } from './util';

type Style = 'short' | 'long' | 'pony' | 'curly' | 'bun' | 'crop';
type Kind = 'coat' | 'hoodie' | 'shirt' | 'sweater' | 'polo' | 'blazer' | 'cardigan';
interface Look {
  skin: string; hair: string; style: Style; kind: Kind;
  top: string; accent: string; under: string; pants: string; shoes: string;
  glasses?: boolean; beard?: boolean; strap?: boolean;
}

const S1 = mix(PAL.auHi, PAL.cu3, 0.42);
const S2 = mix(PAL.cu3, PAL.cu2, 0.45);
const S3 = mix(PAL.cu1, PAL.cu2, 0.35);
const S4 = mix(PAL.auHi, PAL.heat3, 0.4);
const S5 = mix(PAL.cu3, PAL.auHi, 0.2);
const HAIR_DARK = mix(PAL.cu0, PAL.void, 0.5);
const shoeDk = mix(PAL.bg0, PAL.cu0, 0.5);

export const LOOK_DEFS: Look[] = [
  { skin: S2, hair: HAIR_DARK, style: 'short', kind: 'coat', top: mix(PAL.white, PAL.ink4, 0.4), accent: PAL.si4, under: mix(PAL.teal, PAL.bg3, 0.4), pants: mix(PAL.bg3, PAL.ink0, 0.5), shoes: shoeDk, strap: true },
  { skin: S1, hair: PAL.cu1, style: 'long', kind: 'hoodie', top: mix(PAL.teal, PAL.bg3, 0.4), accent: PAL.tealHi, under: PAL.ink3, pants: PAL.ink0, shoes: PAL.ink3 },
  { skin: S3, hair: mix(PAL.ink0, PAL.bg0, 0.45), style: 'curly', kind: 'shirt', top: mix(PAL.volt4, PAL.ink3, 0.35), accent: PAL.heat1, under: PAL.ink4, pants: PAL.volt0, shoes: shoeDk, glasses: true },
  { skin: S4, hair: shade(PAL.heat2, -0.25), style: 'pony', kind: 'sweater', top: mix(PAL.cu3, PAL.cu2, 0.45), accent: PAL.au, under: PAL.ink4, pants: mix(PAL.cu0, PAL.ink0, 0.5), shoes: PAL.cu0 },
  { skin: S2, hair: mix(PAL.au, PAL.cu3, 0.4), style: 'crop', kind: 'polo', top: mix(PAL.si3, PAL.si4, 0.4), accent: PAL.ink4, under: PAL.ink4, pants: PAL.ink1, shoes: shoeDk, beard: true },
  { skin: S5, hair: PAL.ink3, style: 'bun', kind: 'cardigan', top: mix(PAL.violet, PAL.bg3, 0.5), accent: PAL.violet, under: PAL.ink4, pants: PAL.ink0, shoes: PAL.ink2, glasses: true },
];
export const PLAYER_DEF: Look = {
  skin: S1, hair: shade(PAL.cu1, -0.1), style: 'short', kind: 'blazer',
  top: mix(PAL.volt2, PAL.ink0, 0.35), accent: PAL.au, under: mix(PAL.white, PAL.ink4, 0.35),
  pants: mix(PAL.volt1, PAL.bg0, 0.4), shoes: PAL.cu0,
};

function hairBlock(c: Ctx, L: Look, dir: 'down' | 'up' | 'right', y0: number) {
  const h = L.hair, hi = shade(h, 0.14), lo = shade(h, -0.2);
  const s = L.style;
  if (dir === 'down') {
    R(c, 5, y0, 6, 1, h); R(c, 4, y0 + 1, 8, 3, h);
    R(c, 6, y0 + 1, 3, 1, hi);
    R(c, 4, y0 + 4, 2, 2, h); R(c, 10, y0 + 4, 2, 2, h);
    P(c, 6, y0 + 3, lo); P(c, 9, y0 + 4, h);
    if (s === 'long') { R(c, 4, y0 + 6, 2, 6, h); R(c, 10, y0 + 6, 2, 6, h); }
    if (s === 'curly') { R(c, 3, y0 + 1, 10, 4, h); R(c, 5, y0 - 1, 6, 1, h); P(c, 4, y0, hi); P(c, 11, y0 + 2, hi); P(c, 7, y0, hi); R(c, 3, y0 + 5, 1, 2, h); R(c, 12, y0 + 5, 1, 2, h); }
    if (s === 'bun') { R(c, 6, y0 - 2, 4, 2, h); P(c, 7, y0 - 2, hi); }
    if (s === 'crop') { R(c, 4, y0 + 4, 1, 1, shade(h, -0.1)); }
  } else if (dir === 'up') {
    R(c, 5, y0, 6, 1, h); R(c, 4, y0 + 1, 8, 7, h);
    R(c, 6, y0 + 1, 4, 1, hi); R(c, 5, y0 + 3, 1, 3, shade(h, 0.06)); R(c, 7, y0 + 4, 2, 2, lo);
    if (s === 'long') { R(c, 4, y0 + 8, 8, 4, h); R(c, 6, y0 + 9, 4, 3, lo); }
    if (s === 'pony') { R(c, 7, y0 + 6, 2, 1, PAL.cu3); R(c, 7, y0 + 7, 2, 5, h); R(c, 8, y0 + 8, 1, 4, lo); }
    if (s === 'curly') { R(c, 3, y0 + 1, 10, 6, h); R(c, 5, y0 - 1, 6, 1, h); P(c, 6, y0, hi); P(c, 9, y0 + 2, hi); P(c, 4, y0 + 4, hi); }
    if (s === 'bun') { R(c, 6, y0 - 2, 4, 3, h); P(c, 7, y0 - 2, hi); }
    if (s === 'crop') { R(c, 4, y0 + 7, 8, 1, shade(L.skin, -0.1)); R(c, 5, y0 + 6, 6, 1, shade(h, -0.1)); }
  } else {
    R(c, 5, y0, 6, 1, h); R(c, 4, y0 + 1, 8, 3, h);
    R(c, 4, y0 + 4, 4, 4, h); R(c, 8, y0 + 4, 3, 1, h);
    R(c, 6, y0 + 1, 3, 1, hi); P(c, 11, y0 + 4, h);
    if (s === 'long') { R(c, 4, y0 + 8, 4, 4, h); R(c, 5, y0 + 9, 2, 3, lo); }
    if (s === 'pony') { R(c, 3, y0 + 4, 2, 1, PAL.cu3); R(c, 2, y0 + 5, 2, 5, h); R(c, 3, y0 + 7, 1, 3, lo); }
    if (s === 'curly') { R(c, 3, y0 + 1, 9, 4, h); R(c, 3, y0 + 5, 2, 3, h); R(c, 5, y0 - 1, 6, 1, h); P(c, 6, y0, hi); P(c, 9, y0 + 1, hi); }
    if (s === 'bun') { R(c, 3, y0 - 1, 4, 3, h); P(c, 4, y0 - 1, hi); }
    if (s === 'crop') { R(c, 4, y0 + 7, 3, 1, shade(h, -0.1)); }
  }
}

function head(c: Ctx, L: Look, dir: 'down' | 'up' | 'right', y0: number) {
  const sk = L.skin, skDk = shade(sk, -0.16), eye = shade(sk, -0.72);
  if (dir === 'down') {
    R(c, 4, y0 + 3, 8, 4, sk); R(c, 5, y0 + 7, 6, 1, sk); R(c, 6, y0 + 8, 4, 1, shade(sk, -0.05));
    R(c, 4, y0 + 4, 1, 2, skDk); R(c, 11, y0 + 4, 1, 2, skDk);
    P(c, 6, y0 + 5, eye); P(c, 9, y0 + 5, eye);
    P(c, 5, y0 + 6, shade(sk, 0.06)); P(c, 10, y0 + 6, shade(sk, 0.06));
    R(c, 7, y0 + 7, 2, 1, shade(sk, -0.28));
    if (L.beard) { R(c, 5, y0 + 7, 6, 2, L.hair); R(c, 7, y0 + 7, 2, 1, shade(sk, -0.25)); P(c, 4, y0 + 6, L.hair); P(c, 11, y0 + 6, L.hair); }
    if (L.glasses) { const g = shade(PAL.bg0, -0.2); R(c, 5, y0 + 4, 3, 3, g); R(c, 8, y0 + 4, 3, 3, g); R(c, 6, y0 + 5, 1, 1, eye); R(c, 9, y0 + 5, 1, 1, eye); P(c, 6, y0 + 5, shade(PAL.volt4, 0)); P(c, 9, y0 + 5, shade(PAL.volt4, 0)); P(c, 5, y0 + 4, g); }
    hairBlock(c, L, 'down', y0);
    if (L.glasses) { P(c, 6, y0 + 5, mix(PAL.volt4, PAL.ink3, .3)); P(c, 9, y0 + 5, mix(PAL.volt4, PAL.ink3, .3)); P(c, 7, y0 + 5, shade(PAL.bg0, -0.2)); R(c, 7, y0 + 4, 2, 1, shade(PAL.bg0, -0.2)); }
  } else if (dir === 'up') {
    R(c, 4, y0 + 5, 1, 2, skDk); R(c, 11, y0 + 5, 1, 2, skDk);
    hairBlock(c, L, 'up', y0);
    R(c, 6, y0 + 8, 4, 1, skDk);
  } else {
    R(c, 7, y0 + 3, 5, 4, sk); R(c, 8, y0 + 7, 3, 1, sk); R(c, 8, y0 + 8, 3, 1, shade(sk, -0.05));
    P(c, 12, y0 + 5, shade(sk, 0.05)); R(c, 7, y0 + 4, 1, 2, skDk);
    P(c, 10, y0 + 5, eye); P(c, 10, y0 + 7, shade(sk, -0.28));
    if (L.beard) { R(c, 8, y0 + 7, 4, 2, L.hair); P(c, 10, y0 + 7, shade(L.skin, -0.25)); }
    if (L.glasses) { const g = shade(PAL.bg0, -0.2); R(c, 9, y0 + 4, 3, 3, g); P(c, 10, y0 + 5, mix(PAL.volt4, PAL.ink3, .3)); R(c, 7, y0 + 4, 2, 1, g); }
    hairBlock(c, L, 'right', y0);
  }
}

function torsoFront(c: Ctx, L: Look, y: number, back: boolean) {
  const t = L.top, tDk = shade(t, -0.16), tHi = shade(t, 0.1);
  const k = L.kind;
  R(c, 4, y, 8, 6, t);
  R(c, 4, y, 1, 6, tHi); R(c, 11, y, 1, 6, tDk);
  R(c, 7, y - 1, 2, 1, shade(L.skin, -0.05)); // neck
  if (k === 'coat') {
    R(c, 4, y + 6, 8, 3, t); R(c, 3, y + 8, 10, 1, shade(t, -0.12)); R(c, 4, y + 6, 1, 3, tHi); R(c, 11, y + 6, 1, 3, tDk);
    if (!back) {
      R(c, 7, y, 2, 9, L.under); R(c, 6, y, 1, 9, shade(t, -0.22)); R(c, 9, y, 1, 9, shade(t, -0.22));
      R(c, 7, y - 1, 2, 2, shade(L.skin, -0.05)); P(c, 7, y, L.under); P(c, 8, y, L.under);
      R(c, 4, y + 4, 2, 2, shade(t, -0.1)); P(c, 5, y + 3, PAL.heat1); P(c, 10, y + 5, shade(t, -0.12));
      R(c, 10, y + 4, 1, 1, shade(t, -0.06));
    } else { R(c, 7, y + 1, 2, 8, shade(t, -0.1)); R(c, 7, y + 7, 2, 2, shade(t, -0.2)); }
  } else if (k === 'hoodie') {
    if (!back) {
      R(c, 5, y - 1, 6, 2, shade(t, -0.08)); R(c, 6, y - 1, 4, 1, shade(t, -0.2));
      R(c, 6, y + 1, 1, 3, L.accent); R(c, 9, y + 1, 1, 3, L.accent);
      R(c, 5, y + 4, 6, 2, tDk); R(c, 5, y + 4, 6, 1, shade(t, -0.26));
    } else { R(c, 5, y - 1, 6, 4, shade(t, -0.1)); R(c, 6, y, 4, 2, shade(t, -0.18)); }
    R(c, 4, y + 5, 8, 1, shade(t, -0.12));
  } else if (k === 'shirt') {
    if (!back) {
      R(c, 6, y - 1, 4, 2, L.under); P(c, 7, y + 1, L.skin); P(c, 8, y + 1, L.skin);
      R(c, 7, y + 1, 2, 1, shade(L.skin, -0.05));
      R(c, 7, y + 1, 2, 1, L.accent); R(c, 7, y + 2, 2, 4, L.accent); R(c, 8, y + 3, 1, 3, shade(L.accent, -0.2));
      R(c, 4, y + 4, 8, 1, shade(t, -0.05));
    } else { R(c, 5, y - 1, 6, 1, L.under); }
  } else if (k === 'sweater') {
    R(c, 6, y - 1, 4, 1, shade(t, -0.12));
    R(c, 4, y + 5, 8, 1, shade(t, -0.2));
    if (!back) { for (let x = 5; x < 11; x += 2) P(c, x, y + 5, shade(t, -0.3)); R(c, 6, y + 2, 4, 1, shade(t, 0.07)); R(c, 5, y + 3, 6, 1, shade(t, -0.07)); }
  } else if (k === 'polo') {
    R(c, 5, y - 1, 6, 2, L.accent); R(c, 7, y, 2, 2, shade(L.skin, -0.05));
    if (!back) { P(c, 7, y + 2, shade(t, -0.25)); P(c, 7, y + 3, L.accent); P(c, 8, y + 3, shade(t, -0.25)); R(c, 7, y + 2, 2, 1, shade(t, -0.3)); }
    R(c, 4, y + 5, 8, 1, shade(t, -0.1));
  } else if (k === 'blazer') {
    if (!back) {
      R(c, 6, y, 4, 6, L.under); R(c, 7, y - 1, 2, 1, shade(L.skin, -0.05));
      R(c, 6, y - 1, 1, 1, L.under); R(c, 9, y - 1, 1, 1, L.under);
      // lapels
      R(c, 5, y, 1, 4, tDk); R(c, 6, y, 1, 2, tHi); R(c, 10, y, 1, 4, tDk); R(c, 9, y, 1, 2, tHi);
      P(c, 6, y + 2, tDk); P(c, 9, y + 2, tDk);
      R(c, 7, y + 5, 2, 1, mix(L.under, PAL.ink1, 0.3));
      P(c, 10, y + 1, L.accent); // gold pin
      R(c, 4, y + 5, 1, 1, tDk); R(c, 11, y + 5, 1, 1, tDk);
    } else { R(c, 7, y + 1, 2, 5, shade(t, -0.1)); R(c, 5, y - 1, 6, 1, shade(t, 0.1)); R(c, 7, y - 1, 2, 1, L.under); }
  } else if (k === 'cardigan') {
    if (!back) { R(c, 6, y - 1, 4, 1, L.under); R(c, 7, y, 2, 6, L.under); R(c, 6, y, 1, 6, tDk); R(c, 9, y, 1, 6, tDk); P(c, 5, y + 3, L.accent); P(c, 10, y + 3, L.accent); R(c, 4, y + 5, 8, 1, shade(t, -0.1)); }
    else R(c, 7, y + 1, 2, 5, shade(t, -0.08));
  }
}

function sleeveCol(L: Look): string {
  return L.kind === 'coat' ? L.top : L.top;
}

/** A front/back arm; (x, y) top-left, len total rows, hand rows at the end. */
function armFB(c: Ctx, L: Look, x: number, y: number, len: number, side: 'L' | 'R') {
  const s = sleeveCol(L), sh = shade(s, side === 'L' ? 0.08 : -0.14);
  const hand = L.kind === 'blazer' ? 1 : 2;
  const sl = Math.max(1, len - hand);
  R(c, x, y, 2, sl, sh);
  if (L.kind === 'blazer') R(c, x, y + sl - 1, 2, 1, L.under);
  R(c, x, y + sl, 2, hand, L.skin);
  if (L.strap && side === 'R') { R(c, x, y + sl - 1, 2, 1, PAL.si4); P(c, x + 1, y + sl, shade(PAL.si4, -0.4)); }
}

function legsFB(c: Ctx, L: Look, top: number, liftL: number, liftR: number) {
  const pn = L.pants, pd = shade(pn, -0.18);
  for (const [x, lift, edgeX] of [[5, liftL, 7], [8, liftR, 8]] as const) {
    const end = 22 - lift;
    R(c, x, top, 3, end - top, pn);
    R(c, edgeX, top, 1, end - top, pd);
    R(c, x, end, 3, 2, L.shoes); R(c, x, end, 3, 1, shade(L.shoes, 0.12));
    R(c, x === 5 ? x - 0 : x, end + 1, 3, 1, shade(L.shoes, -0.2));
  }
}

function drawFB(c: Ctx, L: Look, dir: 'down' | 'up', frame: number, working: boolean) {
  const back = dir === 'up';
  const p = frame > 0 ? (frame - 1) & 3 : -1;
  if (working) {
    const hand = frame & 1;
    // seated: shorter, lowered
    R(c, 4, 19, 8, 2, L.pants); R(c, 4, 19, 8, 1, shade(L.pants, 0.06));
    if (!back) {
      R(c, 5, 21, 3, 1, L.pants); R(c, 8, 21, 3, 1, L.pants);
      R(c, 5, 22, 3, 2, L.shoes); R(c, 8, 22, 3, 2, L.shoes);
    } else { R(c, 5, 22, 2, 2, L.shoes); R(c, 9, 22, 2, 2, L.shoes); }
    torsoFront(c, L, 13, back);
    if (L.kind === 'coat') R(c, 4, 19, 8, 2, L.top);
    head(c, L, dir, 4);
    // arms reaching forward to the keyboard
    const s = sleeveCol(L);
    if (!back) {
      R(c, 2, 13, 2, 4, shade(s, 0.08)); R(c, 12, 13, 2, 4, shade(s, -0.14));
      R(c, 3, 17, 3, 1, shade(s, 0.0)); R(c, 10, 17, 3, 1, shade(s, -0.1));
      R(c, 5, 17 + hand, 2, 1, L.skin); R(c, 9, 18 - hand, 2, 1, L.skin);
      if (L.strap) { P(c, 3, 17, PAL.si4); }
    } else {
      R(c, 2, 13, 2, 5, shade(s, 0.08)); R(c, 12, 13, 2, 5, shade(s, -0.14));
      P(c, 3, 18, L.skin); P(c, 12, 18, L.skin);
    }
    return;
  }
  const bob = p === 1 || p === 3 ? -1 : 0;
  const liftL = p === 2 || p === 3 ? 1 : 0;
  const liftR = p === 0 || p === 1 ? 1 : 0;
  // wait: p0 L forward (R lifted), p1 passing (R lifted), p2 R forward (L lifted), p3 passing (L lifted)
  legsFB(c, L, 17 + bob, liftL, liftR);
  const swing = p === 0 ? -1 : p === 2 ? 1 : 0; // screen-left arm trails when the left leg leads
  armFB(c, L, 2, 11 + bob, 5 + swing, 'L');
  armFB(c, L, 12, 11 + bob, 5 - swing, 'R');
  torsoFront(c, L, 11 + bob, back);
  head(c, L, dir, 2 + bob);
}

function drawSide(c: Ctx, L: Look, frame: number, working: boolean) {
  const p = frame > 0 ? (frame - 1) & 3 : -1;
  const pn = L.pants, pd = shade(pn, -0.2), sh = L.shoes;
  const t = L.top, tDk = shade(t, -0.18), tHi = shade(t, 0.1);
  if (working) {
    const hand = frame & 1;
    // seated facing right
    R(c, 5, 13, 6, 6, t); R(c, 5, 13, 1, 6, tHi); R(c, 10, 13, 1, 6, tDk);
    R(c, 6, 12, 2, 1, shade(L.skin, -0.05));
    R(c, 5, 19, 8, 2, pn); R(c, 5, 19, 8, 1, shade(pn, 0.06));
    R(c, 11, 21, 3, 2, pd); R(c, 11, 21, 3, 1, pn);
    R(c, 11, 23, 4, 1, sh); R(c, 11, 22, 3, 1, sh);
    if (L.kind === 'coat') { R(c, 5, 19, 8, 2, t); R(c, 5, 20, 8, 1, tDk); }
    if (L.kind === 'blazer') { R(c, 9, 13, 1, 4, L.under); }
    head(c, L, 'right', 4);
    // arm forward
    R(c, 6, 14, 2, 3, shade(t, 0.02)); R(c, 7, 16, 5, 2, tDk); R(c, 7, 16, 5, 1, t);
    R(c, 12, 16 + hand, 2, 2, L.skin);
    if (L.strap) P(c, 11, 16, PAL.si4);
    return;
  }
  const bob = p === 1 || p === 3 ? -1 : 0;
  // far / near leg x offsets
  let farX = 6, nearX = 6, farLift = 0, nearLift = 0;
  if (p === 0) { nearX = 8; farX = 4; }
  else if (p === 2) { nearX = 4; farX = 8; }
  else if (p === 1) { nearX = 6; farX = 6; nearLift = 1; }
  else if (p === 3) { nearX = 6; farX = 6; farLift = 1; }
  else { nearX = 7; farX = 6; }
  const top = 17 + bob;
  for (const [x, lift, col, isNear] of [[farX, farLift, pd, false], [nearX, nearLift, pn, true]] as const) {
    const end = 22 - lift;
    R(c, x, top, 3, end - top, col);
    if (isNear) R(c, x, top, 1, end - top, shade(col, 0.06));
    const shoeC = isNear ? sh : shade(sh, -0.2);
    R(c, x, end, 4, 2, shoeC); R(c, x, end, 4, 1, shade(shoeC, 0.12));
  }
  const swing = p === 0 ? -2 : p === 2 ? 2 : 0;
  // far arm
  const armCol = (d: number) => shade(t, d);
  const arm = (x0: number, sw: number, col: string) => {
    for (let i = 0; i < 5; i++) {
      const x = x0 + Math.round((sw * i) / 4);
      const isHand = i >= 4;
      R(c, x, 11 + bob + i, 2, 1, isHand ? L.skin : col);
    }
    R(c, x0 + sw, 15 + bob, 2, 1, L.skin);
    if (L.strap) P(c, x0 + Math.round(sw * 3 / 4), 14 + bob, PAL.si4);
  };
  arm(7, -swing, armCol(-0.3));
  // torso
  R(c, 5, 11 + bob, 6, 6, t); R(c, 5, 11 + bob, 1, 6, tDk); R(c, 10, 11 + bob, 1, 6, tHi);
  R(c, 7, 10 + bob, 2, 1, shade(L.skin, -0.05));
  const k = L.kind;
  if (k === 'coat') { R(c, 5, 17 + bob, 6, 3, t); R(c, 5, 19 + bob, 6, 1, shade(t, -0.15)); R(c, 5, 17 + bob, 1, 3, tDk); R(c, 9, 12 + bob, 1, 8, L.under); R(c, 8, 12 + bob, 1, 8, shade(t, -0.18)); R(c, 6, 14 + bob, 2, 2, shade(t, -0.1)); }
  if (k === 'hoodie') { R(c, 5, 9 + bob, 3, 3, shade(t, -0.12)); R(c, 5, 16 + bob, 6, 1, shade(t, -0.18)); R(c, 8, 12 + bob, 1, 2, L.accent); }
  if (k === 'shirt') { R(c, 9, 10 + bob, 2, 1, L.under); R(c, 9, 11 + bob, 2, 5, L.accent); }
  if (k === 'sweater') { R(c, 5, 16 + bob, 6, 1, shade(t, -0.22)); R(c, 6, 13 + bob, 4, 1, shade(t, 0.06)); }
  if (k === 'polo') { R(c, 7, 10 + bob, 3, 1, L.accent); R(c, 5, 16 + bob, 6, 1, shade(t, -0.12)); }
  if (k === 'blazer') { R(c, 9, 11 + bob, 2, 5, L.under); R(c, 8, 11 + bob, 1, 5, tDk); P(c, 9, 12 + bob, L.accent); }
  if (k === 'cardigan') { R(c, 9, 11 + bob, 2, 5, L.under); R(c, 8, 11 + bob, 1, 5, tDk); R(c, 5, 16 + bob, 6, 1, shade(t, -0.1)); }
  // near arm
  arm(7, swing, armCol(0.0));
  head(c, L, 'right', 2 + bob);
}

function outline(cv: HTMLCanvasElement) {
  const c = cv.getContext('2d')!;
  const w = cv.width, h = cv.height;
  const img = c.getImageData(0, 0, w, h);
  const d = img.data;
  const out = new Uint8ClampedArray(d);
  const dx = [1, -1, 0, 0], dy = [0, 0, 1, -1];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (d[i + 3]! > 0) continue;
    for (let k = 0; k < 4; k++) {
      const nx = x + dx[k]!, ny = y + dy[k]!;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = (ny * w + nx) * 4;
      if (d[j + 3]! === 255) {
        out[i] = d[j]! * 0.36; out[i + 1] = d[j + 1]! * 0.4; out[i + 2] = d[j + 2]! * 0.4; out[i + 3] = 255;
        break;
      }
    }
  }
  img.data.set(out);
  c.putImageData(img, 0, 0);
}

function shadowUnder(c: Ctx, working: boolean) {
  c.globalCompositeOperation = 'destination-over';
  const a = (v: number) => alpha(PAL.void, v);
  R(c, 5, 21, 6, 1, a(0.16)); R(c, 3, 22, 10, 1, a(0.3)); R(c, 5, 23, 6, 1, a(0.2));
  if (working) { R(c, 2, 22, 12, 1, a(0.3)); }
  c.globalCompositeOperation = 'source-over';
}

const cache = new Map<string, HTMLCanvasElement>();
export function charSprite(look: Look, key: string, dir: Dir, frame: number, working: boolean): HTMLCanvasElement {
  const fr = working ? frame & 1 : frame <= 0 ? 0 : ((frame - 1) & 3) + 1;
  const k = `${key}:${dir}:${fr}:${working ? 1 : 0}`;
  let s = cache.get(k);
  if (s) return s;
  const { cv, c } = canvas(16, 24);
  const flip = dir === 'left';
  const inner = canvas(16, 24);
  inner.c.translate(0, -1);
  if (dir === 'up' || dir === 'down') drawFB(inner.c, look, dir, fr, working);
  else drawSide(inner.c, look, fr, working);
  outline(inner.cv);
  inner.c.setTransform(1, 0, 0, 1, 0, 0);
  shadowUnder(inner.c, working);
  if (flip) { c.translate(16, 0); c.scale(-1, 1); }
  c.drawImage(inner.cv, 0, 0);
  cache.set(k, cv);
  return cv;
}

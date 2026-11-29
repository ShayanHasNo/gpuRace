import type { Dir } from '../types';
import { WARM } from '../../render/palette';
import { PAL, T, shade, mix, alpha, R, P, disc, line, noise, hash2, box3d, groundShadow, type Ctx } from './util';
import { monitorFront, monitorBack, keyboard, mouse, screenFloorplan, screenCode, screenPlot, idleScreen, COL } from './parts';
import { paintWall } from './walls';
import type { ObjSpec } from './spec';

const brass = mix(PAL.au, PAL.cu3, 0.4);

function papers(c: Ctx, x: number, y: number, w: number, h: number, seed: number) {
  R(c, x + 1, y + 1, w, h, alpha(PAL.void, 0.25));
  R(c, x, y, w, h, T.paper);
  R(c, x, y, w, 1, shade(T.paper, 0.15));
  for (let i = 2; i < h - 1; i += 2) R(c, x + 1, y + i, Math.max(1, w - 2 - (hash2(i, seed, 1) % 3)), 1, PAL.ink3);
}
function mug(c: Ctx, x: number, y: number, col: string) {
  R(c, x, y, 3, 3, col); R(c, x, y, 3, 1, shade(col, 0.2)); P(c, x + 3, y + 1, shade(col, -0.1)); R(c, x + 1, y, 1, 1, PAL.cu1);
}

function deskBase(c: Ctx, W: number, H: number, fh: number, top = T.woodTop, front = T.woodFront) {
  const th = H - fh;
  box3d(c, 0, 0, W, th, fh, top, front);
  // grain on top
  for (let x = 2; x < W - 2; x += 3) if (noise(x, 1, 5) < 0.5) R(c, x, 2 + (hash2(x, 3, 1) % Math.max(1, th - 4)), 3, 1, shade(top, 0.05));
  // front: legs / drawers
  R(c, 1, th + 1, 2, fh - 2, shade(front, -0.1));
  R(c, W - 3, th + 1, 2, fh - 2, shade(front, -0.1));
  R(c, 3, th + 1, W - 6, fh - 2, shade(front, -0.34)); // kneehole shadow
  groundShadow(c, 0, H, W);
  return th;
}
function drawers(c: Ctx, x: number, th: number, w: number, fh: number) {
  R(c, x, th + 1, w, fh - 1, shade(T.woodFront, 0.04));
  const n = fh >= 9 ? 3 : 2, dh = Math.floor((fh - 1) / n);
  for (let i = 0; i < n; i++) {
    R(c, x + 1, th + 1 + i * dh, w - 2, dh - 1, shade(T.woodFront, 0.1));
    R(c, x + Math.floor(w / 2) - 1, th + 1 + i * dh + Math.floor(dh / 2) - 1, 2, 1, brass);
  }
}

const chairFabric = mix(PAL.si1, PAL.teal, 0.25);

function chair(c: Ctx, f: Dir) {
  const seat = chairFabric, seatHi = shade(seat, 0.14), seatDk = shade(seat, -0.25);
  const star = (y: number) => {
    R(c, 7, y - 3, 2, 3, PAL.ink1);
    R(c, 3, y, 10, 1, PAL.ink1); R(c, 5, y - 1, 6, 1, PAL.ink0);
    for (const x of [2, 5, 10, 13]) { R(c, x, y + 1, 2, 2, PAL.bg0); P(c, x, y + 1, PAL.ink2); }
    P(c, 7, y + 1, PAL.bg0); P(c, 8, y + 1, PAL.bg0);
  };
  if (f === 'down') {
    // facing the viewer: backrest behind (above), seat in front
    R(c, 3, -3, 10, 8, seatDk); R(c, 4, -2, 8, 6, seat); R(c, 4, -2, 8, 1, seatHi); R(c, 3, -3, 10, 1, shade(seat, -0.4));
    R(c, 2, 5, 12, 6, seatDk); R(c, 3, 5, 10, 5, seat); R(c, 3, 5, 10, 1, seatHi); R(c, 2, 5, 1, 6, PAL.ink1); R(c, 13, 5, 1, 6, PAL.ink0);
    R(c, 2, 11, 12, 1, shade(seatDk, -0.2));
    star(14);
  } else if (f === 'up') {
    // facing away: we see the back of the backrest, covering the seat
    star(14);
    R(c, 3, 2, 10, 10, seatDk); R(c, 4, 3, 8, 8, shade(seat, -0.1)); R(c, 4, 3, 8, 1, seat); R(c, 7, 4, 2, 6, shade(seat, -0.25));
    R(c, 3, 2, 10, 1, shade(seat, -0.4)); R(c, 3, 11, 10, 1, shade(seatDk, -0.2));
    R(c, 7, -2, 2, 4, PAL.ink1); R(c, 6, -3, 4, 1, PAL.ink2);
  } else {
    const dir = f === 'right' ? 1 : -1;
    const X = (x: number, w: number) => (dir > 0 ? x : 16 - x - w);
    star(14);
    // seat
    R(c, X(3, 10), 7, 10, 4, seatDk); R(c, X(4, 9), 7, 9, 3, seat); R(c, X(4, 9), 7, 9, 1, seatHi);
    // backrest on the opposite side
    R(c, X(1, 3), -3, 3, 11, seatDk); R(c, X(2, 2), -2, 2, 9, seat); R(c, X(2, 2), -2, 2, 1, seatHi);
    // armrest
    R(c, X(5, 6), 5, 6, 1, PAL.ink1);
  }
}

const execWood = mix(PAL.cu1, PAL.cu2, 0.25);

export const furniture: Record<string, ObjSpec> = {
  desk: {
    rise: () => 8, variants: 4,
    draw(c, W, H, _f, v) {
      const fh = 7, th = deskBase(c, W, H, fh);
      drawers(c, W - 11, th, 9, fh);
      papers(c, 3, 2, 7, 6, v);
      if (v & 1) mug(c, W - 8, 3, PAL.ink4); else { R(c, W - 7, 0, 3, 4, PAL.ink2); R(c, W - 7, 0, 3, 1, PAL.ink3); P(c, W - 6, -2, PAL.bad); P(c, W - 5, -1, PAL.au); }
      if (v & 2) { R(c, 12, 3, 8, 5, mix(PAL.bg3, PAL.si1, 0.5)); R(c, 12, 3, 8, 1, PAL.si3); R(c, 13, 5, 6, 1, T.paper); }
    },
  },
  workstation: {
    rise: () => 9, variants: 3, facings: true,
    draw(c, W, H, f, v) {
      const fh = 7, th = deskBase(c, W, H, fh);
      const two = W >= 28;
      const mw = two ? 14 : 14, mh = 10;
      const xs = two ? [1, W - mw - 1] : [Math.floor((W - mw) / 2)];
      // tower PC under the desk
      const tx = W - 11;
      R(c, tx, th + 1, 8, fh - 1, T.caseDk); R(c, tx, th + 1, 8, 1, shade(T.case, 0.2)); R(c, tx + 7, th + 1, 1, fh - 1, shade(T.caseDk, -0.2));
      R(c, tx + 1, th + 2, 5, 1, shade(T.case, 0.1)); R(c, tx + 1, th + 3, 5, 1, shade(T.case, 0.1));
      for (let i = 0; i < 3; i++) R(c, tx + 1, th + 4 + i - (i > 1 ? 1 : 0), 6, 1, alpha(PAL.bg0, 0.6));
      P(c, tx + 6, th + 2, PAL.good);
      if (f === 'down') {
        for (const x of xs) monitorBack(c, x, -7, mw, mh);
        R(c, W / 2 - 4, 3, 8, 3, T.paper); R(c, W / 2 - 4, 3, 8, 1, shade(T.paper, 0.15));
      } else {
        for (const x of xs) monitorFront(c, x, -7, mw, mh);
        keyboard(c, Math.floor(W / 2) - 6, 5, 12);
        mouse(c, Math.floor(W / 2) + 8, 6);
        if (v === 1) mug(c, 2, 5, PAL.cu3);
        if (v === 2) papers(c, 3, 4, 6, 5, v);
      }
    },
    anim(c, W, _H, f, v, tick, active) {
      if (f === 'down') return;
      const two = W >= 28, mw = 14;
      const xs = two ? [1, W - mw - 1] : [Math.floor((W - mw) / 2)];
      xs.forEach((x, i) => {
        const kind = (i + v) % 2 === 0 ? 'fp' : 'code';
        if (!active) { idleScreen(c, x + 1, -6, mw - 2, 7); return; }
        if (kind === 'fp') screenFloorplan(c, x + 1, -6, mw - 2, 7, v * 3 + i, true, tick);
        else screenCode(c, x + 1, -6, mw - 2, 7, v + i, true, tick);
      });
    },
  },
  chair: {
    rise: () => 4, facings: true,
    draw(c, _W, _H, f) { chair(c, f); },
  },
  executiveDesk: {
    rise: () => 12, facings: true,
    draw(c, W, H, f) {
      const fh = H >= 28 ? 11 : 8, th = H - fh;
      box3d(c, 0, 0, W, th, fh, execWood, shade(execWood, -0.25));
      R(c, 0, 1, W, 1, shade(execWood, 0.1));
      // leather inlay
      R(c, 3, 3, W - 6, th - 5, mix(PAL.bg1, PAL.si0, 0.5));
      R(c, 3, 3, W - 6, 1, PAL.si1);
      R(c, 3, th - 3, W - 6, 1, alpha(PAL.void, 0.3));
      R(c, 3, 3, 1, th - 5, brass); R(c, W - 4, 3, 1, th - 5, shade(brass, -0.2)); R(c, 3, 3, W - 6, 1, brass); R(c, 3, th - 3, W - 6, 1, shade(brass, -0.25));
      // front: pedestals and modesty panel
      R(c, 2, th + 1, 11, fh - 2, shade(execWood, -0.3)); R(c, W - 13, th + 1, 11, fh - 2, shade(execWood, -0.3));
      for (const px of [3, W - 12]) {
        const n = fh >= 10 ? 3 : 2, dh = Math.floor((fh - 3) / n);
        for (let i = 0; i < n; i++) { R(c, px, th + 2 + i * dh, 9, dh - 1, shade(execWood, -0.18)); R(c, px, th + 2 + i * dh, 9, 1, shade(execWood, -0.05)); R(c, px + 3, th + 2 + i * dh + Math.floor((dh - 1) / 2), 3, 1, brass); }
      }
      R(c, 13, th + 1, W - 26, fh - 2, shade(execWood, -0.4));
      R(c, 15, th + 3, W - 30, fh - 6, shade(execWood, -0.3)); R(c, 15, th + 3, W - 30, 1, shade(execWood, -0.2));
      groundShadow(c, 0, H, W);
      const mx = Math.floor(W / 2);
      if (f === 'down') {
        monitorBack(c, mx - 7, -8, 14, 10);
      } else {
        // laptop: open, screen toward the viewer
        R(c, mx - 6, -3, 12, 8, T.case); R(c, mx - 6, -3, 12, 1, shade(T.case, 0.2)); R(c, mx - 5, -2, 10, 6, T.screenOff);
        R(c, mx - 7, 5, 14, 2, mix(PAL.ink2, PAL.ink1, 0.4)); R(c, mx - 7, 5, 14, 1, PAL.ink3); R(c, mx - 3, 6, 6, 1, PAL.ink1);
      }
      // brass desk lamp, left
      const lx = 8;
      R(c, lx - 3, 7, 6, 2, shade(brass, -0.3)); R(c, lx - 3, 7, 6, 1, brass);
      line(c, lx, 7, lx + 2, 0, brass); line(c, lx + 2, 0, lx + 4, -5, brass);
      R(c, lx + 2, -8, 6, 4, mix(PAL.si3, PAL.si2, 0.5)); R(c, lx + 2, -8, 6, 1, PAL.si4); R(c, lx + 3, -4, 4, 1, PAL.auHi);
      // papers and pen set
      papers(c, W - 17, 4, 9, 7, 3); R(c, W - 9, 6, 6, 4, T.paper);
      R(c, W - 7, 6, 3, 1, PAL.ink3);
      R(c, W - 21, 3, 3, 4, PAL.ink1); P(c, W - 21, 1, PAL.bad); P(c, W - 20, 2, brass);
      // nameplate
      R(c, mx - 4, th - 5, 8, 2, brass); R(c, mx - 4, th - 5, 8, 1, shade(brass, 0.25)); R(c, mx - 3, th - 4, 6, 1, shade(brass, -0.35));
    },
    anim(c, W, _H, f, _v, _t, active) {
      if (f === 'down') return;
      const mx = Math.floor(W / 2);
      if (active) { R(c, mx - 5, -2, 10, 6, mix(PAL.bg0, PAL.volt1, 0.7)); R(c, mx - 4, -1, 6, 1, PAL.volt4); R(c, mx - 4, 1, 8, 1, alpha(PAL.volt3, 0.8)); R(c, mx - 4, 3, 4, 1, PAL.au); }
      else R(c, mx - 5, -2, 10, 6, T.screenOff);
      if (active) { c.fillStyle = alpha(PAL.auHi, 0.1); c.fillRect(10, 0, 14, 9); }
    },
  },
  researchTerminal: {
    rise: () => 12, variants: 2, facings: true,
    draw(c, W, H, f, v) {
      const th = deskBase(c, W, H, 7);
      const mw = Math.min(W - 6, 22), mh = 14, mx = Math.floor((W - mw) / 2);
      if (f === 'down') monitorBack(c, mx, -11, mw, mh);
      else { monitorFront(c, mx, -11, mw, mh); keyboard(c, Math.floor(W / 2) - 6, 5, 12); }
      // books and sticky notes
      R(c, 1, 2, 5, 2, PAL.violet); R(c, 1, 4, 5, 2, PAL.si4); R(c, 2, 0, 4, 2, PAL.cu3);
      R(c, 1, 2, 5, 1, shade(PAL.violet, 0.15));
      if (f !== 'down') { R(c, mx + 1, -9, 2, 2, PAL.warn); R(c, mx + mw - 3, -8, 2, 2, PAL.magenta); }
      if (v) mug(c, W - 5, 4, PAL.ink4);
      drawers(c, 3, th, 8, 7);
    },
    anim(c, W, _H, f, v, tick, active) {
      if (f === 'down') return;
      const mw = Math.min(W - 6, 22), mx = Math.floor((W - mw) / 2);
      screenPlot(c, mx + 1, -10, mw - 2, 11, v + 2, active, tick);
    },
  },
  whiteboard: {
    rise: () => 0, variants: 4,
    draw(c, W, H, _f, v) {
      const bx = 1, by = 1, bw = W - 2, bh = Math.max(11, H - 3);
      R(c, bx + 1, by + 2, bw, bh, alpha(PAL.void, 0.3));
      R(c, bx, by, bw, bh, PAL.ink3); // aluminium frame
      R(c, bx, by, bw, 1, PAL.ink4);
      const ix = bx + 1, iy = by + 1, iw = bw - 2, ih = bh - 2;
      R(c, ix, iy, iw, ih, mix(PAL.white, PAL.ink4, 0.4));
      R(c, ix, iy, iw, 1, mix(PAL.white, PAL.ink4, 0.2));
      R(c, ix + iw - 1, iy, 1, ih, shade(mix(PAL.white, PAL.ink4, 0.4), -0.05));
      // shine
      for (let i = 0; i < 5; i++) P(c, ix + 3 + i * 2, iy + ih - 2 - i, mix(PAL.white, PAL.ink4, 0.1));
      const m1 = PAL.volt2, m2 = PAL.heat2, m3 = PAL.si3, m4 = PAL.ink1;
      const box = (x: number, y: number, w: number, h: number, col: string) => {
        R(c, x, y, w, 1, col); R(c, x, y + h - 1, w, 1, col); R(c, x, y, 1, h, col); R(c, x + w - 1, y, 1, h, col);
      };
      const dash = (x: number, y: number, n: number, col: string) => { for (let i = 0; i < n; i += 2) R(c, x + i, y, Math.min(2, n - i), 1, col); };
      const cx = ix + 2, cy = iy + 2, w = iw - 4, h = ih - 3;
      if (v === 0) {
        // cache hierarchy: cores, L1, L2, DRAM
        const bwid = Math.max(5, Math.floor((w - 12) / 3));
        for (let i = 0; i < 3; i++) { const x = cx + i * (bwid + 3); box(x, cy, bwid, 3, m1); dash(x + 1, cy + 1, bwid - 2, m4); P(c, x + (bwid >> 1), cy + 3, m4); }
        box(cx, cy + 4, w - 10, 2, m3);
        box(cx + 4, cy + 7, Math.max(6, w - 18), 2, m2);
        dash(cx + w - 8, cy + 1, 6, m2); dash(cx + w - 8, cy + 4, 5, m2); dash(cx + w - 8, cy + 7, 7, m1);
      } else if (v === 1) {
        // floorplan sketch
        const fw = Math.floor(w * 0.6), fhh = h - 1;
        box(cx, cy, fw, fhh, m1);
        box(cx + 2, cy + 2, fw / 2 - 3 | 0, fhh / 2 - 2 | 0, m3);
        box(cx + fw / 2 | 0, cy + 2, fw / 2 - 2 | 0, 3, m3);
        box(cx + 2, cy + fhh - 4, fw - 4, 2, m2);
        for (let i = 0; i < 5; i++) line(c, cx + 3 + i, cy + 3 + i / 1.5 | 0, cx + 3, cy + 3 + i, m3);
        dash(cx + fw + 3, cy + 1, 8, m4); dash(cx + fw + 3, cy + 4, 6, m4); dash(cx + fw + 3, cy + 7, 9, m2);
        line(c, cx + fw, cy + 6, cx + fw + 3, cy + 8, m2);
      } else if (v === 2) {
        // pipeline stages and waveform
        const n = 5, bwid = Math.floor((w - 4) / n) - 1;
        for (let i = 0; i < n; i++) { const x = cx + i * (bwid + 2); box(x, cy, bwid, 4, i === 2 ? m2 : m1); if (i < n - 1) P(c, x + bwid, cy + 2, m4); }
        let y = cy + h - 2, x = cx;
        while (x < cx + w - 2) { const l = 3 + (hash2(x, 3, 5) % 3); R(c, x, y, l, 1, m3); R(c, x + l, y - 2, 1, 3, m3); x += l; y = y === cy + h - 2 ? cy + h - 4 : cy + h - 2; }
        dash(cx, cy + 7, 8, m4);
      } else {
        // roofline plot
        R(c, cx + 1, cy, 1, h - 1, m4); R(c, cx + 1, cy + h - 2, w - 6, 1, m4);
        line(c, cx + 2, cy + h - 3, cx + w / 2 | 0, cy + 2, m2); R(c, cx + (w / 2 | 0), cy + 2, w / 2 - 6 | 0, 1, m2);
        for (let i = 0; i < 4; i++) P(c, cx + 5 + i * 4, cy + h - 5 - (i * 2) % 5, m1);
        dash(cx + w - 10, cy + 5, 8, m4); dash(cx + w - 10, cy + 8, 5, m4);
      }
      // tray with markers
      R(c, bx + 2, by + bh, bw - 4, 2, PAL.ink2); R(c, bx + 2, by + bh, bw - 4, 1, PAL.ink3);
      R(c, bx + 4, by + bh - 1, 4, 1, PAL.volt2); R(c, bx + 9, by + bh - 1, 4, 1, PAL.heat2); R(c, bx + 14, by + bh - 1, 3, 1, PAL.si3);
    },
  },
  conferenceTable: {
    rise: () => 6, variants: 2,
    draw(c, W, H, _f, v) {
      // low wooden coffee table: thick top, short legs, a few papers and a mug
      const th = Math.min(H - 5, 10), fh = 3;
      const top = WARM.honey, front = WARM.honeyDk;
      groundShadow(c, 1, H, W - 2);
      // legs
      R(c, 3, th + fh, 2, H - th - fh, WARM.walnut); R(c, W - 5, th + fh, 2, H - th - fh, WARM.walnut);
      R(c, 3, th + fh, 1, H - th - fh, shade(WARM.walnut, 0.12));
      box3d(c, 1, 0, W - 2, th, fh, top, front);
      c.clearRect(1, 0, 1, 1); c.clearRect(W - 2, 0, 1, 1);
      // wood grain and sheen
      for (let x = 4; x < W - 4; x++) if (noise(x >> 1, 3, 4) < 0.35) P(c, x, 2 + (x & 3), shade(top, 0.07));
      for (let x = 3; x < W - 3; x += 7) P(c, x, th - 2, shade(top, -0.1));
      R(c, 4, 1, W - 12, 1, WARM.honeyHi);
      // papers and pens (spread with the width so larger footprints still read)
      papers(c, 6, 3, 8, 6, v + 1);
      if (W >= 40) papers(c, 9, 4, 8, 5, v + 4);
      if (W >= 56) papers(c, W - 22, 3, 8, 6, v + 2);
      R(c, 16, th - 4, 5, 1, WARM.terracotta); P(c, 21, th - 4, WARM.cream);
      // mug with a curl of steam colour
      const mx = W - 14, my = 2;
      R(c, mx, my + 1, 5, 4, WARM.cream); R(c, mx, my + 1, 5, 1, mix(WARM.cream, '#fff', 0.4)); R(c, mx + 1, my + 1, 3, 1, WARM.walnut);
      P(c, mx + 5, my + 2, WARM.linen); P(c, mx + 5, my + 3, WARM.linen); R(c, mx, my + 4, 5, 1, shade(WARM.cream, -0.25));
      // small plate/coaster
      if (W >= 40) { R(c, mx - 12, th - 5, 6, 2, WARM.sage); R(c, mx - 12, th - 5, 6, 1, shade(WARM.sage, 0.2)); }
    },
  },
  phone: {
    rise: () => 4,
    draw(c, W, H) {
      const ox = Math.floor((W - 12) / 2), top = H - 11;
      // small side table
      R(c, ox, top + 1, 12, 3, T.woodTop); R(c, ox, top + 1, 12, 1, shade(T.woodTop, 0.15));
      R(c, ox, top + 4, 12, 2, T.woodFront); R(c, ox + 1, top + 6, 2, 5, T.woodDark); R(c, ox + 9, top + 6, 2, 5, T.woodDark);
      groundShadow(c, ox, H - 1, 12);
      // phone body
      R(c, ox + 2, top - 3, 8, 4, PAL.ink0); R(c, ox + 2, top - 3, 8, 1, PAL.ink1); R(c, ox + 1, top, 10, 1, PAL.bg0);
      R(c, ox + 3, top - 2, 3, 1, PAL.volt1); // display
      for (let i = 0; i < 3; i++) P(c, ox + 7 + (i % 2) * 2 - 1 + 1, top - 2 + (i > 1 ? 1 : 0), PAL.ink3);
      R(c, ox + 6, top - 1, 4, 1, PAL.ink2);
      // handset on top
      R(c, ox + 1, top - 4, 9, 2, PAL.ink1); R(c, ox, top - 3, 2, 2, PAL.ink1); R(c, ox + 9, top - 3, 2, 2, PAL.ink1); R(c, ox + 1, top - 4, 9, 1, PAL.ink2);
      // notepad
      R(c, ox + 9, top + 1, 3, 2, T.paper);
    },
    anim(c, W, H, _f, _v, tick, active) {
      const ox = Math.floor((W - 12) / 2), top = H - 11;
      if (active) { const a = 0.35 + 0.35 * Math.sin(tick / 25); P(c, ox + 3, top - 1, alpha(PAL.warn, a + 0.3)); R(c, ox + 2, top - 5, 8, 1, alpha(PAL.au, a * 0.3)); }
      else P(c, ox + 3, top - 1, alpha(PAL.good, 0.5));
    },
  },
  plant: {
    rise: () => 14, variants: 4,
    draw(c, W, H, _f, v) {
      const cx = Math.floor(W / 2);
      groundShadow(c, cx - 5, H - 1, 11);
      const potCol = v & 1 ? mix(PAL.cu2, PAL.cu1, 0.4) : mix(PAL.ink2, PAL.ink1, 0.3);
      R(c, cx - 4, H - 8, 9, 2, shade(potCol, 0.12)); R(c, cx - 3, H - 6, 7, 5, potCol); R(c, cx - 3, H - 2, 7, 1, shade(potCol, -0.3));
      R(c, cx - 3, H - 6, 1, 5, shade(potCol, 0.1)); R(c, cx + 3, H - 6, 1, 5, shade(potCol, -0.2));
      R(c, cx - 3, H - 8, 7, 1, mix(PAL.cu0, PAL.void, 0.4));
      const g1 = PAL.si3, g2 = PAL.si4, g3 = shade(PAL.si2, -0.1);
      const leaf = (_c: Ctx, x: number, y: number, w: number, h: number, col: string) => { R(c, x, y, w, h, col); P(c, x, y, shade(col, -0.2)); P(c, x + w - 1, y + h - 1, shade(col, -0.25)); P(c, x + 1, y, shade(col, 0.15)); };
      if (v % 4 === 0) { // ficus: round crown
        R(c, cx, H - 14, 1, 7, PAL.cu1);
        disc(c, cx, H - 15, 5, g3); disc(c, cx - 1, H - 16, 4, g1); R(c, cx - 3, H - 18, 3, 2, g2); R(c, cx + 1, H - 15, 3, 2, g2); R(c, cx - 4, H - 14, 2, 2, g2);
        for (let i = 0; i < 8; i++) P(c, cx - 5 + (hash2(i, 1, 2) % 10), H - 20 + (hash2(i, 2, 3) % 9), shade(g1, -0.2));
      } else if (v % 4 === 1) { // snake plant: upright blades
        for (let i = 0; i < 6; i++) { const x = cx - 4 + i * 1.5 | 0; const hh = 9 + (hash2(i, 7, 3) % 5); R(c, x, H - 8 - hh, 2, hh, i & 1 ? g1 : g3); P(c, x, H - 8 - hh, g2); R(c, x + 1, H - 8 - hh + 2, 1, hh - 2, shade(g1, -0.2)); }
      } else if (v % 4 === 2) { // palm: fronds
        R(c, cx, H - 16, 1, 9, PAL.cu1);
        for (const [dx, dy] of [[-6, 3], [-4, 0], [4, 0], [6, 3], [0, -2]] as const) { line(c, cx, H - 16, cx + dx, H - 16 + dy, g1); line(c, cx, H - 15, cx + dx, H - 15 + dy + 1, g3); P(c, cx + dx, H - 16 + dy, g2); P(c, cx + dx + (dx > 0 ? -1 : 1), H - 15 + dy + 1, g2); }
      } else { // leafy: paddle leaves
        for (const [dx, dy, w, h] of [[-5, -10, 4, 5], [-1, -13, 4, 6], [3, -10, 4, 5], [-3, -8, 4, 4], [1, -8, 4, 4]] as const) leaf(c, cx + dx, H + dy, w, h, (dx + dy) & 1 ? g1 : g2);
        R(c, cx, H - 11, 1, 4, PAL.si2);
      }
    },
  },
  shelf: {
    rise: () => 16, variants: 3,
    draw(c, W, H, _f, v) {
      const topY = -14, bottom = H - 1;
      const frame = mix(PAL.ink1, PAL.ink0, 0.3), plank = mix(PAL.ink2, PAL.ink1, 0.4);
      R(c, 0, topY, W, 3, shade(plank, 0.15)); R(c, 0, topY, W, 1, PAL.ink3); // top face
      R(c, 0, topY + 3, W, bottom - topY - 2, shade(frame, -0.3)); // back shadow
      R(c, 0, topY + 3, 2, bottom - topY - 2, frame); R(c, W - 2, topY + 3, 2, bottom - topY - 2, frame);
      R(c, 0, topY + 3, 1, bottom - topY - 2, shade(frame, 0.12));
      const levels = [topY + 3, topY + 11, topY + 19];
      const cols = [PAL.volt1, PAL.si2, mix(PAL.cu1, PAL.cu2, 0.3), PAL.violet, PAL.teal];
      levels.forEach((ly, li) => {
        const lh = 7;
        const bx0 = 2;
        let x = bx0;
        let k = 0;
        while (x < W - 3) {
          const t = (hash2(li * 5 + k, v, 11) % 5);
          const bw = Math.min(W - 2 - x, 4 + (t % 3) * 2);
          if (bw < 3) break;
          const col = cols[(hash2(li, k + v, 2)) % cols.length]!;
          const kind = (li + k + v) % 4;
          if (kind === 0) { // component bin
            R(c, x, ly + 2, bw, lh - 2, col); R(c, x, ly + 2, bw, 1, shade(col, 0.2)); R(c, x, ly + lh - 1, bw, 1, shade(col, -0.3));
            R(c, x + 1, ly + 3, bw - 2, 1, T.paper); for (let q = 1; q < bw - 1; q += 2) P(c, x + q, ly + 4, shade(col, 0.3));
          } else if (kind === 1) { // anti-static bags
            R(c, x, ly + 1, bw, lh - 1, mix(PAL.magenta, PAL.white, 0.55)); R(c, x, ly + 1, bw, lh - 1, alpha(PAL.ink4, 0.2));
            R(c, x, ly + 1, bw, 1, mix(PAL.magenta, PAL.white, 0.75)); R(c, x + 1, ly + 3, bw - 2, 2, alpha(PAL.bg3, 0.35)); P(c, x + 1, ly + 2, PAL.ink0);
          } else if (kind === 2) { // reels
            for (let q = 0; q + 3 <= bw; q += 3) { R(c, x + q, ly + 1, 3, lh - 1, PAL.cu1); R(c, x + q, ly + 1, 3, 1, PAL.cu3); P(c, x + q + 1, ly + 3, PAL.bg0); P(c, x + q, ly + 5, shade(PAL.cu1, -0.3)); }
          } else { // wafer box
            R(c, x, ly + 1, bw, lh - 1, mix(PAL.ink0, PAL.bg0, 0.5)); R(c, x, ly + 1, bw, 2, mix(PAL.heat3, PAL.cu2, 0.5)); R(c, x + 1, ly + 3, bw - 2, 2, alpha(PAL.tealHi, 0.25)); R(c, x + 1, ly + 3, bw - 2, 1, mix(PAL.ink3, PAL.bg0, 0.4));
          }
          x += bw + 1; k++;
        }
        R(c, 2, ly + lh, W - 4, 1, plank); R(c, 2, ly + lh + 1, W - 4, 1, shade(plank, -0.3));
      });
      R(c, 0, bottom - 1, W, 2, shade(frame, -0.2));
      groundShadow(c, 0, H, W);
    },
  },
  referenceStand: {
    rise: () => 16, variants: 1,
    draw(c, W, H) {
      groundShadow(c, 0, H, W);
      const wood = T.woodTop, front = T.woodFront;
      // low shelf along the back with thick manuals standing on it
      const spines = [mix(PAL.si2, PAL.ink1, 0.45), mix(PAL.cu2, PAL.cu1, 0.4), mix(PAL.violet, PAL.ink1, 0.5), mix(PAL.teal, PAL.ink1, 0.45), mix(PAL.heat2, PAL.cu1, 0.5)];
      const n = Math.max(5, Math.floor(W / 3));
      let mx = 0;
      for (let i = 0; i < n && mx + 2 < W; i++) {
        const col = spines[(i * 2) % spines.length]!;
        const bw = Math.min(3, W - mx), bh = 9 + (hash2(i, 4, 8) % 3);
        const top = -3 - bh;
        R(c, mx, top, bw, bh, col);
        R(c, mx, top, bw, 1, shade(col, 0.2)); R(c, mx, top, 1, bh, shade(col, 0.1)); R(c, mx + bw - 1, top, 1, bh, shade(col, -0.2));
        R(c, mx, top + 2, bw, 1, shade(col, -0.25)); R(c, mx, top + bh - 3, bw, 1, shade(col, -0.25));
        R(c, mx, top + 4, bw, 2, mix(col, T.paper, 0.55)); // title label
        P(c, mx + 1, top + 5, shade(col, -0.35));
        mx += bw;
      }
      if (mx < W) R(c, mx, -9, W - mx, 6, shade(wood, -0.5));
      R(c, 0, -3, W, 2, shade(wood, 0.1)); R(c, 0, -3, W, 1, shade(wood, 0.25));
      R(c, 0, -1, W, 3, shade(front, -0.25));
      // lectern in front (right-aligned when the footprint is wider)
      const lx = W - 16;
      R(c, lx + 5, 8, 6, 6, front); R(c, lx + 5, 8, 1, 6, shade(front, 0.1)); R(c, lx + 10, 8, 1, 6, shade(front, -0.2));
      R(c, lx + 6, 10, 4, 3, shade(front, -0.2));
      R(c, lx + 3, 14, 10, 2, shade(front, -0.1)); R(c, lx + 3, 14, 10, 1, wood);
      // sloped desk top
      R(c, lx + 1, 2, 14, 7, wood); R(c, lx + 1, 2, 14, 1, shade(wood, 0.2)); R(c, lx + 1, 2, 1, 7, shade(wood, 0.08)); R(c, lx + 14, 2, 1, 7, shade(wood, -0.12));
      R(c, lx + 1, 9, 14, 2, shade(front, -0.05)); R(c, lx + 1, 9, 14, 1, shade(wood, -0.1));
      // open binder
      const cover = mix(PAL.si1, PAL.ink1, 0.4);
      R(c, lx + 2, 3, 12, 7, cover); R(c, lx + 2, 3, 12, 1, shade(cover, 0.18));
      R(c, lx + 3, 4, 5, 5, T.paper); R(c, lx + 8, 4, 5, 5, shade(T.paper, 0.06));
      R(c, lx + 8, 4, 1, 5, shade(T.paper, -0.25)); // gutter
      for (let i = 0; i < 4; i++) R(c, lx + 4, 5 + i, 3 - (i === 3 ? 1 : 0), 1, PAL.ink3); // text lines
      R(c, lx + 9, 5, 3, 2, mix(T.paper, PAL.si3, 0.4)); // diagram: block, arrow, block
      R(c, lx + 9, 5, 3, 1, PAL.si3); R(c, lx + 9, 5, 1, 2, PAL.si3); R(c, lx + 11, 5, 1, 2, PAL.si3); R(c, lx + 9, 6, 3, 1, PAL.si3);
      P(c, lx + 10, 8, PAL.ink3); R(c, lx + 9, 8, 1, 1, PAL.heat2); R(c, lx + 11, 8, 1, 1, PAL.heat2);
      P(c, lx + 12, 5, PAL.ink3);
      // ribbon bookmark
      const rib = mix(PAL.bad, PAL.ink2, 0.35);
      R(c, lx + 8, 9, 1, 4, rib); P(c, lx + 8, 13, shade(rib, -0.2));
    },
  },
  cabinet: {
    rise: () => 12, variants: 2,
    draw(c, W, H, _f, v) {
      const topY = -10;
      const body = mix(PAL.ink1, PAL.ink2, 0.3);
      box3d(c, 0, topY, W, 3, H - topY - 3, shade(body, 0.12), body);
      if (v === 0 || W < 20) {
        // filing cabinet drawers
        const n = 3, area = H - topY - 3 - 2, dh = Math.floor(area / n);
        for (let i = 0; i < n; i++) {
          const y = topY + 4 + i * dh;
          R(c, 2, y, W - 4, dh - 1, shade(body, 0.05)); R(c, 2, y, W - 4, 1, shade(body, 0.2)); R(c, 2, y + dh - 2, W - 4, 1, shade(body, -0.2));
          R(c, Math.floor(W / 2) - 2, y + 2, 4, 1, PAL.ink4); R(c, Math.floor(W / 2) - 3, y + 3, 6, 1, shade(PAL.ink4, -0.3));
          R(c, Math.floor(W / 2) - 2, y + dh - 4, 4, 1, T.paper);
        }
      } else {
        // double-door storage cabinet
        const mid = Math.floor(W / 2);
        R(c, 2, topY + 4, mid - 2, H - topY - 8, shade(body, 0.04)); R(c, mid, topY + 4, W - mid - 2, H - topY - 8, shade(body, 0.04));
        R(c, mid - 1, topY + 4, 1, H - topY - 8, shade(body, -0.3)); R(c, mid, topY + 4, 1, H - topY - 8, shade(body, -0.3));
        R(c, mid - 3, topY + 10, 1, 5, PAL.ink4); R(c, mid + 2, topY + 10, 1, 5, PAL.ink4);
        for (const x of [4, W - 6]) for (let i = 0; i < 4; i++) P(c, x, topY + 7 + i * 3, shade(body, -0.25)); // vents
        R(c, 4, topY + 5, 6, 2, T.paper);
      }
      R(c, 1, H - 2, W - 2, 2, shade(body, -0.4));
      groundShadow(c, 0, H, W);
    },
  },
  printer: {
    rise: () => 10,
    draw(c, W, H) {
      // low cabinet
      const cab = T.woodFront;
      box3d(c, 1, 5, W - 2, 3, 8, T.woodTop, cab);
      R(c, 3, 9, W - 6, 4, shade(cab, 0.05)); R(c, Math.floor(W / 2) - 2, 10, 4, 1, brass);
      groundShadow(c, 1, H, W - 2);
      // printer
      const body = mix(PAL.ink3, PAL.ink4, 0.3);
      R(c, 2, -3, W - 4, 8, shade(body, -0.12)); R(c, 2, -3, W - 4, 1, shade(body, 0.1)); R(c, 3, -2, W - 6, 4, body);
      R(c, 3, -2, W - 6, 1, shade(body, 0.12));
      R(c, 4, -8, W - 8, 5, T.paper); R(c, 4, -8, W - 8, 1, shade(T.paper, 0.2)); R(c, 5, -6, W - 12, 1, PAL.ink3); // paper out
      R(c, 2, 2, W - 4, 3, shade(body, -0.3)); R(c, 4, 3, W - 8, 1, PAL.bg0); // output slot
      R(c, W - 7, -2, 4, 2, PAL.bg0); R(c, W - 6, -2, 2, 1, PAL.volt2); // panel
    },
    anim(c, W, _H, _f, _v, tick, active) {
      P(c, W - 4, 1, active ? alpha(PAL.good, 0.55 + 0.4 * Math.sin(tick / 12)) : alpha(PAL.good, 0.4));
      if (active) { const o = Math.floor(tick / 8) % 6; R(c, 5, 3 + (o > 3 ? 1 : 0), W - 10, 1, T.paper); }
    },
  },
  coffee: {
    rise: () => 12,
    draw(c, W, H) {
      const cab = T.woodFront;
      box3d(c, 0, 6, W, 3, 7, T.woodTop, cab);
      R(c, 2, 10, W - 4, 4, shade(cab, 0.06)); R(c, Math.floor(W / 2) - 1, 11, 2, 1, brass);
      groundShadow(c, 0, H, W);
      const steel = PAL.ink3, dark = PAL.ink0;
      const mx = 3, mw = W - 6;
      R(c, mx, -6, mw, 12, mix(dark, PAL.bg0, 0.4)); R(c, mx, -6, mw, 1, PAL.ink2);
      R(c, mx + 1, -9, mw - 2, 3, mix(PAL.cu1, PAL.cu0, 0.4)); R(c, mx + 1, -9, mw - 2, 1, PAL.cu2); R(c, mx + 3, -10, mw - 6, 1, PAL.cu1); // bean hopper
      R(c, mx + 1, -4, mw - 2, 1, steel); // trim
      R(c, mx + 2, -3, 4, 3, PAL.bg0); R(c, mx + 3, -2, 2, 1, PAL.good); // display
      R(c, mx + mw - 5, -3, 3, 1, PAL.ink2); R(c, mx + mw - 5, -1, 3, 1, PAL.ink2);
      R(c, mx + 2, 1, mw - 4, 4, PAL.bg0); R(c, mx + Math.floor(mw / 2) - 1, 1, 2, 2, steel); // spout
      R(c, mx + 1, 5, mw - 2, 1, steel);
      // cup
      R(c, mx + Math.floor(mw / 2) - 2, 3, 4, 3, T.paper); R(c, mx + Math.floor(mw / 2) - 2, 3, 4, 1, PAL.ink3);
    },
    anim(c, W, _H, _f, _v, tick, active) {
      if (!active) return;
      const mx = 3, mw = W - 6, cx = mx + Math.floor(mw / 2);
      for (let i = 0; i < 3; i++) {
        const t = ((tick / 30 + i * 0.33) % 1);
        c.fillStyle = alpha(PAL.ink4, 0.5 * (1 - t));
        c.fillRect(cx - 1 + ((i * 2 + Math.floor(t * 3)) % 3), 2 - Math.floor(t * 8), 1, 1);
      }
    },
  },
  sofa: {
    rise: () => 6, facings: true,
    draw(c, W, H, f) {
      const col = mix(WARM.olive, WARM.honeyHi, 0.45), hi = shade(col, 0.14), dk = shade(col, -0.22);
      const cush = WARM.cream, cushDk = shade(WARM.cream, -0.18), throwA = WARM.terracotta, throwB = WARM.clay;
      groundShadow(c, 0, H, W);
      if (f === 'up') {
        R(c, 0, -5, W, H + 4, dk); R(c, 1, -4, W - 2, H - 3, shade(col, -0.1)); R(c, 1, -4, W - 2, 1, col);
        for (let x = 8; x < W - 4; x += 12) R(c, x, -3, 1, H - 5, dk);
        R(c, 4, -3, 6, 5, cush); R(c, 4, -3, 6, 1, mix(cush, '#fff', 0.3)); R(c, 4, 1, 6, 1, cushDk);
        R(c, W - 11, -3, 6, 5, cush); R(c, W - 11, -3, 6, 1, mix(cush, '#fff', 0.3)); R(c, W - 11, 1, 6, 1, cushDk);
        R(c, 2, H - 1, 2, 1, WARM.walnut); R(c, W - 4, H - 1, 2, 1, WARM.walnut);
      } else if (f === 'down') {
        R(c, 0, -5, W, 9, dk); R(c, 2, -4, W - 4, 7, shade(col, -0.06)); R(c, 2, -4, W - 4, 1, hi);
        R(c, 0, -3, 4, H - 1, col); R(c, W - 4, -3, 4, H - 1, col); R(c, 0, -3, 4, 1, hi); R(c, W - 4, -3, 4, 1, hi);
        R(c, 0, H - 4, 4, 3, dk); R(c, W - 4, H - 4, 4, 3, dk);
        const half = Math.floor((W - 8) / 2);
        for (const x of [4, 4 + half]) { R(c, x, 3, half, H - 6, col); R(c, x, 3, half, 1, hi); R(c, x, H - 4, half, 2, dk); R(c, x + half - 1, 4, 1, H - 8, shade(col, -0.12)); }
        R(c, 6, -2, 6, 5, cush); R(c, 6, -2, 6, 1, mix(cush, '#fff', 0.3)); R(c, 6, 2, 6, 1, cushDk); // cream cushion
        // folded throw over the right arm
        R(c, W - 11, -3, 7, 3, throwA); R(c, W - 11, -3, 7, 1, shade(throwA, 0.2)); R(c, W - 11, -1, 7, 1, throwB); R(c, W - 11, 0, 7, 1, shade(throwA, -0.2)); R(c, W - 9, -3, 1, 4, throwB); R(c, W - 6, -3, 1, 4, throwB);
        R(c, 2, H - 1, 2, 1, WARM.walnut); R(c, W - 4, H - 1, 2, 1, WARM.walnut);
      } else {
        const right = f === 'right';
        const X = (x: number, w: number) => (right ? x : W - x - w);
        const sw = W - 6;
        R(c, X(0, 6), -4, 6, H + 3, dk); R(c, X(1, 4), -3, 4, H + 1, shade(col, -0.08)); R(c, X(1, 4), -3, 4, 1, hi);
        R(c, X(2, 1), -2, 1, H - 1, shade(col, -0.2));
        R(c, X(6, sw), -4, sw, 4, col); R(c, X(6, sw), -4, sw, 1, hi); R(c, X(6, sw), -1, sw, 1, dk); // far armrest
        R(c, X(6, sw), H - 5, sw, 5, col); R(c, X(6, sw), H - 5, sw, 1, hi); R(c, X(6, sw), H - 1, sw, 1, dk); // near armrest
        const ch = Math.floor((H - 9) / 2);
        for (let i = 0; i < 2; i++) {
          const yy = 0 + i * (ch + 1);
          R(c, X(6, sw), yy, sw, ch, shade(col, -0.04)); R(c, X(6, sw), yy, sw, 1, hi); R(c, X(6, 1), yy, 1, ch, shade(col, -0.2));
        }
        R(c, X(8, 4), 3, 4, 4, cush); R(c, X(8, 4), 3, 4, 1, mix(cush, '#fff', 0.3)); R(c, X(8, 4), 6, 4, 1, cushDk); R(c, X(7, 6), 0, 6, 2, throwA); R(c, X(7, 6), 1, 6, 1, throwB);
      }
    },
  },
  door: {
    rise: () => 0, facings: false,
    draw(c, W, H) {
      paintWall(c, 5);
      c.clearRect(0, 0, 0, 0);
      if (W > 16) for (let i = 1; i < W / 16; i++) { c.save(); c.translate(i * 16, 0); paintWall(c, 5); c.restore(); }
      const frame = mix(PAL.cu1, PAL.cu2, 0.3);
      R(c, 1, 0, W - 2, H - 1, shade(frame, -0.2));
      // doorway interior: threshold into a darker space
      R(c, 3, 3, W - 6, H - 3, mix(PAL.bg0, PAL.void, 0.5));
      for (let i = 0; i < 9; i++) R(c, 3, 3 + i, W - 6, 1, mix(mix(PAL.bg0, PAL.void, 0.5), mix(PAL.si0, PAL.bg2, 0.5), i / 9));
      R(c, 3, H - 3, W - 6, 3, mix(PAL.ink0, PAL.bg2, 0.5)); R(c, 3, H - 3, W - 6, 1, PAL.cu1); // threshold
      R(c, 1, 0, 2, H - 1, frame); R(c, W - 3, 0, 2, H - 1, shade(frame, -0.2)); R(c, 1, 0, W - 2, 3, frame);
      R(c, 1, 0, W - 2, 1, shade(frame, 0.2)); R(c, 3, 3, W - 6, 1, shade(frame, -0.45));
      R(c, 1, 0, 1, H - 1, shade(frame, 0.12));
    },
  },
  leaseDoor: {
    rise: () => 0,
    draw(c, W, H) {
      paintWall(c, 5);
      if (W > 16) for (let i = 1; i < W / 16; i++) { c.save(); c.translate(i * 16, 0); paintWall(c, 5); c.restore(); }
      const frame = mix(PAL.cu1, PAL.cu0, 0.3), leaf = mix(PAL.ink1, PAL.cu0, 0.35);
      R(c, 1, 0, W - 2, H - 1, frame); R(c, 1, 0, W - 2, 1, shade(frame, 0.25));
      R(c, 3, 2, W - 6, H - 3, leaf);
      R(c, 3, 2, W - 6, 1, shade(leaf, 0.1));
      // recessed panels
      const pw = Math.floor((W - 10) / 2);
      for (const px of [5, 5 + pw + 1]) { R(c, px, 4, pw, 4, shade(leaf, -0.18)); R(c, px, 4, pw, 1, shade(leaf, -0.3)); R(c, px, 9, pw, 3, shade(leaf, -0.14)); R(c, px, 4, 1, 4, shade(leaf, -0.28)); }
      // for-lease plate
      const lx = Math.floor(W / 2) - 5;
      R(c, lx, 5, 10, 5, alpha(PAL.void, 0.3)); R(c, lx, 4, 10, 5, mix(PAL.white, PAL.ink4, 0.35)); R(c, lx, 4, 10, 1, shade(mix(PAL.white, PAL.ink4, 0.35), 0.1));
      R(c, lx + 1, 5, 8, 1, PAL.ink1); R(c, lx + 1, 7, 6, 1, PAL.ink2); P(c, lx, 4, PAL.ink2); P(c, lx + 9, 8, PAL.ink2);
      // handle and padlock
      R(c, W - 6, 11, 2, 1, PAL.ink3); P(c, W - 5, 10, PAL.ink3);
      R(c, W - 7, 11, 1, 3, PAL.ink3); // hasp
      R(c, W - 9, 12, 4, 3, brass); R(c, W - 9, 12, 4, 1, PAL.auHi); R(c, W - 8, 10, 2, 2, shade(PAL.ink3, 0.05)); P(c, W - 8, 10, PAL.ink4); P(c, W - 7, 13, PAL.bg0);
      R(c, 1, H - 1, W - 2, 1, shade(frame, -0.4));
    },
  },
  window: {
    rise: () => 0,
    draw(c, W, H) {
      paintWall(c, 5);
      if (W > 16) for (let i = 1; i < W / 16; i++) { c.save(); c.translate(i * 16, 0); paintWall(c, 5); c.restore(); }
      const fr = mix(PAL.ink4, PAL.ink3, 0.5);
      const x0 = 2, y0 = 2, w = W - 4, h = H - 7;
      R(c, x0 - 1, y0 - 1, w + 2, h + 3, shade(fr, -0.3));
      R(c, x0, y0, w, h, fr);
      const gx = x0 + 2, gy = y0 + 2, gw = w - 4, gh = h - 4;
      for (let y = 0; y < gh; y++) R(c, gx, gy + y, gw, 1, mix(PAL.volt3, PAL.volt4, y / gh * 0.9));
      // clouds and distant skyline
      R(c, gx + 2, gy + 1, 5, 1, alpha(PAL.volt5, 0.7)); R(c, gx + 1, gy + 2, 7, 1, alpha(PAL.volt5, 0.55));
      R(c, gx + gw - 6, gy + 3, 4, 1, alpha(PAL.volt5, 0.5));
      for (let i = 0; i < gw; i += 2) R(c, gx + i, gy + gh - 2 - (hash2(i, 4, 2) % 3), 2, 4, mix(PAL.volt2, PAL.si2, 0.5));
      R(c, gx + Math.floor(gw / 2), y0, 1, h, fr); R(c, gx, gy + Math.floor(gh / 2), gw, 1, fr); // mullions
      R(c, gx + Math.floor(gw / 2), y0, 1, h, shade(fr, -0.15));
      // glass reflection
      for (let i = 0; i < 5; i++) { P(c, gx + 2 + i, gy + gh - 2 - i, alpha(PAL.white, 0.18)); P(c, gx + 3 + i, gy + gh - 2 - i, alpha(PAL.white, 0.1)); }
      R(c, x0 - 2, y0 + h + 1, w + 4, 2, mix(PAL.ink4, PAL.ink3, 0.3)); R(c, x0 - 2, y0 + h + 1, w + 4, 1, PAL.white);
    },
  },
  rug: {
    rise: () => 0, variants: 3,
    draw(c, W, H, _f, v) {
      // woven warm rug: clay field, cream and sage border bands, a stepped diamond row
      const base = [WARM.clay, mix(WARM.terracotta, WARM.clay, 0.45), mix(WARM.clay, WARM.linen, 0.3)][v]!;
      const border = [WARM.sage, WARM.olive, WARM.sage][v]!;
      const acc = [WARM.cream, WARM.linen, WARM.terracotta][v]!;
      R(c, 1, 2, W - 2, H - 4, base);
      for (let y = 2; y < H - 2; y++) for (let x = 1; x < W - 1; x++) { const n = noise(x, y, 4); if (n < 0.08) P(c, x, y, shade(base, 0.07)); else if (n > 0.94) P(c, x, y, shade(base, -0.08)); }
      const b = (inset: number, col: string) => { R(c, 1 + inset, 2 + inset, W - 2 - inset * 2, 1, col); R(c, 1 + inset, H - 3 - inset, W - 2 - inset * 2, 1, col); R(c, 1 + inset, 2 + inset, 1, H - 4 - inset * 2, col); R(c, W - 2 - inset, 2 + inset, 1, H - 4 - inset * 2, col); };
      b(0, shade(border, -0.2)); b(1, border); b(2, border); b(3, acc); b(5, mix(base, acc, 0.5));
      // woven texture on the border bands
      for (let x = 2; x < W - 2; x += 2) { P(c, x, 3, shade(border, 0.15)); P(c, x + 1, H - 5, shade(border, 0.15)); }
      // stepped diamond row along the middle, in the cream accent
      const my = Math.floor(H / 2);
      for (let x = 10; x < W - 10; x += 6) {
        P(c, x, my, acc); P(c, x - 1, my, mix(base, acc, 0.6)); P(c, x + 1, my, mix(base, acc, 0.6));
        P(c, x, my - 1, mix(base, acc, 0.7)); P(c, x, my + 1, mix(base, acc, 0.7));
      }
      // fringe
      for (let y = 3; y < H - 3; y += 2) { P(c, 0, y, WARM.cream); P(c, W - 1, y, WARM.cream); }
    },
  },
  bin: {
    rise: () => 2, variants: 2,
    draw(c, W, H, _f, v) {
      const cx = Math.floor(W / 2);
      groundShadow(c, cx - 4, H - 1, 9);
      const col = v ? mix(PAL.si3, PAL.ink2, 0.4) : mix(PAL.ink2, PAL.ink1, 0.4);
      R(c, cx - 4, H - 11, 9, 2, shade(col, 0.2)); R(c, cx - 3, H - 9, 7, 8, col); R(c, cx - 3, H - 9, 1, 8, shade(col, 0.12)); R(c, cx + 3, H - 9, 1, 8, shade(col, -0.2));
      R(c, cx - 3, H - 2, 7, 1, shade(col, -0.35)); R(c, cx - 4, H - 11, 9, 1, shade(col, 0.3));
      R(c, cx - 3, H - 6, 7, 1, shade(col, -0.18)); R(c, cx - 3, H - 4, 7, 1, shade(col, -0.18));
      R(c, cx - 2, H - 12, 3, 2, T.paper); P(c, cx + 1, H - 13, T.paper); P(c, cx - 1, H - 11, PAL.ink3);
      if (v) { R(c, cx - 1, H - 8, 3, 3, PAL.good); P(c, cx, H - 7, shade(PAL.good, -0.3)); }
    },
  },
};
void COL; void screenCode;

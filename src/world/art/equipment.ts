import type { Dir } from '../types';
import { PAL, T, shade, mix, alpha, R, P, disc, line, noise, hash2, box3d, groundShadow, type Ctx } from './util';
import { monitorFront, screenBars, digits } from './parts';
import type { ObjSpec } from './spec';

const brass = mix(PAL.au, PAL.cu3, 0.4);
const steelTop = mix(PAL.ink3, PAL.ink2, 0.5);

// ---------------------------------------------------------------- test bench
function benchLayout(W: number, H: number) {
  const th = H - 8;
  const cardX = Math.round(W * 0.42), cardW = 22;
  const baseY = th - 7;
  return { th, cardX, cardY: baseY - 11, cardW, baseY, monX: 2, fanCx: cardX + 17, fanCy: baseY - 11 + 5, psuX: W - 14 };
}
function drawCard(c: Ctx, x: number, y: number) {
  const pcb = mix(PAL.si2, PAL.si1, 0.35), pcbDk = shade(pcb, -0.25);
  // I/O bracket
  R(c, x - 2, y - 1, 2, 12, PAL.ink3); R(c, x - 2, y - 1, 1, 12, PAL.ink4); R(c, x - 2, y + 2, 2, 2, PAL.bg0); R(c, x - 2, y + 5, 2, 2, PAL.bg0);
  // PCB
  R(c, x, y, 22, 11, pcb); R(c, x, y, 22, 1, shade(pcb, 0.15)); R(c, x, y + 10, 22, 1, pcbDk);
  for (let i = 0; i < 6; i++) P(c, x + 1 + i * 3, y + 9, shade(pcb, 0.2)); // traces / vias
  // memory chips around the GPU
  const chip = (cx: number, cy: number) => { R(c, cx, cy, 3, 2, PAL.bg0); R(c, cx, cy, 3, 1, PAL.ink0); P(c, cx, cy, PAL.ink2); };
  chip(x + 1, y + 1); chip(x + 5, y + 1); chip(x + 1, y + 8); chip(x + 5, y + 8);
  R(c, x + 1, y + 4, 2, 1, PAL.bg0); R(c, x + 1, y + 6, 2, 1, PAL.bg0);
  // GPU package + die
  R(c, x + 4, y + 3, 6, 5, mix(PAL.ink3, PAL.cu3, 0.2)); R(c, x + 4, y + 3, 6, 1, PAL.ink4);
  R(c, x + 5, y + 4, 4, 3, mix(PAL.ink0, PAL.volt1, 0.5)); P(c, x + 5, y + 4, PAL.ink2);
  // heatsink fins (copper) with heat pipes
  for (let i = 0; i < 6; i++) { R(c, x + 11 + i, y + 1, 1, 9, i & 1 ? mix(PAL.cu3, PAL.cu2, 0.5) : mix(PAL.cu2, PAL.cu1, 0.4)); }
  R(c, x + 11, y + 1, 6, 1, PAL.auHi); R(c, x + 10, y + 4, 8, 1, PAL.cu3); R(c, x + 10, y + 6, 8, 1, PAL.cu3);
  R(c, x + 10, y + 1, 1, 9, shade(PAL.cu1, -0.2));
  // fan frame (blades animated)
  R(c, x + 12, y, 10, 11, mix(PAL.bg0, PAL.ink0, 0.5)); R(c, x + 12, y, 10, 1, PAL.ink1);
  disc(c, x + 17, y + 5, 4, mix(PAL.ink0, PAL.bg1, 0.4));
  // power stages: chokes and MOSFETs along the bottom
  for (let i = 0; i < 4; i++) { R(c, x + 9 + i * 3, y + 9, 2, 2, i & 1 ? PAL.bg0 : mix(PAL.cu2, PAL.cu1, 0.4)); }
  // PCIe power connector
  R(c, x + 18, y - 1, 3, 2, PAL.bg0);
  // gold fingers
  R(c, x + 1, y + 11, 20, 1, brass); for (let i = 1; i < 20; i += 2) P(c, x + i, y + 11, PAL.auHi);
}
function riser(c: Ctx, x: number, y: number, w: number) {
  R(c, x - 2, y, w + 4, 3, mix(PAL.si2, PAL.si1, 0.5)); R(c, x - 2, y, w + 4, 1, PAL.si3);
  R(c, x, y, w, 1, PAL.bg0); // slot
  R(c, x + w - 5, y + 2, 4, 1, PAL.cu3);
  R(c, x - 6, y + 1, 4, 2, PAL.ink1);
}

const benchSpec: ObjSpec = {
  rise: () => 11,
  draw(c, W, H) {
    const L = benchLayout(W, H);
    const th = L.th;
    const top = mix(PAL.ink2, PAL.cu1, 0.3), front = mix(PAL.ink0, PAL.bg0, 0.45);
    box3d(c, 0, 0, W, th, 8, top, front);
    for (let x = 3; x < W - 3; x += 5) if (noise(x, 5, 3) < 0.5) R(c, x, 1 + (hash2(x, 2, 2) % Math.max(1, th - 3)), 3, 1, shade(top, 0.05));
    // front: drawers
    const dw = Math.floor((W - 8) / 3);
    for (let i = 0; i < 3; i++) { const x = 3 + i * (dw + 1); R(c, x, th + 2, dw, 5, shade(front, 0.05)); R(c, x, th + 2, dw, 1, shade(front, 0.18)); R(c, x + (dw >> 1) - 2, th + 4, 4, 1, PAL.ink3); }
    groundShadow(c, 0, H, W);
    // ESD mat
    const mx = 3, mw = L.psuX - 4, my = th - 12, mh = 10;
    const mat = mix(PAL.si1, PAL.bg1, 0.5);
    R(c, mx, my, mw, mh, shade(mat, -0.25)); R(c, mx + 1, my + 1, mw - 2, mh - 2, mat);
    for (let i = 0; i < mw - 3; i += 2) { P(c, mx + 2 + i, my + 2 + (i % 4), shade(mat, 0.05)); }
    R(c, mx + 1, my + 1, mw - 2, 1, shade(mat, 0.1));
    R(c, mx + 2, my + mh - 3, 2, 2, PAL.ink3); P(c, mx + 2, my + mh - 3, PAL.ink4); // ground snap
    R(c, mx + 4, my + mh - 3, 6, 1, alpha(PAL.ink4, 0.4)); // label
    // monitor
    monitorFront(c, L.monX, -7, 15, 10);
    // card on riser
    riser(c, L.cardX, L.baseY, L.cardW);
    drawCard(c, L.cardX, L.cardY);
    // PSU
    box3d(c, L.psuX, th - 14, 12, 3, 9, steelTop, mix(PAL.ink0, PAL.ink1, 0.4));
    for (let i = 0; i < 4; i++) R(c, L.psuX + 2 + i * 2, th - 13, 1, 1, PAL.ink0);
    R(c, L.psuX + 3, th - 8, 7, 5, mix(PAL.ink4, PAL.ink3, 0.5)); R(c, L.psuX + 3, th - 8, 7, 1, PAL.white);
    R(c, L.psuX + 4, th - 6, 5, 1, PAL.ink2); R(c, L.psuX + 4, th - 4, 3, 1, PAL.ink2); R(c, L.psuX + 8, th - 4, 1, 1, PAL.good);
    R(c, L.psuX - 1, th - 10, 1, 6, PAL.ink0);
    // cables from the PSU, over the back of the board, to the PCIe power header
    const wires: [number, string][] = [[0, PAL.heat2], [1, PAL.warn], [2, PAL.ink0]];
    for (const [i, col] of wires) {
      const px = L.psuX - 3 - i, hy = L.cardY - 4 + i;
      line(c, L.psuX, th - 10 + i, px, th - 10 + i, col);
      line(c, px, th - 10 + i, px, hy, col);
      line(c, px, hy, L.cardX + 18 + i, hy, col);
      line(c, L.cardX + 18 + i, hy, L.cardX + 18 + i, L.cardY - 1, col);
    }
    // stray tools
    R(c, W - 16, th - 3, 5, 1, PAL.ink3); R(c, W - 12, th - 3, 2, 1, PAL.cu3);
  },
  anim(c, W, H, _f, _v, tick, active) {
    const L = benchLayout(W, H);
    screenBars(c, 3, -6, 13, 7, 4, active, tick);
    // fan
    const ang = active ? tick * 0.34 : 0.6;
    const cx = L.fanCx, cy = L.fanCy;
    for (let b = 0; b < 3; b++) {
      const a = ang + (b * Math.PI * 2) / 3;
      for (let r = 1; r <= 3; r++) {
        const px = Math.round(cx + Math.cos(a) * r), py = Math.round(cy + Math.sin(a) * r);
        P(c, px, py, PAL.ink3);
        const a2 = a + 0.5;
        P(c, Math.round(cx + Math.cos(a2) * r), Math.round(cy + Math.sin(a2) * r), PAL.ink2);
      }
    }
    P(c, cx, cy, PAL.ink4);
    // status LED
    P(c, L.cardX + 20, L.cardY + 9, active ? alpha(PAL.good, 0.9) : alpha(PAL.good, 0.3));
  },
};

// -------------------------------------------------------------- oscilloscope
const scopeSpec: ObjSpec = {
  rise: () => 6,
  draw(c, W, H) {
    const cx = Math.floor((W - 16) / 2);
    c.save(); c.translate(cx, 0);
    // cart
    R(c, 2, 8, 12, 2, mix(PAL.ink1, PAL.ink0, 0.3)); R(c, 2, 8, 12, 1, PAL.ink3);
    R(c, 2, 10, 1, 5, PAL.ink1); R(c, 13, 10, 1, 5, PAL.ink1);
    R(c, 3, 13, 10, 1, PAL.ink0); R(c, 3, 12, 10, 1, shade(PAL.ink1, 0.1));
    R(c, 4, 11, 4, 2, mix(PAL.violet, PAL.bg2, 0.6)); // spare box on the lower shelf
    R(c, 1, 15, 2, 1, PAL.bg0); R(c, 13, 15, 2, 1, PAL.bg0);
    c.restore();
    groundShadow(c, cx + 1, H, 14);
    c.save(); c.translate(cx, 0);
    // instrument body
    R(c, 1, -4, 14, 12, mix(PAL.ink1, PAL.ink0, 0.2)); R(c, 1, -4, 14, 2, mix(PAL.ink3, PAL.ink2, 0.3)); R(c, 1, -4, 14, 1, PAL.ink4);
    R(c, 1, 7, 14, 1, PAL.ink0);
    R(c, 2, -1, 8, 7, PAL.bg0); R(c, 2, -1, 8, 1, PAL.ink0); // bezel
    R(c, 3, 0, 6, 5, T.screenOff);
    // knobs
    for (const [kx, ky] of [[11, -1], [13, -1], [11, 2], [13, 2]] as const) { R(c, kx, ky, 2, 2, PAL.ink3); P(c, kx, ky, PAL.ink4); P(c, kx + 1, ky + 1, PAL.ink1); }
    for (let i = 0; i < 3; i++) R(c, 11 + i, 5, 1, 1, i === 1 ? PAL.au : PAL.ink3);
    // BNC connectors
    for (let i = 0; i < 4; i++) { R(c, 3 + i * 3, 6, 2, 1, PAL.ink4); P(c, 3 + i * 3, 6, PAL.ink3); }
    // probe lead
    line(c, 4, 7, 2, 9, PAL.bg0); line(c, 2, 9, 1, 12, PAL.bg0); R(c, 0, 12, 2, 2, PAL.ink3); P(c, 0, 14, PAL.heat2);
    c.restore();
  },
  anim(c, W, _H, _f, _v, tick, active) {
    const cx = Math.floor((W - 16) / 2);
    const x0 = cx + 3, y0 = 0, w = 6, h = 5;
    R(c, x0, y0, w, h, active ? T.screenOn : T.screenOff);
    c.fillStyle = alpha(PAL.volt2, 0.35);
    c.fillRect(x0, y0 + 2, w, 1); c.fillRect(x0 + 2, y0, 1, h); c.fillRect(x0 + 4, y0, 1, h);
    for (let x = 0; x < w; x++) {
      const t = (x + (active ? tick * 0.18 : 0)) * 1.1;
      const y = active ? Math.round(2 + Math.sin(t) * 1.6 + Math.sin(t * 2.3) * 0.5) : 2;
      P(c, x0 + x, y0 + Math.max(0, Math.min(h - 1, y)), active ? PAL.good : alpha(PAL.good, 0.4));
    }
    P(c, cx + 13, 4, active ? PAL.good : alpha(PAL.good, 0.35));
  },
};

// ------------------------------------------------------------ thermal camera
const thermalSpec: ObjSpec = {
  rise: () => 14, facings: true,
  draw(c, W, H, f) {
    const cx = Math.floor(W / 2);
    // tripod
    groundShadow(c, cx - 6, H, 12);
    const leg = mix(PAL.ink1, PAL.ink0, 0.3);
    line(c, cx, 1, cx - 6, H - 1, leg); line(c, cx + 1, 1, cx + 7, H - 1, leg); line(c, cx, 1, cx, H - 1, shade(leg, -0.2)); line(c, cx - 1, 1, cx - 7, H - 1, shade(leg, 0.1));
    R(c, cx - 1, -1, 3, 3, PAL.ink2); R(c, cx - 1, 0, 3, 1, PAL.ink0); // head
    P(c, cx - 7, H - 1, PAL.ink3); P(c, cx + 7, H - 1, PAL.ink3);
    // camera body
    const body = mix(PAL.ink2, PAL.ink3, 0.3), bodyDk = shade(body, -0.3);
    if (f === 'up') {
      R(c, cx - 6, -11, 12, 10, body); R(c, cx - 6, -11, 12, 1, shade(body, 0.2)); R(c, cx - 6, -2, 12, 1, bodyDk);
      R(c, cx - 5, -10, 10, 7, PAL.bg0); // display bezel (content animated)
      P(c, cx + 5, -2, PAL.good);
    } else if (f === 'down') {
      R(c, cx - 6, -9, 12, 9, body); R(c, cx - 6, -9, 12, 1, shade(body, 0.2)); R(c, cx - 6, -1, 12, 1, bodyDk);
      disc(c, cx, -5, 3, PAL.bg0); disc(c, cx, -5, 2, mix(PAL.volt1, PAL.bg0, 0.4)); P(c, cx - 1, -6, PAL.volt4); P(c, cx, -6, alpha(PAL.volt4, 0.7));
      R(c, cx - 5, -8, 2, 1, PAL.good); // indicator
      // tilting display peeking over the top
      R(c, cx - 5, -13, 10, 4, bodyDk); R(c, cx - 4, -12, 8, 2, PAL.bg0);
    } else {
      const d = f === 'right' ? 1 : -1;
      const X = (x: number, w: number) => (d > 0 ? cx + x : cx - x - w);
      R(c, X(-7, 12), -10, 12, 9, body); R(c, X(-7, 12), -10, 12, 1, shade(body, 0.2)); R(c, X(-7, 12), -2, 12, 1, bodyDk);
      R(c, X(5, 5), -8, 5, 5, bodyDk); R(c, X(8, 3), -7, 3, 3, PAL.bg0); R(c, X(9, 2), -6, 1, 1, PAL.volt4); // lens barrel
      R(c, X(-6, 3), -9, 3, 7, PAL.bg0); // display edge-on
      R(c, X(-2, 2), -4, 1, 1, PAL.good);
    }
  },
  anim(c, W, _H, f, _v, tick, active) {
    if (f !== 'up') return;
    const cx = Math.floor(W / 2);
    const x0 = cx - 4, y0 = -9, w = 8, h = 6;
    R(c, x0, y0, w, h, active ? mix(PAL.volt0, PAL.violet, 0.3) : T.screenOff);
    if (!active) return;
    const bx = x0 + 4 + Math.round(Math.sin(tick / 70) * 1), by = y0 + 3 + Math.round(Math.cos(tick / 90) * 0.7);
    const ramp = [PAL.heat0, PAL.heat1, PAL.heat2, PAL.heat3, PAL.heat4, PAL.heat5];
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
      const d = Math.hypot((x - bx) * 0.9, (y - by) * 1.2);
      const t = Math.max(0, 1 - d / 4.6);
      if (t > 0.05) P(c, x, y, ramp[Math.min(5, Math.floor(t * 6))]!);
    }
    for (let i = 0; i < h; i++) P(c, x0 + w - 1, y0 + i, ramp[Math.min(5, Math.floor((1 - i / h) * 6))]!);
  },
};

// --------------------------------------------------------------- power meter
const meterSpec: ObjSpec = {
  rise: () => 4,
  draw(c, W, H) {
    const cx = Math.floor((W - 16) / 2);
    c.save(); c.translate(cx, 0);
    // wooden stand
    R(c, 1, 9, 14, 2, T.woodTop); R(c, 1, 9, 14, 1, shade(T.woodTop, 0.15)); R(c, 1, 11, 14, 1, T.woodFront);
    R(c, 2, 12, 2, 4, T.woodDark); R(c, 12, 12, 2, 4, T.woodDark);
    c.restore();
    groundShadow(c, cx + 1, H, 14);
    c.save(); c.translate(cx, 0);
    const body = mix(PAL.ink1, PAL.ink0, 0.25);
    R(c, 1, 0, 14, 10, body); R(c, 1, 0, 14, 1, PAL.ink3); R(c, 1, -2, 14, 2, mix(PAL.ink3, PAL.ink2, 0.4)); R(c, 1, -2, 14, 1, PAL.ink4);
    R(c, 1, 9, 14, 1, PAL.bg0);
    R(c, 0, 2, 1, 5, PAL.ink2); R(c, 15, 2, 1, 5, PAL.ink2); // handles
    R(c, 2, 1, 12, 5, PAL.bg0); R(c, 3, 2, 10, 3, mix(PAL.bg0, PAL.volt0, 0.5));
    // knob
    disc(c, 4, 8, 1, PAL.ink3); P(c, 4, 7, PAL.ink4);
    // binding posts
    P(c, 8, 8, PAL.heat2); P(c, 8, 7, shade(PAL.heat2, 0.25)); P(c, 10, 8, PAL.ink0); P(c, 10, 7, PAL.ink2); P(c, 12, 8, PAL.good);
    R(c, 6, 7, 1, 2, PAL.ink3);
    c.restore();
  },
  anim(c, W, _H, _f, _v, tick, active) {
    const cx = Math.floor((W - 16) / 2);
    const sw = 4 + cx;
    if (active) {
      const v = Math.floor(190 + noise(Math.floor(tick / 14), 3, 4) * 140 + Math.sin(tick / 40) * 20);
      digits(c, String(v), sw + 1, 2, mix(PAL.au, PAL.bg0, 0.1));
      P(c, cx + 13, 6, PAL.au);
    } else {
      digits(c, '0.0', sw + 1, 2, alpha(PAL.au, 0.35));
    }
  },
};

// --------------------------------------------------------------- server rack
function rackUnits(W: number, H: number, rise: number) {
  const total = H + rise;
  const units: { y: number; h: number; kind: string }[] = [];
  let y = -rise + 3;
  const end = H - 7;
  let i = 0;
  while (y + 3 <= end) {
    let kind = 'server', h = 3;
    if (i === 0) kind = 'panel';
    else if (i === 1) kind = 'switch';
    else if (y + 8 <= end && i % 5 === 3) { kind = 'gpu'; h = 7; }
    units.push({ y, h, kind });
    y += h + 1; i++;
  }
  // UPS at the base
  const up = Math.min(H - 6, y);
  units.push({ y: up, h: Math.max(3, H - 3 - up - 1), kind: 'ups' });
  void total;
  void W;
  return units;
}
const rackSpec: ObjSpec = {
  rise: (o) => (o.h >= 2 ? 6 : 16),
  draw(c, W, H, _f, _v, rise) {
    const iw = W - 6;
    R(c, 1, -rise, W - 2, H + rise - 1, mix(PAL.void, PAL.bg0, 0.4)); // backdrop between posts
    const post = mix(PAL.ink1, PAL.ink2, 0.3);
    R(c, 1, -rise, 2, H + rise - 1, post); R(c, W - 3, -rise, 2, H + rise - 1, shade(post, -0.15));
    R(c, 1, -rise, 1, H + rise - 1, shade(post, 0.2));
    for (let y = -rise + 2; y < H - 2; y += 4) { P(c, 2, y, PAL.bg0); P(c, W - 3, y, PAL.bg0); }
    R(c, 0, -rise - 1, W, 2, mix(PAL.ink2, PAL.ink3, 0.3)); R(c, 0, -rise - 1, W, 1, PAL.ink3);
    for (const u of rackUnits(W, H, rise)) {
      const x = 3;
      const face = mix(PAL.bg0, PAL.ink0, 0.45 + (hash2(u.y, 1, 1) % 3) * 0.08);
      if (u.kind === 'panel') {
        R(c, x, u.y, iw, u.h, mix(PAL.ink1, PAL.ink2, 0.4));
        for (let i = 0; i < iw - 1; i += 2) { P(c, x + 1 + i, u.y + 1, PAL.bg0); }
        const cols = [PAL.info, PAL.warn, PAL.good, PAL.ink4, PAL.heat2];
        for (let i = 0; i < 4; i++) { const px = x + 1 + i * 2 + (i & 1); R(c, px, u.y + 2, 1, 2 + (i % 2), cols[i % cols.length]!); }
        R(c, x, u.y, iw, 1, PAL.ink3);
      } else if (u.kind === 'switch') {
        R(c, x, u.y, iw, u.h, mix(PAL.ink0, PAL.ink1, 0.5)); R(c, x, u.y, iw, 1, PAL.ink2);
        for (let i = 0; i < iw - 2; i += 2) { P(c, x + 1 + i, u.y + 1, PAL.bg0); P(c, x + 1 + i, u.y + 2, PAL.bg0); }
      } else if (u.kind === 'gpu') {
        R(c, x, u.y, iw, u.h, face); R(c, x, u.y, iw, 1, PAL.ink1);
        for (const fx of [x + 2, x + 6]) { disc(c, fx + 1, u.y + 3, 2, PAL.ink0); P(c, fx + 1, u.y + 3, PAL.ink2); }
        R(c, x + iw - 2, u.y + 1, 1, u.h - 2, PAL.bg0);
      } else if (u.kind === 'ups') {
        R(c, x, u.y, iw, u.h, mix(PAL.ink0, PAL.ink1, 0.4)); R(c, x, u.y, iw, 1, PAL.ink2);
        R(c, x + 1, u.y + 1, 4, 2, T.screenOff); R(c, x + iw - 3, u.y + 1, 2, u.h - 2, PAL.ink2);
      } else {
        R(c, x, u.y, iw, u.h, face); R(c, x, u.y, iw, 1, shade(face, 0.3));
        for (let i = 0; i < 4; i++) P(c, x + 1 + i * 2, u.y + 1, shade(face, 0.2)); // vent holes
        R(c, x + 1, u.y + 2, 3, 1, PAL.ink1); R(c, x + 5, u.y + 2, 3, 1, PAL.ink1); // drive bays
      }
      R(c, x, u.y + u.h, iw, 1, alpha(PAL.void, 0.6));
    }
    // feet and cables
    R(c, 0, H - 2, W, 2, PAL.ink0); R(c, 0, H - 2, W, 1, PAL.ink1);
    line(c, 4, H - 7, 3, H - 3, PAL.ink1); line(c, W - 5, H - 8, W - 4, H - 3, PAL.ink2);
    groundShadow(c, 0, H, W);
  },
  anim(c, W, H, _f, _v, tick, active, rise) {
    const period = active ? 9 : 26;
    let idx = 0;
    for (const u of rackUnits(W, H, rise)) {
      const x = 3, iw = W - 6;
      const led = (px: number, py: number, col: string, base: number) => {
        const t = tick / period + idx * 1.7;
        const i0 = Math.floor(t), f = t - i0;
        const a = noise(i0, idx, 2) * (1 - f) + noise(i0 + 1, idx, 2) * f;
        const on = active ? 0.45 + a * 0.55 : base + a * 0.5;
        P(c, px, py, alpha(col, Math.min(1, on)));
        idx++;
      };
      if (u.kind === 'server') { led(x + iw - 2, u.y + 1, PAL.good, 0.35); led(x + iw - 2, u.y + 2, active ? PAL.warn : PAL.good, 0.1); led(x + 3, u.y + 2, PAL.info, 0.0); }
      else if (u.kind === 'switch') { for (let i = 0; i < iw - 2; i += 2) led(x + 1 + i, u.y + 2, i % 4 ? PAL.good : PAL.warn, 0.15); }
      else if (u.kind === 'gpu') { led(x + iw - 2, u.y + 1, PAL.good, 0.5); led(x + iw - 2, u.y + 3, active ? PAL.warn : PAL.good, 0.2);
        if (active) for (const fx of [x + 3, x + 7]) { const a = tick * 0.3 + fx; P(c, fx + Math.round(Math.cos(a)), u.y + 3 + Math.round(Math.sin(a)), PAL.ink3); } }
      else if (u.kind === 'ups') { R(c, x + 1, u.y + 1, 4, 2, active ? mix(T.screenOn, PAL.good, 0.15) : T.screenOff); P(c, x + 2, u.y + 2, PAL.good); }
      else if (u.kind === 'panel') { led(x + iw - 2, u.y + 1, PAL.good, 0.3); }
    }
  },
};

// ----------------------------------------------------------------- wafer case
const waferSpec: ObjSpec = {
  rise: () => 10,
  draw(c, W, H) {
    const cx = Math.floor(W / 2);
    // pedestal
    const ped = mix(PAL.ink0, PAL.cu0, 0.4);
    box3d(c, 1, 5, W - 2, 3, H - 8, mix(PAL.ink1, PAL.cu0, 0.4), ped);
    R(c, cx - 3, 10, 6, 2, brass); R(c, cx - 3, 10, 6, 1, PAL.auHi); R(c, cx - 2, 11, 4, 1, shade(brass, -0.4));
    groundShadow(c, 1, H, W - 2);
    // case: back panel
    R(c, 1, -9, W - 2, 14, mix(PAL.bg0, PAL.si0, 0.6));
    for (let y = -9; y < 5; y++) R(c, 2, y, W - 4, 1, mix(mix(PAL.bg0, PAL.si0, 0.6), mix(PAL.si1, PAL.bg1, 0.5), (y + 9) / 14));
    // stand
    R(c, cx - 1, 1, 2, 3, PAL.ink0); R(c, cx - 3, 4, 6, 1, PAL.ink1);
    // wafer: 11px disc with die grid
    const wc = -2;
    disc(c, cx, wc, 5, mix(PAL.ink2, PAL.volt2, 0.3));
    for (let y = -7; y <= 3; y++) for (let x = cx - 5; x <= cx + 5; x++) {
      const d = Math.hypot(x - cx, y - wc);
      if (d > 4.8) continue;
      const gx = (x - cx + 5) % 3, gy = (y + 7) % 3;
      P(c, x, y, gx < 2 && gy < 2 ? mix(PAL.volt1, PAL.volt3, 0.35 + ((gx + gy) * 0.12)) : mix(PAL.ink1, PAL.volt1, 0.5));
    }
    P(c, cx - 1, wc + 5, PAL.bg0); P(c, cx, wc + 5, PAL.bg0); // flat
    // frame and glass
    const gold = brass;
    R(c, 0, -10, W, 1, gold); R(c, 0, 5, W, 1, shade(gold, -0.2)); R(c, 0, -10, 1, 16, gold); R(c, W - 1, -10, 1, 16, shade(gold, -0.2));
    R(c, 0, -11, W, 1, shade(gold, 0.25));
    for (let i = 0; i < 7; i++) { P(c, 2 + i, 2 - i, alpha(PAL.tealHi, 0.2)); P(c, 3 + i, 2 - i, alpha(PAL.tealHi, 0.1)); }
    R(c, 1, -9, 1, 14, alpha(PAL.tealHi, 0.12));
  },
  anim(c, W, _H, _f, _v, tick) {
    const cx = Math.floor(W / 2), wc = -2;
    const cols = [PAL.volt4, PAL.violet, PAL.magenta, PAL.au, PAL.teal];
    for (let y = -7; y <= 3; y++) for (let x = cx - 5; x <= cx + 5; x++) {
      const d = Math.hypot(x - cx, y - wc);
      if (d > 4.8) continue;
      const ph = (x * 0.55 + y * 0.45 - tick * 0.012) % 5;
      const k = ((ph % 5) + 5) % 5;
      const band = Math.max(0, 1 - Math.abs(k - 2.5) / 1.3);
      if (band <= 0.05) continue;
      P(c, x, y, alpha(cols[Math.floor((x - y + 40 + tick / 50) % cols.length)]!, 0.22 * band));
    }
  },
};

// ------------------------------------------------------------------ board rack
const boardRackSpec: ObjSpec = {
  rise: () => 8,
  draw(c, W, H) {
    const frame = mix(PAL.ink1, PAL.ink0, 0.3);
    const top = -6, bot = H - 1;
    R(c, 0, top, W, bot - top, mix(PAL.void, PAL.bg0, 0.4));
    R(c, 0, top, 2, bot - top, frame); R(c, W - 2, top, 2, bot - top, shade(frame, -0.2)); R(c, 0, top, W, 2, PAL.ink2); R(c, 0, top, W, 1, PAL.ink3);
    // boards, fanned
    const n = Math.max(4, Math.floor((W - 6) / 3));
    const bh = 14, by = top + 4, bw = 8;
    for (let i = 0; i < n; i++) {
      const x = 3 + i * 3;
      const last = i === n - 1;
      const pcb = i % 2 ? mix(PAL.si2, PAL.si1, 0.4) : mix(PAL.si1, PAL.bg3, 0.4);
      R(c, x, by, last ? bw : 3, bh, pcb);
      R(c, x, by, 1, bh, shade(pcb, 0.18));
      R(c, x, by, last ? bw : 3, 1, shade(pcb, 0.3));
      // gold edge connector peeking out of the slot
      R(c, x, by + bh - 1, last ? bw : 3, 2, brass); for (let q = 0; q < (last ? bw : 3); q += 2) P(c, x + q, by + bh, PAL.auHi);
      // heatsink block, chip
      R(c, x + 1, by + 3, last ? 5 : 1, 4, mix(PAL.cu2, PAL.cu1, 0.5));
      if (last) { R(c, x + 1, by + 3, 5, 1, PAL.cu3); R(c, x + 2, by + 8, 3, 2, PAL.bg0); R(c, x, by, 1, bh, PAL.ink3); }
      else P(c, x + 1, by + 8, PAL.bg0);
    }
    // tray with slots
    R(c, 0, bot - 2, W, 3, mix(PAL.ink0, PAL.ink1, 0.4)); R(c, 0, bot - 2, W, 1, PAL.ink2);
    for (let i = 0; i < n; i++) P(c, 3 + i * 3, bot - 1, PAL.bg0);
    R(c, 0, top + 4, 2, 1, PAL.ink4);
    // label
    R(c, W - 7, top + 3, 5, 2, T.paper); R(c, W - 6, top + 4, 3, 1, PAL.ink2);
    groundShadow(c, 0, H, W);
  },
};

export const equipment: Record<string, ObjSpec> = {
  testBench: benchSpec,
  oscilloscope: scopeSpec,
  thermalCamera: thermalSpec,
  powerMeter: meterSpec,
  serverRack: rackSpec,
  waferCase: waferSpec,
  boardRack: boardRackSpec,
};
void ({} as Dir);

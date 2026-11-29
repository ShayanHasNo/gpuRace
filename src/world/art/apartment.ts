/** Loft apartment objects: glass wall and door, railing, patio set, lamp, shelves, kitchenette, turntable... */
import { PAL, shade, mix, alpha, R, P, line, noise, hash2, groundShadow, type Ctx } from './util';
import { NIGHT, WARM } from '../../render/palette';
import type { ObjSpec } from './spec';

const BR = WARM.bronze, BRHI = WARM.bronzeHi;
const STEEL = NIGHT.steel, STEEL_DK = NIGHT.steelDk;
const GLASS_TOP = -37;

// ---- rain on glass ------------------------------------------------------------------------
const qStop = (i: number, k: number, seed: number) => {
  if (k >= 3) return 1.1;
  return 0.08 + k * 0.27 + 0.16 * noise(i, k, seed + 3);
};

/** Beads and running trails on a pane region; deterministic per trail, driven by tick. */
function runTrails(c: Ctx, x0: number, x1: number, y0: number, y1: number, seed: number, n: number, tick: number) {
  for (let i = 0; i < n; i++) {
    const hv = hash2(i, seed, 55);
    const x = x0 + 1 + (hv % Math.max(1, x1 - x0 - 2));
    const per = 560 + ((hv >>> 8) % 640), ph = (hv >>> 16) % per;
    const u = ((Math.floor(tick) + ph) % per) / per;
    const s = u * 3, k = Math.floor(s), f = s - k;
    const qa = qStop(i, k, seed), qb = qStop(i, k + 1, seed);
    const sl = f > 0.7 ? (f - 0.7) / 0.3 : 0;
    const fy = qa + (qb - qa) * sl * sl;
    const span = y1 - y0;
    const yHead = Math.round(y0 + span * fy);
    const yTrail0 = Math.round(y0 + span * qStop(i, Math.max(0, k - 1), seed));
    // crooked trail behind the head
    c.fillStyle = 'rgba(190,215,255,0.1)';
    for (let yy = yTrail0; yy < yHead && yy < y1; yy++) {
      if (yy < y0) continue;
      const dx = (hash2(i, yy >> 2, seed + 7) % 3) - 1;
      c.fillRect(x + (dx > 0 ? 1 : 0), yy, 1, 1);
    }
    if (yHead >= y1) continue;
    const hx = x + (((hash2(i, yHead >> 2, seed + 7) % 3) - 1) > 0 ? 1 : 0);
    // the bead: bright top, dark underside
    c.fillStyle = 'rgba(210,228,255,0.8)'; c.fillRect(hx, yHead, 1, 2);
    c.fillStyle = 'rgba(255,255,255,0.9)'; c.fillRect(hx, yHead, 1, 1);
    c.fillStyle = 'rgba(30,30,80,0.35)'; c.fillRect(hx, yHead + 2, 1, 1);
  }
}
function staticBeads(c: Ctx, x0: number, x1: number, y0: number, y1: number, seed: number, n: number) {
  for (let i = 0; i < n; i++) {
    const hv = hash2(i, seed, 66);
    const x = x0 + (hv % Math.max(1, x1 - x0 - 1)), y = y0 + ((hv >>> 10) % Math.max(1, y1 - y0 - 2));
    const wide = (hv >>> 20) % 4 === 0;
    c.fillStyle = 'rgba(190,215,255,0.42)'; c.fillRect(x, y + 1, wide ? 2 : 1, 1);
    c.fillStyle = 'rgba(255,255,255,0.75)'; c.fillRect(x, y, 1, 1);
    c.fillStyle = 'rgba(20,20,60,0.3)'; c.fillRect(x + (wide ? 1 : 0), y + 2, 1, 1);
  }
}

/** One pane of glass: faint diagonal reflection and a warm interior glow near the floor. */
function paneGlass(c: Ctx, px0: number, pw: number, y0: number, y1: number, i: number, H: number) {
  const sh = (i * 5) % 9;
  for (let y = y0; y < y1; y++) {
    const xa = px0 + 3 + sh + Math.round((y - y0) * 0.4) - 6;
    for (let k = 0; k < 3; k++) {
      const x = xa + k;
      if (x >= px0 + 2 && x < px0 + pw - 1) { c.fillStyle = k === 0 ? 'rgba(210,225,255,0.13)' : 'rgba(210,225,255,0.065)'; c.fillRect(x, y, 1, 1); }
    }
    const xb = xa + 7;
    if (xb >= px0 + 2 && xb < px0 + pw - 1) { c.fillStyle = 'rgba(210,225,255,0.07)'; c.fillRect(xb, y, 1, 1); }
  }
  // warm reflection of the room's lamps
  for (let y = H - 24; y < y1; y++) {
    const t = (y - (H - 24)) / 18;
    c.fillStyle = `rgba(255,170,80,${(Math.floor(t * 5) / 5 * 0.2).toFixed(3)})`;
    c.fillRect(px0 + 2, y, pw - 2, 1);
  }
  if (hash2(i, 1, 77) % 3 === 0) {
    const lx = px0 + 5 + (hash2(i, 2, 77) % 6);
    R(c, lx, H - 15, 4, 3, 'rgba(255,200,120,0.28)'); R(c, lx + 1, H - 14, 2, 1, 'rgba(255,235,190,0.45)');
  }
}

export const apartment: Record<string, ObjSpec> = {
  glassWall: {
    rise: () => 40,
    draw(c, W, H) {
      const y1 = H - 5;
      const n = Math.max(1, Math.round(W / 16));
      for (let i = 0; i < n; i++) paneGlass(c, i * 16, Math.min(16, W - i * 16), GLASS_TOP, y1, i, H);
      for (let i = 0; i < n; i++) staticBeads(c, i * 16 + 3, i * 16 + 15, GLASS_TOP + 2, y1 - 2, i * 13 + 5, 7);
      // frame: top rail, mid rail, posts, sill
      R(c, 0, GLASS_TOP - 3, W, 3, BR); R(c, 0, GLASS_TOP - 3, W, 1, BRHI); R(c, 0, GLASS_TOP, W, 1, shade(BR, -0.4));
      R(c, 0, -13, W, 1, BR); R(c, 0, -14, W, 1, mix(BR, BRHI, 0.4));
      for (let i = 0; i <= n; i++) {
        const x = Math.min(W - 2, i * 16 - (i === 0 ? 0 : 1));
        R(c, x, GLASS_TOP - 3, 2, y1 - GLASS_TOP + 3, BR);
        R(c, x, GLASS_TOP - 3, 1, y1 - GLASS_TOP + 3, BRHI);
        R(c, x + 1, GLASS_TOP, 1, y1 - GLASS_TOP, shade(BR, -0.35));
      }
      // sill: kick plate and a thin ledge
      R(c, 0, y1, W, H - y1, BR); R(c, 0, y1, W, 1, BRHI); R(c, 0, H - 1, W, 1, shade(BR, -0.45));
      R(c, 0, y1 - 1, W, 1, mix(BR, BRHI, 0.6));
      for (let i = 0; i < n; i++) R(c, i * 16 + 6, y1 + 2, 4, 1, shade(BR, -0.2));
    },
    anim(c, W, H, _f, _v, tick) {
      const n = Math.max(1, Math.round(W / 16));
      for (let i = 0; i < n; i++) runTrails(c, i * 16 + 2, i * 16 + 15, GLASS_TOP + 1, H - 7, 31 + i * 17, 3, tick);
    },
  },
  glassDoor: {
    rise: () => 40,
    draw(c, W, H) {
      const y1 = H - 5;
      const pw = 12; // slid-back panel, overlapping the neighbouring pane by 2px
      const px = W - pw + 2;
      // slid panel: glass (a touch more reflective), frame, handle
      for (let y = GLASS_TOP; y < y1; y++) {
        const xa = px + 3 + Math.round((y - GLASS_TOP) * 0.4) - 4;
        for (let k = 0; k < 3; k++) { const x = xa + k; if (x > px + 1 && x < px + pw - 1) { c.fillStyle = k === 0 ? 'rgba(210,225,255,0.2)' : 'rgba(210,225,255,0.1)'; c.fillRect(x, y, 1, 1); } }
      }
      R(c, px + 2, GLASS_TOP, pw - 3, y1 - GLASS_TOP, 'rgba(120,140,200,0.07)');
      staticBeads(c, px + 3, px + pw - 3, GLASS_TOP + 3, y1 - 2, 91, 7);
      const fr = shade(BR, 0.08);
      R(c, px, GLASS_TOP - 1, pw, 2, fr); R(c, px, y1 - 1, pw, 2, fr);
      R(c, px, GLASS_TOP - 1, 2, y1 - GLASS_TOP + 2, fr); R(c, px + pw - 2, GLASS_TOP - 1, 2, y1 - GLASS_TOP + 2, fr);
      R(c, px, GLASS_TOP - 1, 1, y1 - GLASS_TOP + 2, BRHI);
      R(c, px + 2, -14, 1, 12, STEEL); R(c, px + 2, -14, 1, 1, NIGHT.cyanHi); // handle
      // frame: header, left jamb, track
      R(c, 0, GLASS_TOP - 3, W + 2, 4, BR); R(c, 0, GLASS_TOP - 3, W + 2, 1, BRHI); R(c, 0, GLASS_TOP + 1, W + 2, 1, shade(BR, -0.45));
      R(c, 0, GLASS_TOP - 3, 3, y1 - GLASS_TOP + 3, BR); R(c, 0, GLASS_TOP - 3, 1, y1 - GLASS_TOP + 3, BRHI); R(c, 2, GLASS_TOP + 1, 1, y1 - GLASS_TOP, shade(BR, -0.35));
      // threshold strip across the whole door, with the sliding track groove
      R(c, 0, y1, W, H - y1, mix(STEEL, STEEL_DK, 0.3)); R(c, 0, y1, W, 1, mix(STEEL, '#ffffff', 0.35));
      R(c, 0, y1 + 2, W, 1, shade(STEEL_DK, -0.3)); R(c, 0, H - 1, W, 1, shade(STEEL_DK, -0.5));
      for (let x = 4; x < W - pw; x += 6) R(c, x, y1 + 3, 3, 1, shade(STEEL, -0.1));
      // doormat just inside
      const mx = 5, mw = Math.max(8, W - pw - 7);
      R(c, mx, H - 1, mw, 4, WARM.terracotta); R(c, mx, H - 1, mw, 1, shade(WARM.terracotta, 0.15));
      for (let x = mx + 1; x < mx + mw - 1; x += 2) { P(c, x, H + 1, WARM.cream); }
      R(c, mx, H + 2, mw, 1, shade(WARM.terracotta, -0.3));
      R(c, mx - 1, H, 1, 2, WARM.cream); R(c, mx + mw, H, 1, 2, WARM.cream);
    },
    anim(c, W, H, _f, _v, tick) {
      const pw = 12, px = W - pw + 2;
      runTrails(c, px + 3, px + pw - 3, GLASS_TOP + 1, H - 7, 211, 2, tick);
    },
  },
  railing: {
    rise: () => 13,
    draw(c, W, H) {
      const n = Math.max(1, Math.round(W / 16));
      const top = -12, base = H - 4;
      // glass balustrade: faint cool tint with the city's glow through it
      for (let i = 0; i < n; i++) {
        const x0 = i * 16 + 2, gw = 14;
        for (let y = top + 3; y < base; y++) {
          const t = (y - top) / (base - top);
          c.fillStyle = t < 0.5 ? 'rgba(120,150,230,0.06)' : `rgba(${t > 0.8 ? 255 : 120},${t > 0.8 ? 90 : 190},${t > 0.8 ? 190 : 255},${(0.05 + t * 0.07).toFixed(3)})`;
          c.fillRect(x0, y, gw, 1);
        }
        for (let y = top + 3; y < base; y++) {
          const x = x0 + 3 + Math.round((y - top) * 0.45) - 3;
          if (x >= x0 && x < x0 + gw) { c.fillStyle = 'rgba(220,235,255,0.14)'; c.fillRect(x, y, 2, 1); }
        }
        staticBeads(c, x0 + 1, x0 + gw - 1, top + 4, base - 1, i * 9 + 3, 5);
      }
      // base channel
      R(c, 0, base, W, 4, mix(STEEL, STEEL_DK, 0.35)); R(c, 0, base, W, 1, mix(STEEL, '#ffffff', 0.3)); R(c, 0, H - 1, W, 1, shade(STEEL_DK, -0.5));
      // posts
      for (let i = 0; i <= n; i++) {
        const x = Math.min(W - 2, Math.max(0, i * 16 - 1));
        R(c, x, top, 2, base - top, STEEL); R(c, x, top, 1, base - top, mix(STEEL, '#ffffff', 0.35)); R(c, x + 1, top, 1, base - top, STEEL_DK);
      }
      // top rail
      R(c, 0, top - 1, W, 3, STEEL); R(c, 0, top - 1, W, 1, mix(STEEL, '#ffffff', 0.5)); R(c, 0, top + 1, W, 1, STEEL_DK);
      // raindrops on the rail
      for (let i = 0; i < n * 3; i++) { const x = (hash2(i, 5, 88) % (W - 2)) + 1; P(c, x, top - 1, 'rgba(255,255,255,0.9)'); P(c, x, top, 'rgba(160,200,255,0.8)'); }
      // soft pink/cyan edge glow along the channel from the city below
      for (let x = 0; x < W; x++) if (((x >> 2) & 1) === 0) P(c, x, base - 1, x % 8 < 4 ? 'rgba(255,90,190,0.22)' : 'rgba(40,220,255,0.2)');
    },
    anim(c, W, _H, _f, _v, tick) {
      // a bead swells under the rail and drips
      const n = Math.max(1, Math.round(W / 16));
      for (let i = 0; i < n; i++) {
        const per = 150 + (hash2(i, 2, 5) % 100), t = (Math.floor(tick) + hash2(i, 1, 5) % per) % per;
        const x = i * 16 + 4 + (hash2(i, 3, 5) % 8);
        if (t < 70) { c.fillStyle = 'rgba(210,230,255,0.85)'; c.fillRect(x, -9, 1, 1 + (t > 40 ? 1 : 0)); }
        else if (t < 82) { c.fillStyle = 'rgba(210,230,255,0.7)'; c.fillRect(x, -8 + (t - 70), 1, 2); }
      }
    },
  },
  floorLamp: {
    rise: () => 36, variants: 2,
    draw(c, W, H, _f, v) {
      const cx = 8;
      groundShadow(c, 3, H - 1, 11);
      // weighted base
      R(c, cx - 4, H - 3, 9, 2, WARM.bronze); R(c, cx - 4, H - 3, 9, 1, WARM.bronzeHi); R(c, cx - 3, H - 4, 7, 1, shade(WARM.bronze, 0.1));
      const shadeCol = WARM.cream;
      if (v === 0) {
        // arc lamp: stem rises, bends to the right, shade hangs
        R(c, cx - 1, -18, 2, H - 21, WARM.brass); R(c, cx - 1, -18, 1, H - 21, mix(WARM.brass, '#fff', 0.3));
        line(c, cx, -18, cx + 2, -23, WARM.brass); line(c, cx + 2, -23, cx + 6, -25, WARM.brass); line(c, cx + 6, -25, cx + 9, -23, WARM.brass);
        line(c, cx + 1, -18, cx + 3, -23, shade(WARM.brass, -0.25));
        R(c, cx + 9, -23, 1, 3, WARM.brass);
        // drum shade (hangs lower right), glowing
        R(c, cx + 4, -20, 9, 7, shade(shadeCol, -0.1)); R(c, cx + 5, -19, 7, 5, WARM.lampHi); R(c, cx + 6, -18, 5, 3, '#fff3d0');
        R(c, cx + 4, -20, 9, 1, WARM.lamp); R(c, cx + 4, -14, 9, 1, WARM.lamp); R(c, cx + 4, -20, 1, 7, WARM.lamp); R(c, cx + 12, -20, 1, 7, WARM.ember);
      } else {
        // tripod lamp: three legs and a wide conical shade
        line(c, cx, -2, cx - 5, H - 4, WARM.bronze); line(c, cx, -2, cx + 5, H - 4, WARM.bronze); R(c, cx, -2, 1, H - 4, WARM.bronzeHi);
        R(c, cx - 1, -6, 3, 4, WARM.bronze);
        for (let y = 0; y < 9; y++) { const hw = 3 + Math.round(y * 0.75); R(c, cx - hw, -17 + y, hw * 2 + 1, 1, y === 0 ? WARM.lamp : y > 6 ? WARM.lamp : y < 4 ? '#fff3d0' : WARM.lampHi); }
        R(c, cx - 3, -17, 7, 1, shade(shadeCol, -0.05));
        R(c, cx - 9, -9, 19, 1, WARM.ember);
      }
    },
    anim(c, _W, _H, _f, v, tick) {
      const p = 0.9 + 0.1 * Math.sin(tick * 0.03);
      const sx = v === 0 ? 14 : 8, sy = v === 0 ? -16 : -12;
      for (let k = 4; k >= 1; k--) { c.fillStyle = `rgba(255,190,100,${(0.07 * p * (5 - k) / 4).toFixed(3)})`; c.fillRect(sx - 5 - k, sy - 4 - k, 10 + k * 2, 8 + k * 2); }
    },
  },
  bookshelf: {
    rise: () => 26, variants: 3,
    draw(c, W, H, _f, v) {
      const frame = mix(WARM.honeyDk, WARM.walnut, 0.4), board = WARM.honey;
      const top = -26;
      groundShadow(c, 0, H, W);
      R(c, 0, top, W, 3, board); R(c, 0, top, W, 1, WARM.honeyHi);
      R(c, 0, top + 3, W, H - top - 3, shade(frame, -0.45));
      R(c, 0, top + 3, 2, H - top - 3, frame); R(c, W - 2, top + 3, 2, H - top - 3, shade(frame, -0.2));
      R(c, 0, top + 3, 1, H - top - 3, shade(frame, 0.12));
      const comps = [[-23, -12], [-10, 1], [3, H - 4]] as const;
      const spine = [WARM.terracotta, WARM.sage, WARM.cream, '#c79a3a', '#3a4a5a', WARM.olive, '#8a4a3a', '#d8c6a0', '#5a6a4a', '#9a5a6a'];
      comps.forEach(([cy0, cy1], ci) => {
        const ch = cy1 - cy0;
        let x = 2, k = 0;
        while (x < W - 3) {
          const hv = hash2(ci * 7 + k, v, 23); k++;
          const kind = hv % 11;
          if (ci === 0 && x > W - 11 && v !== 1) { // plant in a pot
            const px = x + 1;
            R(c, px, cy1 - 4, 6, 4, WARM.terracotta); R(c, px, cy1 - 4, 6, 1, shade(WARM.terracotta, 0.2)); R(c, px + 5, cy1 - 3, 1, 3, shade(WARM.terracotta, -0.25));
            for (const [dx, dy, lw] of [[0, -8, 2], [2, -10, 2], [4, -7, 2], [1, -6, 2], [3, -8, 1]] as const) { R(c, px + dx, cy1 + dy, lw, 4, hv & 1 ? WARM.sage : WARM.olive); P(c, px + dx, cy1 + dy, shade(WARM.sage, 0.2)); }
            x = W; break;
          }
          if (ci === 1 && x > 4 && x < W - 14 && (v === 0 || v === 2) && !(hv & 1) && k > 2) { // framed die photo
            const fx = x + 1, fy = cy1 - 9;
            R(c, fx, fy, 9, 9, WARM.brass); R(c, fx, fy, 9, 1, mix(WARM.brass, '#fff', 0.3)); R(c, fx + 1, fy + 1, 7, 7, '#10241c');
            R(c, fx + 2, fy + 2, 5, 5, PAL.si3); R(c, fx + 3, fy + 3, 3, 3, PAL.si4); P(c, fx + 4, fy + 4, PAL.auHi);
            for (let q = 2; q <= 6; q += 2) { P(c, fx + q, fy + 1, PAL.au); P(c, fx + q, fy + 7, PAL.au); P(c, fx + 1, fy + q, PAL.au); P(c, fx + 7, fy + q, PAL.au); }
            x += 11; continue;
          }
          if (kind === 0 || kind === 1) { // binder: wider, with a label
            const bw = 4, bh = Math.min(ch - 1, 9);
            const col = kind ? '#4a5a6a' : WARM.terracotta;
            R(c, x, cy1 - bh, bw, bh, col); R(c, x, cy1 - bh, 1, bh, shade(col, 0.15)); R(c, x + 1, cy1 - bh + 2, 2, 3, WARM.cream); P(c, x + 1, cy1 - bh + 3, '#7a5a3a');
            x += bw + 1;
          } else if (kind === 2 && x < W - 8) { // a leaning book
            const bh = Math.min(ch - 1, 8), col = spine[hv % spine.length]!;
            for (let yy = 0; yy < bh; yy++) R(c, x + (yy >> 2), cy1 - 1 - yy, 2, 1, col);
            x += 5;
          } else if (kind === 3 && ci === 2) { x += 3; } // gap
          else {
            const bw = 2 + (hv >>> 4) % 2, bh = Math.min(ch - 1, 6 + (hv >>> 7) % 4), col = spine[(hv >>> 3) % spine.length]!;
            R(c, x, cy1 - bh, bw, bh, col); R(c, x, cy1 - bh, 1, bh, shade(col, 0.16)); R(c, x + bw - 1, cy1 - bh, 1, bh, shade(col, -0.2));
            if ((hv >>> 11) & 1) R(c, x, cy1 - bh + 2, bw, 1, shade(col, 0.3));
            x += bw;
          }
        }
        R(c, 2, cy1, W - 4, 1, board); R(c, 2, cy1 + 1, W - 4, 1, shade(frame, -0.3));
      });
      R(c, 0, H - 3, W, 3, frame); R(c, 0, H - 3, W, 1, shade(frame, 0.2));
    },
  },
  kitchenette: {
    rise: () => 28, variants: 2,
    draw(c, W, H, _f, v) {
      groundShadow(c, 0, H, W);
      const cab = v ? WARM.sage : WARM.cream, cabDk = shade(cab, -0.22);
      const stone = '#d8cdb4';
      // backsplash tiles
      R(c, 0, -13, W, 13, mix(WARM.cream, WARM.linen, 0.4));
      for (let y = -13; y < 0; y += 4) R(c, 0, y + 3, W, 1, shade(WARM.linen, -0.12));
      for (let r = 0, y = -13; y < 0; y += 4, r++) for (let x = (r & 1) * 4; x < W; x += 8) R(c, x, y, 1, 4, shade(WARM.linen, -0.12));
      // upper cabinet with LED strip under it
      R(c, 0, -28, W, 14, shade(cab, -0.05)); R(c, 0, -28, W, 1, shade(cab, 0.2)); R(c, 0, -15, W, 2, cabDk);
      for (let x = 0; x < W; x += 16) { R(c, x + 1, -26, 14, 10, shade(cab, 0.03)); R(c, x + 1, -26, 14, 1, shade(cab, 0.18)); R(c, x + 1, -17, 14, 1, cabDk); R(c, x + 7 + (x / 16 & 1 ? 4 : -2), -23, 1, 4, WARM.brass); }
      R(c, 2, -14, W - 4, 1, '#fff0c0');
      // counter top face and front
      const th = 7;
      R(c, 0, 0, W, th, stone); R(c, 0, 0, W, 1, '#f0e6d0'); R(c, 0, th - 1, W, 1, shade(stone, -0.15));
      R(c, 0, th, W, H - th - 1, cab); R(c, 0, th, W, 1, cabDk);
      for (let x = 0; x < W; x += 16) { R(c, x + 1, th + 2, 14, H - th - 5, shade(cab, 0.05)); R(c, x + 1, th + 2, 14, 1, shade(cab, 0.2)); R(c, x + 6, th + 3, 4, 1, WARM.brass); R(c, x + 15, th, 1, H - th - 1, cabDk); }
      R(c, 0, H - 2, W, 2, WARM.bronze);
      // sink basin and tap
      const sx = Math.min(W - 14, 3);
      R(c, sx, 2, 11, 4, STEEL_DK); R(c, sx + 1, 3, 9, 2, mix(STEEL, STEEL_DK, 0.5)); R(c, sx + 1, 3, 9, 1, mix(STEEL, '#fff', 0.2));
      R(c, sx + 5, -4, 1, 5, STEEL); R(c, sx + 5, -5, 3, 1, STEEL); R(c, sx + 7, -4, 1, 2, mix(STEEL, '#fff', 0.3));
      // kettle
      const kx = W - 12;
      R(c, kx, 0, 6, 5, '#aab2c8'); R(c, kx, 0, 6, 1, '#e8ecf8'); R(c, kx + 5, 1, 1, 4, '#6a7290'); R(c, kx + 1, -2, 4, 2, '#8a92ac'); R(c, kx + 2, -3, 2, 1, WARM.bronze);
      R(c, kx - 2, 1, 2, 1, '#8a92ac'); R(c, kx + 6, 0, 1, 4, WARM.bronze);
      // mugs
      R(c, W - 5, 1, 3, 3, WARM.terracotta); P(c, W - 2, 2, WARM.terracotta); R(c, W - 5, 1, 3, 1, shade(WARM.terracotta, 0.25));
      if (W >= 32) { R(c, kx - 9, 2, 3, 3, WARM.cream); P(c, kx - 6, 3, WARM.cream); R(c, kx - 9, 2, 3, 1, '#fff'); R(c, kx - 14, 3, 3, 2, WARM.olive); }
    },
    anim(c, W, _H, _f, _v, tick) {
      // LED under-cabinet glow and kettle steam
      for (let k = 4; k >= 1; k--) { c.fillStyle = `rgba(255,225,160,${(0.05 * (5 - k)).toFixed(3)})`; c.fillRect(0, -13, W, k); }
      const kx = W - 12;
      for (let i = 0; i < 3; i++) {
        const t = ((Math.floor(tick) + i * 24) % 72) / 72;
        c.fillStyle = `rgba(235,245,255,${(0.5 * (1 - t)).toFixed(3)})`;
        c.fillRect(kx + 3 + Math.round(Math.sin(t * 6 + i) * 1.5), Math.round(-5 - t * 9), 1, 1);
      }
    },
  },
  patioTable: {
    rise: () => 8,
    draw(c, W, H) {
      const cx = 8;
      groundShadow(c, 2, H - 1, 12);
      R(c, cx - 4, H - 3, 9, 2, STEEL_DK); R(c, cx - 4, H - 3, 9, 1, STEEL); // foot
      R(c, cx - 1, 1, 2, H - 4, STEEL_DK); R(c, cx - 1, 1, 1, H - 4, STEEL);
      // round top as a flattened disc
      for (let y = -6; y <= 1; y++) { const hw = Math.round(7 * Math.sqrt(Math.max(0, 1 - ((y + 2.5) / 4.2) ** 2))); R(c, cx - hw, y + 0, hw * 2, 1, y < -3 ? mix(STEEL, '#fff', 0.15) : STEEL_DK); }
      R(c, cx - 5, -2, 10, 1, shade(STEEL_DK, -0.3));
      // wet sheen: neon reflections and a puddle highlight
      R(c, cx - 3, -5, 4, 1, 'rgba(190,215,255,0.5)'); R(c, cx + 1, -4, 3, 1, 'rgba(255,90,190,0.5)'); R(c, cx - 4, -3, 2, 1, 'rgba(40,220,255,0.5)');
      P(c, cx + 3, -5, '#fff'); P(c, cx - 2, -3, '#fff');
    },
  },
  patioChair: {
    rise: () => 10, facings: true,
    draw(c, _W, H, f) {
      groundShadow(c, 3, H - 1, 10);
      const m = STEEL_DK, mh = STEEL;
      const seat = () => { // seat disc
        for (let y = 0; y < 5; y++) { const hw = [3, 5, 5, 5, 3][y]!; R(c, 8 - hw, 4 + y, hw * 2, 1, y === 0 ? mh : y === 4 ? shade(m, -0.3) : m); }
        R(c, 5, 5, 6, 1, 'rgba(190,215,255,0.3)');
      };
      const legs = () => { for (const x of [4, 7, 11]) R(c, x, H - 7, 1, 6, m); P(c, 4, H - 7, mh); };
      if (f === 'down') { // facing the viewer: back behind the seat
        R(c, 4, -6, 8, 1, mh); R(c, 3, -5, 1, 9, m); R(c, 12, -5, 1, 9, m);
        for (let x = 5; x < 12; x += 2) R(c, x, -5, 1, 8, shade(m, 0.1)); R(c, 4, -2, 8, 1, m);
        legs(); seat();
      } else if (f === 'up') { // facing away: we see the back over the seat
        legs(); seat();
        R(c, 3, -6, 10, 1, mh); R(c, 3, -5, 10, 10, 'rgba(60,70,110,0.55)');
        for (let x = 4; x < 13; x += 2) R(c, x, -5, 1, 10, m); R(c, 3, -5, 1, 10, m); R(c, 12, -5, 1, 10, m); R(c, 3, 4, 10, 1, m);
      } else {
        const d = f === 'right' ? 1 : -1, X = (x: number) => (d > 0 ? x : 15 - x);
        legs(); seat();
        for (let y = -6; y < 4; y++) R(c, X(2) - (d < 0 ? 0 : 0), y, 1, 1, m);
        R(c, d > 0 ? 2 : 12, -6, 2, 10, m); R(c, d > 0 ? 2 : 12, -6, 2, 1, mh);
        R(c, d > 0 ? 4 : 8, -4, 4, 1, shade(m, 0.1)); R(c, d > 0 ? 4 : 8, 0, 4, 1, shade(m, 0.1));
      }
      P(c, 7, 5, '#fff'); // wet glint
    },
  },
  planter: {
    rise: () => 12, variants: 3,
    draw(c, W, H, _f, v) {
      groundShadow(c, 0, H - 1, W);
      const box = mix(WARM.walnut, NIGHT.deck, 0.35);
      R(c, 0, 6, W, H - 7, box); R(c, 0, 6, W, 1, shade(box, 0.28)); R(c, 0, H - 2, W, 1, shade(box, -0.35));
      for (let x = 4; x < W - 2; x += 5) R(c, x, 8, 1, H - 11, shade(box, -0.2));
      R(c, 0, 6, 1, H - 7, shade(box, 0.12)); R(c, W - 1, 6, 1, H - 7, shade(box, -0.2));
      R(c, 1, 4, W - 2, 3, mix(WARM.walnut, '#000', 0.4)); // soil
      // foliage clumps
      const greens = [WARM.olive, WARM.sage, WARM.moss, shade(WARM.sage, 0.15)];
      for (let x = 1; x < W - 2; x += 3) {
        const hv = hash2(x, v, 31), hh = 4 + (hv % 6);
        const col = greens[hv % greens.length]!;
        R(c, x, 4 - hh, 3, hh, col); P(c, x, 4 - hh, shade(col, 0.25)); P(c, x + 2, 4 - hh + 1, shade(col, 0.15)); R(c, x + 1, 4 - hh + 2, 1, hh - 2, shade(col, -0.2));
        if (hv % 5 === 0) { P(c, x + 1, 4 - hh - 1, v === 1 ? NIGHT.pinkHi : WARM.cream); }
      }
      // rain beads on leaves
      for (let i = 0; i < W / 3; i++) { const x = 1 + (hash2(i, v, 33) % (W - 2)), y = -4 + (hash2(i, v, 34) % 8); P(c, x, y, 'rgba(210,230,255,0.75)'); }
    },
    anim(c, W, _H, _f, v, tick) {
      for (let i = 0; i < 5; i++) {
        const x = 1 + (hash2(i, v, 35) % (W - 2)), y = -4 + (hash2(i, v, 36) % 7);
        const t = ((Math.floor(tick) + hash2(i, 1, 37) % 120) % 120);
        if (t < 8) { c.fillStyle = 'rgba(255,255,255,0.95)'; c.fillRect(x, y, 1, 1); }
      }
    },
  },
  stringLights: {
    rise: () => 6,
    draw(c, W) {
      const scal = W <= 32 ? W : 32;
      const wire = 'rgba(40,30,28,0.95)';
      const sag = (t: number) => Math.round(4 * 4 * t * (1 - t) * (W <= 32 ? 1 : 0.9));
      for (let s0 = 0; s0 < W; s0 += scal) {
        const len = Math.min(scal, W - s0);
        for (let x = 0; x < len; x++) P(c, s0 + x, -2 + sag(x / len), wire);
        R(c, s0, -4, 1, 3, WARM.bronze);
      }
      R(c, W - 1, -4, 1, 3, WARM.bronze);
      for (let s0 = 0; s0 < W; s0 += scal) {
        const len = Math.min(scal, W - s0);
        for (let x = 3; x < len - 1; x += 5) {
          const y = -2 + sag(x / len);
          P(c, s0 + x, y + 1, '#2a2018'); R(c, s0 + x, y + 2, 2, 2, '#ffe2a0'); P(c, s0 + x, y + 2, '#fff8e0');
        }
      }
    },
    anim(c, W, _H, _f, _v, tick) {
      const scal = W <= 32 ? W : 32;
      const sag = (t: number) => Math.round(4 * 4 * t * (1 - t) * (W <= 32 ? 1 : 0.9));
      let i = 0;
      for (let s0 = 0; s0 < W; s0 += scal) {
        const len = Math.min(scal, W - s0);
        for (let x = 3; x < len - 1; x += 5, i++) {
          const y = -2 + sag(x / len);
          const tw = 0.55 + 0.45 * Math.sin(tick * 0.045 + i * 1.9) * Math.sin(tick * 0.013 + i);
          c.fillStyle = `rgba(255,190,100,${(0.1 + 0.15 * tw).toFixed(3)})`; c.fillRect(s0 + x - 2, y, 6, 6);
          c.fillStyle = `rgba(255,215,140,${(0.12 + 0.18 * tw).toFixed(3)})`; c.fillRect(s0 + x - 1, y + 1, 4, 4);
          c.fillStyle = `rgba(255,248,224,${(0.4 + 0.5 * tw).toFixed(3)})`; c.fillRect(s0 + x, y + 2, 2, 2);
        }
      }
    },
  },
  neonSign: {
    rise: () => 6, variants: 3,
    draw(c, W, H, _f, v) {
      const cx = Math.floor(W / 2), cy = Math.floor(H / 2) - 2;
      const col = v === 1 ? NIGHT.cyan : v === 2 ? NIGHT.amber : NIGHT.pink;
      const inner = v === 1 ? NIGHT.pink : NIGHT.cyan;
      const core = mix(col, '#ffffff', 0.55);
      // soft halo on the wall
      for (let k = 6; k >= 1; k--) {
        c.fillStyle = alpha(col, 0.05 + (6 - k) * 0.012);
        c.fillRect(cx - 7 - k, cy - 6 - k, 14 + k * 2, 12 + k * 2);
      }
      const tube = (x: number, y: number, w: number, h: number) => { R(c, x, y, w, h, col); if (w > h) R(c, x, y, w, 1, core); else R(c, x, y, 1, h, core); };
      if (v !== 1) {
        // chip outline with pins and an inner die
        tube(cx - 6, cy - 5, 13, 1); tube(cx - 6, cy + 5, 13, 1); tube(cx - 6, cy - 5, 1, 11); tube(cx + 6, cy - 5, 1, 11);
        for (let k = -3; k <= 3; k += 3) { R(c, cx - 8, cy + k, 2, 1, col); R(c, cx + 7, cy + k, 2, 1, col); R(c, cx + k, cy - 7, 1, 2, col); R(c, cx + k, cy + 6, 1, 2, col); }
        R(c, cx - 3, cy - 2, 7, 1, inner); R(c, cx - 3, cy + 2, 7, 1, inner); R(c, cx - 3, cy - 2, 1, 5, inner); R(c, cx + 3, cy - 2, 1, 5, inner);
        P(c, cx, cy, mix(inner, '#fff', 0.6));
      } else {
        // wafer: circle with a flat, die grid and a cross mark
        for (let a = 0; a < 72; a++) { const t = a / 72 * Math.PI * 2; const x = Math.round(cx + Math.cos(t) * 7), y = Math.round(cy + Math.sin(t) * 7); if (!(Math.cos(t) < -0.8 && Math.abs(Math.sin(t)) < 0.6)) { P(c, x, y, col); } }
        R(c, cx - 7, cy - 3, 1, 7, col);
        for (let k = -3; k <= 3; k += 3) { R(c, cx - 4, cy + k, 9, 1, inner); R(c, cx + k, cy - 4, 1, 9, inner); }
        P(c, cx, cy, '#fff');
      }
      // standoffs
      P(c, cx - 9, cy - 8, '#3a3f5c'); P(c, cx + 9, cy - 8, '#3a3f5c');
    },
    anim(c, W, H, _f, v, tick) {
      const cx = Math.floor(W / 2), cy = Math.floor(H / 2) - 2;
      const col = v === 1 ? NIGHT.cyan : v === 2 ? NIGHT.amber : NIGHT.pink;
      const p = 0.5 + 0.5 * Math.sin(tick * 0.07);
      c.fillStyle = alpha(col, 0.04 + 0.04 * p); c.fillRect(cx - 9, cy - 8, 18, 16);
      // hum flicker: a stretch of tubing browns out for a couple of frames, now and then
      const k = Math.floor(tick / 3), hv = hash2(k, v, 9) % 47;
      if (hv < 2) { c.fillStyle = 'rgba(20,10,30,0.55)'; c.fillRect(cx - 6 + hv * 6, cy - 5, 7, 11); }
    },
  },
  beanbag: {
    rise: () => 3, variants: 3,
    draw(c, W, H, _f, v) {
      const body = [mix(WARM.terracotta, WARM.clay, 0.6), '#f0b840', mix(WARM.sage, WARM.lampHi, 0.4)][v]!;
      groundShadow(c, 1, H - 1, 14);
      // slumped sack: wide at the bottom, dented seat on top
      const rows = [[5, 9], [3, 12], [2, 13], [1, 14], [1, 14], [1, 14], [2, 13], [3, 12]];
      rows.forEach(([x0, w], i) => { R(c, x0, 3 + i, w, 1, i < 2 ? shade(body, 0.15) : i > 5 ? shade(body, -0.25) : body); });
      R(c, 5, 3, 6, 2, shade(body, -0.12)); R(c, 6, 4, 4, 1, shade(body, -0.22)); // seat dent
      R(c, 2, 6, 1, 3, shade(body, 0.2)); R(c, 13, 7, 1, 3, shade(body, -0.3));
      for (const [x, y] of [[4, 8], [8, 9], [11, 7]] as const) P(c, x, y, shade(body, -0.28)); // creases
      R(c, 3, 5, 3, 1, shade(body, 0.25)); // highlight
      R(c, 1, 10, 14, 1, shade(body, -0.4));
    },
  },
  turntable: {
    rise: () => 10,
    draw(c, W, H) {
      groundShadow(c, 1, H - 1, W - 2);
      const wood = WARM.honeyDk, woodHi = WARM.honey;
      // low sideboard: top, front with sliding doors, legs
      R(c, 0, 3, W, 3, woodHi); R(c, 0, 3, W, 1, WARM.honeyHi);
      R(c, 0, 6, W, 6, wood); R(c, 0, 6, W, 1, shade(wood, -0.3));
      for (let x = 2; x < W - 2; x += 14) { R(c, x, 7, 12, 4, shade(wood, 0.08)); R(c, x, 7, 12, 1, shade(wood, 0.2)); R(c, x + 5, 8, 2, 1, WARM.brass); }
      R(c, 1, 12, 2, 3, WARM.bronze); R(c, W - 3, 12, 2, 3, WARM.bronze);
      // player: plinth, platter, vinyl, tonearm
      R(c, 2, -5, 18, 9, '#2a1e18'); R(c, 2, -5, 18, 1, WARM.bronzeHi); R(c, 2, 3, 18, 1, shade('#2a1e18', -0.4));
      R(c, 4, -4, 13, 7, '#18120f');
      for (let y = -4; y < 3; y++) { const hw = Math.round(6.5 * Math.sqrt(Math.max(0, 1 - ((y + 0.5) / 3.6) ** 2))); R(c, 10 - hw, y, hw * 2 + 1, 1, '#0c0a0c'); }
      R(c, 8, -1, 5, 2, WARM.terracotta); P(c, 10, -1, WARM.cream);
      // tonearm
      R(c, 18, -4, 2, 2, STEEL); line(c, 18, -3, 13, 1, mix(STEEL, '#fff', 0.2)); R(c, 12, 1, 2, 1, STEEL_DK);
      R(c, 15, 3, 3, 1, WARM.brass); // knob
      // a stack of records and a small plant on the right
      if (W >= 32) {
        R(c, 22, -3, 7, 1, '#1a1214'); R(c, 22, -2, 7, 1, WARM.cream); R(c, 22, -1, 7, 4, '#1a1214'); R(c, 22, -1, 7, 1, shade('#1a1214', 0.2)); R(c, 23, 0, 5, 2, WARM.terracotta);
      }
    },
    anim(c, _W, _H, _f, _v, tick) {
      // the platter turns: a sheen sweeps around the record, the label dot circles
      const a = tick * 0.05;
      for (let r = 3; r <= 6; r++) {
        const x = Math.round(10 + Math.cos(a) * r), y = Math.round(-0.5 + Math.sin(a) * r * 0.5);
        c.fillStyle = 'rgba(190,200,240,0.45)'; c.fillRect(x, y, 1, 1);
        const x2 = Math.round(10 - Math.cos(a) * r), y2 = Math.round(-0.5 - Math.sin(a) * r * 0.5);
        c.fillStyle = 'rgba(190,200,240,0.22)'; c.fillRect(x2, y2, 1, 1);
      }
      c.fillStyle = WARM.cream; c.fillRect(Math.round(10 + Math.cos(a * 1.0) * 1.5), Math.round(-0.5 + Math.sin(a) * 0.8), 1, 1);
      // power LED
      c.fillStyle = Math.floor(tick / 40) & 1 ? '#ff6a4a' : '#ffb35a'; c.fillRect(3, 2, 1, 1);
    },
  },
};


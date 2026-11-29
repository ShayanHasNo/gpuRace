/** Reusable equipment pieces: monitors, keyboards, screens. */
import { PAL, T, shade, mix, alpha, canvas, R, P, noise, hash2, type Ctx } from './util';

export const COL = {
  m1: PAL.volt2, m2: PAL.heat2, m3: PAL.si3, ink: PAL.ink1,
  block: [PAL.si3, PAL.volt2, mix(PAL.au, PAL.cu2, 0.4), PAL.violet, PAL.teal, mix(PAL.magenta, PAL.cu2, 0.5), PAL.si4, PAL.volt3],
};

/** Monitor body with bezel; screen interior is (x+1,y+1,w-2,h-2). Stand below. */
export function monitorFront(c: Ctx, x: number, y: number, w: number, h: number): void {
  R(c, x + Math.floor(w / 2) - 3, y + h + 1, 6, 1, T.caseDk); // base
  R(c, x + Math.floor(w / 2) - 1, y + h, 2, 1, T.case);
  R(c, x, y, w, h, T.case);
  R(c, x, y, w, 1, shade(T.case, 0.18));
  R(c, x, y + h - 1, w, 1, shade(T.case, -0.3));
  R(c, x + 1, y + 1, w - 2, h - 3, T.screenOff);
  P(c, x + w - 3, y + h - 2, PAL.good); // power LED
}
export function monitorBack(c: Ctx, x: number, y: number, w: number, h: number): void {
  R(c, x + Math.floor(w / 2) - 3, y + h + 1, 6, 1, T.caseDk);
  R(c, x + Math.floor(w / 2) - 1, y + h - 1, 2, 2, T.case);
  R(c, x, y, w, h, mix(T.case, PAL.ink0, 0.35));
  R(c, x, y, w, 1, shade(T.case, 0.2));
  R(c, x, y + h - 1, w, 1, shade(T.case, -0.3));
  R(c, x + 1, y + 1, 1, h - 2, shade(T.case, 0.1));
  R(c, x + Math.floor(w / 2) - 2, y + Math.floor(h / 2) - 2, 4, 4, shade(T.case, -0.12)); // VESA plate
  R(c, x + w - 4, y + 2, 2, 1, shade(T.case, 0.22));
}

export function keyboard(c: Ctx, x: number, y: number, w: number): void {
  R(c, x, y, w, 3, mix(PAL.ink2, PAL.ink1, 0.4));
  R(c, x, y + 2, w, 1, mix(PAL.ink1, PAL.ink0, 0.5));
  for (let i = 1; i < w - 1; i += 2) { P(c, x + i, y, PAL.ink3); P(c, x + i, y + 1, shade(PAL.ink2, 0.12)); }
}
export function mouse(c: Ctx, x: number, y: number): void {
  R(c, x, y, 2, 3, PAL.ink3); P(c, x, y + 2, PAL.ink2); P(c, x + 1, y, shade(PAL.ink3, 0.15));
}

// ---- screen contents -----------------------------------------------------
const spriteCache = new Map<string, HTMLCanvasElement>();
function cached(key: string, w: number, h: number, draw: (c: Ctx) => void): HTMLCanvasElement {
  let s = spriteCache.get(key);
  if (!s) { const { cv, c } = canvas(w, h); draw(c); s = cv; spriteCache.set(key, s); }
  return s;
}

function partition(c: Ctx, x: number, y: number, w: number, h: number, seed: number, depth: number, lit: number): void {
  if ((w < 5 && h < 5) || depth > 3 || (depth > 0 && noise(x, y, seed) < 0.18)) {
    const col = COL.block[(hash2(x, y, seed) >>> 4) % COL.block.length]!;
    R(c, x, y, w, h, mix(PAL.bg0, col, lit));
    if (w > 3 && h > 3) R(c, x + 1, y + 1, w - 2, 1, mix(PAL.bg0, col, lit * 1.25));
    return;
  }
  const horiz = w >= h ? noise(x, y, seed + 1) < 0.7 : noise(x, y, seed + 1) < 0.3;
  if (horiz) {
    const s = Math.max(2, Math.min(w - 2, Math.round(w * (0.35 + noise(x, y, seed + 2) * 0.3))));
    partition(c, x, y, s - 1, h, seed, depth + 1, lit); partition(c, x + s, y, w - s, h, seed, depth + 1, lit);
  } else {
    const s = Math.max(2, Math.min(h - 2, Math.round(h * (0.35 + noise(x, y, seed + 3) * 0.3))));
    partition(c, x, y, w, s - 1, seed, depth + 1, lit); partition(c, x, y + s, w, h - s, seed, depth + 1, lit);
  }
}

/** Chip floorplan on a monitor; `active` brightens it and moves a selection box. */
export function screenFloorplan(c: Ctx, x: number, y: number, w: number, h: number, seed: number, active: boolean, tick: number): void {
  const spr = cached(`fp:${w}:${h}:${seed}:${active ? 1 : 0}`, w, h, (cc) => {
    R(cc, 0, 0, w, h, mix(PAL.bg0, PAL.volt0, 0.4));
    partition(cc, 1, 1, w - 2, h - 2, seed, 0, active ? 0.62 : 0.2);
  });
  c.drawImage(spr, x, y);
  if (active) {
    const n = Math.floor(tick / 50);
    const bx = 1 + (hash2(n, seed, 3) % Math.max(1, w - 6)), by = 1 + (hash2(n, seed, 4) % Math.max(1, h - 5));
    c.strokeStyle = alpha(PAL.au, 0.8); c.lineWidth = 1;
    c.strokeRect(x + bx + 0.5, y + by + 0.5, 4, 3);
  }
}

export function screenCode(c: Ctx, x: number, y: number, w: number, h: number, seed: number, active: boolean, tick: number): void {
  const period = 12;
  const spr = cached(`code:${w}:${h}:${seed}`, w, period + h, (cc) => {
    R(cc, 0, 0, w, period + h, mix(PAL.bg0, PAL.volt0, 0.45));
    const toks = [PAL.violet, PAL.au, PAL.volt4, PAL.ink2, PAL.si4, PAL.teal];
    for (let r = 0; r * 2 < period + h; r++) {
      const hr = r % (period / 2);
      let px = 1 + (hash2(hr, seed, 5) % 3);
      const nt = 2 + (hash2(hr, seed, 6) % 3);
      for (let t = 0; t < nt && px < w - 2; t++) {
        const len = 2 + (hash2(hr * 7 + t, seed, 7) % 5);
        const col = toks[hash2(hr * 7 + t, seed, 8) % toks.length]!;
        R(cc, px, 1 + r * 2, Math.min(len, w - 1 - px), 1, active ? mix(PAL.bg0, col, 0.75) : mix(PAL.bg0, col, 0.22));
        px += len + 1;
      }
    }
  });
  const off = active ? Math.floor(tick / 10) % period : 0;
  c.drawImage(spr, 0, off, w, h, x, y, w, h);
  if (active && (tick >> 5) & 1) R(c, x + 1 + ((tick >> 6) % 3), y + h - 2, 1, 1, PAL.ink4);
}

/** Moving bars (benchmark throughput). */
export function screenBars(c: Ctx, x: number, y: number, w: number, h: number, seed: number, active: boolean, tick: number): void {
  R(c, x, y, w, h, mix(PAL.bg0, PAL.volt0, 0.5));
  R(c, x, y + h - 1, w, 1, alpha(PAL.volt2, 0.5));
  const n = Math.floor((w - 1) / 2);
  for (let i = 0; i < n; i++) {
    let v: number;
    if (active) {
      const t = tick / 14 + i * 0.9;
      const a = noise(Math.floor(t), i, seed), b = noise(Math.floor(t) + 1, i, seed);
      v = a + (b - a) * (t - Math.floor(t));
      v = 0.25 + v * 0.7;
    } else v = 0.1 + noise(i, seed, 2) * 0.12;
    const bh = Math.max(1, Math.round(v * (h - 2)));
    const col = v > 0.8 ? PAL.au : PAL.si4;
    R(c, x + 1 + i * 2, y + h - 1 - bh, 1, bh, active ? mix(PAL.bg0, col, 0.85) : mix(PAL.bg0, PAL.si4, 0.3));
  }
}

/** Plot with a rising curve and a moving cursor (research terminal). */
export function screenPlot(c: Ctx, x: number, y: number, w: number, h: number, seed: number, active: boolean, tick: number): void {
  const spr = cached(`plot:${w}:${h}:${seed}`, w, h, (cc) => {
    R(cc, 0, 0, w, h, mix(PAL.bg0, PAL.volt0, 0.45));
    for (let gx = 3; gx < w - 1; gx += 4) R(cc, gx, 1, 1, h - 3, alpha(PAL.volt2, 0.25));
    for (let gy = 2; gy < h - 2; gy += 3) R(cc, 2, gy, w - 3, 1, alpha(PAL.volt2, 0.25));
    R(cc, 2, 1, 1, h - 3, PAL.ink2); R(cc, 2, h - 3, w - 4, 1, PAL.ink2);
    let py = h - 4;
    for (let px = 3; px < w - 2; px++) {
      const t = (px - 3) / (w - 6);
      const yy = Math.round((h - 4) - Math.pow(t, 0.6) * (h - 7) + (noise(px, seed, 3) - 0.5) * 1.6);
      P(cc, px, yy, PAL.au); if (Math.abs(yy - py) > 1) R(cc, px, Math.min(yy, py), 1, Math.abs(yy - py), PAL.au);
      P(cc, px, Math.min(h - 4, yy + 2), alpha(PAL.volt3, 0.7));
      py = yy;
    }
  });
  c.globalAlpha = active ? 1 : 0.4;
  c.drawImage(spr, x, y);
  c.globalAlpha = 1;
  if (active) { const cx = 3 + Math.floor(tick / 6) % (w - 6); R(c, x + cx, y + 1, 1, h - 4, alpha(PAL.tealHi, 0.5)); }
}

export function idleScreen(c: Ctx, x: number, y: number, w: number, h: number): void {
  R(c, x, y, w, h, T.screenOff);
  R(c, x + 1, y + 1, Math.max(1, w - 6), 1, alpha(PAL.volt2, 0.25));
  P(c, x + w - 3, y + h - 2, alpha(PAL.volt3, 0.3));
}

// 3x5 digits (7-seg-ish)
const DIGITS: Record<string, string[]> = {
  '0': ['111', '101', '101', '101', '111'], '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'], '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'], '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'], '7': ['111', '001', '010', '010', '010'],
  '8': ['111', '101', '111', '101', '111'], '9': ['111', '101', '111', '001', '111'],
  '-': ['000', '000', '111', '000', '000'], '.': ['0', '0', '0', '0', '1'],
};
export function digits(c: Ctx, str: string, x: number, y: number, col: string): number {
  c.fillStyle = col;
  for (const ch of str) {
    const g = DIGITS[ch]; if (!g) continue;
    for (let r = 0; r < 5; r++) for (let k = 0; k < g[r]!.length; k++) if (g[r]![k] === '1') c.fillRect(x + k, y + r, 1, 1);
    x += g[0]!.length + 1;
  }
  return x;
}

/** Code-defined sprites: row strings + legend -> offscreen canvas, cache, 9-slice, flip, palette swap. */
import { hex2rgb } from './palette';
import type { Sprite } from './surface';

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w); c.height = Math.max(1, h);
  return c;
}

/** Each char in rows maps to a colour via legend; '.' and ' ' (unless in legend) are transparent. */
export function spriteFromRows(rows: string[], legend: Record<string, string>): Sprite {
  const h = rows.length;
  const w = rows.reduce((m, r) => Math.max(m, r.length), 1);
  const cv = makeCanvas(w, h);
  const ctx = cv.getContext('2d')!;
  for (let y = 0; y < h; y++) {
    const row = rows[y]!;
    for (let x = 0; x < row.length; x++) {
      const col = legend[row[x]!];
      if (!col) continue;
      ctx.fillStyle = col;
      ctx.fillRect(x, y, 1, 1);
    }
  }
  return cv;
}

const cache = new Map<string, Sprite>();
/** Return a cached sprite, building it with `make` the first time. */
export function cachedSprite(key: string, make: () => Sprite): Sprite {
  let s = cache.get(key);
  if (!s) { s = make(); cache.set(key, s); }
  return s;
}
export function clearSpriteCache() { cache.clear(); }
export function spriteCacheSize() { return cache.size; }

/** Build + cache a sprite directly from rows. */
export function cachedRows(key: string, rows: string[], legend: Record<string, string>): Sprite {
  return cachedSprite(key, () => spriteFromRows(rows, legend));
}

export function flipSprite(src: Sprite, horizontal = true, vertical = false): Sprite {
  const cv = makeCanvas(src.width, src.height);
  const ctx = cv.getContext('2d')!;
  ctx.translate(horizontal ? src.width : 0, vertical ? src.height : 0);
  ctx.scale(horizontal ? -1 : 1, vertical ? -1 : 1);
  ctx.drawImage(src, 0, 0);
  return cv;
}

/** Replace colours (hex -> hex) exactly; unmapped pixels are kept. */
export function paletteSwap(src: Sprite, map: Record<string, string>): Sprite {
  const cv = makeCanvas(src.width, src.height);
  const ctx = cv.getContext('2d')!;
  ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, cv.width, cv.height);
  const d = img.data;
  const table = new Map<number, [number, number, number]>();
  for (const [from, to] of Object.entries(map)) {
    const f = hex2rgb(from);
    table.set((f[0] << 16) | (f[1] << 8) | f[2], hex2rgb(to));
  }
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const t = table.get((d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!);
    if (t) { d[i] = t[0]; d[i + 1] = t[1]; d[i + 2] = t[2]; }
  }
  ctx.putImageData(img, 0, 0);
  return cv;
}

export interface NineSlice { sprite: Sprite; left: number; top: number; right: number; bottom: number }

/** Draw a 9-slice sprite stretched to w x h; corners kept, edges and centre tiled (pixel-exact). */
export function drawNineSlice(ctx: CanvasRenderingContext2D, ns: NineSlice, x: number, y: number, w: number, h: number) {
  const { sprite: s, left: l, top: t, right: r, bottom: b } = ns;
  const sw = s.width, sh = s.height;
  const cw = sw - l - r, ch = sh - t - b;
  const mw = w - l - r, mh = h - t - b;
  ctx.imageSmoothingEnabled = false;
  const d = (sx: number, sy: number, sW: number, sH: number, dx: number, dy: number, dW: number, dH: number) => {
    if (sW <= 0 || sH <= 0 || dW <= 0 || dH <= 0) return;
    for (let oy = 0; oy < dH; oy += sH) for (let ox = 0; ox < dW; ox += sW) {
      const tw = Math.min(sW, dW - ox), th = Math.min(sH, dH - oy);
      ctx.drawImage(s, sx, sy, tw, th, dx + ox, dy + oy, tw, th);
    }
  };
  d(0, 0, l, t, x, y, l, t);
  d(sw - r, 0, r, t, x + w - r, y, r, t);
  d(0, sh - b, l, b, x, y + h - b, l, b);
  d(sw - r, sh - b, r, b, x + w - r, y + h - b, r, b);
  d(l, 0, cw, t, x + l, y, mw, t);
  d(l, sh - b, cw, b, x + l, y + h - b, mw, b);
  d(0, t, l, ch, x, y + t, l, mh);
  d(sw - r, t, r, ch, x + w - r, y + t, r, mh);
  d(l, t, cw, ch, x + l, y + t, mw, mh);
}

/** A ready-made 9-slice panel sprite (7x7, 3px corners): bevelled pixel frame. */
export function panelSlice(border: string, fill: string, hi: string, lo: string): NineSlice {
  const key = `panel:${border}:${fill}:${hi}:${lo}`;
  const sprite = cachedRows(key, [
    '..BBB..',
    '.BhhhB.',
    'BhFFFlB',
    'BhFFFlB',
    'BhFFFlB',
    '.BlllB.',
    '..BBB..',
  ], { B: border, F: fill, h: hi, l: lo });
  return { sprite, left: 3, top: 3, right: 3, bottom: 3 };
}

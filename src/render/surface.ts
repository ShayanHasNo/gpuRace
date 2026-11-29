/** PixelSurface: a canvas with fixed logical resolution, integer upscaling and pixel primitives. */

export type Sprite = HTMLCanvasElement;
export type Rect = { x: number; y: number; w: number; h: number };
export type DitherPattern = 'checker' | 'quarter' | 'three-quarter' | 'hlines' | 'vlines' | 'diag' | 'bayer';

export interface BlitOpts {
  flipX?: boolean;
  flipY?: boolean;
  alpha?: number;
  /** Integer scale of the sprite. */
  scale?: number;
}

/** Anything that owns a 2D context (PixelSurface) or is one. */
export type DrawTarget = { ctx: CanvasRenderingContext2D } | CanvasRenderingContext2D;
export function ctxOf(t: DrawTarget): CanvasRenderingContext2D {
  return 'ctx' in t ? t.ctx : t;
}

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** Returns true when pixel (x,y) should show colour B for the given pattern. */
export function ditherAt(pattern: DitherPattern, x: number, y: number, level = 0.5): boolean {
  switch (pattern) {
    case 'checker': return ((x + y) & 1) === 1;
    case 'quarter': return (x & 1) === 1 && (y & 1) === 1;
    case 'three-quarter': return !((x & 1) === 1 && (y & 1) === 1);
    case 'hlines': return (y & 1) === 1;
    case 'vlines': return (x & 1) === 1;
    case 'diag': return ((x + y) & 3) === 0;
    case 'bayer': return BAYER4[(y & 3) * 4 + (x & 3)]! < level * 16;
  }
}

export class PixelSurface {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  scale = 1;
  private ro: ResizeObserver | null = null;
  private onResizeCbs: Array<(scale: number) => void> = [];

  constructor(public container: HTMLElement, public readonly width: number, public readonly height: number, opts: { fit?: boolean; maxScale?: number; fitHeight?: boolean } = {}) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.canvas.style.imageRendering = 'pixelated';
    this.canvas.style.display = 'block';
    this.canvas.style.touchAction = 'none';
    container.appendChild(this.canvas);
    const c = this.canvas.getContext('2d');
    if (!c) throw new Error('2D context unavailable');
    this.ctx = c;
    this.ctx.imageSmoothingEnabled = false;
    this.maxScale = opts.maxScale ?? 16;
    this.fitHeight = opts.fitHeight ?? false;
    this.fit();
    if (opts.fit !== false && typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this.fit());
      this.ro.observe(container);
    }
  }
  private maxScale: number;
  private fitHeight: boolean;

  onResize(cb: (scale: number) => void) { this.onResizeCbs.push(cb); }

  /** Choose the largest integer device-pixel scale that fits the container. */
  fit() {
    const dpr = window.devicePixelRatio || 1;
    const cw = this.container.clientWidth || this.width;
    const ch = this.container.clientHeight || 0;
    let s = Math.floor((cw * dpr) / this.width);
    if (this.fitHeight && ch > 0) s = Math.min(s, Math.floor((ch * dpr) / this.height));
    s = Math.max(1, Math.min(this.maxScale, s));
    this.scale = s / dpr;
    this.canvas.style.width = `${this.width * this.scale}px`;
    this.canvas.style.height = `${this.height * this.scale}px`;
    this.ctx.imageSmoothingEnabled = false;
    for (const cb of this.onResizeCbs) cb(this.scale);
  }

  destroy() { this.ro?.disconnect(); this.canvas.remove(); }

  /** Convert a pointer/mouse event to logical pixel coordinates (floored). */
  toLogical(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return {
      x: Math.floor(((e.clientX - r.left) / r.width) * this.width),
      y: Math.floor(((e.clientY - r.top) / r.height) * this.height),
    };
  }

  clear(color?: string) {
    if (color) { this.ctx.fillStyle = color; this.ctx.fillRect(0, 0, this.width, this.height); }
    else this.ctx.clearRect(0, 0, this.width, this.height);
  }

  px(x: number, y: number, color: string) { this.ctx.fillStyle = color; this.ctx.fillRect(x | 0, y | 0, 1, 1); }

  rect(x: number, y: number, w: number, h: number, color: string) { this.ctx.fillStyle = color; this.ctx.fillRect(x | 0, y | 0, w | 0, h | 0); }

  /** 1px outline rectangle. */
  frame(x: number, y: number, w: number, h: number, color: string, thickness = 1) {
    const c = this.ctx; c.fillStyle = color;
    c.fillRect(x, y, w, thickness);
    c.fillRect(x, y + h - thickness, w, thickness);
    c.fillRect(x, y + thickness, thickness, h - 2 * thickness);
    c.fillRect(x + w - thickness, y + thickness, thickness, h - 2 * thickness);
  }

  /** Bresenham line. */
  line(x0: number, y0: number, x1: number, y1: number, color: string) {
    x0 |= 0; y0 |= 0; x1 |= 0; y1 |= 0;
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    this.ctx.fillStyle = color;
    for (;;) {
      this.ctx.fillRect(x0, y0, 1, 1);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }

  dither(r: Rect, colA: string, colB: string, pattern: DitherPattern = 'checker', level = 0.5) {
    const c = this.ctx;
    c.fillStyle = colA; c.fillRect(r.x, r.y, r.w, r.h);
    c.fillStyle = colB;
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) if (ditherAt(pattern, r.x + x, r.y + y, level)) c.fillRect(r.x + x, r.y + y, 1, 1);
  }

  blit(sprite: Sprite | OffscreenCanvas, x: number, y: number, opts: BlitOpts = {}) {
    const c = this.ctx;
    const s = opts.scale ?? 1;
    const w = sprite.width * s, h = sprite.height * s;
    const prev = c.globalAlpha;
    if (opts.alpha !== undefined) c.globalAlpha = opts.alpha;
    if (opts.flipX || opts.flipY) {
      c.save();
      c.translate(opts.flipX ? x + w : x, opts.flipY ? y + h : y);
      c.scale(opts.flipX ? -1 : 1, opts.flipY ? -1 : 1);
      c.drawImage(sprite, 0, 0, w, h);
      c.restore();
    } else c.drawImage(sprite, x, y, w, h);
    c.globalAlpha = prev;
  }
}

/**
 * The die canvas: pixel-art floorplan with pan / zoom, placement, move, resize, linking,
 * overlays, route highlighting and live animation from the last report.
 *
 * Rendering: one canvas whose backing store is the container size divided by an integer
 * device-pixel scale, so every art pixel is an exact block of device pixels. World pixels
 * are cells * cellPx, as the render layer expects.
 */
import { drawBlock, drawDieBackground, drawLink, linkThickness } from '../../render/blocks';
import { drawText, measureText } from '../../render/font';
import { Fx } from '../../render/fx';
import { drawLegend, drawOverlay } from '../../render/overlay';
import { PAL, coolColor, congestionColor, heatColor } from '../../render/palette';
import { makeCanvas } from '../../render/sprite';
import type { Block, BlockKind, BlockReport, Link, LinkReport } from '../../sim/types';
import { BLOCK_INFO, ZOOMS, findFree, linkKey, rectFree, sameLink, type Editor, type Rect } from './model';

type Ctx = CanvasRenderingContext2D;
type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
type Drag =
  | { kind: 'pan'; sx: number; sy: number; px0: number; py0: number }
  | { kind: 'place'; block: BlockKind; c0: { x: number; y: number }; c1: { x: number; y: number }; moved: boolean; keep: boolean }
  | { kind: 'move'; id: string; offX: number; offY: number; x: number; y: number; moved: boolean }
  | { kind: 'resize'; id: string; handle: Handle; orig: Rect; rect: Rect };

export interface DieViewHooks {
  newBlock(kind: BlockKind, r: Rect): Block | null;
  blockLock(kind: BlockKind): string | null;
  laneCap(): number;
  toast(msg: string, tone?: 'good' | 'warn' | 'bad' | 'info'): void;
}

const HANDLE_CURSOR: Record<Handle, string> = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' };

const OVERLAY_INFO = {
  temp: { label: 'TEMP C', ramp: heatColor },
  power: { label: 'W / CELL', ramp: heatColor },
  voltage: { label: 'SUPPLY V', ramp: coolColor },
  congestion: { label: 'ROUTING USE', ramp: congestionColor },
} as const;

let hatch: HTMLCanvasElement | null = null;
function hatchSprite(): HTMLCanvasElement {
  if (hatch) return hatch;
  hatch = makeCanvas(4, 4);
  const c = hatch.getContext('2d')!;
  c.fillStyle = PAL.bad;
  for (let i = 0; i < 4; i++) c.fillRect(i, 3 - i, 1, 1);
  return hatch;
}

export class DieView {
  readonly el: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  private ctx: Ctx;
  private W = 1;
  private H = 1;
  private s = 2;
  private dpr = 1;
  private panX = 0;
  private panY = 0;
  private centered = false;
  /** Until the user pans or zooms, resizes keep the die fitted and centred. */
  private autoFit = true;
  private drag: Drag | null = null;
  private cursor: { x: number; y: number } | null = null;
  private hoverBlock: string | null = null;
  private hoverLink: Link | null = null;
  private space = false;
  private fx = new Fx();
  private raf = 0;
  private t0 = performance.now();
  private lastT = performance.now();
  private blockRep = new Map<string, BlockReport>();
  private linkRep = new Map<string, LinkReport>();
  private invalid = new Set<string>();
  private ro: ResizeObserver | null = null;
  private offs: Array<() => void> = [];
  private lastDieKey = '';

  constructor(private ed: Editor, private hooks: DieViewHooks) {
    this.el = document.createElement('div');
    this.el.className = 'ed-canvas-wrap';
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'ed-canvas';
    this.canvas.tabIndex = 0;
    this.el.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.el);
    const on = <K extends keyof HTMLElementEventMap>(t: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void, o?: AddEventListenerOptions) => {
      t.addEventListener(type, fn as EventListener, o);
      this.offs.push(() => t.removeEventListener(type, fn as EventListener, o));
    };
    on(this.canvas, 'pointerdown', (e) => this.onDown(e));
    on(this.canvas, 'pointermove', (e) => this.onMove(e));
    on(this.canvas, 'pointerup', (e) => this.onUp(e));
    on(this.canvas, 'pointercancel', () => { this.drag = null; });
    on(this.canvas, 'pointerleave', () => { if (!this.drag) { this.cursor = null; this.hoverBlock = null; this.hoverLink = null; } });
    on(this.canvas, 'contextmenu', (e) => e.preventDefault());
    on(this.canvas, 'wheel', (e) => this.onWheel(e), { passive: false });
    on(this.canvas, 'auxclick', (e) => e.preventDefault());
    this.offs.push(ed.on((e) => {
      if (e.type === 'design') { this.computeInvalid(); this.recenterIfDieChanged(); }
      if (e.type === 'result' || e.type === 'view' || e.type === 'design') this.refreshReports();
    }));
    this.computeInvalid();
    this.refreshReports();
    this.resize();
    const frame = (t: number) => { this.raf = requestAnimationFrame(frame); this.render(t); };
    this.raf = requestAnimationFrame(frame);
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.ro?.disconnect();
    for (const f of this.offs) f();
    this.offs = [];
  }

  // ---------------------------------------------------------------------------
  // view
  // ---------------------------------------------------------------------------
  private resize() {
    const cssW = Math.max(1, this.el.clientWidth), cssH = Math.max(1, this.el.clientHeight);
    this.dpr = window.devicePixelRatio || 1;
    this.s = Math.max(1, Math.round(2 * this.dpr));
    const W = Math.max(1, Math.ceil((cssW * this.dpr) / this.s)), H = Math.max(1, Math.ceil((cssH * this.dpr) / this.s));
    if (W !== this.W || H !== this.H) {
      const cx = this.W / 2 - this.panX, cy = this.H / 2 - this.panY;
      this.W = W; this.H = H;
      this.canvas.width = W; this.canvas.height = H;
      this.canvas.style.width = `${(W * this.s) / this.dpr}px`;
      this.canvas.style.height = `${(H * this.s) / this.dpr}px`;
      this.ctx.imageSmoothingEnabled = false;
      if (this.centered) { this.panX = Math.round(W / 2 - cx); this.panY = Math.round(H / 2 - cy); }
    }
    if ((!this.centered || this.autoFit) && cssW > 2 && cssH > 2) {
      const z = this.ed.cellPx;
      this.fitZoom(); this.center(); this.centered = true;
      if (z !== this.ed.cellPx) this.ed.emit({ type: 'view' });
    }
  }

  /** Largest zoom level at which the whole die fits. */
  fitZoom() {
    this.autoFit = true;
    const d = this.ed.design;
    let z: number = ZOOMS[0];
    for (const c of ZOOMS) if (d.dieW * c + 24 <= this.W && d.dieH * c + 24 <= this.H) z = c;
    this.ed.cellPx = z;
  }

  center() {
    const d = this.ed.design, c = this.ed.cellPx;
    const dw = d.dieW * c, dh = d.dieH * c;
    this.panX = dw + 16 <= this.W ? Math.floor((this.W - dw) / 2) : 8;
    this.panY = dh + 16 <= this.H ? Math.floor((this.H - dh) / 2) : 8;
  }

  private recenterIfDieChanged() {
    const k = `${this.ed.design.dieW}x${this.ed.design.dieH}`;
    if (this.lastDieKey && k !== this.lastDieKey) this.center();
    this.lastDieKey = k;
  }

  setZoom(cellPx: number, anchor?: { x: number; y: number }) {
    const old = this.ed.cellPx;
    this.autoFit = false;
    if (cellPx === old) return;
    const a = anchor ?? { x: this.W / 2, y: this.H / 2 };
    const wx = (a.x - this.panX) / old, wy = (a.y - this.panY) / old;
    this.ed.cellPx = cellPx;
    this.panX = Math.round(a.x - wx * cellPx);
    this.panY = Math.round(a.y - wy * cellPx);
    this.ed.emit({ type: 'view' });
  }

  setSpace(down: boolean) {
    this.space = down;
    this.updateCursor();
  }

  cancelDrag() { this.drag = null; this.updateCursor(); }

  /** Floating text over the die (score deltas). */
  floatText(text: string, good: boolean, slot = 0) {
    this.fx.floatText(Math.round(this.W / 2), 14 + slot * 10, text, { color: good ? PAL.good : PAL.bad, ms: 1600, rise: 10 });
  }

  /** Screen position (CSS px, relative to the canvas) of a block's top-right corner. */
  blockScreenPos(id: string): { x: number; y: number } | null {
    const b = this.ed.block(id);
    if (!b) return null;
    const k = this.s / this.dpr;
    return { x: (this.panX + (b.x + b.w) * this.ed.cellPx) * k, y: (this.panY + b.y * this.ed.cellPx) * k };
  }

  private refreshReports() {
    this.blockRep.clear();
    this.linkRep.clear();
    const r = this.ed.report();
    if (!r) return;
    for (const b of r.blocks) this.blockRep.set(b.id, b);
    for (const l of r.links) this.linkRep.set(linkKey(l.a, l.b), l);
  }

  private computeInvalid() {
    this.invalid.clear();
    for (const i of this.ed.layout.issues) {
      if (i.blockId && (i.code === 'out-of-bounds' || i.code === 'overlap' || i.code === 'duplicate-id')) this.invalid.add(i.blockId);
    }
    // overlap issues only name one side; mark both
    const bs = this.ed.design.blocks;
    for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) {
      const a = bs[i]!, b = bs[j]!;
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) { this.invalid.add(a.id); this.invalid.add(b.id); }
    }
  }

  // ---------------------------------------------------------------------------
  // coordinates and hit tests
  // ---------------------------------------------------------------------------
  private toLogical(e: { clientX: number; clientY: number }) {
    const r = this.canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / (r.width || 1)) * this.W, y: ((e.clientY - r.top) / (r.height || 1)) * this.H };
  }
  private worldOf(l: { x: number; y: number }) { return { x: l.x - this.panX, y: l.y - this.panY }; }
  private cellOf(w: { x: number; y: number }) { const c = this.ed.cellPx; return { x: Math.floor(w.x / c), y: Math.floor(w.y / c) }; }

  private blockAt(wx: number, wy: number): Block | null {
    const c = this.ed.cellPx;
    const bs = this.ed.design.blocks;
    for (let i = bs.length - 1; i >= 0; i--) {
      const b = bs[i]!;
      if (wx >= b.x * c && wx < (b.x + b.w) * c && wy >= b.y * c && wy < (b.y + b.h) * c) return b;
    }
    return null;
  }

  private linkGeo(l: Link) {
    const a = this.ed.block(l.a), b = this.ed.block(l.b);
    if (!a || !b) return null;
    const c = this.ed.cellPx;
    return {
      ax: Math.floor((a.x + a.w / 2) * c), ay: Math.floor((a.y + a.h / 2) * c),
      bx: Math.floor((b.x + b.w / 2) * c), by: Math.floor((b.y + b.h / 2) * c),
      th: linkThickness(l.lanes), a, b,
    };
  }

  private linkAt(wx: number, wy: number): Link | null {
    let best: Link | null = null, bd = Infinity;
    for (const l of this.ed.design.links) {
      const g = this.linkGeo(l);
      if (!g) continue;
      const tol = g.th / 2 + 3;
      const dh = wx >= Math.min(g.ax, g.bx) - tol && wx <= Math.max(g.ax, g.bx) + tol ? Math.abs(wy - g.ay) : Infinity;
      const dv = wy >= Math.min(g.ay, g.by) - tol && wy <= Math.max(g.ay, g.by) + tol ? Math.abs(wx - g.bx) : Infinity;
      const d = Math.min(dh, dv);
      if (d <= tol && d < bd) { bd = d; best = l; }
    }
    return best;
  }

  private handles(b: Rect): Array<{ h: Handle; x: number; y: number }> {
    const c = this.ed.cellPx;
    const x0 = b.x * c - 1, x1 = Math.round((b.x + b.w / 2) * c), x2 = (b.x + b.w) * c;
    const y0 = b.y * c - 1, y1 = Math.round((b.y + b.h / 2) * c), y2 = (b.y + b.h) * c;
    return [
      { h: 'nw', x: x0, y: y0 }, { h: 'n', x: x1, y: y0 }, { h: 'ne', x: x2, y: y0 }, { h: 'e', x: x2, y: y1 },
      { h: 'se', x: x2, y: y2 }, { h: 's', x: x1, y: y2 }, { h: 'sw', x: x0, y: y2 }, { h: 'w', x: x0, y: y1 },
    ];
  }

  private handleAt(wx: number, wy: number): Handle | null {
    const b = this.ed.selectedBlock();
    if (!b || this.ed.tool.kind !== 'select') return null;
    for (const hd of this.handles(b)) if (Math.abs(wx - hd.x) <= 3 && Math.abs(wy - hd.y) <= 3) return hd.h;
    return null;
  }

  // ---------------------------------------------------------------------------
  // input
  // ---------------------------------------------------------------------------
  private onDown(e: PointerEvent) {
    this.canvas.focus({ preventScroll: true });
    const l = this.toLogical(e);
    const w = this.worldOf(l);
    const cell = this.cellOf(w);
    this.cursor = l;
    if (e.button === 1 || e.button === 2 || (e.button === 0 && this.space)) {
      e.preventDefault();
      this.canvas.setPointerCapture(e.pointerId);
      this.drag = { kind: 'pan', sx: l.x, sy: l.y, px0: this.panX, py0: this.panY };
      this.updateCursor();
      return;
    }
    if (e.button !== 0) return;
    const ed = this.ed;
    const tool = ed.tool;
    if (tool.kind === 'place') {
      this.canvas.setPointerCapture(e.pointerId);
      this.drag = { kind: 'place', block: tool.block, c0: cell, c1: cell, moved: false, keep: e.shiftKey };
      return;
    }
    if (tool.kind === 'link') {
      const b = this.blockAt(w.x, w.y);
      if (b) { this.linkClick(b); return; }
      const lk = this.linkAt(w.x, w.y);
      if (lk) { ed.select({ type: 'link', a: lk.a, b: lk.b }); return; }
      ed.pendingLink = null;
      ed.select(null);
      ed.emit({ type: 'tool' });
      return;
    }
    const hd = this.handleAt(w.x, w.y);
    const sb = ed.selectedBlock();
    if (hd && sb) {
      this.canvas.setPointerCapture(e.pointerId);
      const orig = { x: sb.x, y: sb.y, w: sb.w, h: sb.h };
      this.drag = { kind: 'resize', id: sb.id, handle: hd, orig, rect: { ...orig } };
      return;
    }
    const b = this.blockAt(w.x, w.y);
    if (b) {
      ed.select({ type: 'block', id: b.id });
      this.canvas.setPointerCapture(e.pointerId);
      this.drag = { kind: 'move', id: b.id, offX: cell.x - b.x, offY: cell.y - b.y, x: b.x, y: b.y, moved: false };
      this.updateCursor();
      return;
    }
    const lk = this.linkAt(w.x, w.y);
    if (lk) { ed.select({ type: 'link', a: lk.a, b: lk.b }); return; }
    ed.select(null);
  }

  private linkClick(b: Block) {
    const ed = this.ed;
    const p = ed.pendingLink;
    if (!p || !ed.block(p)) { ed.pendingLink = b.id; ed.select({ type: 'block', id: b.id }); ed.emit({ type: 'tool' }); return; }
    if (p === b.id) { ed.pendingLink = null; ed.emit({ type: 'tool' }); return; }
    if (ed.design.links.some((l) => sameLink(l, p, b.id))) {
      this.hooks.toast(`${p} and ${b.id} are already linked.`, 'warn');
      ed.pendingLink = null;
      ed.select({ type: 'link', a: p, b: b.id });
      ed.emit({ type: 'tool' });
      return;
    }
    ed.pendingLink = null;
    const lanes = Math.max(1, Math.min(8, this.hooks.laneCap()));
    ed.commit((d) => { d.links.push({ a: p, b: b.id, lanes, medium: 'metal' }); });
    ed.select({ type: 'link', a: p, b: b.id });
    ed.emit({ type: 'tool' });
  }

  private onMove(e: PointerEvent) {
    const l = this.toLogical(e);
    this.cursor = l;
    const w = this.worldOf(l);
    const cell = this.cellOf(w);
    const d = this.drag;
    if (d) {
      if (d.kind === 'pan') { this.autoFit = false; this.panX = Math.round(d.px0 + l.x - d.sx); this.panY = Math.round(d.py0 + l.y - d.sy); }
      else if (d.kind === 'place') { if (cell.x !== d.c1.x || cell.y !== d.c1.y) { d.c1 = cell; d.moved = true; } }
      else if (d.kind === 'move') {
        const nx = cell.x - d.offX, ny = cell.y - d.offY;
        if (nx !== d.x || ny !== d.y) { d.x = nx; d.y = ny; d.moved = true; }
      } else if (d.kind === 'resize') d.rect = this.resizeRect(d.orig, d.handle, w);
      return;
    }
    const b = this.blockAt(w.x, w.y);
    this.hoverBlock = b?.id ?? null;
    this.hoverLink = b ? null : this.linkAt(w.x, w.y);
    this.updateCursor(w);
  }

  private resizeRect(o: Rect, hd: Handle, w: { x: number; y: number }): Rect {
    const c = this.ed.cellPx;
    const gx = Math.round(w.x / c), gy = Math.round(w.y / c);
    let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
    if (hd.includes('w')) x0 = Math.min(x1 - 1, gx);
    if (hd.includes('e')) x1 = Math.max(x0 + 1, gx);
    if (hd.includes('n')) y0 = Math.min(y1 - 1, gy);
    if (hd.includes('s')) y1 = Math.max(y0 + 1, gy);
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  private placeRect(d: Extract<Drag, { kind: 'place' }>): Rect {
    if (!d.moved) {
      const inf = BLOCK_INFO[d.block];
      return { x: d.c0.x, y: d.c0.y, w: inf.w, h: inf.h };
    }
    const x0 = Math.min(d.c0.x, d.c1.x), y0 = Math.min(d.c0.y, d.c1.y);
    return { x: x0, y: y0, w: Math.abs(d.c1.x - d.c0.x) + 1, h: Math.abs(d.c1.y - d.c0.y) + 1 };
  }

  private onUp(e: PointerEvent) {
    const d = this.drag;
    this.drag = null;
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    const ed = this.ed;
    if (!d) return;
    if (d.kind === 'place') {
      let r = this.placeRect(d);
      if (!d.moved && !rectFree(ed.design, r)) {
        const f = findFree(ed.design, r.x, r.y, r.w, r.h);
        const fits = f && Math.abs(f.x - r.x) + Math.abs(f.y - r.y) <= 3;
        if (fits) r = { ...r, ...f };
      }
      const lock = this.hooks.blockLock(d.block);
      if (lock) this.hooks.toast(lock, 'warn');
      else if (!rectFree(ed.design, r)) {
        this.hooks.toast(r.x < 0 || r.y < 0 || r.x + r.w > ed.design.dieW || r.y + r.h > ed.design.dieH ? 'That does not fit on the die.' : 'Blocks may not overlap.', 'warn');
      } else {
        const nb = this.hooks.newBlock(d.block, r);
        if (nb) {
          ed.commit((dd) => { dd.blocks.push(nb); });
          ed.select({ type: 'block', id: nb.id });
          if (!d.keep && !e.shiftKey) ed.setTool({ kind: 'select' });
        }
      }
    } else if (d.kind === 'move') {
      if (d.moved) {
        const b = ed.block(d.id)!;
        const r = { x: d.x, y: d.y, w: b.w, h: b.h };
        if (rectFree(ed.design, r, d.id)) ed.commit((dd) => { const bb = dd.blocks.find((q) => q.id === d.id)!; bb.x = d.x; bb.y = d.y; });
      }
    } else if (d.kind === 'resize') {
      const r = d.rect, o = d.orig;
      if ((r.x !== o.x || r.y !== o.y || r.w !== o.w || r.h !== o.h) && rectFree(ed.design, r, d.id)) {
        ed.commit((dd) => { const bb = dd.blocks.find((q) => q.id === d.id)!; Object.assign(bb, r); });
      }
    }
    this.updateCursor();
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    const z = ZOOMS as readonly number[];
    const i = z.indexOf(this.ed.cellPx);
    const ni = Math.max(0, Math.min(z.length - 1, (i < 0 ? 1 : i) + (e.deltaY < 0 ? 1 : -1)));
    this.setZoom(z[ni]!, this.toLogical(e));
  }

  private updateCursor(w?: { x: number; y: number }) {
    const d = this.drag;
    let cur = 'default';
    if (d?.kind === 'pan') cur = 'grabbing';
    else if (this.space) cur = 'grab';
    else if (d?.kind === 'move') cur = 'move';
    else if (d?.kind === 'resize') cur = HANDLE_CURSOR[d.handle];
    else if (this.ed.tool.kind === 'place') cur = 'crosshair';
    else if (this.ed.tool.kind === 'link') cur = this.hoverBlock ? 'pointer' : 'crosshair';
    else if (w) {
      const hd = this.handleAt(w.x, w.y);
      cur = hd ? HANDLE_CURSOR[hd] : this.hoverBlock ? 'move' : this.hoverLink ? 'pointer' : 'default';
    }
    if (this.canvas.style.cursor !== cur) this.canvas.style.cursor = cur;
  }

  // ---------------------------------------------------------------------------
  // drawing
  // ---------------------------------------------------------------------------
  private render(now: number) {
    const dt = Math.min(100, now - this.lastT);
    this.lastT = now;
    const tick = ((now - this.t0) * 60) / 1000;
    const ctx = this.ctx, ed = this.ed, d = ed.design, c = ed.cellPx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = PAL.void;
    ctx.fillRect(0, 0, this.W, this.H);
    this.drawBackdrop(ctx);
    const geo = `${this.panX},${this.panY},${c},${this.s / this.dpr}`;
    if (this.canvas.dataset.geo !== geo) this.canvas.dataset.geo = geo;
    ctx.translate(this.panX, this.panY);
    // die shadow + background
    ctx.fillStyle = PAL.bg0;
    ctx.globalAlpha = 0.6;
    ctx.fillRect(3, 3, d.dieW * c, d.dieH * c);
    ctx.globalAlpha = 1;
    drawDieBackground(ctx, d.dieW, d.dieH, c);

    const drag = this.drag;
    const hiddenId = drag && (drag.kind === 'move' && drag.moved || drag.kind === 'resize') ? drag.id : null;
    const report = ed.report();

    // links
    for (const l of d.links) {
      const a = ed.block(l.a), b = ed.block(l.b);
      if (!a || !b) continue;
      const lr = this.linkRep.get(linkKey(l.a, l.b));
      drawLink(ctx, l, a, b, c, tick, lr ? Math.min(1, lr.utilisation) : 0.3);
    }
    if (ed.linkLoad && report) {
      for (const l of d.links) {
        const lr = this.linkRep.get(linkKey(l.a, l.b));
        const g = this.linkGeo(l);
        if (!g || !lr) continue;
        this.band(ctx, g.ax, g.ay, g.bx, g.by, g.th, congestionColor(Math.min(1, lr.utilisation / 1.2)), 0.7);
      }
    }

    // selected-link / hovered-link highlight
    const sl = ed.selectedLink();
    if (sl) { const g = this.linkGeo(sl); if (g) this.bandOutline(ctx, g.ax, g.ay, g.bx, g.by, g.th + 2, PAL.au); }
    if (this.hoverLink && this.hoverLink !== sl && !drag) { const g = this.linkGeo(this.hoverLink); if (g) this.bandOutline(ctx, g.ax, g.ay, g.bx, g.by, g.th + 2, PAL.ink3); }

    // routes of the selected executor
    const sb = ed.selectedBlock();
    const routeLabels: Array<{ b: Block; text: string; color: string }> = [];
    this.routeLines = [];
    if (sb && (sb.kind === 'compute' || sb.kind === 'fixed')) this.drawRoutes(ctx, sb, routeLabels);

    // blocks
    for (const b of d.blocks) {
      if (b.id === hiddenId) continue;
      const br = this.blockRep.get(b.id);
      const util = br ? (br.utilisation > 0.01 ? br.utilisation : b.kind === 'cache' && br.hitRate ? 0.3 : 0.15) : 0.25;
      drawBlock(ctx, b, c, tick, { util, tempC: br?.tempC, dieW: d.dieW, dieH: d.dieH });
      if (this.invalid.has(b.id)) this.invalidStyle(ctx, b);
    }

    // overlay
    if (ed.overlay !== 'none') this.drawOverlayLayer(ctx);

    // thin traces over the blocks so links hidden under them stay readable
    if (ed.linkLoad && report) {
      for (const l of d.links) {
        const lr = this.linkRep.get(linkKey(l.a, l.b));
        const g = this.linkGeo(l);
        if (g && lr) this.band(ctx, g.ax, g.ay, g.bx, g.by, 2, congestionColor(Math.min(1, lr.utilisation / 1.2)), 0.9);
      }
    }
    for (const r of this.routeLines) this.band(ctx, r.ax, r.ay, r.bx, r.by, 2, r.col, 0.9);

    // hover and selection frames
    if (this.hoverBlock && !drag && this.hoverBlock !== sb?.id) {
      const hb = ed.block(this.hoverBlock);
      if (hb) this.frame(ctx, hb.x * c - 1, hb.y * c - 1, hb.w * c + 2, hb.h * c + 2, PAL.ink3);
    }
    if (ed.pendingLink) {
      const pb = ed.block(ed.pendingLink);
      if (pb) this.frame(ctx, pb.x * c - 1, pb.y * c - 1, pb.w * c + 2, pb.h * c + 2, PAL.au);
    }
    if (sb && sb.id !== hiddenId) this.selectionFrame(ctx, sb, ed.tool.kind === 'select');
    for (const rl of routeLabels) this.tag(ctx, rl.b.x * c + 2, rl.b.y * c + 2, rl.text, rl.color);

    // ghosts
    if (drag?.kind === 'move' && drag.moved) {
      const b = ed.block(drag.id);
      if (b) this.ghost(ctx, { ...b, x: drag.x, y: drag.y } as Block, rectFree(d, { x: drag.x, y: drag.y, w: b.w, h: b.h }, b.id), tick, true);
    } else if (drag?.kind === 'resize') {
      const b = ed.block(drag.id);
      if (b) this.ghost(ctx, { ...b, ...drag.rect } as Block, rectFree(d, drag.rect, b.id), tick, true);
    } else if (drag?.kind === 'place') {
      const r = this.placeRect(drag);
      this.ghost(ctx, this.ghostBlock(drag.block, r), rectFree(d, r), tick, true);
      this.sizeTag(ctx, r);
    } else if (ed.tool.kind === 'place' && this.cursor) {
      const cell = this.cellOf(this.worldOf(this.cursor));
      const inf = BLOCK_INFO[ed.tool.block];
      const r = { x: cell.x, y: cell.y, w: inf.w, h: inf.h };
      ctx.globalAlpha = 0.55;
      this.ghost(ctx, this.ghostBlock(ed.tool.block, r), rectFree(d, r), tick, false);
      ctx.globalAlpha = 1;
    }
    // pending link preview
    if (ed.tool.kind === 'link' && ed.pendingLink && this.cursor) {
      const pb = ed.block(ed.pendingLink);
      if (pb) {
        const w = this.worldOf(this.cursor);
        const ax = Math.floor((pb.x + pb.w / 2) * c), ay = Math.floor((pb.y + pb.h / 2) * c);
        this.dashedL(ctx, ax, ay, Math.round(w.x), Math.round(w.y), PAL.au);
      }
    }

    // screen space: legend, hover tag, fx
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.drawLegends(ctx);
    if (this.hoverBlock && this.cursor && !drag) this.hoverTag(ctx, this.hoverBlock);
    this.fx.update(dt);
    this.fx.draw(ctx, this.W, this.H);
  }

  private drawBackdrop(ctx: Ctx) {
    // faint dot grid behind the die so panning reads as movement
    ctx.fillStyle = PAL.bg0;
    const step = 8;
    const ox = ((this.panX % step) + step) % step, oy = ((this.panY % step) + step) % step;
    for (let y = oy; y < this.H; y += step) for (let x = ox; x < this.W; x += step) ctx.fillRect(x, y, 1, 1);
  }

  private ghostBlock(kind: BlockKind, r: Rect): Block {
    return this.hooks.newBlock(kind, r) ?? ({ id: 'ghost', kind: 'memctl', ...r } as Block);
  }

  private ghost(ctx: Ctx, b: Block, legal: boolean, tick: number, frame: boolean) {
    const c = this.ed.cellPx;
    const a = ctx.globalAlpha;
    ctx.globalAlpha = a * 0.85;
    drawBlock(ctx, b, c, tick, { util: 0.2, dieW: this.ed.design.dieW, dieH: this.ed.design.dieH });
    ctx.globalAlpha = a;
    if (!legal) this.invalidStyle(ctx, b);
    else if (frame) this.frame(ctx, b.x * c - 1, b.y * c - 1, b.w * c + 2, b.h * c + 2, PAL.au);
  }

  /** Steady (non-blinking) invalid style: muted hatch + 1px frame in `bad`. */
  private invalidStyle(ctx: Ctx, r: Rect) {
    const c = this.ed.cellPx;
    const x = r.x * c, y = r.y * c, w = r.w * c, h = r.h * c;
    ctx.save();
    ctx.globalAlpha *= 0.45;
    ctx.fillStyle = ctx.createPattern(hatchSprite(), 'repeat')!;
    ctx.fillRect(x + 1, y + 1, w - 2, h - 2);
    ctx.restore();
    this.frame(ctx, x - 1, y - 1, w + 2, h + 2, PAL.bad);
  }

  private frame(ctx: Ctx, x: number, y: number, w: number, h: number, col: string) {
    ctx.fillStyle = col;
    ctx.fillRect(x, y, w, 1); ctx.fillRect(x, y + h - 1, w, 1);
    ctx.fillRect(x, y + 1, 1, h - 2); ctx.fillRect(x + w - 1, y + 1, 1, h - 2);
  }

  private selectionFrame(ctx: Ctx, b: Block, withHandles: boolean) {
    const c = this.ed.cellPx;
    this.frame(ctx, b.x * c - 1, b.y * c - 1, b.w * c + 2, b.h * c + 2, PAL.au);
    this.frame(ctx, b.x * c - 2, b.y * c - 2, b.w * c + 4, b.h * c + 4, PAL.void);
    if (!withHandles) return;
    for (const hd of this.handles(b)) {
      ctx.fillStyle = PAL.void; ctx.fillRect(hd.x - 2, hd.y - 2, 5, 5);
      ctx.fillStyle = PAL.au; ctx.fillRect(hd.x - 1, hd.y - 1, 3, 3);
      ctx.fillStyle = PAL.auHi; ctx.fillRect(hd.x - 1, hd.y - 1, 1, 1);
    }
  }

  /** Filled L-shaped band along a link route. */
  private band(ctx: Ctx, ax: number, ay: number, bx: number, by: number, th: number, col: string, a: number) {
    const hf = Math.floor(th / 2);
    ctx.globalAlpha = a;
    ctx.fillStyle = col;
    ctx.fillRect(Math.min(ax, bx) - hf, ay - hf, Math.abs(bx - ax) + th, th);
    ctx.fillRect(bx - hf, Math.min(ay, by) - hf, th, Math.abs(by - ay) + th);
    ctx.globalAlpha = 1;
  }

  /** Outline of an L-shaped band (drawn as two framed rectangles). */
  private bandOutline(ctx: Ctx, ax: number, ay: number, bx: number, by: number, th: number, col: string) {
    const hf = Math.floor(th / 2);
    this.frame(ctx, Math.min(ax, bx) - hf - 1, ay - hf - 1, Math.abs(bx - ax) + th + 2, th + 2, col);
    this.frame(ctx, bx - hf - 1, Math.min(ay, by) - hf - 1, th + 2, Math.abs(by - ay) + th + 2, col);
  }

  private dashedL(ctx: Ctx, ax: number, ay: number, bx: number, by: number, col: string) {
    ctx.fillStyle = col;
    const sx = bx >= ax ? 1 : -1, sy = by >= ay ? 1 : -1;
    let k = 0;
    for (let x = ax; x !== bx; x += sx, k++) if ((k >> 1) % 2 === 0) ctx.fillRect(x, ay, 1, 2);
    for (let y = ay; y !== by; y += sy, k++) if ((k >> 1) % 2 === 0) ctx.fillRect(bx, y, 2, 1);
  }

  private routeLines: Array<{ ax: number; ay: number; bx: number; by: number; col: string }> = [];

  private drawRoutes(ctx: Ctx, sb: Block, labels: Array<{ b: Block; text: string; color: string }>) {
    const L = this.ed.layout;
    const i = L.index.get(sb.id);
    if (i === undefined || L.blocks !== this.ed.design.blocks) return;
    const draw = (route: { links: number[]; nodes: number[] } | null | undefined, col: string, kind: 'mem' | 'sched') => {
      if (!route) {
        labels.push({ b: sb, text: kind === 'mem' ? 'NO MEMORY ROUTE' : 'NO DISPATCH', color: PAL.bad });
        return;
      }
      for (const li of route.links) {
        const lg = L.links[li];
        if (!lg) continue;
        const link = this.ed.design.links.find((l) => sameLink(l, L.blocks[lg.a]!.id, L.blocks[lg.b]!.id));
        if (!link) continue;
        const g = this.linkGeo(link);
        if (g) { this.band(ctx, g.ax, g.ay, g.bx, g.by, g.th + 2, col, 0.55); this.routeLines.push({ ax: g.ax, ay: g.ay, bx: g.bx, by: g.by, col }); }
      }
      let level = 1;
      route.nodes.forEach((ni) => {
        const b = L.blocks[ni];
        if (!b) return;
        let text = '';
        if (kind === 'mem') text = b.kind === 'cache' ? `L${level++}` : b.kind === 'router' ? 'R' : b.kind === 'memctl' ? 'MEM' : '';
        else text = b.kind === 'router' ? 'R' : b.kind === 'scheduler' ? 'DISPATCH' : '';
        if (text) labels.push({ b, text, color: col });
      });
    };
    draw(L.schedRoute[i], PAL.teal, 'sched');
    draw(L.memRoute[i], PAL.au, 'mem');
  }

  private tag(ctx: Ctx, x: number, y: number, text: string, col: string) {
    const m = measureText(text);
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = PAL.void;
    ctx.fillRect(x, y, m.w + 4, m.h + 4);
    ctx.globalAlpha = 1;
    drawText(ctx, text, x + 2, y + 2, { color: col });
  }

  private sizeTag(ctx: Ctx, r: Rect) {
    const c = this.ed.cellPx;
    this.tag(ctx, (r.x + r.w) * c + 3, (r.y + r.h) * c + 3, `${r.w}x${r.h}`, PAL.ink4);
  }

  private hoverTag(ctx: Ctx, id: string) {
    const b = this.ed.block(id);
    if (!b || !this.cursor) return;
    const br = this.blockRep.get(id);
    const lines = [`${b.id}  ${BLOCK_INFO[b.kind].name.toUpperCase()}  ${b.w}x${b.h}`];
    if (br) {
      const parts = [`${Math.round(br.utilisation * 100)}% busy`, `${br.tempC.toFixed(0)}°`, `${(br.dynamicW + br.leakageW).toFixed(1)}W`];
      if (br.hitRate !== undefined) parts.push(`hit ${Math.round(br.hitRate * 100)}%`);
      lines.push(parts.join('  '));
    }
    const text = lines.join('\n');
    const m = measureText(text);
    let x = Math.round(this.cursor.x + 8), y = Math.round(this.cursor.y + 10);
    if (x + m.w + 6 > this.W) x = Math.round(this.cursor.x - m.w - 10);
    if (y + m.h + 6 > this.H) y = Math.round(this.cursor.y - m.h - 10);
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = PAL.void;
    ctx.fillRect(x, y, m.w + 6, m.h + 6);
    ctx.globalAlpha = 1;
    this.frame(ctx, x, y, m.w + 6, m.h + 6, PAL.bg3);
    drawText(ctx, text, x + 3, y + 3, { color: PAL.ink4 });
  }

  private overlayData(): { values: Float32Array; min: number; max: number; fmt: (v: number) => string } | null {
    const ed = this.ed, d = ed.design;
    if (ed.overlay === 'congestion') {
      return { values: ed.layout.congestion, min: 0, max: 1.5, fmt: (v) => `${Math.round(v * 100)}%` };
    }
    const r = ed.report();
    if (!r || r.overlay.w !== d.dieW || r.overlay.h !== d.dieH) return null;
    const o = r.overlay;
    let lo = Infinity, hi = -Infinity;
    const arr = ed.overlay === 'temp' ? o.tempC : ed.overlay === 'power' ? o.powerW : o.voltage;
    for (let i = 0; i < arr.length; i++) { const v = arr[i]!; if (v < lo) lo = v; if (v > hi) hi = v; }
    if (ed.overlay === 'temp') { const a = Math.floor(lo); return { values: arr, min: a, max: Math.max(a + 10, Math.ceil(hi)), fmt: (v) => `${Math.round(v)}°` }; }
    if (ed.overlay === 'power') return { values: arr, min: 0, max: Math.max(0.01, hi), fmt: (v) => v.toFixed(2) };
    if (hi - lo < 0.02) lo = hi - 0.02;
    return { values: arr, min: lo, max: hi, fmt: (v) => v.toFixed(2) };
  }

  private drawOverlayLayer(ctx: Ctx) {
    const mode = this.ed.overlay;
    if (mode === 'none') return;
    const od = this.overlayData();
    if (!od) return;
    const d = this.ed.design;
    drawOverlay(ctx, od.values, d.dieW, d.dieH, this.ed.cellPx, OVERLAY_INFO[mode].ramp, od.min, od.max, 0.55);
  }

  private drawLegends(ctx: Ctx) {
    let x = 6;
    const y = this.H - 34;
    const mode = this.ed.overlay;
    if (mode !== 'none') {
      const od = this.overlayData();
      if (od) x += drawLegend(ctx, x, y, OVERLAY_INFO[mode].ramp, od.min, od.max, { label: OVERLAY_INFO[mode].label, format: od.fmt, width: 72 }).w + 10;
      else this.tag(ctx, x, y + 10, 'EVALUATING...', PAL.ink3);
    }
    if (this.ed.linkLoad) drawLegend(ctx, Math.max(x, 6), y, (t) => congestionColor(t), 0, 120, { label: 'LINK LOAD', format: (v) => `${Math.round(v)}%`, width: 72 });
  }
}

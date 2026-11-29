/**
 * Handbook floorplan diagrams: a design drawn with the real block art on a crisp, integer-scaled
 * canvas. Highlighted blocks get a steady gold outline and a label; with `routes`, the highlighted
 * executor's memory route (gold) and dispatch route (teal) are drawn the way the editor draws them.
 *
 * The art is rendered at world resolution (cells * CELL) and copied up by an integer factor of
 * device pixels, so every art pixel is an exact square. Animation (the block shimmer and link
 * packets) runs only while the diagram is on screen and the tab is visible, and stops on cleanup.
 */
import { BLOCK_ACCENT, drawBlock, drawDieBackground, drawLink, linkThickness } from '../../render/blocks';
import { PAL } from '../../render/palette';
import { makeCanvas } from '../../render/sprite';
import { analyzeLayout } from '../../sim/layout';
import type { Block, BlockKind, GpuDesign, TechCatalog } from '../../sim/types';
import { h } from '../kit/kit';

const CELL = 16;

export const KIND_NAME: Record<BlockKind, string> = {
  compute: 'Compute cluster',
  fixed: 'Fixed-function block',
  cache: 'Cache',
  memctl: 'Memory controller',
  router: 'Router',
  scheduler: 'Scheduler',
  clock: 'Clock',
  power: 'Power',
};

export interface DiagramOpts {
  highlight?: string[];
  routes?: boolean;
  caption?: string;
  /** Largest CSS width the drawing may take. */
  maxWidth?: number;
  maxHeight?: number;
  /** Called when a block is clicked. Return false if nothing happens for that kind (no pointer cursor). */
  onBlock?: (kind: BlockKind) => void;
  canOpen?: (kind: BlockKind) => boolean;
  animate?: boolean;
}

interface Band { ax: number; ay: number; bx: number; by: number; th: number; col: string }

const reducedMotion = () => {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
};

/** Returns the figure and a cleanup that stops every loop, observer and listener. */
export function diagram(design: GpuDesign, tech: TechCatalog, o: DiagramOpts): { el: HTMLElement; dispose(): void } {
  const W = design.dieW * CELL;
  const H = design.dieH * CELL;
  const byId = new Map<string, Block>(design.blocks.map((b) => [b.id, b]));
  const highlight = (o.highlight ?? []).filter((id) => byId.has(id));

  // Routes of the highlighted executor (or the first executor when none is highlighted).
  const under: Band[] = [];
  const tags: Array<{ b: Block; text: string; col: string }> = [];
  if (o.routes) {
    try {
      const L = analyzeLayout(design, tech);
      const isExec = (b: Block | undefined) => !!b && (b.kind === 'compute' || b.kind === 'fixed');
      const execId = highlight.find((id) => isExec(byId.get(id))) ?? design.blocks.find((b) => isExec(b))?.id;
      const i = execId !== undefined ? L.index.get(execId) : undefined;
      if (i !== undefined) {
        const draw = (route: { links: number[]; nodes: number[] } | null | undefined, col: string, kind: 'mem' | 'sched') => {
          if (!route) return;
          for (const li of route.links) {
            const g = L.links[li];
            if (!g) continue;
            const a = L.blocks[g.a]!, b = L.blocks[g.b]!;
            const link = design.links.find((l) => (l.a === a.id && l.b === b.id) || (l.a === b.id && l.b === a.id));
            if (!link) continue;
            const from = byId.get(link.a)!, to = byId.get(link.b)!;
            under.push({
              ax: Math.floor((from.x + from.w / 2) * CELL), ay: Math.floor((from.y + from.h / 2) * CELL),
              bx: Math.floor((to.x + to.w / 2) * CELL), by: Math.floor((to.y + to.h / 2) * CELL),
              th: linkThickness(link.lanes), col,
            });
          }
          let level = 1;
          for (const ni of route.nodes) {
            const b = L.blocks[ni];
            if (!b) continue;
            const text = kind === 'mem'
              ? b.kind === 'cache' ? `L${level++}` : b.kind === 'router' ? 'R' : b.kind === 'memctl' ? 'MEM' : ''
              : b.kind === 'router' ? 'R' : b.kind === 'scheduler' ? 'DISPATCH' : '';
            if (text) tags.push({ b: byId.get(b.id) ?? b, text, col });
          }
        };
        draw(L.schedRoute[i], PAL.teal, 'sched');
        draw(L.memRoute[i], PAL.au, 'mem');
      }
    } catch {
      /* a design the layout cannot analyse simply draws without routes */
    }
  }

  const world = makeCanvas(W, H);
  const wctx = world.getContext('2d')!;
  wctx.imageSmoothingEnabled = false;
  const band = (b: Band, th: number, alpha: number) => {
    const hf = Math.floor(th / 2);
    wctx.globalAlpha = alpha;
    wctx.fillStyle = b.col;
    wctx.fillRect(Math.min(b.ax, b.bx) - hf, b.ay - hf, Math.abs(b.bx - b.ax) + th, th);
    wctx.fillRect(b.bx - hf, Math.min(b.ay, b.by) - hf, th, Math.abs(b.by - b.ay) + th);
    wctx.globalAlpha = 1;
  };
  const paintWorld = (tick: number) => {
    drawDieBackground(wctx, design.dieW, design.dieH, CELL);
    for (const l of design.links) {
      const a = byId.get(l.a), b = byId.get(l.b);
      if (a && b) drawLink(wctx, l, a, b, CELL, tick, 0.45);
    }
    for (const r of under) band(r, r.th + 2, 0.55);
    for (const b of design.blocks) drawBlock(wctx, b, CELL, tick, { util: 0.55, dieW: design.dieW, dieH: design.dieH });
    for (const r of under) band(r, 2, 0.9);
  };

  const canvas = h('canvas', { class: 'hb-dia-canvas' });
  const ctx = canvas.getContext('2d')!;
  const labels = h('div', { class: 'hb-dia-labels' });
  const tip = h('div', { class: 'hb-dia-tip', hidden: true });
  const stage = h('div', { class: 'hb-dia-stage' }, canvas, labels, tip);
  const fig = h('figure', { class: 'hb-dia' }, stage, o.caption ? h('figcaption', null, o.caption) : null);

  let k = 1; // device pixels per art pixel
  let dpr = 1;
  const fit = () => {
    dpr = Math.max(1, window.devicePixelRatio || 1);
    const avail = Math.max(120, Math.min(o.maxWidth ?? 600, fig.clientWidth || o.maxWidth || 600));
    const availH = o.maxHeight ?? 440;
    k = Math.max(1, Math.floor(Math.min((avail * dpr) / W, (availH * dpr) / H)));
    const cw = W * k, ch = H * k;
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const cssW = cw / dpr, cssH = ch / dpr;
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    stage.style.width = `${cssW}px`;
    stage.style.height = `${cssH}px`;
    placeLabels();
  };
  const css = (worldPx: number) => (worldPx * k) / dpr;

  const placeLabels = () => {
    labels.replaceChildren();
    for (const id of highlight) {
      const b = byId.get(id)!;
      const below = b.y + b.h < design.dieH - 1;
      const top = below ? css((b.y + b.h) * CELL) + 4 : css(b.y * CELL) - 22;
      labels.append(h('span', { class: 'hb-dia-label', style: `left:${css(b.x * CELL) - 2}px;top:${top}px;` }, b.id));
    }
    const seen = new Set<string>();
    for (const t of tags) {
      const key = `${t.b.id}|${t.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      labels.append(h('span', { class: 'hb-dia-tag', style: `left:${css(t.b.x * CELL) + 3}px;top:${css(t.b.y * CELL) + 3}px;--tag:${t.col}` }, t.text));
    }
  };

  const frame = (x: number, y: number, w: number, hh: number, col: string, t: number) => {
    ctx.fillStyle = col;
    ctx.fillRect(x, y, w, t);
    ctx.fillRect(x, y + hh - t, w, t);
    ctx.fillRect(x, y + t, t, hh - 2 * t);
    ctx.fillRect(x + w - t, y + t, t, hh - 2 * t);
  };
  let hover: Block | null = null;
  const present = (tick: number) => {
    paintWorld(tick);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(world, 0, 0, W * k, H * k);
    const t = Math.max(2, Math.round(dpr * 2));
    for (const id of highlight) {
      const b = byId.get(id)!;
      const x = b.x * CELL * k, y = b.y * CELL * k, w = b.w * CELL * k, hh = b.h * CELL * k;
      frame(x - t * 2, y - t * 2, w + t * 4, hh + t * 4, PAL.void, t);
      frame(x - t, y - t, w + t * 2, hh + t * 2, PAL.au, t);
    }
    if (hover && !highlight.includes(hover.id)) {
      const b = hover;
      frame(b.x * CELL * k - t, b.y * CELL * k - t, b.w * CELL * k + 2 * t, b.h * CELL * k + 2 * t, PAL.ink3, Math.max(1, Math.round(dpr)));
    }
  };

  // ---- animation: only while visible -------------------------------------------------
  const animate = o.animate !== false && !reducedMotion();
  let raf = 0;
  let visible = false;
  let tick = 0;
  let last = 0;
  const loop = (now: number) => {
    raf = 0;
    if (!visible || document.hidden) return;
    if (now - last >= 33) {
      last = now;
      tick += 2;
      present(tick);
    }
    raf = requestAnimationFrame(loop);
  };
  const start = () => {
    if (animate && !raf && visible && !document.hidden) raf = requestAnimationFrame(loop);
  };
  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };
  const io = typeof IntersectionObserver !== 'undefined'
    ? new IntersectionObserver((es) => {
      visible = es.some((e) => e.isIntersecting);
      if (visible) start();
      else stop();
    })
    : null;
  io?.observe(stage);
  const onVis = () => (document.hidden ? stop() : start());
  document.addEventListener('visibilitychange', onVis);

  let lastW = -1;
  const ro = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => {
      const w = fig.clientWidth;
      if (w === lastW) return;
      lastW = w;
      fit();
      present(tick);
    })
    : null;
  ro?.observe(fig);

  // ---- hover and click ------------------------------------------------------------------
  const blockAt = (e: MouseEvent): Block | null => {
    const r = canvas.getBoundingClientRect();
    if (!r.width) return null;
    const cx = Math.floor(((e.clientX - r.left) / r.width) * design.dieW);
    const cy = Math.floor(((e.clientY - r.top) / r.height) * design.dieH);
    return design.blocks.find((b) => cx >= b.x && cx < b.x + b.w && cy >= b.y && cy < b.y + b.h) ?? null;
  };
  const onMove = (e: MouseEvent) => {
    const b = blockAt(e);
    if (b !== hover) {
      hover = b;
      if (!raf) present(tick);
    }
    if (!b) {
      tip.hidden = true;
      canvas.style.cursor = '';
      return;
    }
    const open = !!o.onBlock && (o.canOpen?.(b.kind) ?? true);
    canvas.style.cursor = open ? 'pointer' : '';
    tip.replaceChildren(
      h('i', { style: `background:${BLOCK_ACCENT[b.kind]}` }),
      h('b', null, KIND_NAME[b.kind]),
      h('span', null, b.id),
      ...(open ? [h('small', null, 'click to read about it')] : []),
    );
    tip.hidden = false;
    const sr = stage.getBoundingClientRect();
    const x = e.clientX - sr.left + 14, y = e.clientY - sr.top + 14;
    tip.style.left = `${Math.min(x, sr.width - tip.offsetWidth - 2)}px`;
    tip.style.top = `${y + tip.offsetHeight > sr.height ? Math.max(0, e.clientY - sr.top - tip.offsetHeight - 10) : y}px`;
  };
  const onLeave = () => {
    tip.hidden = true;
    if (hover) {
      hover = null;
      if (!raf) present(tick);
    }
  };
  const onClick = (e: MouseEvent) => {
    const b = blockAt(e);
    if (b && o.onBlock && (o.canOpen?.(b.kind) ?? true)) o.onBlock(b.kind);
  };
  canvas.addEventListener('mousemove', onMove);
  canvas.addEventListener('mouseleave', onLeave);
  canvas.addEventListener('click', onClick);
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', o.caption ?? `Floorplan of ${design.name}`);

  // First paint as soon as the figure is in the document and has a width.
  queueMicrotask(() => {
    fit();
    present(tick);
  });

  return {
    el: fig,
    dispose() {
      stop();
      io?.disconnect();
      ro?.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      canvas.removeEventListener('mousemove', onMove);
      canvas.removeEventListener('mouseleave', onLeave);
      canvas.removeEventListener('click', onClick);
    },
  };
}

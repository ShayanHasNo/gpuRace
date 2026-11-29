/** Gallery for the pixel renderer and UI kit. Open /render-demo.html. */
import { PAL, heatColor, coolColor, congestionColor, shade } from './render/palette';
import { PixelSurface } from './render/surface';
import { drawText, measureText } from './render/font';
import { drawBlock, drawLink, drawDieBackground, BLOCK_ACCENT, type BlockState } from './render/blocks';
import { drawOverlay, drawLegend } from './render/overlay';
import { Fx, flashRect } from './render/fx';
import { drawNineSlice, panelSlice, spriteFromRows, paletteSwap, flipSprite } from './render/sprite';
import { h, panel, button, tabs, slider, select, stat, bar, table, tooltip, modal, toast } from './ui/kit/kit';
import type { Block, Link, UnitKind } from './sim/types';

const app = document.getElementById('app')!;
const frameFns: Array<(tick: number, dt: number) => void> = [];

function surfaceIn(parent: HTMLElement, w: number, hgt: number, maxScale = 8): PixelSurface {
  const box = h('div', { style: 'width:100%;line-height:0;overflow:hidden' });
  parent.appendChild(box);
  return new PixelSurface(box, w, hgt, { maxScale });
}

// ---------------------------------------------------------------------------
// block factories
// ---------------------------------------------------------------------------
const U = (alu: number, fp: number, vec: number, tex: number, bp: number): Record<UnitKind, number> => ({ alu, fp, vec, tex, bp });
let idc = 0;
const base = (kind: Block['kind'], w: number, hh: number, x = 0, y = 0) => ({ id: `b${idc++}`, kind, x, y, w, h: hh });
const compute = (w: number, hh: number, pd: number, iw: number, u: Record<UnitKind, number>, x = 0, y = 0): Block => ({ ...base('compute', w, hh, x, y), kind: 'compute', pipelineDepth: pd, issueWidth: iw, units: u });
const fixed = (fn: 'tex' | 'rt' | 'mat' | 'ras', w: number, hh: number, pd = 8, x = 0, y = 0): Block => ({ ...base('fixed', w, hh, x, y), kind: 'fixed', fn, pipelineDepth: pd });
const cache = (w: number, hh: number, assoc: number, cell = 'sram', x = 0, y = 0): Block => ({ ...base('cache', w, hh, x, y), kind: 'cache', assoc, lineBytes: 64, cell });
const memctl = (w: number, hh: number, x = 0, y = 0): Block => ({ ...base('memctl', w, hh, x, y), kind: 'memctl' });
const router = (w: number, hh: number, arb: 'fifo' | 'roundrobin' | 'priority', buf: number, x = 0, y = 0): Block => ({ ...base('router', w, hh, x, y), kind: 'router', arbitration: arb, bufferDepth: buf });
const sched = (w: number, hh: number, policy: 'static' | 'roundrobin' | 'worksteal' | 'deadline' | 'tiled', q = 64, x = 0, y = 0): Block => ({ ...base('scheduler', w, hh, x, y), kind: 'scheduler', policy, queueDepth: q });
const clock = (w: number, hh: number, x = 0, y = 0): Block => ({ ...base('clock', w, hh, x, y), kind: 'clock', tech: 'pll', targetGHz: null });
const power = (w: number, hh: number, x = 0, y = 0): Block => ({ ...base('power', w, hh, x, y), kind: 'power', voltage: 0.9 });

// ---------------------------------------------------------------------------
// sections
// ---------------------------------------------------------------------------
app.appendChild(h('h1', { style: 'font-family:var(--font-head);color:var(--c-au);font-size:20px;letter-spacing:2px;margin:6px 4px' }, 'GPURACE  RENDER  GALLERY'));

// 1. palette
{
  const sw = h('div', { class: 'px-row', style: 'gap:4px' });
  for (const [k, v] of Object.entries(PAL)) {
    sw.appendChild(tooltip(h('div', { style: `width:62px;font-size:10px;font-family:var(--font-head);color:var(--c-ink3)` },
      h('div', { style: `height:26px;background:${v};box-shadow:0 0 0 2px var(--c-void)` }), k), `${k} ${v}`));
  }
  const ramps = h('div', { class: 'px-col' });
  for (const [name, fn] of [['heat', heatColor], ['cool', coolColor], ['congestion', congestionColor]] as const) {
    const row = h('div', { style: 'display:flex;height:18px;width:420px;box-shadow:0 0 0 2px var(--c-void)' });
    for (let i = 0; i < 28; i++) row.appendChild(h('div', { style: `flex:1;background:${fn(i / 27)}` }));
    ramps.appendChild(h('div', { class: 'px-row' }, h('span', { style: 'width:90px;font-size:12px;font-family:var(--font-head)' }, name), row));
  }
  const shades = h('div', { class: 'px-row', style: 'gap:0' });
  for (let i = -4; i <= 4; i++) shades.appendChild(h('div', { style: `width:40px;height:18px;background:${shade(PAL.cu3, i / 5)}` }));
  app.appendChild(panel('Palette', [sw, ramps, h('div', { class: 'px-row' }, h('span', { style: 'width:90px;font-size:12px;font-family:var(--font-head)' }, 'shade(cu3)'), shades)]));
}

// 2. fonts + sprites
{
  const body = h('div', { class: 'px-col' });
  const s = surfaceIn(body, 520, 150, 4);
  s.clear(PAL.bg1);
  let y = 4;
  const ascii = ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~ °×·→←▲▼●';
  for (let i = 0; i < ascii.length; i += 56) { drawText(s, ascii.slice(i, i + 56), 6, y, { color: PAL.ink4 }); y += 10; }
  drawText(s, 'small 5x7 with shadow 0123456789', 6, y + 2, { color: PAL.au, shadow: PAL.void });
  drawText(s, 'GPURACE  1,284 pts', 6, y + 16, { font: 'display', color: PAL.good });
  drawText(s, 'Display 2x bold: Fastest!', 6, y + 36, { font: 'display', color: PAL.auHi, outline: PAL.cu1 });
  drawText(s, 'centered', 520 / 2, y + 62, { align: 'center', color: PAL.tealHi });
  drawText(s, 'right aligned', 514, y + 62, { align: 'right', color: PAL.heat3 });
  const m = measureText('measure me', 'display');
  drawText(s, `measure=${m.w}x${m.h}`, 6, y + 74, { color: PAL.ink3 });
  // sprites: from rows, flip, palette swap, 9-slice
  const ship = spriteFromRows(['..aa..', '.abba.', 'abccba', 'ab..ba', '.a..a.'], { a: PAL.si3, b: PAL.si5, c: PAL.au });
  const sw2 = paletteSwap(ship, { [PAL.si3]: PAL.heat2, [PAL.si5]: PAL.heat4 });
  s.blit(ship, 400, 8, { scale: 3 }); s.blit(flipSprite(ship), 424, 8, { scale: 3 }); s.blit(sw2, 448, 8, { scale: 3 });
  s.blit(ship, 472, 8, { scale: 3, flipX: true, alpha: 0.5 });
  drawNineSlice(s.ctx, panelSlice(PAL.void, PAL.bg2, PAL.bg3, PAL.bg0), 400, 40, 100, 44);
  drawText(s, '9-slice', 416, 58, { color: PAL.ink4 });
  s.dither({ x: 400, y: 92, w: 40, h: 12 }, PAL.si2, PAL.si4, 'checker');
  s.dither({ x: 442, y: 92, w: 40, h: 12 }, PAL.heat1, PAL.heat3, 'bayer', 0.3);
  s.dither({ x: 484, y: 92, w: 24, h: 12 }, PAL.volt1, PAL.volt4, 'diag');
  s.line(400, 120, 500, 140, PAL.au); s.line(400, 140, 500, 122, PAL.teal); s.frame(396, 108, 112, 36, PAL.ink1);
  app.appendChild(panel('Fonts, sprites and primitives', body));
}

// 3. blocks
{
  const body = h('div', { class: 'px-col' });
  const LW = 560;
  type Item = { w: number; h: number; label: string; draw: (ctx: CanvasRenderingContext2D, x: number, y: number, tick: number) => void };
  const rows: Array<{ title: string; kind: Block['kind']; items: Item[] }> = [];
  const mk = (b: Block, cellPx: number, label: string, state: BlockState = {}): Item => ({
    w: b.w * cellPx + 4, h: b.h * cellPx + 4, label,
    draw: (ctx, x, y, tick) => {
      ctx.save(); ctx.translate(x + 2 - b.x * cellPx, y + 2 - b.y * cellPx);
      drawBlock(ctx, b, cellPx, tick, { util: 0.6 + 0.4 * Math.sin(tick / 50 + b.w), ...state });
      ctx.restore();
    },
  });
  const DW = 40, DH = 30;
  const memAt = (x: number, y: number): Item => mk(memctl(3, 2, x, y), 16, x === 0 ? 'left' : x + 3 === DW ? 'right' : y === 0 ? 'top' : 'bottom', { dieW: DW, dieH: DH });
  rows.push({ title: 'COMPUTE  stripes = unit mix, columns = pipeline depth', kind: 'compute', items: [
    mk(compute(3, 3, 8, 2, U(4, 3, 2, 0.5, 0.5)), 16, 'mixed d8 w2'),
    mk(compute(3, 3, 16, 4, U(1, 1, 8, 0, 0)), 16, 'vec d16 w4'),
    mk(compute(3, 3, 4, 1, U(8, 1, 0, 0, 1)), 16, 'alu d4 w1'),
    mk(compute(3, 3, 24, 8, U(1, 3, 1, 4, 1)), 16, 'tex d24 w8'),
    mk(compute(2, 2, 6, 2, U(3, 3, 3, 0, 1)), 16, '2x2'),
    mk(compute(1, 1, 5, 2, U(3, 3, 3, 0, 1)), 16, '1x1'),
  ]});
  rows.push({ title: 'COMPUTE  sizes 12 / 16 / 24 px per cell', kind: 'compute', items: [12, 16, 24].map((cp) => mk(compute(2, 2, 10, 3, U(4, 3, 2, 1, 1)), cp, `${cp}px`)).concat([12, 16, 24].map((cp) => mk(compute(3, 2, 12, 3, U(2, 2, 6, 0, 1)), cp, `${cp}px`))) });
  rows.push({ title: 'FIXED  tex / rt / mat / ras', kind: 'fixed', items: (['tex', 'rt', 'mat', 'ras'] as const).map((fn) => mk(fixed(fn, 3, 3, 8), 16, fn))
    .concat((['tex', 'rt', 'mat', 'ras'] as const).map((fn) => mk(fixed(fn, 2, 2, 5), 12, fn + ' 12px'))).concat([mk(fixed('mat', 2, 2, 12), 24, 'mat 24px'), mk(fixed('rt', 2, 2, 12), 24, 'rt 24px')]) });
  rows.push({ title: 'CACHE  banks by associativity', kind: 'cache', items: [1, 2, 4, 8, 16].map((a) => mk(cache(3, 3, a), 16, `${a}-way`))
    .concat([mk(cache(2, 2, 4, 'edram'), 12, '12px'), mk(cache(2, 2, 8, 'sram'), 24, '24px'), mk(cache(4, 2, 16, 'mram'), 16, 'mram')]) });
  rows.push({ title: 'MEMCTL  pads face the nearest die edge', kind: 'memctl', items: [
    memAt(10, 0), memAt(10, DH - 2), mk(memctl(2, 3, 0, 10), 16, 'left', { dieW: DW, dieH: DH }), mk(memctl(2, 3, DW - 2, 10), 16, 'right', { dieW: DW, dieH: DH }),
    mk(memctl(4, 2, 10, 0), 24, 'top 24px', { dieW: DW, dieH: DH }), mk(memctl(3, 2, 10, 0), 12, 'top 12px', { dieW: DW, dieH: DH }),
  ]});
  rows.push({ title: 'ROUTER  crossbar; arbitration + buffers', kind: 'router', items: [
    mk(router(3, 3, 'fifo', 2), 16, 'fifo b2'), mk(router(3, 3, 'roundrobin', 8), 16, 'rr b8'), mk(router(3, 3, 'priority', 32), 16, 'prio b32'),
    mk(router(2, 2, 'roundrobin', 8), 12, '12px'), mk(router(2, 2, 'roundrobin', 8), 24, '24px'), mk(router(1, 1, 'fifo', 4), 16, '1x1'),
  ]});
  rows.push({ title: 'SCHEDULER  queue ladder + dispatch', kind: 'scheduler', items: (['static', 'roundrobin', 'worksteal', 'deadline', 'tiled'] as const).map((p) => mk(sched(3, 3, p, p === 'static' ? 8 : 128), 16, p))
    .concat([mk(sched(2, 2, 'worksteal', 32), 24, '24px'), mk(sched(2, 1, 'deadline', 16), 12, '12px')]) });
  rows.push({ title: 'CLOCK + POWER', kind: 'clock', items: [
    mk(clock(2, 2), 16, 'clock'), mk(clock(3, 3), 16, '3x3'), mk(clock(4, 2), 16, '4x2'), mk(clock(2, 2), 12, '12px'), mk(clock(2, 2), 24, '24px'),
    mk(power(3, 2), 16, 'power'), mk(power(3, 3), 12, '12px'), mk(power(2, 2), 24, '24px'), mk(power(2, 3), 16, 'power'),
  ]});
  rows.push({ title: 'STATES  normal / selected / invalid / hot / idle', kind: 'compute', items: (() => {
    const b = () => compute(3, 3, 10, 3, U(4, 3, 2, 1, 1));
    return [mk(b(), 16, 'normal'), mk(b(), 16, 'selected', { selected: true }), mk(b(), 16, 'invalid', { invalid: true }), mk(b(), 16, '70C', { tempC: 72 }), mk(b(), 16, '90C', { tempC: 90 }), mk(b(), 16, '110C', { tempC: 112 }), mk(b(), 16, 'idle', { util: 0 })];
  })() });
  // flow layout
  const placed: Array<{ it: Item; x: number; y: number }> = [];
  const titles: Array<{ t: string; y: number; kind: Block['kind'] }> = [];
  let y = 4;
  for (const r of rows) {
    titles.push({ t: r.title, y, kind: r.kind });
    y += 12;
    let x = 6, rowH = 0;
    for (const it of r.items) {
      if (x + Math.max(it.w, it.label.length * 6) > LW - 4) { x = 6; y += rowH + 12; rowH = 0; }
      placed.push({ it, x, y });
      x += Math.max(it.w, it.label.length * 6) + 8;
      rowH = Math.max(rowH, it.h);
    }
    y += rowH + 14;
  }
  const s = surfaceIn(body, LW, y, 4);
  frameFns.push((tick) => {
    s.clear(PAL.bg0);
    s.ctx.fillStyle = PAL.bg0;
    // subtle die texture behind
    drawDieBackground(s.ctx, Math.ceil(LW / 16), Math.ceil(y / 16), 16);
    for (const t of titles) drawText(s, t.t, 6, t.y, { color: BLOCK_ACCENT[t.kind], shadow: PAL.void });
    for (const p of placed) {
      p.it.draw(s.ctx, p.x, p.y, tick);
      drawText(s, p.it.label, p.x + 2, p.y + p.it.h + 1, { color: PAL.ink3, shadow: PAL.void });
    }
  });
  app.appendChild(panel('Blocks', body));
}

// 4. die + links + overlays
{
  const body = h('div', { class: 'px-col' });
  const dieW = 28, dieH = 18, cp = 16;
  const blocks: Block[] = [
    memctl(4, 2, 2, 0), memctl(4, 2, 8, 0), memctl(2, 4, 0, 6), memctl(2, 4, dieW - 2, 5), memctl(4, 2, 18, dieH - 2),
    sched(3, 3, 'worksteal', 64, 2, 4),
    router(3, 3, 'roundrobin', 8, 12, 7),
    compute(4, 4, 12, 3, U(4, 3, 2, 1, 1), 6, 4),
    compute(4, 4, 8, 2, U(2, 2, 6, 0, 1), 16, 3),
    compute(4, 3, 20, 4, U(1, 3, 1, 4, 1), 20, 9),
    cache(3, 3, 8, 'sram', 6, 9),
    cache(3, 3, 4, 'sram', 15, 11),
    fixed('rt', 3, 3, 8, 22, 3), fixed('mat', 3, 3, 8, 10, 12), fixed('tex', 3, 3, 8, 24, 13), fixed('ras', 2, 3, 6, 0, 11),
    clock(2, 2, 12, 3),
    power(3, 2, 2, 15), power(3, 2, 25, 0),
  ];
  const byId = (i: number) => blocks[i]!;
  const links: Array<{ l: Link; a: Block; b: Block }> = [
    [5, 6, 8, 'metal'], [6, 7, 16, 'metal'], [6, 8, 32, 'optical'], [6, 9, 4, 'metal'], [6, 10, 64, 'metal'], [6, 11, 2, 'optical'], [6, 12, 8, 'optical'], [7, 0, 8, 'metal'], [8, 4, 16, 'optical'], [9, 3, 1, 'metal'],
  ].map(([a, b, lanes, medium]) => ({ l: { a: byId(a as number).id, b: byId(b as number).id, lanes: lanes as number, medium: medium as 'metal' | 'optical' }, a: byId(a as number), b: byId(b as number) }));
  const W = dieW * cp, H = dieH * cp;
  const tr = tabs([{ id: 'none', label: 'Die' }, { id: 'heat', label: 'Temperature' }, { id: 'volt', label: 'Voltage' }, { id: 'cong', label: 'Congestion' }], (id) => { mode = id; });
  let mode = 'none';
  body.appendChild(tr);
  const s = surfaceIn(body, W, H, 4);
  // synthetic fields
  const fl = (f: (x: number, y: number) => number) => { const a = new Float32Array(dieW * dieH); for (let y = 0; y < dieH; y++) for (let x = 0; x < dieW; x++) a[y * dieW + x] = f(x, y); return a; };
  const temp = fl((x, y) => 45 + 55 * Math.exp(-((x - 8) ** 2 + (y - 6) ** 2) / 30) + 40 * Math.exp(-((x - 22) ** 2 + (y - 10) ** 2) / 18));
  const volt = fl((x, y) => 0.78 + 0.12 * Math.exp(-((x - 4) ** 2 + (y - 16) ** 2) / 60) + 0.1 * Math.exp(-((x - 26) ** 2 + (y - 1) ** 2) / 60));
  const cong = fl((x, y) => Math.max(0, Math.min(1.2, 0.2 + 0.9 * Math.exp(-((x - 13) ** 2 + (y - 8) ** 2) / 20) + 0.15 * Math.sin(x / 2) * Math.cos(y / 2))));
  frameFns.push((tick) => {
    s.clear(PAL.void);
    drawDieBackground(s.ctx, dieW, dieH, cp);
    for (const k of links) drawLink(s.ctx, k.l, k.a, k.b, cp, tick, 0.4 + 0.4 * Math.sin(tick / 90));
    blocks.forEach((b, i) => drawBlock(s.ctx, b, cp, tick, { util: 0.5 + 0.5 * Math.sin(tick / 60 + i), dieW, dieH, selected: i === 7, invalid: i === 15 }));
    if (mode === 'heat') { drawOverlay(s.ctx, temp, dieW, dieH, cp, heatColor, 45, 140, 0.75); drawLegend(s.ctx, 8, H - 30, heatColor, 45, 140, { label: 'TEMP C', width: 90 }); }
    if (mode === 'volt') { drawOverlay(s.ctx, volt, dieW, dieH, cp, coolColor, 0.75, 0.95, 0.75); drawLegend(s.ctx, 8, H - 30, coolColor, 0.75, 0.95, { label: 'VOLT', width: 90, format: (v) => v.toFixed(2) }); }
    if (mode === 'cong') { drawOverlay(s.ctx, cong, dieW, dieH, cp, congestionColor, 0, 1.1, 0.75); drawLegend(s.ctx, 8, H - 30, congestionColor, 0, 1.1, { label: 'CONGESTION', width: 90, format: (v) => v.toFixed(1) }); }
  });
  app.appendChild(panel('Die, links (metal / optical) and overlays', body));

  // overlay ramps side by side
  const ob = h('div', { class: 'px-row', style: 'align-items:flex-start' });
  for (const [name, ramp, f, lo, hi] of [['heat', heatColor, temp, 45, 140], ['cool', coolColor, volt, 0.75, 0.95], ['congestion', congestionColor, cong, 0, 1.1]] as const) {
    const cell = h('div', { style: 'width:300px' });
    const ss = surfaceIn(cell, 140, 110, 4);
    ss.clear(PAL.bg0);
    drawOverlay(ss.ctx, f, dieW, dieH, 5, ramp, lo, hi, 1);
    ss.ctx.fillStyle = PAL.void; ss.ctx.fillRect(0, 90, 140, 20);
    drawLegend(ss.ctx, 6, 82, ramp, lo, hi, { width: 80, format: (v) => (hi < 5 ? v.toFixed(1) : String(Math.round(v))) });
    drawText(ss, name, 138, 4, { align: 'right', color: PAL.white, shadow: PAL.void });
    ob.appendChild(cell);
  }
  app.appendChild(panel('Overlay ramps (dithered between steps)', ob));
}

// 5. fx
{
  const body = h('div', { class: 'px-col' });
  const fx = new Fx();
  const W = 360, H = 120;
  const s = surfaceIn(body, W, H, 4);
  const blk = compute(3, 3, 10, 3, U(4, 3, 2, 1, 1));
  let flashT = 1;
  const row = h('div', { class: 'px-row' },
    button('Floating number', () => fx.floatText(60 + Math.random() * 240, 70, `+${Math.floor(Math.random() * 900)}`, { color: PAL.good, font: 'display' }), { variant: 'primary' }),
    button('Damage', () => fx.floatText(180, 80, '-12.5 W', { color: PAL.bad })),
    button('Sparkle', () => fx.sparkle(180, 60, { count: 24 }), { variant: 'good' }),
    button('Shake', () => fx.shake(4, 320)),
    button('Flash', () => fx.flash(PAL.white, 220, 0.5)),
    button('Block flash', () => { flashT = 0; }),
  );
  body.appendChild(row);
  frameFns.push((tick, dt) => {
    fx.update(dt);
    const o = fx.shakeOffset();
    s.clear(PAL.bg1);
    s.ctx.save(); s.ctx.translate(o.x, o.y);
    drawDieBackground(s.ctx, Math.ceil(W / 16), Math.ceil(H / 16), 16);
    s.ctx.save(); s.ctx.translate(150, 36); drawBlock(s.ctx, blk, 16, tick, { util: 0.8 }); flashRect(s.ctx, 0, 0, 48, 48, flashT); s.ctx.restore();
    fx.draw(s, W, H);
    s.ctx.restore();
    flashT = Math.min(1, flashT + dt / 400);
  });
  app.appendChild(panel('FX: float, sparkle, shake, flash', body));
}

// 6. UI kit
{
  const body = h('div', { class: 'px-col' });
  const tb = tabs(['Overview', 'Thermals', 'Power', 'Yield'], () => {});
  const bt = h('div', { class: 'px-row' },
    button('Default', () => toast('Default clicked', 'info')),
    button('Primary', () => toast('Design saved', 'good'), { variant: 'primary' }),
    button('Danger', () => toast('Thermal limit exceeded', 'bad'), { variant: 'danger' }),
    button('Gold', () => toast('Research complete', 'gold' as 'info'), { variant: 'good' }),
    button('Ghost', () => toast('Heads up: low budget', 'warn'), { variant: 'ghost' }),
    button('Disabled', undefined, { disabled: true }),
    tooltip(button('Hover me', () => {}, { title: '' }), 'Tooltips are pixel boxes that follow the mouse'),
    button('Modal', () => modal('Confirm tape-out', h('div', { class: 'px-col' }, h('div', null, 'Taping out locks the design and costs $4.2M. Continue?'), bar(0.42, { label: 'Budget used', tone: 'warn' })), [{ label: 'Cancel' }, { label: 'Tape out', variant: 'primary', onClick: () => { toast('Taped out!', 'good'); } }]), { variant: 'primary' }),
  );
  const sl = h('div', { class: 'px-row' },
    slider({ min: 0.5, max: 2, step: 0.05, value: 1.2, label: 'Voltage', format: (v) => `${v.toFixed(2)} V` }),
    slider({ min: 1, max: 64, value: 16, label: 'Lanes', format: (v) => `${v}x` }),
    select(['SRAM', 'eDRAM', 'MRAM'], 'eDRAM', (v) => toast(`Cell: ${v}`, 'info')),
    select([{ value: 'a', label: 'Static' }, { value: 'b', label: 'Work stealing' }], 'b', () => {}),
  );
  const st = h('div', { class: 'px-row' }, stat('Score', '1,284', { tone: 'gold' }), stat('FPS', '144.2', { tone: 'good' }), stat('Power', '312 W', { tone: 'warn' }), stat('Peak temp', '97 C', { tone: 'bad' }), stat('Yield', '71%', { tone: 'info' }), stat('Cost', '$212'));
  const br = h('div', { class: 'px-row', style: 'align-items:flex-start' },
    bar(0.82, { tone: 'good', label: 'Utilisation' }), bar(0.55, { tone: 'warn', label: 'Memory BW' }), bar(0.18, { tone: 'bad', label: 'Cache hit' }), bar(0.6, { label: 'Default' }));
  const tbl = table(['Block', 'Kind', 'Util', 'Temp C', 'Power W'], [['cluster0', 'compute', 0.82, 74.2, 38.1], ['l2', 'cache', 0.55, 61.0, 8.4], ['mc0', 'memctl', 0.91, 68.5, 12.9], ['rt0', 'fixed', 0.33, 58.7, 6.2]]);
  body.append(tb, bt, sl, st, br, tbl);
  app.appendChild(panel('UI kit', body));
}

// ---------------------------------------------------------------------------
let last = performance.now(), tick = 0;
function loop(now: number) {
  const dt = Math.min(100, now - last); last = now; tick++;
  for (const f of frameFns) f(tick, dt);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
(window as unknown as { __demoReady: boolean }).__demoReady = true;

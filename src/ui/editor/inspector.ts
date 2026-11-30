/** Right-hand column: selection inspector, package panel and software focus. */
import { BLOCK_ACCENT } from '../../render/blocks';
import { COOLER_ORDER, MEMORY_ORDER, NODE_ORDER } from '../../sim/catalog';
import type { Block, BlockReport, GpuDesign, Link, SwOpt, UnitKind } from '../../sim/types';
import { SW_OPTS, UNIT_KINDS } from '../../sim/types';
import { WORKLOAD_BY_ID } from '../../sim/workloads';
import type { App } from '../app';
import { bar, button, h, tabs, type BarEl } from '../kit/kit';
import { handbookLink } from '../handbook/link';
import type { Gating } from './gating';
import { BLOCK_INFO, linkKey, rectFree, sameLink, type Editor } from './model';
import { capSlider, fmt, gatedSelect, readout } from './widgets';

type Tab = 'inspect' | 'package' | 'software';
const SRC = 'inspector';

const UNIT_LABEL: Record<UnitKind, string> = { alu: 'ALU (integer)', fp: 'FP (scalar)', vec: 'Vector', tex: 'Texture', bp: 'Branch predict' };
const SW_LABEL: Record<SwOpt, string> = { shader: 'Shader compiler', batch: 'Batching', hints: 'Scheduler hints', locality: 'Locality' };
const SW_HINT: Record<SwOpt, string> = {
  shader: 'Compiler work: fewer primitive ops per shading op.',
  batch: 'Driver: larger tasks, less dispatch load, more latency.',
  hints: 'Driver: tells the scheduler what work suits which executor.',
  locality: 'Driver: reorders work to shrink the working set.',
};
/** Adds a small handbook "?" to a field's label (gated select or slider). Returns the field. */
function help<T extends HTMLElement>(field: T, key: string): T {
  const sel = field.classList.contains('ed-field') ? field.querySelector('select') : null;
  if (sel) {
    // the label column is narrow: put the "?" beside the select instead
    const wrap = h('span', { class: 'hb-field-ctl' });
    sel.replaceWith(wrap);
    wrap.append(sel, handbookLink(key, '?'));
    return field;
  }
  const label = field.querySelector('.ed-field-label') ?? field.querySelector('.px-slider-head > span:first-child') ?? field.querySelector('.ed-subhead');
  (label ?? field).append(handbookLink(key, '?'));
  return field;
}

const MEM_GB = [0.004, 0.008, 0.016, 0.032, 0.064, 0.128, 0.256, 0.512, 1, 2, 4, 8, 16, 24, 32, 48, 64, 96, 128];

/** Checkbox row for the numeric formats a datapath handles natively. fp32 is always the floor. */
function formatsRow(current: string[] | undefined, onChange: (formats: string[]) => void): HTMLElement {
  const all: [string, string][] = [['fp64', 'FP64'], ['fp32', 'FP32'], ['fp16', 'FP16'], ['bf16', 'BF16'], ['int8', 'INT8'], ['int4', 'INT4']];
  const set = new Set(current && current.length ? current : ['fp32']);
  const row = h('div', { class: 'ed-formats', style: 'display:flex;flex-wrap:wrap;gap:4px 10px;font-size:14px;' });
  for (const [id, label] of all) {
    const box = h('input', { type: 'checkbox', checked: set.has(id) });
    box.addEventListener('change', () => {
      if (box.checked) set.add(id);
      else set.delete(id);
      if (set.size === 0) {
        set.add('fp32');
        (row.querySelector('input[data-f="fp32"]') as HTMLInputElement).checked = true;
      }
      onChange(all.map((a) => a[0]).filter((f) => set.has(f)));
    });
    box.dataset.f = id;
    row.append(h('label', { style: 'display:flex;align-items:center;gap:4px;' }, box, label));
  }
  return row;
}

export class Inspector {
  readonly el: HTMLElement;
  private body: HTMLElement;
  private tabsEl;
  private tab: Tab = 'inspect';
  private live: ((r: BlockReport | undefined) => void) | null = null;
  private liveLink: (() => void) | null = null;
  private liveExtra: (() => void) | null = null;
  private offs: Array<() => void> = [];

  constructor(private ed: Editor, private app: App, private gating: Gating, private toast: (m: string, t?: 'warn' | 'bad' | 'good' | 'info') => void) {
    this.tabsEl = tabs([{ id: 'inspect', label: 'Inspect' }, { id: 'package', label: 'Package' }, { id: 'software', label: 'Software' }], (id) => { this.tab = id as Tab; this.render(); }, 'inspect');
    this.body = h('div', { class: 'ed-insp-body' });
    this.el = h('aside', { class: 'ed-right' }, this.tabsEl, this.body);
    this.offs.push(ed.on((e) => {
      if (e.type === 'selection') { if (ed.sel && this.tab !== 'inspect') { this.tab = 'inspect'; this.tabsEl.select('inspect', true); } this.render(); }
      else if (e.type === 'design' && e.source !== SRC) this.render();
      else if (e.type === 'features') this.render();
      else if (e.type === 'result' || e.type === 'view') this.updateLive();
    }));
    this.render();
  }

  dispose() { for (const f of this.offs) f(); }

  private render() {
    const scroll = this.body.scrollTop;
    this.live = this.liveLink = this.liveExtra = null;
    const kids: Node[] = [];
    if (this.tab === 'inspect') {
      const b = this.ed.selectedBlock(), l = this.ed.selectedLink();
      if (b) kids.push(...this.blockView(b));
      else if (l) kids.push(...this.linkView(l));
      else kids.push(...this.emptyView());
    } else if (this.tab === 'package') kids.push(...this.packageView());
    else kids.push(...this.softwareView());
    this.body.replaceChildren(...kids);
    this.body.scrollTop = scroll;
    this.updateLive();
  }

  private updateLive() {
    const b = this.ed.selectedBlock();
    const r = this.ed.report();
    this.live?.(b ? r?.blocks.find((x) => x.id === b.id) : undefined);
    this.liveLink?.();
    this.liveExtra?.();
    const name = this.benchName();
    for (const el of this.body.querySelectorAll('.ed-live-bench')) if (el.textContent !== name) el.textContent = name;
  }

  // ---------------------------------------------------------------------------
  private setBlock<T extends Block>(id: string, key: string, fn: (b: T, d: GpuDesign) => void | boolean, structural = false) {
    return this.ed.commit((d) => {
      const b = d.blocks.find((x) => x.id === id) as T | undefined;
      if (!b) return false;
      return fn(b, d);
    }, { key: `${id}:${key}`, source: structural ? undefined : SRC, structural });
  }

  private section(title: string, ...kids: Array<Node | null | false>): HTMLElement {
    const head = h('h3', { class: 'ed-sec-title' }, title, title === 'Live' ? h('span', { class: 'ed-live-bench' }, this.benchName()) : null);
    return h('section', { class: 'ed-sec' }, head, ...kids.filter(Boolean) as Node[]);
  }

  private emptyView(): Node[] {
    const d = this.ed.design;
    const used = d.blocks.reduce((s, b) => s + b.w * b.h, 0);
    const counts = new Map<string, number>();
    for (const b of d.blocks) counts.set(b.kind, (counts.get(b.kind) ?? 0) + 1);
    const ro = [
      readout('Die', `${d.dieW} x ${d.dieH} cells`), readout('Area used', fmt.pct(used / (d.dieW * d.dieH))),
      readout('Blocks', String(d.blocks.length)), readout('Links', String(d.links.length)),
      readout('Mem channels', String(this.ed.layout.channels)),
    ];
    return [
      this.section('Nothing selected',
        h('p', { class: 'ed-help' }, 'Click a block or link to inspect it. Pick a block kind on the left and drag a rectangle on the die to place one. Use the Link tool to wire blocks together.'),
        h('p', { class: 'ed-help' }, 'Select a compute or fixed block to see its memory route (gold, cache levels L1, L2...) and dispatch route (teal).'),
      ),
      this.section('Design', h('div', { class: 'ed-ro-grid' }, ...ro),
        h('div', { class: 'ed-kind-counts' }, ...[...counts].map(([k, n]) => h('span', { class: 'ed-kchip', style: `--k:${BLOCK_ACCENT[k as Block['kind']]}` }, `${n} ${BLOCK_INFO[k as Block['kind']].name}`)))),
    ];
  }

  // ---------------------------------------------------------------------------
  private blockView(b: Block): Node[] {
    const ed = this.ed, g = this.gating;
    const info = BLOCK_INFO[b.kind];
    const idInput = h('input', { class: 'ed-text', value: b.id, maxLength: 24, spellcheck: false }) as HTMLInputElement;
    const rename = () => {
      const nid = idInput.value.trim();
      if (nid === b.id) return;
      if (!/^[A-Za-z0-9_-]{1,24}$/.test(nid) || ed.design.blocks.some((x) => x.id === nid)) { this.toast('Ids must be unique letters, digits, - or _.', 'warn'); idInput.value = b.id; return; }
      ed.commit((d) => {
        const bb = d.blocks.find((x) => x.id === b.id);
        if (!bb) return false;
        bb.id = nid;
        for (const l of d.links) { if (l.a === b.id) l.a = nid; if (l.b === b.id) l.b = nid; }
      });
      ed.select({ type: 'block', id: nid });
    };
    idInput.addEventListener('change', rename);
    idInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') idInput.blur(); e.stopPropagation(); });

    const geo = (['x', 'y', 'w', 'h'] as const).map((k) => {
      const inp = h('input', { class: 'ed-num', type: 'number', value: String(b[k]), min: k === 'w' || k === 'h' ? '1' : '0', max: '32', step: '1' }) as HTMLInputElement;
      inp.addEventListener('change', () => {
        const v = Math.round(Number(inp.value));
        const r = { x: b.x, y: b.y, w: b.w, h: b.h, [k]: v };
        if (!Number.isFinite(v) || !rectFree(ed.design, r, b.id)) { this.toast('That position overlaps another block or leaves the die.', 'warn'); inp.value = String(b[k]); return; }
        this.setBlock(b.id, 'geo', (bb) => { bb[k] = v; }, true);
      });
      inp.addEventListener('keydown', (e) => e.stopPropagation());
      return h('label', { class: 'ed-geo' }, h('span', null, k.toUpperCase()), inp);
    });

    const params: Node[] = [];
    const depthCap = g.cap('depth', 24);
    switch (b.kind) {
      case 'compute': {
        params.push(help(capSlider({ label: 'Pipeline depth', min: 3, max: 24, value: b.pipelineDepth, cap: depthCap, hint: 'Deeper = higher clock, larger branch flush penalty, more latch area.', onInput: (v) => this.setBlock<typeof b>(b.id, 'depth', (x) => { x.pipelineDepth = v; }) }), 'concept:pipeline-depth'));
        params.push(help(capSlider({ label: 'Issue width', min: 1, max: 8, value: b.issueWidth, cap: g.cap('issue', 8), hint: 'Ops per cycle per lane. Extracts ILP; area grows superlinearly.', onInput: (v) => this.setBlock<typeof b>(b.id, 'issue', (x) => { x.issueWidth = v; }) }), 'concept:issue-width'));
        const total = () => UNIT_KINDS.reduce((s, u) => s + Math.max(0, (ed.block(b.id) as typeof b | undefined)?.units[u] ?? 0), 0) || 1;
        const shares = new Map<UnitKind, HTMLElement>();
        const syncShares = () => { const bb = ed.block(b.id) as typeof b | undefined; if (!bb) return; const t = total(); for (const [u, el] of shares) el.textContent = fmt.pct(bb.units[u] / t); };
        const unitRows = UNIT_KINDS.map((u) => {
          const share = h('span', { class: 'ed-share' });
          shares.set(u, share);
          const s = capSlider({ label: UNIT_LABEL[u], min: 0, max: 10, step: 0.5, value: b.units[u], format: (v) => v.toFixed(1), onInput: (v) => { this.setBlock<typeof b>(b.id, `u:${u}`, (x) => { x.units[u] = v; }); syncShares(); } });
          return h('div', { class: 'ed-unit-row' }, s, share);
        });
        params.push(h('div', { class: 'ed-subhead' }, 'Execution area mix'), ...unitRows);
        params.push(help(h('div', { class: 'ed-subhead' }, 'Vector formats'), 'concept:numeric-formats'),
          formatsRow(b.formats, (f) => this.setBlock<typeof b>(b.id, 'formats', (x) => { x.formats = f as typeof b.formats; })),
          h('p', { class: 'ed-help' }, 'Formats the vector datapath handles natively. Narrow formats pack more elements per lane (FP16 2x, INT8 4x, INT4 8x; FP64 half); each extra format costs about 7% of vector throughput in area. Work in a format that is not built in is widened to the next one that is, with no packing gain.'));
        queueMicrotask(syncShares);
        break;
      }
      case 'fixed':
        params.push(help(gatedSelect('Function', [
          { value: 'tex', label: 'Texture sampling', feature: 'fixed:tex' }, { value: 'rt', label: 'Ray traversal', feature: 'fixed:rt' },
          { value: 'mat', label: 'Matrix MAC', feature: 'fixed:mat' }, { value: 'ras', label: 'Rasteriser', feature: 'fixed:ras' },
        ], b.fn, g, (v) => this.setBlock<typeof b>(b.id, 'fn', (x) => { x.fn = v as typeof b.fn; })), `op:${b.fn}`));
        params.push(capSlider({ label: 'Pipeline depth', min: 2, max: 16, value: b.pipelineDepth, cap: Math.min(16, depthCap), hint: 'Deeper = higher clock, more latency and latch area.', onInput: (v) => this.setBlock<typeof b>(b.id, 'depth', (x) => { x.pipelineDepth = v; }) }));
        if (b.fn === 'mat') {
          params.push(help(h('div', { class: 'ed-subhead' }, 'Matrix formats'), 'concept:numeric-formats'),
            formatsRow(b.formats, (f) => this.setBlock<typeof b>(b.id, 'formats', (x) => { x.formats = f as typeof b.formats; })),
            h('p', { class: 'ed-help' }, 'Formats built into the multiply-accumulate array. Same rules as a vector datapath: narrow formats pack denser, every extra format costs area, and unsupported formats get no packing gain.'));
        }
        break;
      case 'cache': {
        const aCap = g.cap('assoc', 16);
        params.push(gatedSelect('Associativity', [1, 2, 4, 8, 16].map((a) => ({ value: String(a), label: `${a}-way`, feature: a > aCap ? `assoc:${a}` : undefined })), String(b.assoc), g,
          (v) => this.setBlock<typeof b>(b.id, 'assoc', (x) => { x.assoc = Number(v); })));
        params.push(gatedSelect('Line size', [32, 64, 128, 256, 512].map((a) => ({ value: String(a), label: `${a} B` })), String(b.lineBytes), g,
          (v) => this.setBlock<typeof b>(b.id, 'line', (x) => { x.lineBytes = Number(v); })));
        params.push(help(gatedSelect('Cell', Object.values(this.app.tech.cacheCells).map((c) => ({ value: c.id, label: c.name, feature: `cell:${c.id}` })), b.cell, g,
          (v) => this.setBlock<typeof b>(b.id, 'cell', (x) => { x.cell = v; })), `cell:${b.cell}`));
        params.push(h('p', { class: 'ed-help' }, 'More ways: fewer conflict misses, slower lookup. Larger lines help streaming, hurt random access. Level = position on the route to memory.'));
        break;
      }
      case 'memctl': {
        const i = ed.layout.index.get(b.id);
        const ch = i === undefined ? 0 : ed.layout.channelsOf[i] ?? 0;
        const mem = this.app.tech.memories[ed.design.pkg.memory];
        params.push(h('div', { class: 'ed-ro-grid' }, readout('Channels', String(ch)), readout('Memory', mem?.name ?? '?')));
        params.push(h('p', { class: 'ed-help' }, mem?.stacked ? 'Stacked memory: channels scale with controller area and add heat over it.' : `Channels come from cells touching the die edge (${mem?.edgeCellsPerChannel ?? 2} per channel).`));
        break;
      }
      case 'router':
        params.push(help(gatedSelect('Arbitration', [
          { value: 'fifo', label: 'FIFO', feature: 'arb:fifo' }, { value: 'roundrobin', label: 'Round robin', feature: 'arb:roundrobin' }, { value: 'priority', label: 'Priority', feature: 'arb:priority' },
        ], b.arbitration, g, (v) => this.setBlock<typeof b>(b.id, 'arb', (x) => { x.arbitration = v as typeof b.arbitration; })), `arb:${b.arbitration}`));
        params.push(capSlider({ label: 'Buffer depth', min: 1, max: 32, value: b.bufferDepth, hint: 'Entries per port. Deeper absorbs bursts, adds latency and area.', onInput: (v) => this.setBlock<typeof b>(b.id, 'buf', (x) => { x.bufferDepth = v; }) }));
        break;
      case 'scheduler':
        params.push(help(gatedSelect('Policy', [
          { value: 'static', label: 'Static', feature: 'policy:static' }, { value: 'roundrobin', label: 'Round robin', feature: 'policy:roundrobin' },
          { value: 'worksteal', label: 'Work stealing', feature: 'policy:worksteal' }, { value: 'deadline', label: 'Deadline', feature: 'policy:deadline' }, { value: 'tiled', label: 'Tiled', feature: 'policy:tiled' },
        ], b.policy, g, (v) => this.setBlock<typeof b>(b.id, 'policy', (x) => { x.policy = v as typeof b.policy; })), `policy:${b.policy}`));
        params.push(capSlider({ label: 'Queue depth', min: 4, max: 256, step: 4, value: b.queueDepth, hint: 'Queue entries. Deeper smooths bursts, slows the dispatch loop.', onInput: (v) => this.setBlock<typeof b>(b.id, 'queue', (x) => { x.queueDepth = v; }) }));
        params.push(h('p', { class: 'ed-help' }, ({ static: 'Fixed assignment: no overhead, poor balance under bursts.', roundrobin: 'Even spread: cheap, ignores what each executor is good at.', worksteal: 'Idle executors pull work: good balance, cost grows with distance.', deadline: 'Priority by frame deadline: best tail latency, highest dispatch cost.', tiled: 'Bins work by screen region: better locality, extra memory traffic.' })[b.policy]));
        break;
      case 'clock': {
        params.push(help(gatedSelect('Generator', Object.values(this.app.tech.clocks).map((c) => ({ value: c.id, label: c.name, feature: `clock:${c.id}` })), b.tech, g,
          (v) => this.setBlock<typeof b>(b.id, 'tech', (x) => { x.tech = v; })), `clock:${b.tech}`));
        const auto = h('input', { type: 'checkbox', checked: b.targetGHz === null }) as HTMLInputElement;
        const target = capSlider({ label: 'Target clock', min: 0.05, max: 6, step: 0.05, value: b.targetGHz ?? 1, format: (v) => `${v.toFixed(2)} GHz`, onInput: (v) => { auto.checked = false; this.setBlock<typeof b>(b.id, 'target', (x) => { x.targetGHz = v; }); } });
        auto.addEventListener('change', () => this.setBlock<typeof b>(b.id, 'auto', (x) => { x.targetGHz = auto.checked ? null : target.get(); }));
        params.push(h('label', { class: 'ed-check' }, auto, 'Run at fastest safe clock'), target);
        params.push(h('p', { class: 'ed-help' }, 'Each block runs in the domain of its nearest clock source; distance adds skew.'));
        break;
      }
      case 'power': {
        const node = this.app.tech.nodes[ed.design.pkg.node];
        const lo = node?.vMin ?? 0.5, hi = node?.vMax ?? 3;
        params.push(capSlider({ label: 'Supply voltage', min: lo, max: hi, step: 0.01, value: Math.min(hi, Math.max(lo, b.voltage)), format: (v) => `${v.toFixed(2)} V`, hint: `Nominal ${node?.vNominal ?? '?'} V. Higher = faster, hotter, shorter life.`, onInput: (v) => this.setBlock<typeof b>(b.id, 'v', (x) => { x.voltage = v; }) }));
        params.push(h('p', { class: 'ed-help' }, 'Blocks draw from the nearest power block; distance adds IR droop.'));
        break;
      }
    }

    // links of this block
    const links = ed.design.links.filter((l) => l.a === b.id || l.b === b.id);
    const linkRows = links.map((l) => {
      const other = l.a === b.id ? l.b : l.a;
      return h('div', { class: 'ed-linkrow' },
        h('button', { class: 'ed-linkbtn', type: 'button', onclick: () => ed.select({ type: 'link', a: l.a, b: l.b }) }, `→ ${other}`, h('span', { class: 'px-muted' }, ` ${l.lanes}x ${l.medium}`)),
        h('button', { class: 'ed-x', type: 'button', title: 'Delete link', onclick: () => ed.commit((d) => { d.links = d.links.filter((q) => !sameLink(q, l.a, l.b)); }) }, 'x'));
    });

    // live numbers
    const ro = {
      clock: readout('Clock'), fmax: readout('Fmax'), volt: readout('Voltage'), temp: readout('Temp'),
      power: readout('Power'), util: readout(b.kind === 'cache' ? 'Port load' : 'Busy'), dom: readout('Domains'),
    };
    if (b.kind === 'cache') {
      ro.util.title = 'Share of the cache\'s read bandwidth in use. Low is normal and good; near 100% means the cache itself has become the bottleneck. Hit rate is the number that says whether the cache is doing its job.';
    }
    const extra: HTMLElement[] = [];
    let share: Record<string, BarEl> | null = null;
    let hit: ReturnType<typeof readout> | null = null, cap: ReturnType<typeof readout> | null = null;
    if (b.kind === 'compute' || b.kind === 'fixed') {
      share = { execute: bar(0, { label: 'Execute', tone: 'good' }), memory: bar(0, { label: 'Memory stall', tone: 'info' }), branch: bar(0, { label: 'Branch flush', tone: 'warn' }), dispatch: bar(0, { label: 'Dispatch wait', tone: 'gold' }), idle: bar(0, { label: 'Idle', tone: 'neutral' }) };
      extra.push(h('div', { class: 'ed-subhead' }, 'Time share'), h('div', { class: 'ed-bars' }, ...Object.values(share)));
    }
    if (b.kind === 'cache') { hit = readout('Hit rate'); cap = readout('Capacity'); }
    const routeEl = h('div', { class: 'ed-route' });
    if (b.kind === 'cache' || b.kind === 'router' || b.kind === 'memctl') {
      // Which executors' routes pass through this block, and at what cache level.
      const L = ed.layout, i = L.index.get(b.id);
      const users: string[] = [];
      if (i !== undefined) {
        for (const e of L.executors) {
          const r = L.memRoute[e];
          const pos = r ? r.nodes.indexOf(i) : -1;
          const viaSched = L.schedRoute[e]?.nodes.includes(i) ?? false;
          if (pos < 0 && !viaSched) continue;
          const lv = r ? r.nodes.slice(0, pos + 1).filter((n) => L.blocks[n]!.kind === 'cache').length : 0;
          users.push(b.kind === 'cache' && pos >= 0 ? `${L.blocks[e]!.id} (L${lv})` : L.blocks[e]!.id);
        }
      }
      routeEl.append(h('div', null, h('span', { class: 'ed-route-k ed-gold' }, 'Serves '),
        users.length ? h('span', null, users.join(', ')) : h('span', { class: 'ed-bad' }, b.kind === 'memctl' ? 'nothing: no core\'s route to memory reaches it' : 'nothing: not on any core\'s route')));
    }
    if (b.kind === 'compute' || b.kind === 'fixed') {
      const L = ed.layout, i = L.index.get(b.id);
      const describe = (r: { nodes: number[] } | null | undefined, mem: boolean) => {
        if (!r) return h('span', { class: 'ed-bad' }, mem ? 'no route to memory: sits idle' : 'not linked to a scheduler: sits idle');
        let lv = 1;
        return h('span', null, [b.id, ...r.nodes.map((n) => { const nb = L.blocks[n]!; return nb.kind === 'cache' ? `${nb.id} (L${lv++})` : nb.id; })].join(' → '));
      };
      if (i !== undefined) routeEl.append(
        h('div', null, h('span', { class: 'ed-route-k ed-gold' }, 'Memory '), describe(L.memRoute[i], true)),
        h('div', null, h('span', { class: 'ed-route-k ed-teal' }, 'Dispatch '), describe(L.schedRoute[i], false)));
    }
    this.live = (r) => {
      const has = !!r;
      ro.clock.set(has ? `${fmt.n(r.clockGHz, 2)} GHz` : '-');
      ro.fmax.set(has && r.fmaxGHz > 0 ? `${fmt.n(r.fmaxGHz, 2)} GHz` : '-');
      ro.volt.set(has ? `${fmt.n(r.voltage, 2)} V` : '-');
      ro.temp.set(has ? `${fmt.n(r.tempC, 0)} °C` : '-', has && r.tempC > 95 ? 'bad' : has && r.tempC > 80 ? 'warn' : '');
      ro.power.set(has ? `${fmt.n(r.dynamicW + r.leakageW, 2)} W` : '-');
      ro.util.set(has ? fmt.pct(r.utilisation) : '-');
      ro.dom.set(has ? `${r.clockDomain ?? '-'} / ${r.powerDomain ?? '-'}` : '-');
      if (share) for (const k of Object.keys(share)) share[k]!.set(r?.timeShare ? (r.timeShare as unknown as Record<string, number>)[k] ?? 0 : 0);
      hit?.set(has && r.hitRate !== undefined ? fmt.pct(r.hitRate, 1) : '-');
      cap?.set(has && r.capacityKB !== undefined ? `${fmt.n(r.capacityKB, r.capacityKB < 10 ? 2 : 0)} KB` : '-');
    };

    const roGrid = b.kind === 'cache'
      ? h('div', { class: 'ed-ro-grid' }, hit, cap, ...Object.values(ro))
      : h('div', { class: 'ed-ro-grid' }, ...Object.values(ro), hit, cap);
    return [
      h('div', { class: 'ed-insp-head' },
        h('span', { class: 'ed-kchip', style: `--k:${BLOCK_ACCENT[b.kind]}` }, info.name), handbookLink(`block:${b.kind}`, '?'), idInput,
        button('Delete', () => this.deleteBlock(b.id), { variant: 'danger', title: 'Delete block (Del)' })),
      h('p', { class: 'ed-help' }, info.desc),
      h('div', { class: 'ed-geo-row' }, ...geo),
      this.section('Parameters', ...params),
      this.section('Live', roGrid, ...extra, routeEl.childNodes.length ? routeEl : null),
      this.section('Links', ...(linkRows.length ? linkRows : [h('p', { class: 'ed-help' }, 'Not linked. Use the Link tool (L) to connect it.')])),
    ];
  }

  private benchName() {
    return this.ed.report() ? WORKLOAD_BY_ID[this.ed.benchmark]?.name ?? this.ed.benchmark : 'evaluating...';
  }

  private deleteBlock(id: string) {
    this.ed.commit((d) => {
      d.blocks = d.blocks.filter((x) => x.id !== id);
      d.links = d.links.filter((l) => l.a !== id && l.b !== id);
    });
  }

  // ---------------------------------------------------------------------------
  private linkView(l: Link): Node[] {
    const ed = this.ed;
    const key = `link:${linkKey(l.a, l.b)}`;
    const setLink = (k: string, fn: (x: Link) => void, structural = false) => ed.commit((d) => {
      const x = d.links.find((q) => sameLink(q, l.a, l.b));
      if (!x) return false;
      fn(x);
    }, { key: `${key}:${k}`, source: structural ? undefined : SRC, structural });
    const ro = { len: readout('Length'), delay: readout('Delay'), util: readout('Load'), cong: readout('Congestion') };
    this.liveLink = () => {
      const r = ed.report()?.links.find((x) => sameLink(x as unknown as Link, l.a, l.b));
      ro.len.set(r ? `${fmt.n(r.lengthCells, 1)} cells` : '-');
      ro.delay.set(r ? `${fmt.n(r.delayPs, 0)} ps` : '-');
      ro.util.set(r ? fmt.pct(r.utilisation) : '-', r && r.utilisation > 0.8 ? 'bad' : r && r.utilisation > 0.5 ? 'warn' : '');
      ro.cong.set(r ? fmt.pct(r.congestion) : '-', r && r.congestion > 1 ? 'bad' : r && r.congestion > 0.7 ? 'warn' : '');
    };
    return [
      h('div', { class: 'ed-insp-head' },
        h('span', { class: 'ed-kchip', style: '--k:var(--c-cu3)' }, 'Link'), handbookLink('link', '?'),
        h('button', { class: 'ed-linkbtn', type: 'button', onclick: () => ed.select({ type: 'block', id: l.a }) }, l.a), '↔',
        h('button', { class: 'ed-linkbtn', type: 'button', onclick: () => ed.select({ type: 'block', id: l.b }) }, l.b),
        button('Delete', () => ed.commit((d) => { d.links = d.links.filter((q) => !sameLink(q, l.a, l.b)); }), { variant: 'danger', title: 'Delete link (Del)' })),
      h('p', { class: 'ed-help' }, 'A bundle of wires routed as an L over the grid. Capacity, routing congestion and power all scale with lanes.'),
      this.section('Parameters',
        capSlider({ label: 'Lanes', min: 1, max: 64, value: l.lanes, cap: this.gating.cap('lanes', 64), onInput: (v) => setLink('lanes', (x) => { x.lanes = v; }) }),
        help(gatedSelect('Medium', [{ value: 'metal', label: 'Metal', feature: 'medium:metal' }, { value: 'optical', label: 'Optical', feature: 'medium:optical' }], l.medium, this.gating,
          (v) => setLink('medium', (x) => { x.medium = v as Link['medium']; })), `medium:${l.medium}`),
        h('p', { class: 'ed-help' }, 'Optical: fast over distance, barely congests routing, fixed conversion latency.')),
      this.section('Live', h('div', { class: 'ed-ro-grid' }, ...Object.values(ro))),
    ];
  }

  // ---------------------------------------------------------------------------
  private setPkg(key: string, fn: (d: GpuDesign) => void, structural = false) {
    return this.ed.commit((d) => { fn(d); }, { key: `pkg:${key}`, source: structural ? undefined : SRC, structural });
  }

  private packageView(): Node[] {
    const d = this.ed.design, p = d.pkg, t = this.app.tech, g = this.gating;
    const dieCap = g.cap('die', 32);
    const dieW = help(capSlider({ label: 'Die width', min: 4, max: 32, value: d.dieW, cap: dieCap, format: (v) => `${v} cells`, hint: 'Bigger dies hold more but cost more per die and yield worse.', onInput: (v) => this.setPkg('dieW', (x) => { x.dieW = v; }) }), 'pkg:die-size');
    const dieH = capSlider({ label: 'Die height', min: 4, max: 32, value: d.dieH, cap: dieCap, format: (v) => `${v} cells`, onInput: (v) => this.setPkg('dieH', (x) => { x.dieH = v; }) });
    const node = t.nodes[p.node];
    const mem = t.memories[p.memory];
    const cool = t.coolers[p.cooler];
    const gbs = MEM_GB.includes(p.memoryGB) ? MEM_GB : [...MEM_GB, p.memoryGB].sort((a, b) => a - b);
    const ro = { ch: readout('Channels', String(this.ed.layout.channels)), bw: readout('Bandwidth'), cool: readout('Cooler limit', cool ? `${cool.maxWatts} W` : '-'), vr: readout('Voltage range', node ? `${node.vMin}-${node.vMax} V` : '-') };
    this.liveExtra = () => {
      const m = t.memories[this.ed.design.pkg.memory];
      ro.bw.set(m ? `${fmt.n(this.ed.layout.channels * m.gbpsPerChannel, 1)} GB/s` : '-');
    };
    return [
      this.section('Die', dieW, dieH, h('p', { class: 'ed-help' }, 'Shrinking the die never deletes blocks: ones left outside are marked invalid.')),
      this.section('Process & memory',
        help(gatedSelect('Process node', NODE_ORDER.map((id) => ({ value: id, label: t.nodes[id]!.name, feature: `node:${id}` })), p.node, g, (v) => this.setPkg('node', (x) => {
          const o = t.nodes[x.pkg.node], n = t.nodes[v];
          x.pkg.node = v;
          if (o && n) for (const b of x.blocks) if (b.kind === 'power') b.voltage = Math.round(Math.min(n.vMax, Math.max(n.vMin, (b.voltage / o.vNominal) * n.vNominal)) * 100) / 100;
        }, true)), 'pkg:node'),
        help(gatedSelect('Memory', MEMORY_ORDER.map((id) => ({ value: id, label: t.memories[id]!.name, feature: `memory:${id}` })), p.memory, g, (v) => this.setPkg('mem', (x) => { x.pkg.memory = v; }, true)), 'pkg:memory'),
        help(gatedSelect('Capacity', gbs.map((v) => ({ value: String(v), label: fmt.gb(v) })), String(p.memoryGB), g, (v) => this.setPkg('gb', (x) => { x.pkg.memoryGB = Number(v); })), 'pkg:memory-size'),
        h('p', { class: 'ed-help' }, mem ? `${mem.name}: ${mem.gbpsPerChannel} GB/s per channel, ${mem.latencyNs} ns, $${mem.dollarsPerGB}/GB.` : ''),
        h('div', { class: 'ed-ro-grid' }, ro.ch, ro.bw), ro.vr),
      this.section('Board',
        help(gatedSelect('Cooler', COOLER_ORDER.map((id) => ({ value: id, label: t.coolers[id]!.name, feature: `cooler:${id}` })), p.cooler, g, (v) => this.setPkg('cooler', (x) => { x.pkg.cooler = v; }, true)), 'pkg:cooler'),
        h('div', { class: 'ed-ro-grid' }, ro.cool, readout('Cooler cost', cool ? `$${cool.cost}` : '-')),
        help(capSlider({ label: 'VRM phases', min: 2, max: 24, value: p.vrmPhases, cap: g.cap('vrm', 24), hint: 'More phases: less droop and loss at high current, more cost.', onInput: (v) => this.setPkg('vrm', (x) => { x.pkg.vrmPhases = v; }) }), 'pkg:vrm'),
        help(capSlider({ label: 'Guardband', min: 0, max: 0.3, step: 0.01, value: p.guardband, format: (v) => fmt.pct(v), hint: 'Timing margin. Less = faster clock, more dies fail speed test, shorter life.', onInput: (v) => this.setPkg('guard', (x) => { x.pkg.guardband = v; }) }), 'pkg:guardband'),
        help(capSlider({ label: 'Cache redundancy', min: 0, max: 0.2, step: 0.01, value: p.cacheRedundancy, format: (v) => fmt.pct(v), hint: 'Spare rows in caches. Buys yield with capacity.', onInput: (v) => this.setPkg('red', (x) => { x.pkg.cacheRedundancy = v; }) }), 'pkg:redundancy')),
    ];
  }

  private softwareView(): Node[] {
    const d = this.ed.design;
    let ctxInfo = '';
    try { const c = this.app.evalContext(d); ctxInfo = `Software budget ${fmt.pct(c.swBudget)} · driver maturity ${fmt.pct(c.maturity)}`; } catch { /* ignore */ }
    const shares = new Map<SwOpt, HTMLElement>();
    const sync = () => {
      const f = this.ed.design.software.focus;
      const tot = SW_OPTS.reduce((s, k) => s + Math.max(0, f[k]), 0) || 1;
      for (const [k, el] of shares) el.textContent = fmt.pct(Math.max(0, f[k]) / tot);
    };
    const rows = SW_OPTS.map((k) => {
      const share = h('span', { class: 'ed-share' });
      shares.set(k, share);
      const locked = !this.gating.allowed(`sw:${k}`);
      const s = capSlider({ label: SW_LABEL[k], min: 0, max: 10, step: 0.5, value: d.software.focus[k], cap: locked ? 0 : 10, format: (v) => v.toFixed(1), hint: locked ? `${SW_HINT[k]} Needs research.` : SW_HINT[k],
        onInput: (v) => { this.setPkg(`sw:${k}`, (x) => { x.software.focus[k] = v; }); sync(); } });
      if (locked) s.classList.add('ed-locked');
      help(s, `sw:${k}`);
      return h('div', { class: 'ed-unit-row' }, s, share);
    });
    queueMicrotask(sync);
    return [this.section('Software focus', h('p', { class: 'ed-help' }, 'How the driver team spends its budget. Shares are normalised.'), ...rows, h('p', { class: 'ed-help' }, ctxInfo))];
  }
}

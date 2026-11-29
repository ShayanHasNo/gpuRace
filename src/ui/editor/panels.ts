/** Left palette (tools + block kinds) and the bottom results strip. */
import { BLOCK_ACCENT } from '../../render/blocks';
import { WORKLOADS } from '../../sim/workloads';
import type { BlockKind, DesignIssue } from '../../sim/types';
import { bar, h, tooltip, type BarEl } from '../kit/kit';
import { NEEDS_RESEARCH } from './gating';
import { handbookLink } from '../handbook/link';
import { BLOCK_INFO, KIND_ORDER, type Editor } from './model';
import { fmt } from './widgets';

export class Palette {
  readonly el: HTMLElement;
  private items = new Map<string, HTMLElement>();
  private off: () => void;

  constructor(private ed: Editor, private blockLock: (k: BlockKind) => string | null) {
    this.el = h('aside', { class: 'ed-left' });
    let lockSig = '';
    this.off = ed.on((e) => {
      if (e.type === 'tool') this.sync();
      const sig = KIND_ORDER.map((k) => this.blockLock(k) ?? '').join('|');
      if (e.type === 'features' || (e.type === 'design' && sig !== lockSig)) { lockSig = sig; this.build(); }
    });
    this.build();
  }

  dispose() { this.off(); }

  private build() {
    this.items.clear();
    const tool = (id: string, name: string, key: string, desc: string, onClick: () => void) => {
      const el = h('button', { class: 'ed-tool', type: 'button', onclick: onClick }, h('span', { class: 'ed-tool-name' }, name), h('kbd', null, key));
      tooltip(el, desc);
      this.items.set(id, el);
      return el;
    };
    const kinds = KIND_ORDER.map((k: BlockKind) => {
      const inf = BLOCK_INFO[k];
      const lock = this.blockLock(k);
      const ok = !lock;
      const el = h('button', { class: 'ed-kind', type: 'button', disabled: !ok, style: `--k:${BLOCK_ACCENT[k]}`, onclick: () => this.ed.setTool(this.ed.tool.kind === 'place' && this.ed.tool.block === k ? { kind: 'select' } : { kind: 'place', block: k }) },
        h('span', { class: 'ed-kind-sw' }), h('span', { class: 'ed-tool-name' }, inf.name), h('kbd', null, inf.key),
        h('span', { class: 'ed-tool-desc' }, ok ? inf.desc : lock));
      this.items.set(`place:${k}`, el);
      if (ok) tooltip(el, `${inf.desc} Default ${inf.w}x${inf.h}; drag to size it.`);
      // A "?" beside (not inside) the button opens the handbook entry without picking the tool.
      const help = handbookLink(`block:${k}`, '?');
      if (!ok) { const wrap = h('span', { class: 'ed-kind-wrap hb-qwrap' }, el, help); tooltip(wrap, `${NEEDS_RESEARCH}: ${lock}`); return wrap; }
      return h('div', { class: 'hb-qwrap' }, el, help);
    });
    this.el.replaceChildren(
      h('div', { class: 'ed-sec-title' }, 'Tools'),
      h('div', { class: 'ed-tools' }, tool('select', 'Select', 'V', 'Pick, move (drag), resize (handles).', () => this.ed.setTool({ kind: 'select' })),
      tool('link', 'Link', 'L', 'Click a block, then another, to wire them.', () => this.ed.setTool({ kind: 'link' }))),
      h('div', { class: 'ed-sec-title' }, 'Blocks'),
      h('div', { class: 'ed-kinds' }, ...kinds),
    );
    this.sync();
  }

  private sync() {
    const t = this.ed.tool;
    const id = t.kind === 'place' ? `place:${t.block}` : t.kind;
    for (const [k, el] of this.items) el.classList.toggle('ed-active', k === id);
  }
}

// ---------------------------------------------------------------------------

export class Results {
  readonly el: HTMLElement;
  private cards = new Map<string, { el: HTMLElement; score: HTMLElement; delta: HTMLElement }>();
  private stats: Record<string, { el: HTMLElement; v: HTMLElement }> = {};
  private bnList: HTMLElement;
  private bnBars: Array<{ row: HTMLElement; label: HTMLElement; bar: BarEl }> = [];
  private issuesEl: HTMLElement;
  private issuesHead: HTMLElement;
  private status: HTMLElement;
  private bnHead: HTMLElement;
  private off: () => void;
  extraIssues: () => DesignIssue[] = () => [];

  constructor(private ed: Editor) {
    const grid = h('div', { class: 'ed-bench' });
    for (const w of WORKLOADS) {
      const score = h('span', { class: 'ed-bench-score' }, '-');
      const delta = h('span', { class: 'ed-bench-delta' });
      const el = h('button', { class: 'ed-bench-card', type: 'button', onclick: () => { ed.benchmark = w.id; ed.emit({ type: 'view' }); } },
        h('span', { class: 'ed-bench-name' }, w.name), score, delta);
      tooltip(el, w.description);
      this.cards.set(w.id, { el, score, delta });
      grid.appendChild(el);
    }
    const statDefs: Array<[string, string, string]> = [
      ['power', 'Power', 'Board power under the selected benchmark.'], ['temp', 'Peak temp', 'Hottest cell (classic game benchmark).'],
      ['throttle', 'Throttle', 'Clock lost to thermal or power-cap throttling.'], ['yield', 'Yield', 'Good dies per wafer fraction (defects x speed bin).'],
      ['unit', 'Unit cost', 'Die + memory + cooler + board per card.'], ['tape', 'Tape-out', 'One-off mask cost.'],
      ['warranty', 'Warranty fail', '3-year failure rate; MTTF in brackets.'], ['compat', 'Compat', 'Fraction of titles that run without issues.'],
    ];
    const statsEl = h('div', { class: 'ed-stats' });
    for (const [k, label, tip] of statDefs) {
      const v = h('span', { class: 'ed-stat-v' }, '-');
      const el = h('div', { class: 'ed-stat' }, h('span', { class: 'ed-stat-l' }, label), v);
      tooltip(el, tip);
      this.stats[k] = { el, v };
      statsEl.appendChild(el);
    }
    this.status = h('div', { class: 'ed-status' }, 'Evaluating...');
    this.bnHead = h('div', { class: 'ed-sec-title' }, 'Bottlenecks');
    this.bnList = h('div', { class: 'ed-bn' });
    for (let i = 0; i < 5; i++) {
      const label = h('span', { class: 'ed-bn-label' });
      const b = bar(0, { tone: 'warn' });
      const row = h('div', { class: 'ed-bn-row' }, label, b);
      this.bnBars.push({ row, label, bar: b });
      this.bnList.appendChild(row);
    }
    this.issuesHead = h('div', { class: 'ed-sec-title' }, 'Issues');
    this.issuesEl = h('div', { class: 'ed-issues' });
    this.el = h('footer', { class: 'ed-results' },
      h('div', { class: 'ed-res-col ed-res-main' }, h('div', { class: 'ed-sec-title' }, 'Benchmarks', this.status), grid, statsEl),
      h('div', { class: 'ed-res-col' }, this.bnHead, this.bnList),
      h('div', { class: 'ed-res-col' }, this.issuesHead, this.issuesEl));
    this.off = ed.on((e) => { if (e.type === 'result' || e.type === 'view') this.update(); if (e.type === 'design' || e.type === 'features') this.updateIssues(); });
    this.update();
  }

  dispose() { this.off(); }

  setBusy(b: boolean) { this.status.classList.toggle('ed-busy', b); this.status.textContent = b ? 'evaluating...' : this.ed.result ? `${fmt.n(this.ed.result.ms, 0)} ms` : ''; }

  private update() {
    const res = this.ed.result, prev = this.ed.prevResult;
    for (const [id, c] of this.cards) {
      const r = res?.byId[id], p = prev?.byId[id];
      c.el.classList.toggle('ed-active', id === this.ed.benchmark);
      c.score.textContent = r ? (r.valid ? fmt.n(r.score, 1) : 'invalid') : '-';
      c.score.dataset.tone = r && !r.valid ? 'bad' : '';
      const dv = r && p ? r.score - p.score : 0;
      const show = r && p && Math.abs(dv) >= 0.05 && res?.seq !== undefined;
      c.delta.textContent = show ? `${dv > 0 ? '+' : ''}${fmt.n(dv, 1)}` : '';
      c.delta.dataset.tone = dv > 0 ? 'good' : 'bad';
    }
    const r = this.ed.report();
    const raster = res?.byId['raster'];
    const S = (k: string, v: string, tone = '') => { const s = this.stats[k]!; s.v.textContent = v; s.v.dataset.tone = tone; };
    if (res && r && raster) {
      S('power', `${fmt.n(r.powerW, 1)} W`);
      S('temp', `${fmt.n(raster.peakTempC, 0)} °C`, raster.peakTempC > 100 ? 'bad' : raster.peakTempC > 85 ? 'warn' : '');
      S('throttle', fmt.pct(r.throttle), r.throttle > 0.1 ? 'bad' : r.throttle > 0.02 ? 'warn' : '');
      S('yield', fmt.pct(res.mfg.yield, 1), res.mfg.yield < 0.4 ? 'bad' : res.mfg.yield < 0.65 ? 'warn' : '');
      S('unit', fmt.money(res.mfg.unitCost));
      S('tape', fmt.money(res.mfg.tapeoutCost));
      S('warranty', `${fmt.pct(res.rel.warrantyFailureRate, 1)} (${fmt.n(res.rel.mttfYears, 0)}y)`, res.rel.warrantyFailureRate > 0.08 ? 'bad' : res.rel.warrantyFailureRate > 0.03 ? 'warn' : '');
      S('compat', fmt.pct(r.compatibility), r.compatibility < 0.7 ? 'warn' : '');
    } else for (const k of Object.keys(this.stats)) S(k, '-');
    this.setBusy(this.status.classList.contains('ed-busy'));
    const wl = WORKLOADS.find((w) => w.id === this.ed.benchmark);
    this.bnHead.textContent = `Bottlenecks · ${wl?.name ?? ''}`;
    const bns = r?.bottlenecks ?? [];
    this.bnBars.forEach((b, i) => {
      const bn = bns[i];
      b.row.style.visibility = bn ? 'visible' : 'hidden';
      if (bn) { b.label.textContent = bn.label; b.label.title = bn.key; b.bar.set(bn.share, bn.share > 0.4 ? 'bad' : bn.share > 0.15 ? 'warn' : 'neutral'); }
    });
    if (!r) { this.bnBars[0]!.row.style.visibility = 'visible'; this.bnBars[0]!.label.textContent = 'Waiting for evaluation...'; this.bnBars[0]!.bar.set(0); }
    this.updateIssues();
  }

  private updateIssues() {
    const own = this.ed.layout.issues;
    const res = this.ed.result;
    const fresh = res && JSON.stringify(res.design) === JSON.stringify(this.ed.design) ? this.ed.report()?.issues ?? [] : [];
    const all = [...this.extraIssues(), ...own, ...fresh];
    const seen = new Set<string>();
    const list = all.filter((i) => { const k = `${i.code}|${i.blockId ?? ''}|${i.message}`; if (seen.has(k)) return false; seen.add(k); return true; })
      .sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
    const errs = list.filter((i) => i.severity === 'error').length;
    this.issuesHead.textContent = list.length ? `Issues · ${errs} error${errs === 1 ? '' : 's'}, ${list.length - errs} warning${list.length - errs === 1 ? '' : 's'}` : 'Issues · none';
    this.issuesEl.replaceChildren(...(list.length ? list.map((i) => {
      const el = h('button', { class: `ed-issue ed-${i.severity}`, type: 'button', disabled: !i.blockId, onclick: () => { if (i.blockId && this.ed.block(i.blockId)) this.ed.select({ type: 'block', id: i.blockId }); } },
        h('span', { class: 'ed-issue-sev' }, i.severity === 'error' ? 'ERR' : 'WARN'), h('span', null, i.message));
      return el;
    }) : [h('div', { class: 'ed-help' }, 'No problems found. Nice floorplan.')]));
  }
}

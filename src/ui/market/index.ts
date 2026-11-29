/** Market screen: product comparison, segment panels with share bars, rival cards. */
import type { App } from '../app';
import type { GameState, MarketSegment, Product } from '../../game/types';
import { WORKLOADS } from '../../sim/workloads';
import { PAL, shade } from '../../render/palette';
import { h, panel, bar, tooltip } from '../kit/kit';
import {
  formatMoney, formatMonth, formatQuarter, formatNum, formatPct, formatInt,
  loadSegments, currentSegments, ownerName, unitsLastMonth, shortBench, chip, empty, prepareRoot,
} from '../shared';

type SortKey = string;
const RIVAL_COLORS = [PAL.volt3, PAL.heat3, PAL.violet, PAL.magenta, PAL.teal, PAL.si5, PAL.cu3];

export function mountMarketScreen(root: HTMLElement, app: App): () => void {
  const shell = prepareRoot(root);
  let disposed = false;
  let sortKey: SortKey = 'units';
  let sortDir: 1 | -1 = -1;

  const unsub = app.store.subscribe(() => render());
  loadSegments().then(() => { if (!disposed) render(); });

  const ownerColor = (s: GameState, owner: string): string => {
    if (owner === 'player') return PAL.au;
    const i = Math.max(0, s.rivals.findIndex((r) => r.id === owner));
    return RIVAL_COLORS[i % RIVAL_COLORS.length]!;
  };

  function value(p: Product, key: SortKey, s: GameState): number | string {
    switch (key) {
      case 'owner': return ownerName(s, p.owner).toLowerCase();
      case 'name': return p.name.toLowerCase();
      case 'launch': return p.launchMonth ?? -1;
      case 'price': return p.price;
      case 'power': return p.spec.powerW;
      case 'fail': return p.spec.failureRate;
      case 'compat': return p.spec.compatibility;
      case 'units': return unitsLastMonth(p);
      default: return p.spec.scores[key.replace(/^b:/, '')] ?? 0;
    }
  }

  function comparison(s: GameState) {
    const rows = s.products.filter((p) => p.status === 'selling');
    if (!rows.length) return panel('Products on sale', empty('No products are on sale yet.'));
    rows.sort((a, b) => {
      const x = value(a, sortKey, s), y = value(b, sortKey, s);
      const c = typeof x === 'string' ? x.localeCompare(y as string) : (x as number) - (y as number);
      return (c || a.name.localeCompare(b.name)) * sortDir;
    });
    const best: Record<string, number> = {};
    for (const w of WORKLOADS) best[w.id] = Math.max(0, ...rows.map((p) => p.spec.scores[w.id] ?? 0));
    const cols: Array<{ key: string; label: string; num: boolean; tip?: string }> = [
      { key: 'owner', label: 'Owner', num: false }, { key: 'name', label: 'Product', num: false }, { key: 'launch', label: 'Launched', num: false },
      { key: 'price', label: 'Price', num: true }, { key: 'power', label: 'Power', num: true },
      ...WORKLOADS.map((w) => ({ key: `b:${w.id}`, label: shortBench(w.id, w.name), num: true, tip: `${w.name}: ${w.description}` })),
      { key: 'fail', label: 'Fail', num: true }, { key: 'compat', label: 'Compat', num: true }, { key: 'units', label: 'Units/mo', num: true },
    ];
    const head = h('tr', null, ...cols.map((c) => {
      const th = h('th', {
        class: `sc-sort${c.num ? ' px-num' : ''}${sortKey === c.key ? ' sc-sorted' : ''}`,
        onclick: () => { if (sortKey === c.key) sortDir = (sortDir * -1) as 1 | -1; else { sortKey = c.key; sortDir = c.num ? -1 : 1; } render(); },
        'aria-sort': sortKey === c.key ? (sortDir === 1 ? 'ascending' : 'descending') : 'none',
      }, c.label + (sortKey === c.key ? (sortDir === 1 ? ' ^' : ' v') : ''));
      return c.tip ? tooltip(th, c.tip) : th;
    }));
    const body = rows.map((p) => h('tr', { class: p.owner === 'player' ? 'sc-mine' : '' },
      h('td', { style: `color:${ownerColor(s, p.owner)}` }, ownerName(s, p.owner)),
      h('td', null, p.name),
      h('td', null, p.launchMonth === null ? '-' : formatMonth(p.launchMonth)),
      h('td', { class: 'px-num' }, formatMoney(p.price)),
      h('td', { class: 'px-num' }, `${Math.round(p.spec.powerW)} W`),
      ...WORKLOADS.map((w) => {
        const v = p.spec.scores[w.id] ?? 0;
        return h('td', { class: `px-num${v > 0 && v === best[w.id] ? ' sc-best' : ''}` }, formatNum(v, 4));
      }),
      h('td', { class: `px-num ${p.spec.failureRate > 0.08 ? 'sc-t-bad' : p.spec.failureRate > 0.04 ? 'sc-t-warn' : ''}` }, formatPct(p.spec.failureRate, 1)),
      h('td', { class: 'px-num' }, formatPct(p.spec.compatibility)),
      h('td', { class: 'px-num' }, formatInt(unitsLastMonth(p)))));
    return panel('Products on sale', [
      h('div', { class: 'sc-sub' }, 'Click a column to sort. Gold marks the best score in each benchmark; green rows are yours.'),
      h('div', { class: 'sc-scroll-x' }, h('table', { class: 'px-table sc-table' }, h('thead', null, head), h('tbody', null, ...body))),
    ]);
  }

  /** Segments to show: the known list, else ids discovered in lastSales. */
  function segmentList(s: GameState): MarketSegment[] {
    const known = currentSegments();
    if (known.length) return known;
    const ids = new Set<string>();
    for (const p of s.products) for (const k of Object.keys(p.lastSales)) ids.add(k);
    return [...ids].map((id) => ({
      id, name: id, description: 'Segment details unavailable.', baseUnits: 0, growth: 0, benchmarkWeights: {}, budget: 0, budgetGrowth: 0,
      priceSensitivity: 0, powerSensitivity: 0, reliabilitySensitivity: 0, compatibilitySensitivity: 0, powerComfortW: 0, powerGrowth: 0,
    }));
  }

  function segmentPanel(s: GameState, seg: MarketSegment) {
    const years = s.month / 12;
    const sales = s.products.map((p) => ({ p, n: p.lastSales[seg.id] ?? 0 })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n);
    const total = sales.reduce((t, x) => t + x.n, 0);
    const idxInOwner = new Map<string, number>();
    const colorFor = (p: Product) => {
      const k = idxInOwner.get(p.owner) ?? 0; idxInOwner.set(p.owner, k + 1);
      return shade(ownerColor(s, p.owner), k * -0.18);
    };
    const parts = sales.map((x) => ({ ...x, color: colorFor(x.p) }));
    const stack = h('div', { class: 'sc-stack' }, ...parts.map((x) => tooltip(h('i', { style: `width:${(x.n / total) * 100}%;background:${x.color}` }),
      `${x.p.name} (${ownerName(s, x.p.owner)}): ${formatInt(x.n)} units, ${formatPct(x.n / total, 1)}`)));
    const legend = h('div', { class: 'sc-legend' }, ...parts.map((x) => h('span', null, h('i', { style: `background:${x.color}` }), `${x.p.name} ${formatPct(x.n / total)}`)));
    const weights = Object.entries(seg.benchmarkWeights).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    const maxW = weights.length ? weights[0]![1] : 1;
    const wbars = weights.map(([id, v]) => {
      const wl = WORKLOADS.find((w) => w.id === id);
      const b = bar(v / maxW, { tone: 'info' });
      return h('div', { class: 'sc-wbar', title: wl?.name ?? id }, h('span', null, shortBench(id, wl?.name)), b, h('span', { class: 'px-num' }, formatPct(v)));
    });
    const sens = (label: string, v: number) => h('span', null, `${label} `, h('b', { class: v > 0.66 ? 'sc-t-gold' : v > 0.33 ? '' : 'sc-t-dim', style: 'font-weight:400' }, v > 0.66 ? 'high' : v > 0.33 ? 'mid' : 'low'));
    return panel(seg.name, [
      h('div', { class: 'sc-sub' }, seg.description),
      seg.budget > 0 ? h('div', { class: 'sc-hdr', style: 'gap:4px 14px;font-size:14px;color:var(--c-ink3)' },
        h('span', null, `Budget ${formatMoney(seg.budget * Math.pow(1 + seg.budgetGrowth, years))}`),
        h('span', null, `Power comfort ${Math.round(seg.powerComfortW * Math.pow(1 + seg.powerGrowth, years))} W`),
        h('span', null, `Demand ${formatNum(seg.baseUnits * Math.pow(1 + seg.growth, years))}/mo`)) : null,
      weights.length ? h('div', { class: 'sc-col', style: 'gap:2px' }, h('div', { class: 'sc-sub' }, 'Values'), ...wbars) : null,
      seg.budget > 0 ? h('div', { class: 'sc-hdr', style: 'gap:2px 12px;font-size:13px;color:var(--c-ink3)' }, sens('price', seg.priceSensitivity), sens('power', seg.powerSensitivity), sens('reliability', seg.reliabilitySensitivity), sens('drivers', seg.compatibilitySensitivity)) : null,
      h('div', { class: 'sc-sub' }, total ? `Last month's share (${formatInt(total)} units)` : "Last month's share"),
      total ? [stack, legend] : h('div', { class: 'sc-sub' }, 'No sales last month.'),
    ]);
  }

  function rivalCard(s: GameState, i: number) {
    const r = s.rivals[i]!;
    const onSale = s.products.filter((p) => p.owner === r.id && p.status === 'selling');
    const rumour = r.nextLaunchMonth <= s.month ? 'imminent' : formatQuarter(r.nextLaunchMonth);
    return panel(r.name, h('div', { class: 'sc-rival' },
      h('div', { class: 'sc-sub', style: 'font-style:normal' }, `"${r.philosophy}"`),
      bar(r.reputation / 100, { tone: 'info', label: `Reputation ${Math.round(r.reputation)}` }),
      h('div', { class: 'sc-hdr', style: 'gap:6px' }, chip(`Gen ${r.generation}`, 'info'), chip(`${onSale.length} on sale`, onSale.length ? 'good' : 'neutral')),
      h('div', { class: 'sc-sub' }, `Next launch rumoured: ${rumour}`)));
  }

  function render() {
    if (disposed) return;
    const s = app.store.get();
    const segs = segmentList(s);
    const rivals = s.rivals.length ? h('div', { class: 'sc-grid-cols', style: 'grid-template-columns:repeat(auto-fill,minmax(250px,1fr))' }, ...s.rivals.map((_, i) => rivalCard(s, i))) : panel('Rivals', empty('No rivals yet.'));
    shell.setContent(
      comparison(s),
      segs.length ? h('div', { class: 'sc-grid-cols', style: 'grid-template-columns:repeat(auto-fill,minmax(380px,1fr))' }, ...segs.map((g) => segmentPanel(s, g))) : panel('Segments', empty('No market segments loaded.')),
      rivals);
  }

  render();
  return () => { disposed = true; unsub(); shell.release(); };
}

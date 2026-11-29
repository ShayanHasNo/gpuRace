/** Company screen: finances, staff, saved designs (tape-out), product line and news. */
import { salaryAt } from '../../game/game';
import type { App } from '../app';
import type { GameState, Product, Staff } from '../../game/types';
import { manufacture } from '../../sim/manufacturing';
import { PAL } from '../../render/palette';
import { h, panel, button, stat, table, modal, toast } from '../kit/kit';
import {
  formatMoney, formatMonth, formatInt, formatPct, formatNum, lineChart, sparkline, chipThumbnail,
  report, chip, Scope, prepareRoot, numberInput, empty, loadSegments, currentSegments,
} from '../shared';

const ROLES: Array<{ key: keyof Staff; label: string; blurb: string; weight: number }> = [
  { key: 'engineers', label: 'Engineers', blurb: 'Shorten tape-out lead time and keep silicon on schedule.', weight: 1 },
  { key: 'researchers', label: 'Researchers', blurb: 'Generate research points that unlock process, blocks and features.', weight: 1 },
  { key: 'driverDevs', label: 'Driver developers', blurb: 'Build the software budget and mature drivers for each architecture.', weight: 1 },
];
/** Everyone is paid the same; the figure rises with the calendar. */
function salaryUnit(s: GameState): number {
  return salaryAt(s.month);
}

export function mountCompanyScreen(root: HTMLElement, app: App, params?: { designId?: string }): () => void {
  const shell = prepareRoot(root);
  const scope = new Scope();
  let disposed = false;
  let openModals: Array<{ close(): void }> = [];

  const unsub = app.store.subscribe(() => render());
  loadSegments().then(() => { if (!disposed) render(); });

  // ---- modals ------------------------------------------------------------------------------------
  function tapeOutModal(designId: string) {
    const s = app.store.get();
    const sd = s.designs.find((d) => d.id === designId);
    if (!sd) { toast('That design no longer exists.', 'bad'); return; }
    const m = manufacture({ design: sd.design, tech: app.tech, fmaxGHz: 1, seed: s.seed });
    const name = h('input', { class: 'sc-input', type: 'text', value: sd.design.name, maxLength: 32, style: 'width:100%' });
    const afford = s.cash >= m.tapeoutCost;
    const body = h('div', { class: 'sc-col', style: 'min-width:320px' },
      h('div', { class: 'sc-form' }, h('label', null, 'Product name'), name),
      h('div', { class: 'sc-kv' },
        h('span', null, 'Tape-out cost'), h('span', { class: afford ? '' : 'sc-t-bad' }, formatMoney(m.tapeoutCost)),
        h('span', null, 'Cash on hand'), h('span', null, formatMoney(s.cash)),
        h('span', null, 'Unit cost (est.)'), h('span', null, formatMoney(m.unitCost)),
        h('span', null, 'Yield'), h('span', null, formatPct(m.yield, 1)),
        h('span', null, 'Dies per wafer'), h('span', null, formatInt(m.diesPerWafer))),
      h('div', { class: 'sc-sub' }, 'Estimates assume a nominal 1 GHz part; final cost depends on the achieved clock.'),
      afford ? null : h('div', { class: 'sc-t-bad' }, 'Not enough cash for the masks.'));
    const mm = modal(`Tape out: ${sd.design.name}`, body, [
      { label: 'Cancel' },
      { label: 'Order masks', variant: 'primary', onClick: () => {
        const nm = name.value.trim();
        if (!nm) { toast('Give the product a name.', 'warn'); return false; }
        return report(app.actions.tapeOut(designId, nm), `${nm} taped out`) ? undefined : false;
      } },
    ]);
    openModals.push(mm);
    name.focus(); name.select();
  }

  function launchModal(p: Product) {
    const s = app.store.get();
    const uc = p.spec.unitCost;
    const suggested = Math.max(1, Math.round((uc * 1.5) / 5) * 5);
    let price = p.price > 0 ? p.price : suggested;
    // Default to a build the company can pay for: about a fifth of cash per month.
    const affordable = Math.max(100, Math.floor((Math.max(0, s.cash) * 0.2) / Math.max(1, uc) / 100) * 100);
    let build = p.monthlyBuild > 0 ? p.monthlyBuild : Math.min(5000, affordable);
    const live = h('div', { class: 'sc-kv' });
    const upd = () => {
      const margin = price > 0 ? (price - uc) / price : 0;
      live.replaceChildren(
        h('span', null, 'Unit cost'), h('span', null, formatMoney(uc)),
        h('span', null, 'Suggested price'), h('span', { class: 'sc-t-gold' }, formatMoney(suggested)),
        h('span', null, 'Margin'), h('span', { class: margin < 0 ? 'sc-t-bad' : margin < 0.2 ? 'sc-t-warn' : 'sc-t-good' }, formatPct(margin)),
        h('span', null, 'Monthly production cost'), h('span', { class: uc * build > s.cash * 0.5 ? 'sc-t-bad' : '' }, formatMoney(uc * build) + (uc * build > s.cash * 0.5 ? ' - more than half your cash' : '')),
        h('span', null, 'Unsold units'), h('span', null, 'stay in inventory; you still pay to build them'),
        h('span', null, 'Cash on hand'), h('span', null, formatMoney(s.cash)));
    };
    const segs = currentSegments();
    const years = s.month / 12;
    const budgets = segs.length ? h('div', { class: 'sc-sub' }, 'Segment budgets now: ' + segs.map((g) => `${g.name} ${formatMoney(g.budget * Math.pow(1 + g.budgetGrowth, years))}`).join(' · ')) : null;
    const pIn = numberInput(price, { min: 1, step: 5, onInput: (v) => { price = v; upd(); } });
    const bIn = numberInput(build, { min: 0, step: 500, onInput: (v) => { build = v; upd(); } });
    upd();
    openModals.push(modal(`Launch: ${p.name}`, h('div', { class: 'sc-col', style: 'min-width:320px' },
      h('div', { class: 'sc-form' }, h('label', null, 'Price ($)'), pIn, h('label', null, 'Monthly build (units)'), bIn),
      live, budgets), [
      { label: 'Cancel' },
      { label: 'Launch', variant: 'primary', onClick: () => (report(app.actions.launch(p.id, price, build), `${p.name} is on sale`) ? undefined : false) },
    ]));
  }

  function numberModal(title: string, label: string, current: number, step: number, apply: (v: number) => ReturnType<App['actions']['setPrice']>, hint?: string) {
    let v = current;
    const input = numberInput(current, { min: 0, step, onInput: (x) => { v = x; } });
    openModals.push(modal(title, h('div', { class: 'sc-col' }, h('div', { class: 'sc-form' }, h('label', null, label), input), hint ? h('div', { class: 'sc-sub' }, hint) : null), [
      { label: 'Cancel' },
      { label: 'Apply', variant: 'primary', onClick: () => (report(apply(v)) ? undefined : false) },
    ]));
    input.focus(); input.select();
  }

  function discontinueModal(p: Product) {
    openModals.push(modal(`Discontinue ${p.name}?`, h('div', null, `Production stops and the remaining ${formatInt(p.inventory)} units are written off. This cannot be undone.`), [
      { label: 'Keep selling' },
      { label: 'Discontinue', variant: 'danger', onClick: () => (report(app.actions.discontinue(p.id), `${p.name} discontinued`) ? undefined : false) },
    ]));
  }

  // ---- sections ----------------------------------------------------------------------------------
  function header(s: GameState) {
    const last = s.finance[s.finance.length - 1];
    const costs = last ? last.production + last.salaries + last.research : 0;
    const net = last ? last.revenue - costs - last.oneOff : 0;
    const cashSpark = sparkline(s.finance.slice(-24).map((f) => f.cash), { color: PAL.si4, width: 90 });
    const revSpark = sparkline(s.finance.slice(-24).map((f) => f.revenue), { color: PAL.cu3, width: 90 });
    const burn = stat('Monthly burn', h('span', { class: net >= 0 ? 'sc-t-good' : 'sc-t-warn' }, formatMoney(costs)));
    burn.title = last ? `Costs last month ${formatMoney(costs)}; revenue ${formatMoney(last.revenue)}; net ${formatMoney(net)}` : 'No finance history yet';
    return panel(s.companyName || 'Company', [
      h('div', { class: 'sc-hdr' },
        stat('Date', formatMonth(s.month), { tone: 'neutral' }),
        h('div', null, stat('Cash', formatMoney(s.cash), { tone: s.cash < 0 ? 'bad' : 'good' }), cashSpark),
        h('div', null, stat('Revenue /mo', last ? formatMoney(last.revenue) : '$0', { tone: 'gold' }), revSpark),
        burn,
        stat('Net /mo', formatMoney(net), { tone: net >= 0 ? 'good' : 'bad' }),
        stat('Reputation', `${Math.round(s.reputation)}/100`, { tone: 'info' }),
        h('div', { class: 'sc-grow' }),
        h('div', { class: 'sc-hdr' },
          button('Save', () => report(app.actions.save(), 'Game saved')),
          button('Load', () => report(app.actions.load(), 'Game loaded')),
          button('Next month >>', () => report(app.actions.advanceMonth()), { variant: 'primary', title: 'Advance the calendar by one month' }))),
    ]);
  }

  function staffPanel(s: GameState) {
    const unit = salaryUnit(s);
    const total = ROLES.reduce((t, r) => t + s.staff[r.key] * r.weight * unit, 0);
    return panel('Staff', [
      ...ROLES.map((r) => h('div', { class: 'sc-staff' },
        h('div', null, h('div', { class: 'sc-staff-name' }, r.label), h('div', { class: 'sc-sub' }, r.blurb), h('div', { class: 'sc-sub' }, `${formatMoney(unit * r.weight)}/mo each - ${formatMoney(unit * r.weight * s.staff[r.key])}/mo total`)),
        h('div', { class: 'sc-hdr' },
          button('-', () => report(app.actions.hire(r.key, -1)), { disabled: s.staff[r.key] <= 0, title: `Let one ${r.label.toLowerCase().replace(/s$/, '')} go` }),
          h('span', { class: 'sc-count' }, s.staff[r.key]),
          button('+', () => report(app.actions.hire(r.key, 1)), { variant: 'primary', title: 'Hire one more' })))),
      h('div', { class: 'sc-sub' }, `Payroll: ${formatMoney(total)}/mo`),
    ]);
  }

  function designsPanel(s: GameState) {
    const rows = s.designs.map((d) => {
      const node = app.tech.nodes[d.design.pkg.node];
      return h('div', { class: 'sc-design' },
        chipThumbnail(d.design, 64),
        h('div', { class: 'sc-design-info' },
          h('div', { class: 'sc-design-name' }, d.design.name),
          h('div', { class: 'sc-sub' }, `${node?.name ?? d.design.pkg.node} - ${d.design.dieW}x${d.design.dieH} die (${d.design.dieW * d.design.dieH} cells) - ${d.design.blocks.length} blocks`),
          h('div', { class: 'sc-sub' }, `Updated ${formatMonth(d.updatedMonth)}`)),
        button('Edit', () => app.navigate('design', { designId: d.id })),
        button('Tape out', () => tapeOutModal(d.id), { variant: 'primary' }));
    });
    return panel('Saved designs', rows.length ? rows : empty('No saved designs yet. Open the design editor and save a chip.'));
  }

  function productsPanel(s: GameState) {
    const mine = s.products.filter((p) => p.owner === 'player');
    if (!mine.length) return panel('Your products', empty('Nothing taped out yet. Tape out a saved design to start building a product line.'));
    const order = { selling: 0, tapeout: 1, discontinued: 2 } as const;
    mine.sort((a, b) => order[a.status] - order[b.status] || b.orderedMonth - a.orderedMonth);
    const head = ['Product', 'Status', 'Price', 'Sold', 'Revenue', 'Stock', 'Build/mo', 'Unit cost', 'Margin', ''];
    const rows = mine.map((p) => {
      const ready = p.status === 'tapeout' && s.month >= p.readyMonth;
      const left = Math.max(0, p.readyMonth - s.month);
      const status = p.status === 'selling' ? chip('Selling', 'good')
        : p.status === 'discontinued' ? chip('Discontinued')
        : ready ? chip('Ready to launch', 'gold') : chip(`Tape-out: ${left} mo`, 'warn');
      const margin = p.price > 0 && p.status !== 'tapeout' ? (p.price - p.spec.unitCost) / p.price : null;
      const acts: Node[] = [];
      if (p.status === 'tapeout') acts.push(button('Launch', () => launchModal(p), { variant: 'primary', disabled: !ready, title: ready ? 'Put on sale' : 'Silicon has not returned yet' }));
      if (p.status === 'selling') acts.push(button('Price', () => numberModal(`Price: ${p.name}`, 'Price ($)', p.price, 5, (v) => app.actions.setPrice(p.id, v), `Unit cost ${formatMoney(p.spec.unitCost)}`)),
        button('Build', () => numberModal(`Build rate: ${p.name}`, 'Units per month', p.monthlyBuild, 500, (v) => app.actions.setMonthlyBuild(p.id, v), 'Unsold units go to inventory.')),
        button('Stop', () => discontinueModal(p), { variant: 'danger' }));
      return h('tr', null,
        h('td', null, p.name), h('td', null, status),
        h('td', { class: 'px-num' }, p.status === 'tapeout' ? '-' : formatMoney(p.price)),
        h('td', { class: 'px-num' }, formatNum(p.unitsSold)), h('td', { class: 'px-num' }, formatMoney(p.revenue)),
        h('td', { class: 'px-num' }, formatNum(p.inventory)), h('td', { class: 'px-num' }, p.status === 'selling' ? formatNum(p.monthlyBuild) : '-'),
        h('td', { class: 'px-num' }, formatMoney(p.spec.unitCost)),
        h('td', { class: `px-num ${margin === null ? '' : margin < 0 ? 'sc-t-bad' : margin < 0.2 ? 'sc-t-warn' : 'sc-t-good'}` }, margin === null ? '-' : formatPct(margin)),
        h('td', { style: 'text-align:right' }, ...acts));
    });
    const t = h('table', { class: 'px-table sc-table' }, h('thead', null, h('tr', null, ...head.map((x, i) => h('th', { class: i >= 2 && i <= 8 ? 'px-num' : '' }, x)))), h('tbody', null, ...rows));
    return panel('Your products', h('div', { class: 'sc-scroll-x' }, t));
  }

  function financePanel(s: GameState) {
    const f = s.finance;
    if (!f.length) return panel('Finance', empty('No finance history yet. Advance a month.'));
    const last24 = f.slice(-36);
    const lab = (i: number) => formatMonth(last24[i]!.month).replace(/ (\d{2})(\d{2})$/, " '$2");
    const c1 = scope.add(lineChart({ series: [{ name: 'Cash', color: PAL.si4, data: last24.map((x) => x.cash), fill: true, format: formatMoney }], xLabel: lab, yFormat: formatMoney, height: 150 }));
    const c2 = scope.add(lineChart({ series: [
      { name: 'Revenue', color: PAL.cu3, data: last24.map((x) => x.revenue), fill: true, format: formatMoney },
      { name: 'Costs', color: PAL.info, data: last24.map((x) => x.production + x.salaries + x.research + x.oneOff), format: formatMoney },
    ], xLabel: lab, yFormat: formatMoney, height: 150 }));
    const recent = f.slice(-12).reverse();
    const tbl = table(['Month', 'Revenue', 'Production', 'Salaries', 'Research', 'One-off', 'Net', 'Cash'], recent.map((x) => {
      const net = x.revenue - x.production - x.salaries - x.research - x.oneOff;
      return [formatMonth(x.month), formatMoney(x.revenue), formatMoney(x.production), formatMoney(x.salaries), formatMoney(x.research), formatMoney(x.oneOff),
        h('span', { class: net >= 0 ? 'sc-t-good' : 'sc-t-bad' }, formatMoney(net)), formatMoney(x.cash)];
    }));
    for (const th of Array.from(tbl.querySelectorAll('th'))) if (th.textContent !== 'Month') th.classList.add('px-num');
    for (const tr of Array.from(tbl.querySelectorAll('tbody tr'))) for (const td of Array.from(tr.children).slice(1)) td.classList.add('px-num');
    return panel('Finance', [h('div', { class: 'sc-grid-cols', style: 'grid-template-columns:1fr 1fr' }, c1, c2), h('div', { class: 'sc-scroll-x' }, tbl)]);
  }

  function newsPanel(s: GameState) {
    const items = s.news.slice().reverse().slice(0, 40);
    if (!items.length) return panel('News', empty('Quiet so far.'));
    const toneCls = { good: 'sc-t-good', bad: 'sc-t-bad', neutral: 'sc-t-neutral' } as const;
    return panel('News', h('div', { class: 'sc-news-list' }, ...items.map((n) => h('div', { class: 'sc-news' }, h('time', null, formatMonth(n.month)), h('span', { class: toneCls[n.tone] }, n.text)))));
  }

  // ---- render ------------------------------------------------------------------------------------
  function render() {
    if (disposed) return;
    scope.reset();
    const s = app.store.get();
    shell.setContent(
      header(s),
      h('div', { class: 'sc-grid-2' },
        h('div', { class: 'sc-col' }, staffPanel(s), designsPanel(s)),
        newsPanel(s)),
      productsPanel(s),
      financePanel(s));
  }

  render();
  if (params?.designId) {
    const id = params.designId;
    queueMicrotask(() => { if (!disposed) tapeOutModal(id); });
  }

  return () => {
    disposed = true;
    unsub();
    scope.reset();
    for (const m of openModals) m.close();
    openModals = [];
    shell.release();
  };
}

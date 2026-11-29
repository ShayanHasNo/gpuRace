/** Benchmark lab: run the seven-benchmark suite on any saved design or product, compare two. */
import type { App } from '../app';
import type { GpuDesign, Report, Workload } from '../../sim/types';
import { WORKLOADS } from '../../sim/workloads';
import { evaluateSuite } from '../../sim/evaluate';
import { PAL } from '../../render/palette';
import { h, panel, button, select, bar, tabs, toast } from '../kit/kit';
import { formatNum, formatPct, formatDelta, formatInt, radarChart, shortBench, empty, prepareRoot, Scope } from '../shared';

interface Run { key: string; name: string; reports: Report[] }
const MIN_RUN_MS = 750;
const COLORS = [PAL.si4, PAL.cu3];

export function mountLabScreen(root: HTMLElement, app: App): () => void {
  const shell = prepareRoot(root);
  const scope = new Scope();
  let disposed = false;
  let keyA = '', keyB = '';
  let compare = false;
  let profileMode = 'radar';
  let runs: { a?: Run; b?: Run } = {};
  let running = false;
  let finishNow: (() => void) | null = null;
  const timers = new Set<number>();
  const later = (fn: () => void, ms: number) => { const t = window.setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };

  const unsub = app.store.subscribe(() => render());

  function options() {
    const s = app.store.get();
    const list: Array<{ value: string; label: string; design: GpuDesign; name: string }> = [];
    for (const d of s.designs) list.push({ value: `d:${d.id}`, label: `Design: ${d.design.name}`, design: d.design, name: d.design.name });
    for (const p of s.products) if (p.owner === 'player') list.push({ value: `p:${p.id}`, label: `Product: ${p.name}`, design: p.design, name: p.name });
    return list;
  }

  function runSuite() {
    if (running) return;
    const opts = options();
    const pick = (k: string) => opts.find((o) => o.value === k);
    const a = pick(keyA), b = compare ? pick(keyB) : undefined;
    if (!a) { toast('Pick a design or product to benchmark.', 'warn'); return; }
    if (compare && !b) { toast('Pick a second design to compare.', 'warn'); return; }
    running = true;
    const started = performance.now();
    let result: { a?: Run; b?: Run } | null = null;
    const compute = () => {
      if (result) return;
      try {
        result = {
          a: { key: a.value, name: a.name, reports: evaluateSuite(a.design, WORKLOADS, app.evalContext(a.design)) },
          b: b ? { key: b.value, name: b.name, reports: evaluateSuite(b.design, WORKLOADS, app.evalContext(b.design)) } : undefined,
        };
      } catch (e) {
        toast(`Benchmark failed: ${(e as Error).message}`, 'bad');
        result = {};
      }
    };
    const finish = () => {
      if (!running) return;
      compute();
      runs = result ?? {};
      running = false; finishNow = null;
      render();
    };
    finishNow = finish;
    later(() => { compute(); later(finish, Math.max(0, MIN_RUN_MS - (performance.now() - started))); }, 40);
    render();
  }

  // ---- views -------------------------------------------------------------------------------------
  const tempTone = (t: number) => (t > 95 ? 'sc-t-bad' : t > 80 ? 'sc-t-warn' : '');

  function metric(label: string, value: string, cls = '') {
    return h('div', { class: 'sc-metric' }, h('b', null, label), h('span', { class: cls }, value));
  }

  function bottlenecks(r: Report) {
    const list = r.bottlenecks.slice().sort((a, b) => b.share - a.share).slice(0, 4);
    if (!list.length) return h('div', { class: 'sc-sub' }, 'No significant bottleneck.');
    return h('div', { class: 'sc-bn' }, ...list.flatMap((b) => [h('span', { title: b.key }, b.label), h('span', { class: 'px-num' }, formatPct(b.share)), bar(b.share, { tone: b.share > 0.4 ? 'warn' : 'info' })]));
  }

  function card(w: Workload, r: Report | undefined) {
    const sweep = running ? ' sc-running' : '';
    const head = h('div', { class: 'sc-card-head' }, h('span', { class: 'sc-card-name', title: w.description }, w.name), h('span', { class: 'sc-card-score' }, r && !running ? formatNum(r.score, 4) : '...'));
    if (!r || running) return h('div', { class: `sc-card${sweep}` }, head, h('div', { class: 'sc-sub' }, running ? 'Running...' : 'Not run yet.'), h('div', { class: 'sc-metrics' }, ...['FPS', 'p50', 'p99', 'Power', 'Eff', 'Peak'].map((l) => metric(l, '-'))));
    const issues = r.issues.filter((i) => i.severity === 'error').slice(0, 2);
    return h('div', { class: 'sc-card' }, head,
      !r.valid ? h('div', { class: 'sc-issue' }, issues.map((i) => i.message).join(' ') || 'Design is invalid.') : null,
      h('div', { class: 'sc-metrics' },
        metric('FPS', formatNum(r.fps, 3)), metric('p50', `${r.frameTimeMs.p50.toFixed(1)} ms`), metric('p99', `${r.frameTimeMs.p99.toFixed(1)} ms`),
        metric('Power', `${Math.round(r.powerW)} W`), metric('Score/W', formatNum(r.efficiency, 3)), metric('Peak', `${Math.round(r.peakTempC)} C`, tempTone(r.peakTempC)),
        metric('Throttle', formatPct(r.throttle), r.throttle > 0.15 ? 'sc-t-warn' : ''), metric('Compat', formatPct(r.compatibility))),
      bottlenecks(r));
  }

  /** Delta of b vs a; lowerBetter flips good/bad. */
  function deltaCell(a: number, b: number, lowerBetter = false) {
    if (!(Math.abs(a) > 1e-9)) return h('td', { class: 'px-num sc-delta-0' }, '-');
    const d = (b - a) / Math.abs(a);
    const good = lowerBetter ? d < -0.005 : d > 0.005, bad = lowerBetter ? d > 0.005 : d < -0.005;
    return h('td', { class: `px-num ${good ? 'sc-delta-good' : bad ? 'sc-delta-bad' : 'sc-delta-0'}` }, formatDelta(d));
  }

  function compareCard(w: Workload, ra: Report | undefined, rb: Report | undefined) {
    const head = h('div', { class: 'sc-card-head' }, h('span', { class: 'sc-card-name', title: w.description }, w.name));
    if (running || !ra || !rb) return h('div', { class: `sc-card${running ? ' sc-running' : ''}` }, head, h('div', { class: 'sc-sub' }, running ? 'Running...' : 'Not run yet.'));
    const rows: Array<[string, number, number, (v: number) => string, boolean]> = [
      ['Score', ra.score, rb.score, (v) => formatNum(v, 4), false],
      ['FPS', ra.fps, rb.fps, (v) => formatNum(v, 3), false],
      ['p99 ms', ra.frameTimeMs.p99, rb.frameTimeMs.p99, (v) => v.toFixed(1), true],
      ['Power W', ra.powerW, rb.powerW, (v) => String(Math.round(v)), true],
      ['Score/W', ra.efficiency, rb.efficiency, (v) => formatNum(v, 3), false],
      ['Peak C', ra.peakTempC, rb.peakTempC, (v) => String(Math.round(v)), true],
      ['Throttle', ra.throttle, rb.throttle, (v) => formatPct(v), true],
    ];
    const top = (r: Report) => r.bottlenecks.slice().sort((x, y) => y.share - x.share)[0];
    return h('div', { class: 'sc-card' }, head,
      h('table', { class: 'px-table sc-compare-table' },
        h('thead', null, h('tr', null, h('th', null, ''), h('th', { class: 'px-num', style: `color:${COLORS[0]}` }, runs.a?.name ?? 'A'), h('th', { class: 'px-num', style: `color:${COLORS[1]}` }, runs.b?.name ?? 'B'), h('th', { class: 'px-num' }, 'B vs A'))),
        h('tbody', null, ...rows.map(([l, a, b, f, lb]) => h('tr', null, h('td', null, l), h('td', { class: 'px-num' }, f(a)), h('td', { class: 'px-num' }, f(b)), deltaCell(a, b, lb))))),
      h('div', { class: 'sc-sub' }, `Limit A: ${top(ra)?.label ?? '-'}`),
      h('div', { class: 'sc-sub' }, `Limit B: ${top(rb)?.label ?? '-'}`));
  }

  function profilePanel(s = app.store.get()) {
    const list = [runs.a, compare ? runs.b : undefined].filter((r): r is Run => !!r);
    if (!list.length) return panel('Profile', empty('Run the suite to see how the design is specialised.'));
    // normalise against the world record where known, else against the best shown design
    const ref = WORKLOADS.map((w, i) => Math.max(s.records[`score:${w.id}`]?.value ?? 0, ...list.map((r) => r.reports[i]?.score ?? 0), 1));
    const norm = (r: Run) => WORKLOADS.map((_, i) => (r.reports[i]?.score ?? 0) / ref[i]!);
    const labels = WORKLOADS.map((w) => shortBench(w.id, w.name));
    const series = list.map((r, i) => ({ name: r.name, color: COLORS[i]!, values: norm(r) }));
    const summary = series.map((sr) => {
      const idx = sr.values.map((v, i) => [v, i] as const).sort((a, b) => b[0] - a[0]);
      const best = WORKLOADS[idx[0]![1]]!, worst = WORKLOADS[idx[idx.length - 1]![1]]!;
      const spread = idx[0]![0] - idx[idx.length - 1]![0];
      return h('div', { class: 'sc-sub' }, h('span', { style: `color:${sr.color}` }, sr.name), `: ${spread < 0.25 ? 'all-rounder' : `strongest in ${best.name}`}; weakest in ${worst.name}`);
    });
    const body = profileMode === 'radar'
      ? h('div', { style: 'display:flex;justify-content:center' }, radarChart(labels, series, 320))
      : h('div', { class: 'sc-col' }, ...WORKLOADS.map((w, i) => h('div', { class: 'sc-wbar', style: 'grid-template-columns:70px 1fr 40px' },
        h('span', null, labels[i]!), h('div', { class: 'sc-col', style: 'gap:0' }, ...series.map((sr) => { const b = bar(sr.values[i]!, { tone: 'neutral' }); b.querySelector<HTMLElement>('.px-bar-fill')!.style.setProperty('--tone', sr.color); return b; })),
        h('span', { class: 'px-num' }, series.map((sr) => Math.round(sr.values[i]! * 100)).join('/')))));
    const tb = tabs([{ id: 'radar', label: 'Radar' }, { id: 'bars', label: 'Bars' }], (id) => { profileMode = id; render(); }, profileMode);
    return panel('Profile', [tb, body,
      h('div', { class: 'sc-legend' }, ...series.map((sr) => h('span', null, h('i', { style: `background:${sr.color}` }), sr.name))),
      h('div', { class: 'sc-sub' }, '100% = world record (or best shown) in that benchmark.'), ...summary]);
  }

  function render() {
    if (disposed) return;
    scope.reset();
    const opts = options();
    if (!opts.some((o) => o.value === keyA)) keyA = opts[0]?.value ?? '';
    if (!opts.some((o) => o.value === keyB)) keyB = opts[1]?.value ?? opts[0]?.value ?? '';
    if (!opts.length) { shell.setContent(h('div', { class: 'sc-title' }, 'Benchmark lab'), panel('Lab', empty('Nothing to benchmark. Save a design in the editor first.'))); return; }
    const sel = (value: string, set: (v: string) => void) => select(opts.map((o) => ({ value: o.value, label: o.label })), value, (v) => { set(v); render(); });
    const controls = h('div', { class: 'sc-hdr', style: 'gap:6px 10px' },
      h('span', { class: 'sc-sub' }, compare ? 'A' : 'Design'), sel(keyA, (v) => { keyA = v; }),
      compare ? [h('span', { class: 'sc-sub' }, 'B'), sel(keyB, (v) => { keyB = v; })] : null,
      button(compare ? 'Compare: on' : 'Compare: off', () => { compare = !compare; render(); }, { variant: compare ? 'good' : 'default' }),
      h('div', { class: 'sc-grow' }),
      running ? button('Skip', () => finishNow?.()) : null,
      button(running ? 'Running...' : 'Run suite', runSuite, { variant: 'primary', disabled: running }));
    const cards = WORKLOADS.map((w, i) => (compare ? compareCard(w, runs.a?.reports[i], runs.b?.reports[i]) : card(w, runs.a?.reports[i])));
    const stale = !running && runs.a && !(runs.a.key === keyA && (!compare || !runs.b || runs.b.key === keyB));
    let avg: HTMLElement | null = null;
    if (compare && runs.a && runs.b && !running) {
      const r = WORKLOADS.map((_, i) => (runs.b!.reports[i]!.score + 1e-9) / (runs.a!.reports[i]!.score + 1e-9));
      const gm = Math.exp(r.reduce((t, x) => t + Math.log(x), 0) / r.length) - 1;
      avg = h('div', { class: gm >= 0 ? 'sc-t-good' : 'sc-t-bad' }, `${runs.b.name} vs ${runs.a.name}: ${formatDelta(gm)} geometric-mean score across ${WORKLOADS.length} benchmarks`);
    }
    shell.setContent(
      h('div', { class: 'sc-title' }, 'Benchmark lab'),
      panel('Suite', [controls, stale ? h('div', { class: 'sc-t-warn sc-sub' }, 'Selection changed since the last run. Run the suite again to update.') : null, avg,
        !runs.a && !running ? h('div', { class: 'sc-sub' }, `Runs ${formatInt(WORKLOADS.length)} benchmarks against the current drivers and software budget.`) : null]),
      h('div', { class: 'sc-grid-cols', style: 'grid-template-columns:minmax(0,1fr) 380px' },
        h('div', { class: 'sc-lab-cards' }, ...cards), profilePanel()));
  }

  render();
  return () => {
    disposed = true; unsub(); scope.reset();
    for (const t of timers) clearTimeout(t);
    timers.clear();
    shell.release();
  };
}

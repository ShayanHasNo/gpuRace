/**
 * Computational test bench.
 *
 * The player picks a design, a real workload and its inputs; the workload is really computed and
 * verified (prepare), then the hardware model says how the design would execute it (simulate).
 * Everything on screen comes from those two results, and the screen's job is to explain WHY a
 * design is fast or slow, and why one design beats another on the same inputs.
 */
import type { App } from '../app';
import type { GpuDesign, OpClass, Precision } from '../../sim/types';
import { OP_CLASSES } from '../../sim/types';
import { LIBRARY, LIBRARY_BY_ID, defaultConfig, prepare, simulate, type BenchResult, type Prepared } from '../../workloads';
import type { Config, Family, ParamSpec, RealWorkload } from '../../workloads/types';
import { PAL } from '../../render/palette';
import { h, panel, button, tabs, toast, tooltip, type Child } from '../kit/kit';
import { Scope, numberInput, empty, chip } from '../shared';
import { formatMonth } from '../shared/format';
import { BOTTLENECKS, OP_NAMES, OP_STRESS, TRAIT_TIPS, bottleneckColor, explain, explainCtx } from './explain';
import {
  describeConfig, fmtBytes, fmtErr, fmtFlops, fmtGHz, fmtOps, fmtPct, fmtRate, fmtRatio, fmtRel, fmtSI, fmtTemp, fmtTime,
  logTicks, preparedKey, sig3,
} from './format';
import { addRecord, benchHistory, designHash, recordDesign, type BenchRecord } from './history';
import { compareSummary, sameInputs } from './summary';
import { xyChart, type XYMarker, type XYSeries } from './charts';
import { workloadVisual } from './visual';
import { floorplan, utilLegend } from './floorplan';
import { handbookLink } from '../handbook/link';
import './bench.css';

/** Adds a handbook link to a kit panel's title bar. */
function titleLink(p: HTMLElement, key: string, label = 'Read more'): HTMLElement {
  p.querySelector('.px-panel-title')?.append(handbookLink(key, label));
  return p;
}

export { benchHistory, type BenchRecord } from './history';
export { compareSummary } from './summary';

export interface BenchHooks {
  /** Called with true when a benchmark starts and false when it ends (to animate the bench equipment). */
  onRunning?(running: boolean): void;
  /** Called by the "Back to the apartment" button. */
  onClose?(): void;
}

// ---------------------------------------------------------------------------
// Prepared cache (shared by every mount: identical inputs are computed once)
// ---------------------------------------------------------------------------

const PREP_CAP = 24;
const prepCache = new Map<string, Prepared>();
function cacheGet(key: string): Prepared | undefined {
  const p = prepCache.get(key);
  if (p) { prepCache.delete(key); prepCache.set(key, p); }
  return p;
}
function cachePut(key: string, p: Prepared) {
  prepCache.set(key, p);
  while (prepCache.size > PREP_CAP) prepCache.delete(prepCache.keys().next().value as string);
}

const FAMILY_NAMES: Record<Family, string> = {
  matrix: 'Matrix', image: 'Image', vector: 'Vector', memory: 'Memory', graphics: 'Graphics', science: 'Science', data: 'Data',
};
const OP_COLORS: Record<OpClass, string> = {
  alu: PAL.ink3, fp: PAL.info, vec: PAL.teal, tex: PAL.cu3, rt: PAL.magenta, mat: PAL.au, ras: PAL.violet,
};
const SHARE_PARTS = [
  { key: 'execute', label: 'execute', color: PAL.si4 },
  { key: 'branch', label: 'branch', color: PAL.magenta },
  { key: 'memory', label: 'memory', color: PAL.volt3 },
  { key: 'dispatch', label: 'dispatch', color: PAL.violet },
  { key: 'idle', label: 'idle', color: PAL.bg3 },
] as const;
const SIDE_COLORS = [PAL.si5, PAL.cu3];
const STAGES = ['Computing reference…', 'Verifying…', 'Tracing memory…', 'Simulating hardware…'];

interface DesignOpt { key: string; id: string; label: string; name: string; design: GpuDesign; group: string }
interface RunView { res: BenchResult; design: GpuDesign; designId: string; record?: BenchRecord; note?: string }
interface SweepRow { value: number; a?: BenchResult; b?: BenchResult; error?: string }
interface SweepState { param: string; from: number; to: number; rows: SweepRow[]; running: boolean; cancel: boolean; total: number; names: string[]; workload: string }

const defaultPrecision = (w: RealWorkload): Precision => (w.precisions.includes('fp32') ? 'fp32' : w.precisions[0]);

export function mountBenchScreen(root: HTMLElement, app: App, hooks: BenchHooks = {}): () => void {
  root.classList.add('px-root', 'bl-host');
  const mainScope = new Scope();
  let disposed = false;
  const timers = new Set<number>();
  const rafs = new Set<number>();

  // ---- state -----------------------------------------------------------------------------------
  let keyA = '', keyB = '';
  let workload: RealWorkload = LIBRARY[0];
  let config: Config = workload ? defaultConfig(workload) : {};
  let precision: Precision = workload ? defaultPrecision(workload) : 'fp32';
  let seed = 1;
  let viewA: RunView | null = null, viewB: RunView | null = null;
  let tab: 'result' | 'compare' | 'sweep' = 'result';
  let side: 'a' | 'b' = 'a';
  let stage = -1;
  let stageNote = '';
  let busy = false;
  let sweep: SweepState | null = null;
  let sweepParam = '';
  let sweepFrom = NaN, sweepTo = NaN;
  const picked = new Set<string>();
  let showSweepRecords = false;

  // ---- async helpers ---------------------------------------------------------------------------
  const delay = (ms: number) => new Promise<void>((res) => { const t = window.setTimeout(() => { timers.delete(t); res(); }, ms); timers.add(t); });
  /** Let the browser paint: one animation frame, then a macrotask. */
  const paintFrame = () => new Promise<void>((res) => {
    const r = requestAnimationFrame(() => { rafs.delete(r); const t = window.setTimeout(() => { timers.delete(t); res(); }, 0); timers.add(t); });
    rafs.add(r);
  });
  const setBusy = (v: boolean) => { if (busy === v) return; busy = v; try { hooks.onRunning?.(v); } catch { /* host error */ } };

  // ---- design options --------------------------------------------------------------------------
  function options(): DesignOpt[] {
    const s = app.store.get();
    const out: DesignOpt[] = [];
    for (const d of s.designs) out.push({ key: `d:${d.id}`, id: d.id, label: d.design.name, name: d.design.name, design: d.design, group: 'Saved designs' });
    for (const p of s.products) if (p.owner === 'player') out.push({ key: `p:${p.id}`, id: p.id, label: `${p.name} (${p.status})`, name: p.name, design: p.design, group: 'Your products' });
    return out;
  }
  const findOpt = (key: string) => options().find((o) => o.key === key);

  // ---- prepare with staged progress ------------------------------------------------------------
  async function getPrepared(w: RealWorkload, cfg: Config, prec: Precision, sd: number, staged: boolean): Promise<Prepared | null> {
    const key = preparedKey(w.id, w.version, cfg, prec, sd);
    const hit = cacheGet(key);
    if (hit) { if (staged) { stageNote = 'inputs cached: identical to the last run with these settings'; } return hit; }
    if (staged) { stage = 0; stageNote = ''; renderProgress(); await paintFrame(); await paintFrame(); }
    if (disposed) return null;
    const t0 = performance.now();
    const p = prepare(w, cfg, prec, sd);
    const ms = performance.now() - t0;
    cachePut(key, p);
    if (staged) {
      stageNote = `computed on this machine in ${ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`}`;
      // The three steps all happened inside prepare(); show them in order, briefly.
      for (const s of [1, 2]) { stage = s; renderProgress(); await delay(110); if (disposed) return null; }
    }
    return p;
  }

  async function run(both: boolean) {
    if (busy || !workload) return;
    const a = findOpt(keyA);
    const b = both ? findOpt(keyB) : undefined;
    if (!a) { toast('Choose a design to test.', 'warn'); return; }
    if (both && !b) { toast('Choose a comparison design.', 'warn'); return; }
    setBusy(true);
    stage = 0; stageNote = '';
    renderSetup();
    try {
      const p = await getPrepared(workload, { ...config }, precision, seed, true);
      if (!p || disposed) return;
      stage = 3; renderProgress(); await paintFrame();
      if (disposed) return;
      const month = app.store.get().month;
      const mk = (o: DesignOpt): RunView => {
        const res = simulate(p, o.design, app.evalContext(o.design));
        return { res, design: structuredClone(o.design), designId: o.id, record: addRecord(res, o.design, o.id, month) };
      };
      viewA = mk(a);
      if (b) { viewB = mk(b); tab = 'compare'; } else if (tab === 'sweep') tab = 'result';
      side = 'a';
      await delay(80);
    } catch (e) {
      toast(`Benchmark failed: ${(e as Error).message}`, 'bad');
    } finally {
      stage = -1;
      setBusy(false);
      if (!disposed) { renderSetup(); renderMain(); }
    }
  }

  // ---- reopen from history ---------------------------------------------------------------------
  function designFor(rec: BenchRecord): { design: GpuDesign; note?: string } | null {
    const snap = recordDesign(rec);
    if (snap) return { design: snap };
    const cur = options().find((o) => o.id === rec.designId);
    if (!cur) return null;
    return designHash(cur.design) === rec.designHash ? { design: cur.design } : { design: cur.design, note: `${rec.designName} has been edited since this run; showing the current version.` };
  }

  async function reopen(recs: BenchRecord[]) {
    if (busy) return;
    const views: RunView[] = [];
    setBusy(true);
    try {
      for (const rec of recs) {
        const w = LIBRARY_BY_ID[rec.workloadId];
        if (!w) { toast(`Workload ${rec.workloadId} is no longer in the library.`, 'warn'); return; }
        const d = designFor(rec);
        if (!d) { toast(`The design ${rec.designName} is gone.`, 'warn'); return; }
        stage = 0; renderSetup();
        const p = await getPrepared(w, rec.config, rec.precision, rec.seed, true);
        if (!p || disposed) return;
        stage = 3; renderProgress(); await paintFrame();
        const res = simulate(p, d.design, app.evalContext(d.design));
        const notes: string[] = [];
        if (d.note) notes.push(d.note);
        if (w.version !== rec.workloadVersion) notes.push(`The workload has changed since this run (version ${rec.workloadVersion} → ${w.version}).`);
        const was = rec.results.timeSec;
        if (was > 0 && Math.abs(res.timeSec - was) / was > 0.005) notes.push(`Re-simulated now: ${fmtTime(res.timeSec)} per run; the record says ${fmtTime(was)} (drivers and software budget have moved on since ${formatMonth(rec.time)}).`);
        views.push({ res, design: d.design, designId: rec.designId, record: rec, note: notes.join(' ') || undefined });
      }
      const first = recs[0];
      const w = LIBRARY_BY_ID[first.workloadId];
      if (w) { workload = w; config = { ...first.config }; precision = first.precision; seed = first.seed; }
      const ka = options().find((o) => o.id === recs[0].designId);
      if (ka) keyA = ka.key;
      if (recs[1]) { const kb = options().find((o) => o.id === recs[1].designId); if (kb) keyB = kb.key; }
      viewA = views[0]; viewB = views[1] ?? null;
      tab = viewB ? 'compare' : 'result'; side = 'a';
    } catch (e) {
      toast(`Could not reopen: ${(e as Error).message}`, 'bad');
    } finally {
      stage = -1; setBusy(false);
      if (!disposed) { renderSetup(); renderMain(); }
    }
  }

  // ---- sweep -----------------------------------------------------------------------------------
  const sweepable = (w: RealWorkload) => w.params.filter((p) => p.kind === 'int' && p.values && p.values.length > 1);

  async function runSweep() {
    if (busy || !workload) return;
    const ps = sweepable(workload).find((p) => p.key === sweepParam);
    if (!ps || !ps.values) return;
    const a = findOpt(keyA), b = findOpt(keyB);
    if (!a) { toast('Choose a design to test.', 'warn'); return; }
    const lo = Number.isFinite(sweepFrom) ? sweepFrom : ps.values[0], hi = Number.isFinite(sweepTo) ? sweepTo : ps.values[ps.values.length - 1];
    const values = ps.values.filter((v) => v >= Math.min(lo, hi) && v <= Math.max(lo, hi));
    const sides = [a, b].filter((x): x is DesignOpt => !!x);
    sweep = { param: ps.key, from: lo, to: hi, rows: [], running: true, cancel: false, total: values.length, names: sides.map((s) => s.name), workload: workload.id };
    const sw = sweep;
    setBusy(true); renderSetup(); renderMain();
    const month = app.store.get().month;
    try {
      for (const v of values) {
        if (sw.cancel || disposed) break;
        const row: SweepRow = { value: v };
        try {
          const p = await getPrepared(workload, { ...config, [ps.key]: v }, precision, seed, false);
          if (!p) break;
          const ra = simulate(p, a.design, app.evalContext(a.design));
          addRecord(ra, a.design, a.id, month, 'sweep');
          row.a = ra;
          if (b) { const rb = simulate(p, b.design, app.evalContext(b.design)); addRecord(rb, b.design, b.id, month, 'sweep'); row.b = rb; }
        } catch (e) { row.error = (e as Error).message; }
        sw.rows.push(row);
        if (tab === 'sweep') renderMain();
        await paintFrame();
      }
    } finally {
      sw.running = false; setBusy(false);
      if (!disposed) { renderSetup(); renderMain(); }
    }
  }

  // ---- DOM skeleton ----------------------------------------------------------------------------
  const setupCol = h('div', { class: 'bl-setup' });
  const mainCol = h('div', { class: 'bl-main' });
  const backBtn = button('Back to the apartment', () => hooks.onClose?.(), { variant: 'ghost', title: 'Esc' });
  root.replaceChildren(
    h('div', { class: 'bl-root' },
      h('div', { class: 'bl-top' },
        h('div', { class: 'sc-title' }, 'Computational test bench'),
        h('div', { class: 'bl-top-sub' }, 'Real computations, verified against a double-precision reference, then executed on your design by the hardware model.'),
        h('div', { class: 'bl-grow' }), backBtn),
      h('div', { class: 'bl-body' }, setupCol, mainCol)));

  // ---- setup column ----------------------------------------------------------------------------
  let progressBox: HTMLElement | null = null;

  function labelled(label: string, help: string | null, control: Child): HTMLElement {
    const lab = h('span', { class: 'bl-label' }, label, help ? h('i', { class: 'bl-help' }, '?') : null);
    if (help) tooltip(lab, help);
    return h('label', { class: 'bl-field' }, lab, control);
  }

  function designSelect(value: string, allowNone: boolean, onChange: (v: string) => void): HTMLSelectElement {
    const opts = options();
    const s = h('select', { class: 'px-select bl-select' },
      allowNone ? h('option', { value: '' }, '- none -') : null,
      ...['Saved designs', 'Your products'].map((g) => {
        const list = opts.filter((o) => o.group === g);
        return list.length ? h('optgroup', { label: g }, ...list.map((o) => h('option', { value: o.key }, o.label))) : null;
      }));
    s.value = value;
    s.addEventListener('change', () => onChange(s.value));
    return s;
  }

  function workloadSelect(): HTMLSelectElement {
    const fams = [...new Set(LIBRARY.map((w) => w.family))];
    const s = h('select', { class: 'px-select bl-select' },
      ...fams.map((f) => h('optgroup', { label: FAMILY_NAMES[f] ?? f }, ...LIBRARY.filter((w) => w.family === f).map((w) => h('option', { value: w.id }, w.name)))));
    s.value = workload?.id ?? '';
    s.addEventListener('change', () => {
      const w = LIBRARY_BY_ID[s.value];
      if (!w) return;
      workload = w; config = defaultConfig(w); precision = defaultPrecision(w); sweepParam = ''; sweepFrom = NaN; sweepTo = NaN;
      renderSetup(); if (tab === 'sweep') renderMain();
    });
    return s;
  }

  function paramControl(p: ParamSpec): HTMLElement {
    const cur = config[p.key] ?? p.default;
    let ctl: HTMLElement;
    if (p.kind === 'choice') {
      const s = h('select', { class: 'px-select bl-select' }, ...(p.choices ?? []).map((c) => h('option', { value: c.value }, c.label)));
      s.value = String(cur);
      s.addEventListener('change', () => { config = { ...config, [p.key]: s.value }; });
      ctl = s;
    } else if (p.values && p.values.length) {
      const s = h('select', { class: 'px-select bl-select' }, ...p.values.map((v) => h('option', { value: String(v) }, String(v))));
      s.value = String(cur);
      s.addEventListener('change', () => { config = { ...config, [p.key]: Number(s.value) }; });
      ctl = s;
    } else {
      const inp = numberInput(Number(cur), { min: p.min, max: p.max, step: 1 });
      inp.classList.add('bl-num');
      inp.addEventListener('change', () => {
        let v = Math.round(Number(inp.value));
        if (!Number.isFinite(v)) v = Number(p.default);
        if (p.min !== undefined) v = Math.max(p.min, v);
        if (p.max !== undefined) v = Math.min(p.max, v);
        inp.value = String(v);
        config = { ...config, [p.key]: v };
      });
      ctl = h('div', { class: 'bl-inline' }, inp, p.min !== undefined || p.max !== undefined ? h('span', { class: 'sc-sub' }, `${p.min ?? '…'}–${p.max ?? '…'}`) : null);
    }
    return labelled(p.label, p.help, ctl);
  }

  function renderProgress() {
    if (!progressBox) return;
    if (stage < 0) { progressBox.replaceChildren(); progressBox.style.display = 'none'; return; }
    progressBox.style.display = '';
    progressBox.replaceChildren(
      ...STAGES.map((s, i) => h('div', { class: `bl-stage ${i < stage ? 'bl-done' : i === stage ? 'bl-active' : ''}` }, h('i'), s)),
      ...(stageNote ? [h('div', { class: 'sc-sub' }, stageNote)] : []));
  }

  function renderSetup() {
    if (disposed) return;
    const opts = options();
    if (!opts.some((o) => o.key === keyA)) keyA = opts[0]?.key ?? '';
    if (keyB && !opts.some((o) => o.key === keyB)) keyB = '';
    const scrollTop = setupCol.scrollTop;
    progressBox = h('div', { class: 'bl-progress', style: 'display:none' });
    if (!LIBRARY.length) { setupCol.replaceChildren(panel('Setup', empty('The workload library is empty.'))); return; }
    const precSel = h('select', { class: 'px-select bl-select' }, ...workload.precisions.map((p) => h('option', { value: p }, p)));
    precSel.value = precision;
    precSel.addEventListener('change', () => { precision = precSel.value as Precision; });
    const seedIn = numberInput(seed, { min: 0, step: 1 });
    seedIn.classList.add('bl-num');
    seedIn.addEventListener('change', () => { seed = Math.max(0, Math.round(Number(seedIn.value) || 0)); seedIn.value = String(seed); });
    const reseed = button('New', () => { seed = Math.floor(Math.random() * 1e6); seedIn.value = String(seed); }, { title: 'Pick a new random seed (new input data)' });
    const runBtn = button(busy ? 'Running…' : 'Run', () => run(false), { variant: 'primary', disabled: busy || !keyA });
    const bothBtn = keyB ? button('Run on both', () => run(true), { variant: 'good', disabled: busy || !keyA }) : null;

    const setup = panel('Test setup', [
      opts.length ? null : empty('Nothing to test yet: save a design in the editor first.'),
      labelled('Design under test', 'The GPU design (or one of your products) whose execution the hardware model will estimate.', designSelect(keyA, false, (v) => { keyA = v; renderSetup(); })),
      labelled('Compare against', 'Optional second design. "Run on both" executes identical inputs on both and opens the comparison.', designSelect(keyB, true, (v) => { keyB = v; renderSetup(); })),
      h('div', { class: 'px-hr' }),
      labelled('Workload', null, workloadSelect()),
      h('div', { class: 'bl-desc' }, workload.description, handbookLink(`workload:${workload.id}`, 'Read more')),
      h('div', { class: 'bl-params' }, ...workload.params.map(paramControl)),
      h('div', { class: 'bl-params' },
        labelled('Precision', 'Numeric format the computation runs in. Narrow formats move less data and can pack more work per lane, at a cost in accuracy.', precSel),
        labelled('Seed', 'Seed for the generated input data. Same seed, same inputs.', h('div', { class: 'bl-inline' }, seedIn, reseed))),
      h('div', { class: 'bl-actions' }, runBtn, bothBtn),
      progressBox,
    ]);
    setupCol.replaceChildren(setup, historyPanel());
    renderProgress();
    setupCol.scrollTop = scrollTop;
  }

  function historyPanel(): HTMLElement {
    const all = benchHistory().slice().reverse();
    const list = all.filter((r) => showSweepRecords || r.source !== 'sweep').slice(0, 60);
    for (const id of [...picked]) if (!all.some((r) => r.id === id)) picked.delete(id);
    const sel = all.filter((r) => picked.has(r.id));
    const rows = list.map((r) => {
      const cb = h('input', { type: 'checkbox', class: 'bl-check', checked: picked.has(r.id) });
      cb.addEventListener('change', () => {
        if (cb.checked) { picked.add(r.id); while (picked.size > 2) picked.delete(picked.values().next().value as string); } else picked.delete(r.id);
        renderSetup();
      });
      const w = LIBRARY_BY_ID[r.workloadId];
      const row = h('div', { class: `bl-hist-row${picked.has(r.id) ? ' bl-picked' : ''}` },
        cb,
        h('div', { class: 'bl-hist-main' },
          h('div', { class: 'bl-hist-top' }, h('b', null, r.designName), h('span', { class: 'bl-hist-time' }, fmtTime(r.results.timeSec))),
          h('div', { class: 'bl-hist-sub' }, `${formatMonth(r.time)} · ${w?.name ?? r.workloadId} · ${describeConfig(r.config)} · ${r.precision} · seed ${r.seed}${r.source === 'sweep' ? ' · sweep' : ''}`)),
        chip(r.valid ? 'pass' : 'void', r.valid ? 'good' : 'bad'),
        button('Open', () => reopen([r]), { variant: 'ghost', disabled: busy, title: 'Reopen this run (re-simulated from identical inputs)' }));
      return row;
    });
    const sweepToggle = h('label', { class: 'bl-inline sc-sub' }, (() => {
      const c = h('input', { type: 'checkbox', class: 'bl-check', checked: showSweepRecords });
      c.addEventListener('change', () => { showSweepRecords = c.checked; renderSetup(); });
      return c;
    })(), 'show sweep points');
    return panel(`History (${all.length})`, [
      h('div', { class: 'bl-inline' },
        button(sel.length === 2 ? 'Compare selected' : `Select ${2 - sel.length} more`, () => reopen(sel), { disabled: sel.length !== 2 || busy, variant: sel.length === 2 ? 'primary' : 'default' }),
        sweepToggle),
      rows.length ? h('div', { class: 'bl-hist' }, ...rows) : empty('No runs yet.'),
    ]);
  }

  // ---- main column -----------------------------------------------------------------------------
  function renderMain() {
    if (disposed) return;
    mainScope.reset();
    const items = [{ id: 'result', label: 'Result' }, { id: 'compare', label: 'Compare' }, { id: 'sweep', label: 'Sweep' }];
    const tb = tabs(items, (id) => { tab = id as typeof tab; renderMain(); mainCol.scrollTop = 0; }, tab);
    let body: Child;
    if (tab === 'result') body = resultTab();
    else if (tab === 'compare') body = compareTab();
    else body = sweepTab();
    mainCol.replaceChildren(tb, h('div', { class: 'bl-tabbody' }, body));
  }

  function resultTab(): Child {
    if (!viewA) {
      return panel('No result yet', [
        h('div', { class: 'bl-desc' }, 'Pick a design and a workload on the left and press Run. The workload is really computed and checked against a double-precision reference; then the hardware model estimates how your design would execute exactly that work.'),
        h('div', { class: 'sc-sub' }, 'Choose a comparison design and press "Run on both" to see why one design beats another on identical inputs.'),
      ]);
    }
    const v = side === 'b' && viewB ? viewB : viewA;
    const switcher = viewB ? h('div', { class: 'bl-inline bl-side' },
      ...(['a', 'b'] as const).map((s) => button(`${s.toUpperCase()}: ${(s === 'a' ? viewA! : viewB!).res.designName}`, () => { side = s; renderMain(); }, { variant: side === s ? 'primary' : 'default' }))) : null;
    return [switcher, ...resultView(v)];
  }

  // ---- result view -----------------------------------------------------------------------------
  function badge(r: BenchResult): HTMLElement {
    const val = r.prepared.validation;
    return h('div', { class: `bl-badge ${val.pass ? 'bl-pass' : 'bl-fail'}` },
      h('div', { class: 'bl-badge-head' }, val.pass ? 'PASS' : 'FAIL'),
      h('div', { class: 'bl-badge-detail' }, val.detail),
      h('div', { class: 'bl-badge-nums' }, `max err ${fmtErr(val.maxError)} · mean ${fmtErr(val.meanError)} · tol ${fmtErr(val.tolerance)}`));
  }

  function metric(label: string, value: string, sub?: string, tip?: string): HTMLElement {
    const el = h('div', { class: 'bl-metric' }, h('b', null, label), h('span', null, value), sub ? h('small', null, sub) : null);
    if (tip) tooltip(el, tip);
    return el;
  }

  function headerPanel(v: RunView): HTMLElement {
    const r = v.res, p = r.prepared;
    const w = LIBRARY_BY_ID[p.workloadId];
    const errors = r.report.issues.filter((i) => i.severity === 'error');
    const warnings = r.report.issues.filter((i) => i.severity === 'warning');
    const counts = r.valid;
    const reasons: string[] = [];
    if (!r.report.valid) reasons.push(`the design has errors${errors.length ? `: ${errors.map((e) => e.message).join(' ')}` : '.'}`);
    if (!p.validation.pass) reasons.push(`the computed result is wrong (${p.validation.detail}).`);
    const rate = r.timeSec > 0 ? 1 / r.timeSec : 0;
    const metrics = [
      metric('Time per run', fmtTime(r.timeSec), `one ${p.unit}`),
      metric('Rate', rate > 0 ? `${sig3(rate)} /s` : '-', 'runs per second'),
      metric('Throughput', fmtOps(r.opsPerSec), `${fmtSI(p.totals.ops, 'ops').replace(/ ([kMGTP])ops/, ' $1 ops')} per run`),
      p.totals.flops > 0 ? metric('Floating point', fmtFlops(r.flops), `${fmtSI(p.totals.flops, 'FLOP')} per run`) : null,
      metric('Data moved', fmtRate(r.bytesPerSec), `${fmtBytes(p.totals.bytes)} per run`),
      metric('Power', fmtSI(r.powerW, 'W'), r.report.throttle > 0.02 ? `throttled ${fmtPct(r.report.throttle)}` : 'board'),
      metric('Energy per run', fmtSI(r.energyJ, 'J')),
      metric('Energy per op', fmtSI(r.energyPerOp, 'J')),
      metric('Peak temperature', fmtTemp(r.peakTempC)),
      metric('Utilisation', fmtPct(r.utilisation), 'achieved / peak'),
    ];
    return panel(`${r.designName} · ${p.name}`, [
      h('div', { class: 'bl-head' },
        h('div', { class: 'bl-head-info' },
          h('div', { class: 'bl-run-id' }, `${describeConfig(p.config)} · ${p.precision} · seed ${p.seed}${v.record ? ` · ${formatMonth(v.record.time)}` : ''}`),
          w ? h('div', { class: 'sc-sub' }, `${sig3(p.totals.tasks)} independent tasks · working set ${fmtBytes(p.totals.workingSetBytes)}`) : null),
        badge(r)),
      !counts ? h('div', { class: 'bl-void' }, h('b', null, 'This result does not count: '), reasons.join(' ')) : null,
      h('div', { class: 'bl-metrics' }, ...metrics),
      p.notes.length ? h('ul', { class: 'bl-notes' }, ...p.notes.map((n) => h('li', null, n))) : null,
      v.note ? h('div', { class: 'bl-note' }, v.note) : null,
      warnings.length ? h('details', { class: 'bl-issues' }, h('summary', null, `${warnings.length} design warning${warnings.length > 1 ? 's' : ''}`), ...warnings.map((x) => h('div', { class: 'sc-sub' }, x.message))) : null,
    ]);
  }

  /** Segments of the peak bar: achieved, each bottleneck's share of the loss, and anything unattributed. */
  function lossSegments(r: BenchResult): { key: string; label: string; frac: number; share: number; color: string }[] {
    const lost = Math.max(0, 1 - r.utilisation);
    const bn = r.report.bottlenecks.filter((b) => b.share > 0);
    const S = bn.reduce((t, b) => t + b.share, 0);
    const k = S > lost && S > 0 ? lost / S : 1;
    const segs = bn.map((b) => ({ key: b.key, label: b.label, frac: b.share * k, share: b.share, color: bottleneckColor(b.key) }));
    const rest = lost - segs.reduce((t, s) => t + s.frac, 0);
    if (rest > 0.01) segs.push({ key: 'other', label: 'Not attributed to a single cause.', frac: rest, share: rest, color: PAL.ink0 });
    return segs;
  }

  function stackBar(r: BenchResult, label?: string): HTMLElement {
    const segs = lossSegments(r);
    const bar = h('div', { class: 'bl-stackbar' },
      h('i', { style: `width:${(r.utilisation * 100).toFixed(2)}%;background:${PAL.si3}`, title: `achieved ${fmtPct(r.utilisation)}` }),
      ...segs.map((s) => tooltip(h('i', { style: `width:${(s.frac * 100).toFixed(2)}%;background:${s.color}` }), `${s.label} ${fmtPct(s.frac)} of peak`)));
    return label ? h('div', { class: 'bl-stackrow' }, h('span', { class: 'bl-stacklabel' }, label), bar) : bar;
  }

  function lossItem(r: BenchResult, design: GpuDesign | null, s: { key: string; label: string; share: number; frac: number; color: string }): HTMLElement {
    const ctx = explainCtx(r, design);
    const e = s.key === 'other' ? null : explain(s.key, s.label);
    const unit = e?.laneTime ? "of the lanes' time" : 'of peak';
    return h('details', { class: 'bl-loss' },
      h('summary', null, h('i', { style: `background:${s.color}` }), h('span', { class: 'bl-loss-label' }, s.label), h('span', { class: 'bl-loss-pct' }, `${fmtPct(s.key === 'other' ? s.frac : s.share)}`), h('small', null, s.key === 'other' ? 'of peak' : unit)),
      e ? h('div', { class: 'bl-loss-body' },
        h('p', null, e.why(ctx)),
        h('p', { class: 'bl-try' }, h('b', null, 'Try: '), e.experiment(ctx)),
        h('div', { class: 'bl-key' }, `simulator key: ${s.key}`, handbookLink(`bottleneck:${s.key}`, 'Read more'))) : h('div', { class: 'bl-loss-body' }, h('p', null, 'The gap between peak and achieved that the listed causes do not account for: mostly queueing and contention spread thinly over many resources.')));
  }

  function whyPanel(v: RunView): HTMLElement {
    const r = v.res;
    if (!r.report.valid) return panel('Why', h('div', { class: 'bl-void' }, 'The design is not valid, so the hardware model could not run it. Fix the errors in the editor.'));
    const peak = r.peakOpsPerSec, ach = r.opsPerSec;
    const segs = lossSegments(r);
    return titleLink(panel('Why: peak against achieved', [
      h('div', { class: 'bl-twobar' },
        h('div', { class: 'bl-tb-row' }, h('span', null, 'Theoretical peak'), h('div', { class: 'bl-tb-track' }, h('i', { style: `width:100%;background:${PAL.ink1}` })), h('b', null, fmtOps(peak))),
        h('div', { class: 'bl-tb-row' }, h('span', null, 'Achieved'), h('div', { class: 'bl-tb-track' }, h('i', { style: `width:${Math.min(100, (ach / (peak || 1)) * 100).toFixed(2)}%;background:${PAL.si4}` })), h('b', null, fmtOps(ach)))),
      h('div', { class: 'bl-util' }, h('span', { class: 'bl-big' }, fmtPct(r.utilisation)), h('span', { class: 'sc-sub' }, 'of what the execution hardware could do with every stall removed. Where the rest went:')),
      ach > peak * 1.005 ? h('div', { class: 'bl-note' }, `The model reports achieved throughput above its own no-stall peak (${fmtOps(ach)} against ${fmtOps(peak)}); utilisation is capped at 100% and the causes below are indicative.`) : null,
      stackBar(r),
      h('div', { class: 'bl-losses' }, ...(segs.length ? segs.map((s) => lossItem(r, v.design, s)) : [h('div', { class: 'sc-sub' }, 'No significant losses.')])),
    ]), 'concept:peak-vs-achieved');
  }

  function missChart(sets: { r: BenchResult; color: string; tag: string }[], curveColors: string[]): HTMLElement {
    const series: XYSeries[] = [];
    const seenCurve = new Set<string>();
    const distinct = sets.length > 1 && !sets.every((s) => sameInputs(s.r, sets[0].r));
    sets.forEach((s, i) => {
      const p = s.r.prepared;
      const k = preparedKey(p.workloadId, p.workloadVersion, p.config, p.precision, p.seed);
      if (seenCurve.has(k)) return;
      seenCurve.add(k);
      const c = p.descriptor.missCurve ?? [];
      series.push({ name: distinct ? `miss curve ${s.tag}` : 'measured miss rate', color: curveColors[i] ?? PAL.au, points: c.map((q) => ({ x: q.bytes, y: q.miss })), fill: true, format: (y) => fmtPct(y, 1) });
    });
    const markers: XYMarker[] = [];
    for (const s of sets) {
      for (const b of s.r.report.blocks) {
        if (b.kind !== 'cache' || !(b.capacityKB && b.capacityKB > 0)) continue;
        markers.push({ x: b.capacityKB * 1024, color: s.color, label: `${s.tag ? `${s.tag} ` : ''}${b.id} ${fmtBytes(b.capacityKB * 1024)} · hit ${fmtPct(b.hitRate ?? 0)}` });
      }
    }
    const wsSet = new Set(sets.map((s) => s.r.prepared.descriptor.workingSetBytes));
    for (const ws of wsSet) markers.push({ x: ws, color: PAL.ink3, label: `working set ${fmtBytes(ws)}`, dotted: true });
    const xs = [...series.flatMap((s) => s.points.map((p) => p.x)), ...markers.map((m) => m.x)].filter((x) => x > 0);
    const ticks = xs.length ? logTicks(Math.min(...xs) / 1.3, Math.max(...xs) * 1.3, 4, 9) : [];
    const ch = xyChart({ series, markers, logX: true, xTicks: ticks, xFormat: fmtBytes, yFormat: (y) => fmtPct(y), yMin: 0, yMax: 1, height: 190, xCaption: 'cache size (log)', yCaption: 'miss' });
    mainScope.add(ch);
    return ch;
  }

  function memoryPanel(v: RunView): HTMLElement {
    const r = v.res, d = r.prepared.descriptor;
    const touches = OP_CLASSES.reduce((t, c) => t + d.mix[c] * d.memPerOp[c], 0);
    const kv = (label: string, value: string, tip: string) => tooltip(h('div', { class: 'bl-kv' }, h('span', null, label), h('b', null, value)), tip);
    return titleLink(panel('Memory: measured locality', [
      d.missCurve?.length ? missChart([{ r, color: PAL.volt4, tag: '' }], [PAL.au]) : h('div', { class: 'sc-sub' }, 'This workload recorded no memory trace.'),
      h('div', { class: 'sc-sub' }, 'Fraction of random touches that would miss an LRU cache of each size, measured from the workload\'s own access trace. Vertical lines are this design\'s caches with the hit rate the model measured for them.'),
      h('div', { class: 'bl-kvs' },
        kv('Working set', fmtBytes(d.workingSetBytes), TRAIT_TIPS.ws),
        kv('Streamed', fmtPct(d.streamFraction), TRAIT_TIPS.stream),
        kv('Random', fmtPct(1 - d.streamFraction), TRAIT_TIPS.stream),
        kv('Touches per op', sig3(touches), TRAIT_TIPS.touches)),
    ]), 'concept:miss-curve', 'Miss curves');
  }

  function characterPanel(v: RunView): HTMLElement {
    const d = v.res.prepared.descriptor;
    const classes = OP_CLASSES.filter((c) => d.mix[c] > 0.0005);
    const kv = (label: string, value: string, tip: string) => tooltip(h('div', { class: 'bl-kv' }, h('span', null, label, h('i', { class: 'bl-help' }, '?')), h('b', null, value)), tip);
    return panel('Workload character', [
      h('div', { class: 'bl-stackbar bl-mix' }, ...classes.map((c) => tooltip(h('i', { style: `width:${(d.mix[c] * 100).toFixed(2)}%;background:${OP_COLORS[c]}` }), `${OP_NAMES[c]}: ${fmtPct(d.mix[c], 1)}. ${OP_STRESS[c]}`))),
      h('div', { class: 'bl-legend' }, ...classes.map((c) => tooltip(h('span', null, h('i', { style: `background:${OP_COLORS[c]}` }), `${OP_NAMES[c]} ${fmtPct(d.mix[c], d.mix[c] < 0.1 ? 1 : 0)}`), OP_STRESS[c]))),
      h('div', { class: 'bl-kvs' },
        kv('Independent tasks', sig3(d.parallelWidth), TRAIT_TIPS.tasks),
        kv('Ops per task', sig3(d.taskOps), TRAIT_TIPS.taskOps),
        kv('Serial fraction', fmtPct(d.serialFraction, 2), TRAIT_TIPS.serial),
        kv('ILP', sig3(d.ilp, 2), TRAIT_TIPS.ilp),
        kv('Branch rate', fmtPct(d.branchRate, 1), TRAIT_TIPS.branch),
        kv('Branch entropy', sig3(d.branchEntropy, 2), TRAIT_TIPS.branch)),
    ]);
  }

  function shareBar(ts: NonNullable<BenchResult['report']['blocks'][number]['timeShare']>): HTMLElement {
    const el = h('div', { class: 'bl-minibar' }, ...SHARE_PARTS.map((p) => h('i', { style: `width:${(ts[p.key] * 100).toFixed(2)}%;background:${p.color}` })));
    return tooltip(el, SHARE_PARTS.map((p) => `${p.label} ${fmtPct(ts[p.key])}`).join(' · '));
  }

  function blocksPanel(v: RunView): HTMLElement {
    const r = v.res;
    const rows = r.report.blocks.map((b) => {
      const extra = b.kind === 'cache' ? `${fmtBytes((b.capacityKB ?? 0) * 1024)}, hit ${fmtPct(b.hitRate ?? 0)} (Util = port load)` : b.opsPerSec > 0 ? fmtOps(b.opsPerSec) : '';
      return h('tr', null,
        h('td', null, b.id), h('td', { class: 'sc-t-dim' }, b.kind),
        h('td', { class: 'px-num' }, fmtGHz(b.clockGHz)),
        h('td', { class: 'px-num' }, fmtPct(b.utilisation)),
        h('td', null, b.timeShare ? shareBar(b.timeShare) : h('span', { class: 'sc-t-dim' }, '-')),
        h('td', { class: `px-num ${b.tempC > 95 ? 'sc-t-bad' : b.tempC > 80 ? 'sc-t-warn' : ''}` }, fmtTemp(b.tempC)),
        h('td', { class: 'px-num' }, fmtSI(b.dynamicW + b.leakageW, 'W')),
        h('td', { class: 'sc-t-neutral' }, extra));
    });
    const table = h('table', { class: 'px-table bl-table' },
      h('thead', null, h('tr', null, ...['Block', 'Kind', 'Clock', 'Util', 'Time share', 'Temp', 'Power', ''].map((t, i) => h('th', { class: [2, 3, 5, 6].includes(i) ? 'px-num' : '' }, t)))),
      h('tbody', null, ...rows));
    return panel('Per-block', [
      h('div', { class: 'bl-blocks' },
        h('div', { class: 'bl-blocks-table' }, table,
          h('div', { class: 'bl-legend' }, ...SHARE_PARTS.map((p) => h('span', null, h('i', { style: `background:${p.color}` }), p.label)))),
        h('div', { class: 'bl-blocks-floor' }, floorplan(v.design, r.report, 250), utilLegend())),
    ]);
  }

  function visualPanel(v: RunView): HTMLElement {
    try {
      const vis = workloadVisual(v.res.prepared.visual);
      mainScope.add(vis.destroy);
      return panel('The real computation', vis.el);
    } catch (e) {
      return panel('The real computation', h('div', { class: 'sc-sub' }, `Could not draw: ${(e as Error).message}`));
    }
  }

  function resultView(v: RunView): Child[] {
    return [
      headerPanel(v),
      h('div', { class: 'bl-grid2' }, whyPanel(v), visualPanel(v)),
      h('div', { class: 'bl-grid2' }, memoryPanel(v), characterPanel(v)),
      blocksPanel(v),
    ];
  }

  // ---- compare ---------------------------------------------------------------------------------
  function compareTab(): Child {
    if (!viewA || !viewB) {
      return panel('Compare', [
        h('div', { class: 'bl-desc' }, 'Choose a comparison design and press "Run on both": the same prepared inputs run on both designs. Or tick two runs in the history and press "Compare selected".'),
      ]);
    }
    const A = viewA, B = viewB;
    const distinct = A.res.designName !== B.res.designName;
    const la = distinct ? A.res.designName : 'A', lb = distinct ? B.res.designName : 'B';
    const sentences = compareSummary({ label: la, r: A.res, design: A.design }, { label: lb, r: B.res, design: B.design });
    const same = sameInputs(A.res, B.res);
    const p = A.res.prepared;

    const head = panel('Comparison', [
      h('div', { class: 'bl-cmp-head' },
        ...[A, B].map((v, i) => h('div', { class: 'bl-cmp-side' },
          h('div', { class: 'bl-cmp-name', style: `color:${SIDE_COLORS[i]}` }, `${i ? 'B' : 'A'} · ${v.res.designName}`),
          h('div', { class: 'sc-sub' }, `${v.res.prepared.name} · ${describeConfig(v.res.prepared.config)} · ${v.res.prepared.precision} · seed ${v.res.prepared.seed}`),
          badge(v.res)))),
      h('div', { class: same ? 'bl-same' : 'bl-void' }, same ? 'Identical inputs: both designs executed the same prepared computation.' : 'These runs used different inputs; part of the difference comes from the problem, not the hardware.'),
      h('ul', { class: 'bl-summary' }, ...sentences.map((s) => h('li', null, s))),
      ...[A, B].filter((v) => v.note).map((v) => h('div', { class: 'bl-note' }, v.note!)),
    ]);

    type Row = [string, number, number, (x: number) => string, 'low' | 'high' | 'none'];
    const hitOf = (r: BenchResult) => { const c = explainCtx(r, null); return c.caches.reduce((m, x) => (x.kb === c.largestKB ? x.hit : m), 0); };
    const kbOf = (r: BenchResult) => explainCtx(r, null).largestKB;
    const rows: Row[] = [
      ['Time per run', A.res.timeSec, B.res.timeSec, fmtTime, 'low'],
      ['Throughput', A.res.opsPerSec, B.res.opsPerSec, fmtOps, 'high'],
      ...(p.totals.flops > 0 ? [['Floating point', A.res.flops, B.res.flops, fmtFlops, 'high'] as Row] : []),
      ['Theoretical peak', A.res.peakOpsPerSec, B.res.peakOpsPerSec, fmtOps, 'high'],
      ['Utilisation', A.res.utilisation, B.res.utilisation, (x) => fmtPct(x), 'high'],
      ['Data moved', A.res.bytesPerSec, B.res.bytesPerSec, fmtRate, 'high'],
      ['Power', A.res.powerW, B.res.powerW, (x) => fmtSI(x, 'W'), 'low'],
      ['Energy per run', A.res.energyJ, B.res.energyJ, (x) => fmtSI(x, 'J'), 'low'],
      ['Energy per op', A.res.energyPerOp, B.res.energyPerOp, (x) => fmtSI(x, 'J'), 'low'],
      ['Peak temperature', A.res.peakTempC, B.res.peakTempC, fmtTemp, 'low'],
      ['Largest cache', kbOf(A.res) * 1024, kbOf(B.res) * 1024, fmtBytes, 'none'],
      ['Its hit rate', hitOf(A.res), hitOf(B.res), (x) => fmtPct(x, 1), 'high'],
    ];
    const deltaAbs = (a: number, b: number, f: (x: number) => string) => {
      const d = b - a;
      if (!Number.isFinite(d) || Math.abs(d) < 1e-15) return '0';
      return `${d > 0 ? '+' : '−'}${f(Math.abs(d))}`;
    };
    const tone = (a: number, b: number, dir: Row[4]) => {
      if (dir === 'none' || !(Math.abs(a) > 0) || Math.abs(b - a) / Math.abs(a) < 0.005) return 'bl-even';
      const up = b > a;
      return (dir === 'high' ? up : !up) ? 'bl-better' : 'bl-worse';
    };
    const ratioText = (a: number, b: number, dir: Row[4]) => {
      if (dir === 'none' || !(a > 0) || !(b > 0)) return '';
      const r = b / a;
      return r >= 1.5 || r <= 1 / 1.5 ? ` (${r >= 1 ? fmtRatio(r) : `1/${fmtRatio(1 / r)}`})` : '';
    };
    const table = h('table', { class: 'px-table bl-table bl-cmp-table' },
      h('thead', null, h('tr', null, h('th', null, 'Metric'), h('th', { class: 'px-num', style: `color:${SIDE_COLORS[0]}`, title: A.res.designName }, 'A'), h('th', { class: 'px-num', style: `color:${SIDE_COLORS[1]}`, title: B.res.designName }, 'B'), h('th', { class: 'px-num' }, 'B − A'), h('th', { class: 'px-num' }, 'B vs A'))),
      h('tbody', null, ...rows.map(([l, a, b, f, dir]) => h('tr', null,
        h('td', null, l), h('td', { class: 'px-num' }, f(a)), h('td', { class: 'px-num' }, f(b)),
        h('td', { class: `px-num ${tone(a, b, dir)}` }, deltaAbs(a, b, f)),
        h('td', { class: `px-num ${tone(a, b, dir)}` }, `${fmtRel(a, b)}${ratioText(a, b, dir)}`)))));

    // Bottlenecks aligned by key.
    const keys = [...new Set([...A.res.report.bottlenecks, ...B.res.report.bottlenecks].map((b) => b.key))];
    const shareOf = (r: BenchResult, k: string) => r.report.bottlenecks.find((b) => b.key === k)?.share ?? 0;
    keys.sort((x, y) => Math.max(shareOf(A.res, y), shareOf(B.res, y)) - Math.max(shareOf(A.res, x), shareOf(B.res, x)));
    const labelOf = (k: string) => [...A.res.report.bottlenecks, ...B.res.report.bottlenecks].find((b) => b.key === k)?.label ?? k;
    const bnRows = keys.map((k) => {
      const sa = shareOf(A.res, k), sb = shareOf(B.res, k);
      const e = explain(k, labelOf(k));
      const ca = explainCtx(A.res, A.design), cb = explainCtx(B.res, B.design);
      const worse = sa > sb + 0.01 ? A : sb > sa + 0.01 ? B : null;
      return h('details', { class: 'bl-loss' },
        h('summary', null, h('i', { style: `background:${bottleneckColor(k)}` }), h('span', { class: 'bl-loss-label' }, labelOf(k)),
          h('span', { class: 'bl-loss-pct', style: `color:${SIDE_COLORS[0]}` }, fmtPct(sa)), h('span', { class: 'bl-loss-pct', style: `color:${SIDE_COLORS[1]}` }, fmtPct(sb))),
        h('div', { class: 'bl-loss-body' },
          worse ? h('p', null, h('b', null, `${worse === A ? 'A' : 'B'}: `), e.why(worse === A ? ca : cb)) : h('p', null, e.why(ca)),
          h('p', { class: 'bl-try' }, h('b', null, 'Try: '), e.experiment(worse === B ? cb : ca)),
          h('div', { class: 'bl-key' }, `simulator key: ${k}${BOTTLENECKS[k] ? '' : ' (no specific explanation yet)'}`, handbookLink(`bottleneck:${k}`, 'Read more'))));
    });
    const bnPanel = titleLink(panel('Where each design loses throughput', [
      stackBar(A.res, `A ${fmtPct(A.res.utilisation)}`), stackBar(B.res, `B ${fmtPct(B.res.utilisation)}`),
      h('div', { class: 'sc-sub' }, 'Each bar is that design\'s own theoretical peak; green is what it achieved.'),
      h('div', { class: 'bl-loss-head' }, h('span', null, 'cause'), h('span', { style: `color:${SIDE_COLORS[0]}` }, 'A'), h('span', { style: `color:${SIDE_COLORS[1]}` }, 'B')),
      h('div', { class: 'bl-losses' }, ...(bnRows.length ? bnRows : [h('div', { class: 'sc-sub' }, 'Neither design reports a bottleneck.')])),
    ]), 'concept:peak-vs-achieved');

    const memPanel = titleLink(panel('Memory: both designs on one curve', [
      missChart([{ r: A.res, color: SIDE_COLORS[0], tag: 'A' }, { r: B.res, color: SIDE_COLORS[1], tag: 'B' }], [PAL.au, PAL.volt4]),
      h('div', { class: 'sc-sub' }, same ? 'Identical inputs, so one measured curve; each design\'s caches are marked with their measured hit rates.' : 'Different inputs, so each run has its own curve.'),
    ]), 'concept:miss-curve', 'Miss curves');
    const floors = panel('Floorplans, tinted by utilisation', [
      h('div', { class: 'bl-floors' }, ...[A, B].map((v, i) => h('div', { class: 'bl-floor-cell' },
        h('div', { class: 'bl-cmp-name', style: `color:${SIDE_COLORS[i]}` }, `${i ? 'B' : 'A'} · ${v.res.designName}`), floorplan(v.design, v.res.report, 220)))),
      utilLegend(),
    ]);
    return [head, h('div', { class: 'bl-grid2' }, panel('Metrics', h('div', { class: 'bl-scroll-x' }, table)), bnPanel), h('div', { class: 'bl-grid2' }, memPanel, floors)];
  }

  // ---- sweep tab -------------------------------------------------------------------------------
  function sweepTab(): Child {
    if (!workload) return empty('No workloads.');
    const params = sweepable(workload);
    if (!params.length) return panel('Sweep', h('div', { class: 'sc-sub' }, `${workload.name} has no integer parameter with a list of values to sweep.`));
    if (!params.some((p) => p.key === sweepParam)) sweepParam = params[0].key;
    const ps = params.find((p) => p.key === sweepParam)!;
    const vals = ps.values!;
    if (!vals.includes(sweepFrom)) sweepFrom = vals[0];
    if (!vals.includes(sweepTo)) sweepTo = vals[vals.length - 1];
    const mkSel = (list: { value: string; label: string }[], value: string, on: (v: string) => void) => {
      const s = h('select', { class: 'px-select bl-select' }, ...list.map((o) => h('option', { value: o.value }, o.label)));
      s.value = value; s.addEventListener('change', () => on(s.value)); return s;
    };
    const a = findOpt(keyA), b = findOpt(keyB);
    const running = !!sweep?.running;
    const fixed = workload.params.filter((p) => p.key !== ps.key).map((p) => `${p.key} ${config[p.key]}`).join(', ');
    const controls = panel('Sweep a parameter', [
      h('div', { class: 'bl-desc' }, 'Runs the workload across one parameter, keeping everything else as set on the left, on the design under test and the comparison design. This is how you find the problem sizes an architecture is good and bad at.'),
      h('div', { class: 'bl-inline bl-sweep-ctl' },
        labelled('Parameter', ps.help, mkSel(params.map((p) => ({ value: p.key, label: p.label })), sweepParam, (v) => { sweepParam = v; sweepFrom = NaN; sweepTo = NaN; renderMain(); })),
        labelled('From', null, mkSel(vals.map((v) => ({ value: String(v), label: String(v) })), String(sweepFrom), (v) => { sweepFrom = Number(v); renderMain(); })),
        labelled('To', null, mkSel(vals.map((v) => ({ value: String(v), label: String(v) })), String(sweepTo), (v) => { sweepTo = Number(v); renderMain(); })),
        running ? button('Stop', () => { if (sweep) sweep.cancel = true; }, { variant: 'danger' }) : button('Run sweep', () => runSweep(), { variant: 'primary', disabled: busy || !a })),
      h('div', { class: 'sc-sub' }, `${workload.name} · ${precision} · seed ${seed} · fixed: ${fixed || 'nothing'} · on ${[a?.name, b?.name].filter(Boolean).join(' and ') || '-'}`),
    ]);
    if (!sweep || sweep.workload !== workload.id) return [controls];
    const sw = sweep;
    const pdef = workload.params.find((p) => p.key === sw.param);
    const xs = sw.rows.map((r) => r.value);
    const logX = xs.length > 1 && Math.min(...xs) > 0 && Math.max(...xs) / Math.min(...xs) >= 8;
    const series = (pick: (r: BenchResult) => number, fmt: (y: number) => string): XYSeries[] => {
      const out: XYSeries[] = [];
      (['a', 'b'] as const).forEach((k, i) => {
        const pts = sw.rows.filter((r) => r[k] && r[k]!.valid).map((r) => ({ x: r.value, y: pick(r[k]!) }));
        if (pts.length || sw.rows.some((r) => r[k])) out.push({ name: sw.names[i] ?? k.toUpperCase(), color: SIDE_COLORS[i], points: pts, format: fmt });
      });
      return out;
    };
    const ticks = xs.filter((x) => !logX || x > 0);
    const xf = (x: number) => sig3(x);
    const tChart = xyChart({ series: series((r) => r.timeSec, fmtTime), logX, logY: true, xTicks: ticks, xFormat: xf, yFormat: fmtTime, height: 190, xCaption: pdef?.label ?? sw.param, yCaption: 'time per run' });
    const oChart = xyChart({ series: series((r) => r.opsPerSec, fmtOps), logX, logY: true, xTicks: ticks, xFormat: xf, yFormat: (y) => fmtOps(y).replace(' ops/s', ''), height: 190, xCaption: pdef?.label ?? sw.param, yCaption: 'ops/s' });
    const uChart = xyChart({ series: series((r) => r.utilisation, (y) => fmtPct(y)), logX, xTicks: ticks, xFormat: xf, yFormat: (y) => fmtPct(y), yMin: 0, yMax: 1, height: 150, xCaption: pdef?.label ?? sw.param, yCaption: 'utilisation' });
    mainScope.add(tChart); mainScope.add(oChart); mainScope.add(uChart);
    const head = ['Value', ...sw.names.flatMap((n, i) => [`${i ? 'B' : 'A'} time`, `${i ? 'B' : 'A'} ops/s`, `${i ? 'B' : 'A'} limit`]), ...(sw.names.length > 1 ? ['B vs A'] : [])];
    const trs = sw.rows.map((r) => h('tr', null,
      h('td', { class: 'px-num' }, String(r.value)),
      ...(['a', 'b'] as const).slice(0, sw.names.length).flatMap((k) => {
        const x = r[k];
        if (!x) return [h('td', { class: 'sc-t-bad' }, r.error ?? '-'), h('td'), h('td')];
        return [h('td', { class: `px-num ${x.valid ? '' : 'sc-t-bad'}` }, fmtTime(x.timeSec)), h('td', { class: 'px-num' }, fmtOps(x.opsPerSec)), h('td', { class: 'sc-t-neutral' }, x.report.bottlenecks[0] ? explain(x.report.bottlenecks[0].key, x.report.bottlenecks[0].label).noun : '-')];
      }),
      ...(sw.names.length > 1 ? [h('td', { class: 'px-num' }, r.a && r.b && r.a.timeSec > 0 && r.b.timeSec > 0 ? (r.b.timeSec < r.a.timeSec ? `B ${fmtRatio(r.a.timeSec / r.b.timeSec)} faster` : `A ${fmtRatio(r.b.timeSec / r.a.timeSec)} faster`) : '-')] : [])));
    // Crossovers: where the faster design changes.
    const cross: string[] = [];
    for (let i = 1; i < sw.rows.length; i++) {
      const p0 = sw.rows[i - 1], p1 = sw.rows[i];
      if (!p0.a || !p0.b || !p1.a || !p1.b) continue;
      const w0 = p0.a.timeSec <= p0.b.timeSec, w1 = p1.a.timeSec <= p1.b.timeSec;
      if (w0 !== w1) cross.push(`Between ${p0.value} and ${p1.value} the faster design changes from ${w0 ? sw.names[0] : sw.names[1]} to ${w1 ? sw.names[0] : sw.names[1]}.`);
    }
    return [controls,
      panel(`Sweep over ${pdef?.label ?? sw.param}${sw.running ? ` · running ${sw.rows.length}/${sw.total}` : ` · ${sw.rows.length} points`}`, [
        cross.length ? h('ul', { class: 'bl-summary' }, ...cross.map((c) => h('li', null, c))) : null,
        h('div', { class: 'bl-grid2' }, h('div', null, h('div', { class: 'bl-chart-title' }, 'Time per run (log)'), tChart), h('div', null, h('div', { class: 'bl-chart-title' }, 'Throughput (log)'), oChart)),
        h('div', { class: 'bl-chart-title' }, 'Utilisation'), uChart,
        h('table', { class: 'px-table bl-table' }, h('thead', null, h('tr', null, ...head.map((t, i) => h('th', { class: i === 0 ? 'px-num' : '' }, t)))), h('tbody', null, ...trs)),
      ])];
  }

  // ---- lifecycle -------------------------------------------------------------------------------
  const unsub = app.store.subscribe(() => { if (!busy) renderSetup(); });
  renderSetup();
  renderMain();

  return () => {
    disposed = true;
    if (sweep) sweep.cancel = true;
    unsub();
    mainScope.reset();
    for (const t of timers) clearTimeout(t);
    timers.clear();
    for (const r of rafs) cancelAnimationFrame(r);
    rafs.clear();
    setBusy(false);
    root.replaceChildren();
    root.classList.remove('bl-host');
  };
}

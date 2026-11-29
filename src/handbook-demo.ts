/**
 * Standalone page for the Engineering Handbook with an in-memory fake App. Open /handbook-demo.html.
 * Query: ?key=block:cache opens at a key; ?mode=overlay shows the overlay on top of a fake station.
 * Sample entries below are registered only here, and only for keys the real registry lacks.
 */
import { ENTRIES, ENTRY_BY_KEY, type Entry } from './handbook';
import { STARTING_FEATURES } from './game/research';
import type { ActionResult, GameState } from './game/types';
import { SAVE_VERSION } from './game/types';
import { TECH } from './sim/catalog';
import { starterDesign } from './sim/presets';
import type { GpuDesign } from './sim/types';
import type { Actions, App } from './ui/app';
import { h, toast } from './ui/kit/kit';
import { handbookLink, mountHandbookOverlay, mountHandbookScreen, setHandbookOpener } from './ui/handbook';
import { mountDesignScreen } from './ui/editor';
import { mountResearchScreen } from './ui/research';
import { mountBenchScreen } from './ui/bench';

// ---- sample entries (demo only) ---------------------------------------------------------------
const SAMPLES: Entry[] = [
  {
    key: 'block:cache', title: 'Cache', group: 'Blocks',
    summary: 'A small, fast store on the die that keeps recently used data close to the executors.',
    what: 'A block of on-die memory cells with tags. It sits on the route between an executor and the memory controller.',
    does: 'Answers loads that hit without a trip to the board. Every executor whose memory route passes through it uses it.\n\nIts level is simply its position on that route.',
    costs: 'Die area, leakage power that grows with temperature, and yield: big arrays catch defects.',
    limits: 'Whether it helps depends on the workload\'s miss curve. A streaming workload gains almost nothing.',
    params: [
      { name: 'Associativity', range: '1, 2, 4, 8, 16 ways', gain: 'Fewer conflict misses', cost: 'Slower lookup, more tag power' },
      { name: 'Line size', range: '32 to 512 bytes', gain: 'Helps streaming access', cost: 'Wastes bandwidth on random access' },
    ],
    tryThis: 'Run Matrix multiply on Stage 1 and Stage 2 with the same seed and compare the Memory stall share.',
    seeAlso: ['concept:miss-curve', 'block:memctl', 'bottleneck:memory-latency', 'page:first-gpu/add-cache'],
    needs: ['block:cache', 'assoc:8', 'cell:edram'],
    live: (ctx) => {
      const caches = ctx.report?.blocks.filter((b) => b.kind === 'cache') ?? [];
      return caches.map((c) => `${c.id} holds ${(c.capacityKB ?? 0).toFixed(1)} KB and hits ${Math.round((c.hitRate ?? 0) * 100)}% of the time.`);
    },
    illustrate: { stage: 'cache', highlight: ['cache0'] },
  },
  {
    key: 'block:compute', title: 'Compute cluster', group: 'Blocks',
    summary: 'Programmable lanes that can do any operation; the chip\'s main executor.',
    what: 'A set of identical lanes whose area is shared between kinds of execution unit.', does: 'Runs the workload\'s operations.',
    costs: 'Area grows faster than issue width; power grows with clock and voltage.', limits: 'Data, tasks and the clock.',
    seeAlso: ['block:cache', 'block:scheduler'], illustrate: { stage: 'two-cores', highlight: ['core0', 'core1'] },
  },
  {
    key: 'block:scheduler', title: 'Scheduler', group: 'Blocks', summary: 'Hands tasks to the executors linked to it.',
    what: 'Dispatch logic with a queue.', does: 'Each task makes a round trip to it.', costs: 'Smarter policies cost logic.', limits: 'Distance and task rate.',
    seeAlso: ['block:compute', 'policy:worksteal'], needs: ['policy:worksteal'],
  },
  {
    key: 'concept:miss-curve', title: 'Miss curve', group: 'Concepts', summary: 'How often a workload would miss in a cache of each size.',
    what: 'A curve measured from the workload\'s own access trace.', does: 'Tells you how big a cache must be to help.',
    costs: 'Nothing; it is a measurement.', limits: 'It assumes an LRU cache.', seeAlso: ['block:cache'],
  },
  {
    key: 'pkg:node', title: 'Process node', group: 'Package', summary: 'The manufacturing process: density, gate speed, leakage and voltage.',
    what: 'The transistor technology the die is built on.', does: 'Sets how much logic fits per cell and how fast it switches; the supply voltage range comes with it.',
    costs: 'Newer nodes cost more per mask set and per wafer.', limits: 'Leakage rises on newer nodes; wires stop improving.', needs: ['node:n180'],
  },
  {
    key: 'concept:voltage', title: 'Supply voltage', group: 'Concepts', summary: 'Higher voltage switches logic faster and burns power with its square.',
    what: 'The voltage a power block delivers.', does: 'Raises the safe clock.', costs: 'Power grows with the square of voltage; lifetime shrinks.', limits: 'Thermal throttling takes back what voltage gave.',
  },
];
const mini = (key: string, title: string, group: Entry['group']): Entry => ({ key, title, group, summary: `Sample entry for ${title}.`, what: 'Sample.', does: 'Sample.', costs: 'Sample.', limits: 'Sample.' });
SAMPLES.push(
  mini('bottleneck:memory-latency', 'Memory latency', 'Bottlenecks'), mini('concept:peak-vs-achieved', 'Peak against achieved', 'Concepts'),
  mini('workload:matmul', 'Matrix multiply', 'Workloads'), mini('block:router', 'Router', 'Blocks'), mini('policy:static', 'Static scheduling', 'Scheduling'),
  mini('pkg:memory', 'Memory type', 'Package'), mini('sw:shader', 'Shader compiler', 'Software'), mini('node:n180', '180 nm process', 'Technologies'),
);
for (const e of SAMPLES) {
  if (ENTRY_BY_KEY[e.key]) continue;
  ENTRIES.push(e);
  ENTRY_BY_KEY[e.key] = e;
}

// ---- fake game ---------------------------------------------------------------------------------
let state: GameState = {
  version: SAVE_VERSION, seed: 1, month: 3, companyName: 'Demo Silicon', cash: 1e6, reputation: 50,
  staff: { engineers: 4, researchers: 2, driverDevs: 2 },
  research: { done: [], active: null, progress: 0, queue: [] },
  features: [...STARTING_FEATURES],
  designs: [{ id: 'd1', design: starterDesign(), createdMonth: 0, updatedMonth: 2 }],
  products: [], rivals: [], maturity: {}, records: {}, news: [], finance: [], nextId: 2, gameOver: false,
} as GameState;
const listeners = new Set<() => void>();
const set = (s: GameState) => { state = s; for (const l of listeners) l(); };

const logEl = h('div', { class: 'demo-log', style: 'font-size:13px;color:var(--c-ink3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0' }, 'actions: none yet');
const logLines: string[] = [];
const log = (s: string) => {
  logLines.unshift(s);
  logEl.textContent = `actions: ${logLines.slice(0, 4).join('  |  ')}`;
  logEl.dataset.count = String(logLines.length);
  console.info('[demo]', s);
};

const ok = (message?: string): ActionResult => ({ ok: true, message });
const no = (): ActionResult => ({ ok: false, message: 'Not available in the handbook demo.' });
const actions: Actions = {
  saveDesign(design: GpuDesign, id?: string) {
    const existing = id ? state.designs.find((d) => d.id === id) : undefined;
    if (existing) {
      set({ ...state, designs: state.designs.map((d) => (d.id === id ? { ...d, design, updatedMonth: state.month } : d)) });
      log(`saveDesign(${design.name}) -> ${id}`);
      return ok(id);
    }
    const nid = `d${state.nextId}`;
    set({ ...state, nextId: state.nextId + 1, designs: [...state.designs, { id: nid, design, createdMonth: state.month, updatedMonth: state.month }] });
    log(`saveDesign("${design.name}") -> ${nid} (${state.designs.length} designs)`);
    return ok(nid);
  },
  deleteDesign: no, advanceMonth: no, tapeOut: no, launch: no, setPrice: no, setMonthlyBuild: no, discontinue: no,
  startResearch: no, queueResearch: no, cancelResearch: no, hire: no, newGame: no, save: no, load: no,
};
const app: App = {
  store: { get: () => state, subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); } },
  actions,
  tech: TECH,
  evalContext: () => ({ tech: TECH, swBudget: 0.4, maturity: 0.6, seed: 7 }),
  navigate: (screen, params) => { log(`navigate('${screen}', ${JSON.stringify(params ?? {})})`); toast(`navigate('${screen}', ${JSON.stringify(params ?? {})})`, 'info'); },
};
(window as unknown as { __demo: unknown }).__demo = { app, state: () => state, log: () => logLines };

// ---- page --------------------------------------------------------------------------------------
const q = new URLSearchParams(location.search);
const root = document.getElementById('app')!;
const host = h('div', { style: 'flex:1;min-height:0;position:relative' });
const bar = h('div', { style: 'flex:none;display:flex;align-items:center;gap:10px;padding:4px 10px;background:var(--c-bg1);box-shadow:inset 0 -2px 0 var(--c-void);font-size:14px;height:34px' },
  h('span', { style: 'font-family:var(--font-head);font-size:10px;letter-spacing:2px;color:var(--c-au)' }, 'HANDBOOK DEMO'),
  h('span', { class: 'demo-links' }, 'links:', handbookLink('block:cache', '?'), handbookLink('concept:miss-curve'), handbookLink('nope:missing', '?'), ' (last renders nothing)'),
  logEl);
root.append(bar, host);

let cleanup: () => void;
if (q.get('mode') === 'overlay') {
  // A fake station underneath, and the shell-style opener.
  host.append(h('div', { style: 'padding:40px;font-size:18px' }, 'Fake station. Links in the bar open the handbook overlay; Esc or Close returns here.'));
  const layer = h('div', { class: 'handbook-layer', style: 'position:absolute;inset:0;z-index:40;display:flex;flex-direction:column', hidden: true });
  host.append(layer);
  let close: (() => void) | null = null;
  setHandbookOpener((key) => {
    close?.();
    layer.hidden = false;
    close = mountHandbookOverlay(layer, app, key, () => { close?.(); close = null; layer.hidden = true; log('overlay closed'); });
  });
  cleanup = () => close?.();
} else if (q.get('mode') === 'editor') {
  cleanup = mountDesignScreen(host, app, { designId: 'd1' });
} else if (q.get('mode') === 'research') {
  cleanup = mountResearchScreen(host, app);
} else if (q.get('mode') === 'bench') {
  cleanup = mountBenchScreen(host, app, {});
} else {
  cleanup = mountHandbookScreen(host, app, q.get('key') ? { key: q.get('key')! } : undefined);
}
(window as unknown as { __cleanup: () => void }).__cleanup = () => { cleanup(); log('cleanup ran'); };

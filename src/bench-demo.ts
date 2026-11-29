/** Demo for the Computational Testing Laboratory with a fake in-memory App. Open /bench-demo.html. */
import { toast } from './ui/kit/kit';
import type { App } from './ui/app';
import type { ActionResult, GameState } from './game/types';
import type { GpuDesign } from './sim/types';
import { starterDesign } from './sim/presets';
import { TECH } from './sim/catalog';
import { analyzeLayout } from './sim/layout';
import { mountBenchScreen } from './ui/bench';

function variant(name: string, f: (d: GpuDesign) => void): GpuDesign {
  const d = structuredClone(starterDesign());
  d.name = name;
  f(d);
  return d;
}

const starter = starterDesign();
/** Much larger cache, smaller cores. */
const bigCache = variant('Mk I Big Cache', (d) => {
  for (const b of d.blocks) {
    if (b.id === 'cache0') { b.y = 0; b.h = 10; }
    if (b.id === 'core0') { b.x = 3; b.y = 1; b.w = 3; b.h = 2; }
    if (b.id === 'core1') { b.x = 3; b.y = 7; b.w = 3; b.h = 2; }
  }
});
/** A fixed matrix unit linked to the scheduler and the cache. */
const matrix = variant('Mk I Matrix', (d) => {
  d.blocks.push({ id: 'mat0', kind: 'fixed', fn: 'mat', x: 7, y: 0, w: 3, h: 3, pipelineDepth: 6 });
  d.links.push({ a: 'sched0', b: 'mat0', lanes: 2, medium: 'metal' }, { a: 'cache0', b: 'mat0', lanes: 8, medium: 'metal' });
});
for (const d of [starter, bigCache, matrix]) {
  const l = analyzeLayout(d, TECH);
  if (!l.valid) console.warn(`demo design ${d.name} is invalid`, l.issues);
}

const state = {
  version: 1, seed: 7, month: 30, companyName: 'Demo Silicon', cash: 5e6, reputation: 50,
  staff: { engineers: 4, researchers: 2, driverDevs: 2 },
  research: { done: [], active: null, progress: 0, queue: [] }, features: [],
  designs: [starter, bigCache, matrix].map((design, i) => ({ id: `d${i + 1}`, design, createdMonth: 10 + i, updatedMonth: 20 + i })),
  products: [], rivals: [], maturity: {}, records: {}, news: [], finance: [], nextId: 10, gameOver: false,
} as GameState;

const listeners = new Set<() => void>();
const no = (message: string): ActionResult => ({ ok: false, message });
const app: App = {
  tech: TECH,
  store: { get: () => state, subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); } },
  evalContext: () => ({ tech: TECH, swBudget: 0.3, maturity: 0.5, seed: 7 }),
  navigate: (screen) => toast(`Navigate to ${screen} (not part of this demo)`, 'info'),
  actions: {
    advanceMonth() { state.month++; for (const l of listeners) l(); return { ok: true }; },
    saveDesign: () => no('demo'), deleteDesign: () => no('demo'), tapeOut: () => no('demo'), launch: () => no('demo'),
    setPrice: () => no('demo'), setMonthlyBuild: () => no('demo'), discontinue: () => no('demo'),
    startResearch: () => no('demo'), queueResearch: () => no('demo'), cancelResearch: () => no('demo'),
    hire: () => no('demo'), newGame: () => no('demo'), save: () => no('demo'), load: () => no('demo'),
  },
};

const status = document.getElementById('status')!;
const host = document.getElementById('screen')!;
let cleanup: (() => void) | null = null;
const mount = () => {
  cleanup = mountBenchScreen(host, app, {
    onRunning: (r) => { status.textContent = r ? 'bench demo: lab equipment RUNNING' : 'bench demo: lab equipment idle'; },
    onClose: () => { cleanup?.(); cleanup = null; status.textContent = 'bench demo: closed (reload to reopen)'; },
  });
};
mount();
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && cleanup) { cleanup(); cleanup = null; status.textContent = 'bench demo: closed with Esc'; } });
(window as unknown as { __demo: unknown }).__demo = { app, state, remount: () => { cleanup?.(); mount(); } };

/** Standalone page for the floorplan editor with an in-memory fake App. Open /editor-demo.html. */
import { TECH } from './sim/catalog';
import { starterDesign } from './sim/presets';
import type { GpuDesign } from './sim/types';
import type { ActionResult, GameState } from './game/types';
import { SAVE_VERSION } from './game/types';
import type { Actions, App } from './ui/app';
import { toast } from './ui/kit/kit';
import { mountDesignScreen } from './ui/editor/index';

const features = [
  ...Object.keys(TECH.nodes).map((id) => `node:${id}`),
  ...Object.keys(TECH.memories).map((id) => `memory:${id}`),
  ...Object.keys(TECH.coolers).map((id) => `cooler:${id}`),
  ...Object.keys(TECH.cacheCells).map((id) => `cell:${id}`),
  ...Object.keys(TECH.clocks).map((id) => `clock:${id}`),
  ...['compute', 'fixed', 'cache', 'memctl', 'router', 'scheduler', 'clock', 'power'].map((k) => `block:${k}`),
  ...['tex', 'rt', 'mat', 'ras'].map((k) => `fixed:${k}`),
  ...['static', 'roundrobin', 'worksteal', 'deadline', 'tiled'].map((k) => `policy:${k}`),
  ...['fifo', 'roundrobin', 'priority'].map((k) => `arb:${k}`),
  'medium:metal', 'medium:optical', 'die:32', 'depth:24', 'issue:8', 'assoc:16', 'vrm:24', 'lanes:64', 'blocks:64',
  'sw:shader', 'sw:batch', 'sw:hints', 'sw:locality', 'multi:clock', 'multi:power',
];

let state: GameState = {
  version: SAVE_VERSION, seed: 1, month: 0, companyName: 'Demo Silicon', cash: 1e6, reputation: 50,
  staff: { engineers: 4, researchers: 2, driverDevs: 2 },
  research: { done: [], active: null, progress: 0, queue: [] },
  features,
  designs: [{ id: 'd1', design: starterDesign(), createdMonth: 0, updatedMonth: 0 }],
  products: [], rivals: [], maturity: {}, records: {}, news: [], finance: [], nextId: 2, gameOver: false,
};
const listeners = new Set<() => void>();
const set = (s: GameState) => { state = s; for (const l of listeners) l(); };
const ok = (message?: string): ActionResult => ({ ok: true, message });
const no = (): ActionResult => ({ ok: false, message: 'Not available in the editor demo.' });

const actions: Actions = {
  saveDesign(design: GpuDesign, id?: string) {
    const existing = id ? state.designs.find((d) => d.id === id) : undefined;
    if (existing) {
      set({ ...state, designs: state.designs.map((d) => (d.id === id ? { ...d, design, updatedMonth: state.month } : d)) });
      return ok(id);
    }
    const nid = `d${state.nextId}`;
    set({ ...state, nextId: state.nextId + 1, designs: [...state.designs, { id: nid, design, createdMonth: state.month, updatedMonth: state.month }] });
    return ok(nid);
  },
  deleteDesign: (id) => { set({ ...state, designs: state.designs.filter((d) => d.id !== id) }); return ok(); },
  advanceMonth: no, tapeOut: no, launch: no, setPrice: no, setMonthlyBuild: no, discontinue: no,
  startResearch: no, queueResearch: no, cancelResearch: no, hire: no, newGame: no, save: no, load: no,
};

const app: App = {
  store: { get: () => state, subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); } },
  actions,
  tech: TECH,
  evalContext: () => ({ tech: TECH, swBudget: 0.4, maturity: 0.6, seed: 7 }),
  navigate: (screen, params) => { toast(`navigate('${screen}', ${JSON.stringify(params ?? {})})`, 'info'); console.info('navigate', screen, params); },
};

const root = document.getElementById('app')!;
let cleanup = mountDesignScreen(root, app, { designId: 'd1' });
// For tests: remount to check that cleanup releases everything.
(window as unknown as Record<string, unknown>).__editor = {
  remount: () => { cleanup(); cleanup = mountDesignScreen(root, app, { designId: 'd1' }); },
  unmount: () => cleanup(),
  state: () => state,
};

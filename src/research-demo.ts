/** Standalone review page for the research screen: a hand-built in-memory app. Open /research-demo.html. */
import { mountResearchScreen } from './ui/research';
import { button } from './ui/kit/kit';
import { RESEARCH_BY_ID, STARTING_FEATURES, researchStatus } from './game/research';
import { SAVE_VERSION, type ActionResult, type GameState } from './game/types';
import { TECH } from './sim/catalog';
import type { Actions, App } from './ui/app';

const state: GameState = {
  version: SAVE_VERSION, seed: 1, month: 64, companyName: 'Demo Silicon', cash: 5_000_000, reputation: 40,
  staff: { engineers: 6, researchers: 4, driverDevs: 2 },
  research: { done: ['n180', 'n130', 'die14', 'die18', 'ddr', 'gddr3', 'copper-tower', 'router-basic', 'fixed-ras', 'fixed-tex'], active: 'worksteal', progress: 30, queue: ['depth10', 'assoc4'] },
  features: [...STARTING_FEATURES],
  designs: [], products: [], rivals: [], maturity: {}, records: {}, news: [], finance: [], nextId: 1, gameOver: false,
};

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const fail = (message: string): ActionResult => ({ ok: false, message });
const ok: ActionResult = { ok: true };

function finish(id: string) {
  state.research.done.push(id);
  for (const u of RESEARCH_BY_ID[id]!.unlocks) if (!state.features.includes(u)) state.features.push(u);
  const next = state.research.queue.shift() ?? null;
  state.research.active = next;
  state.research.progress = 0;
}

function advance(months: number) {
  for (let i = 0; i < months; i++) {
    state.month++;
    if (state.research.active) {
      state.research.progress += 10 * state.staff.researchers;
      const it = RESEARCH_BY_ID[state.research.active]!;
      if (state.research.progress >= it.cost) finish(it.id);
    }
  }
  notify();
}

const actions = {
  startResearch(id: string): ActionResult {
    const st = researchStatus(state, id);
    if (st === 'done') return fail('Already researched.');
    if (st === 'locked-era') return fail('Nobody has thought of this yet.');
    if (st === 'locked-prereq') return fail('Prerequisites are missing.');
    if (state.research.active && state.research.active !== id) return fail('Finish or cancel the current project first, or queue this one.');
    state.research.queue = state.research.queue.filter((q) => q !== id);
    state.research.active = id; state.research.progress = 0;
    notify(); return ok;
  },
  queueResearch(id: string): ActionResult {
    const st = researchStatus(state, id);
    if (st === 'done' || st === 'active' || st === 'queued') return fail('Already researched, active or queued.');
    if (st === 'locked-era') return fail('Nobody has thought of this yet.');
    if (st === 'locked-prereq' && !RESEARCH_BY_ID[id]!.prereqs.every((p) => state.research.done.includes(p) || state.research.queue.includes(p) || state.research.active === p)) return fail('Prerequisites are missing and not queued.');
    state.research.queue.push(id); notify(); return ok;
  },
  cancelResearch(): ActionResult {
    if (!state.research.active) return fail('Nothing is being researched.');
    state.research.active = state.research.queue.shift() ?? null; state.research.progress = 0;
    notify(); return ok;
  },
  advanceMonth() { advance(1); return ok; },
  hire(role: 'engineers' | 'researchers' | 'driverDevs', delta: number) { state.staff[role] = Math.max(0, state.staff[role] + delta); notify(); return ok; },
} as unknown as Actions;

const app: App = {
  store: { get: () => state, subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); } },
  actions,
  tech: TECH,
  evalContext: () => ({ tech: TECH, swBudget: 0.5, maturity: 0.5, seed: 1 }),
  navigate: () => {},
};

const bar = document.getElementById('bar')!;
bar.append(
  button('+1 month', () => advance(1)),
  button('+6 months', () => advance(6)),
  button('+24 months', () => advance(24)),
  button('Hire researcher', () => { actions.hire('researchers', 1); }),
  button('Fire researcher', () => { actions.hire('researchers', -1); }),
);
const unmount = mountResearchScreen(document.getElementById('app')!, app);
(window as unknown as { unmount: () => void }).unmount = unmount;

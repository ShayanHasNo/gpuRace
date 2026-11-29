/**
 * The company loop: state, actions and the monthly tick.
 * State is mutated in place and listeners are notified after each action.
 */
import { analyzeLayout } from '../sim/layout';
import { manufacture } from '../sim/manufacturing';
import type { EvalContext, GpuDesign, TechCatalog } from '../sim/types';
import { WORKLOADS } from '../sim/workloads';
import { starterDesign } from '../sim/presets';
import type { Actions, Store } from '../ui/app';
import { designIssuesForFeatures } from './allowed';
import { reputationDelta, simulateMonth } from './market';
import { RESEARCH_BY_ID, STARTING_FEATURES, researchStatus } from './research';
import { initialRivals, rivalTick } from './rivals';
import { loadFromStorage, saveToStorage } from './save';
import { computeSpec, familyOf } from './spec';
import type { ActionResult, GameState, NewsItem, Product } from './types';
import { SAVE_VERSION, START_YEAR } from './types';

export const ECONOMY = {
  startCash: 1_500_000,
  /** Monthly salary per head at month 0; grows 3% a year. */
  salary: 6_000,
  hireCost: 10_000,
  researchPointsPerHead: 10,
  /** Rival products are retired this many months after launch. */
  rivalShelfLife: 36,
  bankruptcy: -1_000_000,
  startMaturity: 0.15,
};

const ok = (message?: string): ActionResult => ({ ok: true, message });
const fail = (message: string): ActionResult => ({ ok: false, message });

export function monthLabel(month: number): string {
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${names[((month % 12) + 12) % 12]} ${START_YEAR + Math.floor(month / 12)}`;
}

export function salaryAt(month: number): number {
  return ECONOMY.salary * Math.pow(1.03, month / 12);
}

export function headcount(state: GameState): number {
  return state.staff.engineers + state.staff.researchers + state.staff.driverDevs;
}

/** Software budget from the driver team, 0..1 with diminishing returns. */
export function softwareBudget(state: GameState): number {
  return 1 - Math.exp(-state.staff.driverDevs / 8);
}

/** Months between ordering masks and getting silicon back. */
export function tapeoutLeadMonths(state: GameState): number {
  return Math.max(3, Math.min(12, Math.round(3 + 9 / (1 + state.staff.engineers / 3))));
}

export function newGameState(companyName: string, seed: number): GameState {
  const state: GameState = {
    version: SAVE_VERSION,
    seed,
    month: 0,
    companyName: companyName.trim() || 'Untitled Silicon',
    cash: ECONOMY.startCash,
    reputation: 10,
    staff: { engineers: 3, researchers: 1, driverDevs: 1 },
    research: { done: [], active: null, progress: 0, queue: [] },
    features: STARTING_FEATURES.slice(),
    designs: [],
    products: [],
    rivals: initialRivals(seed),
    maturity: {},
    records: {},
    news: [],
    finance: [],
    nextId: 1,
    gameOver: false,
  };
  state.designs.push({ id: `d${state.nextId++}`, design: starterDesign(), createdMonth: 0, updatedMonth: 0 });
  state.news.push({ month: 0, tone: 'neutral', text: `${state.companyName} opens its doors with a rented office and one reference design.` });
  return state;
}

export interface Game {
  store: Store;
  actions: Actions;
  evalContext(design: GpuDesign): EvalContext;
}

export function createGame(tech: TechCatalog, initial?: GameState): Game {
  /** Rivals already have products on shelves when the player starts. */
  const seedRivals = (s: GameState): GameState => {
    const rt = rivalTick(s, tech);
    s.rivals = rt.rivals;
    for (const p of rt.products) s.products.push(p);
    return s;
  };
  let state = initial ?? seedRivals(newGameState('Untitled Silicon', 1));
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((l) => l());
  const news = (tone: NewsItem['tone'], text: string) => {
    state.news.push({ month: state.month, tone, text });
    if (state.news.length > 300) state.news.splice(0, state.news.length - 300);
  };

  const evalContext = (design: GpuDesign): EvalContext => ({
    tech,
    swBudget: softwareBudget(state),
    maturity: state.maturity[familyOf(design)] ?? ECONOMY.startMaturity,
    seed: state.seed,
  });

  const checkRecords = (p: Product) => {
    const holder = p.owner === 'player' ? state.companyName : state.rivals.find((r) => r.id === p.owner)?.name ?? p.owner;
    for (const w of WORKLOADS) {
      const score = p.spec.scores[w.id] ?? 0;
      const entries: [string, number][] = [
        [`score:${w.id}`, score],
        [`efficiency:${w.id}`, p.spec.powerW > 0 ? score / p.spec.powerW : 0],
      ];
      for (const [key, value] of entries) {
        const cur = state.records[key];
        if (value > 0 && (!cur || value > cur.value)) {
          const first = !cur;
          state.records[key] = { key, value, holder, productName: p.name, month: state.month };
          if (!first && p.owner === 'player') {
            news('good', `World record: ${p.name} takes ${key.startsWith('score') ? 'the fastest' : 'the most efficient'} ${w.name} result.`);
          } else if (!first && cur.holder === state.companyName) {
            news('bad', `${holder}'s ${p.name} beats your ${w.name} ${key.startsWith('score') ? 'speed' : 'efficiency'} record.`);
          }
        }
      }
    }
  };

  const completeResearch = () => {
    const r = state.research;
    for (;;) {
      if (!r.active) {
        const next = r.queue.shift();
        if (!next) return;
        if (researchStatus(state, next) === 'done') continue;
        r.active = next;
      }
      const item = RESEARCH_BY_ID[r.active];
      if (!item) {
        r.active = null;
        continue;
      }
      if (r.progress < item.cost) return;
      r.progress -= item.cost;
      r.done.push(item.id);
      for (const f of item.unlocks) if (!state.features.includes(f)) state.features.push(f);
      news('good', `Research complete: ${item.name}.`);
      r.active = null;
      if (r.queue.length === 0) r.progress = 0;
    }
  };

  const advanceMonth = (): ActionResult => {
    if (state.gameOver) return fail('The company has closed.');
    state.month++;
    const fin = { month: state.month, revenue: 0, production: 0, salaries: 0, research: 0, oneOff: 0, cash: 0 };

    // Research.
    if (state.research.active || state.research.queue.length) {
      state.research.progress += ECONOMY.researchPointsPerHead * state.staff.researchers;
      completeResearch();
    }

    // Silicon coming back from the fab.
    for (const p of state.products) {
      if (p.owner === 'player' && p.status === 'tapeout' && p.readyMonth === state.month) {
        news('neutral', `First silicon of ${p.name} is back from the fab and ready to launch.`);
      }
    }

    // Rivals.
    const rt = rivalTick(state, tech);
    state.rivals = rt.rivals;
    for (const p of rt.products) {
      state.products.push(p);
      checkRecords(p);
    }
    for (const n of rt.news) state.news.push(n);
    for (const p of state.products) {
      if (p.owner !== 'player' && p.status === 'selling' && p.launchMonth !== null && state.month - p.launchMonth > ECONOMY.rivalShelfLife) {
        p.status = 'discontinued';
      }
    }

    // Production.
    for (const p of state.products) {
      if (p.owner !== 'player' || p.status !== 'selling') continue;
      const build = Math.max(0, Math.floor(p.monthlyBuild));
      p.inventory += build;
      fin.production += build * p.spec.unitCost;
    }

    // Sales.
    const sales = simulateMonth(state);
    for (const p of state.products) {
      if (p.status !== 'selling') continue;
      const bySeg = sales.units[p.id] ?? {};
      let units = 0;
      for (const k of Object.keys(bySeg)) units += bySeg[k];
      if (p.owner === 'player') {
        units = Math.min(Math.floor(units), p.inventory);
        p.inventory -= units;
        fin.revenue += units * p.price;
        // Warranty returns are paid for out of revenue.
        fin.oneOff += units * p.spec.failureRate * p.spec.unitCost;
      }
      p.unitsSold += units;
      p.revenue += units * p.price;
      p.lastSales = bySeg;
    }
    state.reputation = Math.max(0, Math.min(100, state.reputation + reputationDelta(state, sales)));

    // People.
    fin.salaries = headcount(state) * salaryAt(state.month);

    // Drivers mature for every family the player has in silicon.
    const families = new Set<string>();
    for (const p of state.products) if (p.owner === 'player' && p.status !== 'discontinued') families.add(p.spec.family);
    const push = (1 - Math.exp(-state.staff.driverDevs / 6)) * 0.06;
    for (const f of families) {
      const m = state.maturity[f] ?? ECONOMY.startMaturity;
      state.maturity[f] = m + (1 - m) * push;
    }

    state.cash += fin.revenue - fin.production - fin.salaries - fin.oneOff;
    fin.cash = state.cash;
    state.finance.push(fin);
    if (state.finance.length > 600) state.finance.shift();

    if (state.cash < ECONOMY.bankruptcy) {
      state.gameOver = true;
      news('bad', `${state.companyName} can no longer pay its debts and closes.`);
    } else if (state.cash < 0 && fin.cash - (fin.revenue - fin.production - fin.salaries - fin.oneOff) >= 0) {
      news('bad', 'The company is in debt. Creditors will close it if the hole reaches $1M.');
    }
    saveToStorage(state, 'auto');
    notify();
    return ok();
  };

  const findProduct = (id: string) => state.products.find((p) => p.id === id && p.owner === 'player');

  const actions: Actions = {
    advanceMonth,
    saveDesign(design, id) {
      const copy: GpuDesign = JSON.parse(JSON.stringify(design));
      const existing = id ? state.designs.find((d) => d.id === id) : undefined;
      if (existing) {
        existing.design = copy;
        existing.updatedMonth = state.month;
        notify();
        return ok(existing.id);
      }
      const nid = `d${state.nextId++}`;
      state.designs.push({ id: nid, design: copy, createdMonth: state.month, updatedMonth: state.month });
      notify();
      return ok(nid);
    },
    deleteDesign(id) {
      const i = state.designs.findIndex((d) => d.id === id);
      if (i < 0) return fail('No such design.');
      state.designs.splice(i, 1);
      notify();
      return ok();
    },
    tapeOut(designId, productName) {
      const saved = state.designs.find((d) => d.id === designId);
      if (!saved) return fail('No such design.');
      const design: GpuDesign = JSON.parse(JSON.stringify(saved.design));
      const locked = designIssuesForFeatures(design, state.features);
      if (locked.length) return fail(locked[0].message);
      const layout = analyzeLayout(design, tech);
      if (!layout.valid) return fail(layout.issues.find((i) => i.severity === 'error')?.message ?? 'The design is not valid.');
      const ctx = evalContext(design);
      const m = manufacture({ design, tech, fmaxGHz: 1, seed: state.seed });
      if (m.yield <= 0.001) return fail('No working dies would come out of the fab. Shrink the die or add timing margin.');
      if (state.cash - m.tapeoutCost < ECONOMY.bankruptcy) return fail('The company cannot afford this mask set.');
      const spec = computeSpec(design, tech, ctx);
      const name = productName.trim() || design.name;
      design.name = name;
      state.cash -= m.tapeoutCost;
      const fin = state.finance[state.finance.length - 1];
      if (fin) fin.oneOff += m.tapeoutCost;
      state.products.push({
        id: `p${state.nextId++}`,
        owner: 'player',
        name,
        design,
        status: 'tapeout',
        orderedMonth: state.month,
        readyMonth: state.month + tapeoutLeadMonths(state),
        launchMonth: null,
        price: Math.round(spec.unitCost * 1.6),
        monthlyBuild: 0,
        inventory: 0,
        spec,
        unitsSold: 0,
        revenue: 0,
        lastSales: {},
      });
      news('neutral', `Masks ordered for ${name}. Silicon is due back in ${tapeoutLeadMonths(state)} months.`);
      notify();
      return ok();
    },
    launch(productId, price, monthlyBuild) {
      const p = findProduct(productId);
      if (!p) return fail('No such product.');
      if (p.status !== 'tapeout') return fail('This product has already launched.');
      if (state.month < p.readyMonth) return fail(`Silicon is not back until ${monthLabel(p.readyMonth)}.`);
      if (!(price > 0)) return fail('Set a price above zero.');
      p.status = 'selling';
      p.launchMonth = state.month;
      p.price = Math.round(price);
      p.monthlyBuild = Math.max(0, Math.floor(monthlyBuild));
      checkRecords(p);
      news('good', `${p.name} goes on sale at $${p.price}.`);
      notify();
      return ok();
    },
    setPrice(productId, price) {
      const p = findProduct(productId);
      if (!p) return fail('No such product.');
      if (!(price > 0)) return fail('Set a price above zero.');
      p.price = Math.round(price);
      notify();
      return ok();
    },
    setMonthlyBuild(productId, units) {
      const p = findProduct(productId);
      if (!p) return fail('No such product.');
      p.monthlyBuild = Math.max(0, Math.floor(units));
      notify();
      return ok();
    },
    discontinue(productId) {
      const p = findProduct(productId);
      if (!p) return fail('No such product.');
      p.status = 'discontinued';
      p.monthlyBuild = 0;
      notify();
      return ok();
    },
    startResearch(itemId) {
      const status = researchStatus(state, itemId);
      if (status === 'done') return fail('Already researched.');
      if (status === 'locked-prereq') return fail('Its prerequisites are not finished.');
      if (status === 'locked-era') return fail('Nobody knows how to do this yet.');
      const r = state.research;
      r.queue = r.queue.filter((q) => q !== itemId);
      if (r.active && r.active !== itemId) r.queue.unshift(r.active);
      if (r.active !== itemId) r.progress = 0;
      r.active = itemId;
      notify();
      return ok();
    },
    queueResearch(itemId) {
      const status = researchStatus(state, itemId);
      if (status === 'done') return fail('Already researched.');
      if (status === 'locked-era') return fail('Nobody knows how to do this yet.');
      const r = state.research;
      if (r.active === itemId || r.queue.includes(itemId)) return fail('Already planned.');
      if (!r.active && status === 'available') r.active = itemId;
      else r.queue.push(itemId);
      notify();
      return ok();
    },
    cancelResearch() {
      const r = state.research;
      if (!r.active) return fail('Nothing is being researched.');
      r.active = null;
      r.progress = 0;
      notify();
      return ok();
    },
    hire(role, delta) {
      const next = state.staff[role] + delta;
      if (next < 0) return fail('Nobody left to let go.');
      if (role === 'engineers' && next < 1) return fail('Someone has to be able to tape out a chip.');
      if (delta > 0) state.cash -= ECONOMY.hireCost * delta;
      state.staff[role] = next;
      notify();
      return ok();
    },
    newGame(companyName, seed) {
      state = seedRivals(newGameState(companyName, seed ?? ((Date.now() & 0x7fffffff) || 1)));
      for (const p of state.products) checkRecords(p);
      notify();
      return ok();
    },
    save() {
      const r = saveToStorage(state, 'manual');
      return r.ok ? ok('Saved.') : r;
    },
    load() {
      const r = loadFromStorage('manual');
      if (!r.ok) return fail(r.error);
      state = r.state;
      notify();
      return ok('Loaded.');
    },
  };

  return {
    store: {
      get: () => state,
      subscribe(l) {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    },
    actions,
    evalContext,
  };
}

/** Demo for the four management screens with a fake in-memory App. Open /screens-demo.html. */
import { h, tabs, toast } from './ui/kit/kit';
import type { App, ScreenId } from './ui/app';
import type { ActionResult, FinanceMonth, GameState, MarketSegment, NewsItem, Product, RecordEntry, Rival } from './game/types';
import type { GpuDesign } from './sim/types';
import { starterDesign } from './sim/presets';
import { TECH } from './sim/catalog';
import { WORKLOADS } from './sim/workloads';
import { evaluateSuite } from './sim/evaluate';
import { manufacture } from './sim/manufacturing';
import { mountCompanyScreen } from './ui/company';
import { mountMarketScreen } from './ui/market';
import { mountLabScreen } from './ui/lab';
import { mountRecordsScreen } from './ui/records';
import { setSegments } from './ui/shared';

// ---- hand-written segments ------------------------------------------------------------------------
const SEGMENTS: MarketSegment[] = [
  { id: 'gamer', name: 'Gamers', description: 'Enthusiasts who want the highest frame rates in the newest games and will pay for it.', baseUnits: 40000, growth: 0.25, benchmarkWeights: { raster: 0.4, esports: 0.25, raytrace: 0.15, mobile: 0, compute: 0.1, matrix: 0, workstation: 0.1 }, budget: 220, budgetGrowth: 0.12, priceSensitivity: 0.5, powerSensitivity: 0.3, reliabilitySensitivity: 0.5, compatibilitySensitivity: 0.8, powerComfortW: 40, powerGrowth: 0.3 },
  { id: 'office', name: 'Office and value', description: 'Mass-market buyers who care about price, low power and things simply working.', baseUnits: 120000, growth: 0.1, benchmarkWeights: { raster: 0.3, mobile: 0.4, esports: 0.1, workstation: 0.2 }, budget: 70, budgetGrowth: 0.04, priceSensitivity: 0.9, powerSensitivity: 0.7, reliabilitySensitivity: 0.8, compatibilitySensitivity: 0.6, powerComfortW: 15, powerGrowth: 0.1 },
  { id: 'pro', name: 'Workstation', description: 'Studios and labs running rendering, simulation and training jobs for a living.', baseUnits: 6000, growth: 0.3, benchmarkWeights: { workstation: 0.3, compute: 0.25, matrix: 0.25, raytrace: 0.2 }, budget: 900, budgetGrowth: 0.15, priceSensitivity: 0.2, powerSensitivity: 0.2, reliabilitySensitivity: 0.9, compatibilitySensitivity: 0.9, powerComfortW: 80, powerGrowth: 0.35 },
];
setSegments(SEGMENTS);

// ---- designs and products -----------------------------------------------------------------------
function variant(name: string, f: (d: GpuDesign) => void): GpuDesign {
  const d = structuredClone(starterDesign());
  d.name = name; f(d); return d;
}
const mk1 = variant('Mk I', () => {});
const mk2 = variant('Mk II', (d) => {
  d.pkg.node = 'n180'; d.pkg.memory = 'ddr'; d.pkg.memoryGB = 0.128; d.dieW = 12; d.dieH = 10;
  for (const b of d.blocks) { if (b.kind === 'compute') { b.pipelineDepth = 8; b.issueWidth = 2; } if (b.kind === 'power') b.voltage = 1.8; if (b.kind === 'scheduler') b.policy = 'worksteal'; if (b.kind === 'cache') b.assoc = 4; }
});
const mk3 = variant('Mk III vector', (d) => {
  d.pkg.node = 'n130'; d.pkg.memory = 'gddr3'; d.pkg.memoryGB = 0.256; d.pkg.cooler = 'copper-tower'; d.dieW = 14; d.dieH = 12;
  for (const b of d.blocks) { if (b.kind === 'compute') { b.pipelineDepth = 10; b.issueWidth = 3; b.units = { alu: 1, fp: 2, vec: 6, tex: 1, bp: 1 }; } if (b.kind === 'power') b.voltage = 1.3; if (b.kind === 'scheduler') { b.policy = 'deadline'; b.queueDepth = 64; } if (b.kind === 'cache') { b.assoc = 8; b.w = 3; b.x = 0; } }
  d.blocks = d.blocks.filter((b) => b.id !== 'cache0'); d.links = d.links.filter((l) => l.a !== 'cache0' && l.b !== 'cache0');
  d.links.push({ a: 'mem0', b: 'core0', lanes: 16, medium: 'metal' }, { a: 'mem0', b: 'core1', lanes: 16, medium: 'metal' });
});
const mk4 = variant('Mk IV tiny', (d) => { d.dieW = 8; d.dieH = 8; d.pkg.guardband = 0.2; d.blocks = d.blocks.filter((b) => b.id !== 'core1' && b.id !== 'sched0'); d.links = []; });

const ctxFor = () => ({ tech: TECH, swBudget: 0.3, maturity: 0.55, seed: 7 });
function mkProduct(id: string, owner: string, name: string, design: GpuDesign, over: Partial<Product> & { k?: number; powerK?: number; fail?: number; compat?: number } = {}): Product {
  const reports = evaluateSuite(design, WORKLOADS, ctxFor());
  const m = manufacture({ design, tech: TECH, fmaxGHz: 1, seed: 7 });
  const k = over.k ?? 1;
  const scores: Record<string, number> = {};
  WORKLOADS.forEach((w, i) => { scores[w.id] = Math.round((reports[i]!.score * k + 12 * k) * 10) / 10; });
  const { k: _k, powerK: _p, fail: _f, compat: _c, ...rest } = over;
  return {
    id, owner, name, design, status: 'selling', orderedMonth: 8, readyMonth: 11, launchMonth: 12, price: 199, monthlyBuild: 8000, inventory: 3200,
    spec: { scores, powerW: Math.max(3, reports[0]!.powerW * (over.powerK ?? 1)), peakTempC: reports[0]!.peakTempC, failureRate: over.fail ?? 0.03, compatibility: over.compat ?? reports[0]!.compatibility, yield: m.yield, unitCost: m.unitCost, family: 'f1' },
    unitsSold: 0, revenue: 0, lastSales: {}, ...rest,
  };
}

const MONTH = 30;
const products: Product[] = [
  mkProduct('p1', 'player', 'Voodoo Mk I', mk1, { k: 1, price: 129, launchMonth: 10, unitsSold: 84000, revenue: 9.8e6, inventory: 5200, monthlyBuild: 6000, lastSales: { gamer: 1800, office: 2600 } }),
  mkProduct('p2', 'player', 'Voodoo Mk II', mk2, { k: 2.4, price: 249, launchMonth: 22, unitsSold: 41000, revenue: 9.2e6, inventory: 900, monthlyBuild: 9000, lastSales: { gamer: 5200, pro: 150, office: 900 }, powerK: 1.6, compat: 0.74 }),
  mkProduct('p3', 'player', 'Voodoo Mk III', mk3, { k: 3.6, status: 'tapeout', price: 0, monthlyBuild: 0, inventory: 0, orderedMonth: 27, readyMonth: 33, launchMonth: null }),
  mkProduct('p4', 'player', 'Voodoo Mk III-R', mk3, { k: 3.3, status: 'tapeout', price: 0, monthlyBuild: 0, inventory: 0, orderedMonth: 24, readyMonth: 29, launchMonth: null }),
  mkProduct('p5', 'player', 'Voodoo Classic', mk1, { k: 0.8, status: 'discontinued', price: 79, launchMonth: 3, unitsSold: 120000, revenue: 8.1e6, inventory: 0, monthlyBuild: 0 }),
  mkProduct('r1', 'nv', 'Ion 3D', mk2, { k: 2.9, price: 279, launchMonth: 20, lastSales: { gamer: 7600, pro: 60, office: 1100 }, powerK: 1.9, fail: 0.05, compat: 0.9 }),
  mkProduct('r2', 'nv', 'Ion Lite', mk1, { k: 1.4, price: 99, launchMonth: 14, lastSales: { office: 6100, gamer: 800 }, powerK: 0.7, compat: 0.88 }),
  mkProduct('r3', 'ati', 'Radiant 7000', mk3, { k: 2.2, price: 229, launchMonth: 24, lastSales: { gamer: 4100, pro: 420, office: 1500 }, powerK: 1.3, fail: 0.02, compat: 0.7 }),
  mkProduct('r4', 'mat', 'Parhelion', mk4, { k: 1.1, price: 59, launchMonth: 18, lastSales: { office: 9800 }, powerK: 0.5, fail: 0.09, compat: 0.55 }),
  mkProduct('r5', 'mat', 'Parhelion Pro', mk2, { k: 1.8, price: 399, launchMonth: 26, lastSales: { pro: 900, gamer: 300 }, fail: 0.01, compat: 0.95 }),
];

const rivals: Rival[] = [
  { id: 'nv', name: 'Ionic Graphics', philosophy: 'Always the fastest card on the shelf, power budget be damned.', archetype: 'brute', reputation: 78, cash: 5e7, nextLaunchMonth: 36, generation: 3 },
  { id: 'ati', name: 'Radiant Silicon', philosophy: 'Balanced chips, aggressive pricing and steady driver releases.', archetype: 'balanced', reputation: 64, cash: 3e7, nextLaunchMonth: 31, generation: 2 },
  { id: 'mat', name: 'Parhelion Labs', philosophy: 'Cheap and reliable for offices, with a niche workstation line.', archetype: 'value', reputation: 41, cash: 1.2e7, nextLaunchMonth: 29, generation: 2 },
];

// records: best over all products, with the player holding a couple
function buildRecords(): Record<string, RecordEntry> {
  const out: Record<string, RecordEntry> = {};
  for (const w of WORKLOADS) for (const kind of ['score', 'efficiency'] as const) {
    let best: { v: number; p: Product } | null = null;
    for (const p of products) {
      if (p.status === 'tapeout') continue;
      const sc = p.spec.scores[w.id] ?? 0;
      const v = kind === 'score' ? sc : sc / p.spec.powerW;
      if (!best || v > best.v) best = { v, p };
    }
    if (best && !(kind === 'efficiency' && w.id === 'matrix')) out[`${kind}:${w.id}`] = { key: `${kind}:${w.id}`, value: best.v, holder: best.p.owner, productName: best.p.name, month: best.p.launchMonth ?? 0 };
  }
  return out;
}

const finance: FinanceMonth[] = [];
for (let i = 0; i < 24; i++) {
  const m = 7 + i; const rev = 90000 * Math.pow(1.13, i) * (1 + 0.1 * Math.sin(i));
  const prod = rev * 0.45, sal = 140000 + 4000 * i, res = 60000 + 3000 * i, one = i === 15 ? 2.4e6 : i === 4 ? 0.9e6 : 0;
  const prev = finance[i - 1]?.cash ?? 4.5e6;
  finance.push({ month: m, revenue: rev, production: prod, salaries: sal, research: res, oneOff: one, cash: prev + rev - prod - sal - res - one + (i === 0 ? 0 : 0) });
}
const news: NewsItem[] = [
  { month: 7, tone: 'good', text: 'Voodoo Mk I launches to warm reviews.' },
  { month: 13, tone: 'neutral', text: 'Ionic Graphics announces its third-generation architecture.' },
  { month: 17, tone: 'good', text: 'Voodoo Mk I sets a new world record in Pocket Quest efficiency.' },
  { month: 20, tone: 'bad', text: 'Ionic Graphics breaks the world record in Polygon Parade.' },
  { month: 22, tone: 'good', text: 'Voodoo Mk II ships: reviewers praise the frame rates, grumble about the fan.' },
  { month: 24, tone: 'bad', text: 'Radiant Silicon takes the world record in Tensor Grind.' },
  { month: 26, tone: 'neutral', text: 'Parhelion Pro targets workstation buyers.' },
  { month: 27, tone: 'good', text: 'Your researchers finish Clock mesh. New clocking options unlocked.' },
  { month: 28, tone: 'bad', text: 'Warranty claims on Parhelion cards spike; rivals smell blood.' },
  { month: 29, tone: 'good', text: 'Voodoo Mk II sets a new world record in Twitch Arena.' },
];

const state: GameState = {
  version: 1, seed: 7, month: MONTH, companyName: 'Voodoo Silicon', cash: finance[finance.length - 1]!.cash, reputation: 58,
  staff: { engineers: 6, researchers: 3, driverDevs: 2 },
  research: { done: [], active: null, progress: 0, queue: [] }, features: [],
  designs: [mk1, mk2, mk3, mk4].map((d, i) => ({ id: `d${i + 1}`, design: d, createdMonth: 4 + i * 8, updatedMonth: 10 + i * 6 })),
  products, rivals, maturity: { f1: 0.55 }, records: buildRecords(), news, finance, nextId: 100, gameOver: false,
};
// make the player hold two records for the gold treatment
state.records['score:esports'] = { key: 'score:esports', value: (state.products[1]!.spec.scores.esports ?? 1) * 1.02, holder: 'player', productName: 'Voodoo Mk II', month: 29 };
state.records['efficiency:mobile'] = { key: 'efficiency:mobile', value: state.records['efficiency:mobile']?.value ?? 1, holder: 'player', productName: 'Voodoo Mk I', month: 17 };

// ---- fake app --------------------------------------------------------------------------------
const listeners = new Set<() => void>();
const notify = () => { for (const l of [...listeners]) l(); };
const ok = (message?: string): ActionResult => ({ ok: true, message });
const no = (message: string): ActionResult => ({ ok: false, message });
const SALARY: Record<string, number> = { engineers: 14000, researchers: 18000, driverDevs: 12000 };
let screenId: ScreenId = 'company';
let select: (id: ScreenId, params?: { designId?: string }) => void = () => {};

const app: App = {
  tech: TECH,
  store: { get: () => state, subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); } },
  evalContext: () => ctxFor(),
  navigate: (screen, params) => { if (screen === 'company' || screen === 'market' || screen === 'lab' || screen === 'records') select(screen, params); else toast(`Navigate to '${screen}' ${params?.designId ?? ''} (not part of this demo)`, 'info'); },
  actions: {
    advanceMonth() {
      state.month++;
      let rev = 0, prod = 0;
      for (const p of state.products) {
        if (p.status !== 'selling') continue;
        const sold = Math.round(p.monthlyBuild * (0.6 + 0.4 * Math.sin(state.month + p.id.length)) + 800);
        p.unitsSold += sold; p.revenue += sold * p.price; rev += sold * p.price; prod += p.monthlyBuild * p.spec.unitCost;
        p.inventory = Math.max(0, p.inventory + p.monthlyBuild - sold);
      }
      const sal = Object.entries(state.staff).reduce((t, [k, v]) => t + (SALARY[k] ?? 0) * v, 0);
      state.cash += rev - prod - sal - 80000;
      state.finance.push({ month: state.month, revenue: rev, production: prod, salaries: sal, research: 80000, oneOff: 0, cash: state.cash });
      state.news.push({ month: state.month, tone: 'neutral', text: `${state.companyName} closes the month with ${Math.round(rev / 1000)}K revenue.` });
      notify(); return ok();
    },
    saveDesign(design, id) { const i = id ?? `d${state.nextId++}`; const ex = state.designs.find((d) => d.id === i); if (ex) ex.design = design; else state.designs.push({ id: i, design, createdMonth: state.month, updatedMonth: state.month }); notify(); return ok(i); },
    deleteDesign(id) { state.designs = state.designs.filter((d) => d.id !== id); notify(); return ok(); },
    tapeOut(designId, name) {
      const d = state.designs.find((x) => x.id === designId); if (!d) return no('Unknown design.');
      const m = manufacture({ design: d.design, tech: TECH, fmaxGHz: 1, seed: 7 });
      if (state.cash < m.tapeoutCost) return no(`Tape-out costs ${Math.round(m.tapeoutCost)}; you only have ${Math.round(state.cash)}.`);
      state.cash -= m.tapeoutCost;
      state.products.push(mkProduct(`p${state.nextId++}`, 'player', name, d.design, { status: 'tapeout', price: 0, monthlyBuild: 0, inventory: 0, orderedMonth: state.month, readyMonth: state.month + 3, launchMonth: null, k: 1.5 }));
      notify(); return ok();
    },
    launch(id, price, build) {
      const p = state.products.find((x) => x.id === id); if (!p) return no('Unknown product.');
      if (state.month < p.readyMonth) return no('Silicon has not come back from the fab yet.');
      if (price <= 0) return no('Price must be positive.');
      Object.assign(p, { status: 'selling', price, monthlyBuild: build, launchMonth: state.month }); notify(); return ok();
    },
    setPrice(id, price) { const p = state.products.find((x) => x.id === id); if (!p || price <= 0) return no('Invalid price.'); p.price = price; notify(); return ok(); },
    setMonthlyBuild(id, u) { const p = state.products.find((x) => x.id === id); if (!p || u < 0) return no('Invalid build rate.'); p.monthlyBuild = u; notify(); return ok(); },
    discontinue(id) { const p = state.products.find((x) => x.id === id); if (!p) return no('Unknown product.'); p.status = 'discontinued'; p.monthlyBuild = 0; p.inventory = 0; notify(); return ok(); },
    startResearch: () => no('Research is not part of this demo.'), queueResearch: () => no('Research is not part of this demo.'), cancelResearch: () => no('Research is not part of this demo.'),
    hire(role, delta) { const n = state.staff[role] + delta; if (n < 0) return no('No one left to let go.'); if (n > 12) return no('The office is full.'); state.staff[role] = n; notify(); return ok(); },
    newGame: () => no('Not in the demo.'),
    save() { try { localStorage.setItem('screens-demo-save', JSON.stringify(state)); } catch { return no('Storage unavailable.'); } return ok(); },
    load() { try { const s = localStorage.getItem('screens-demo-save'); if (!s) return no('No save found.'); Object.assign(state, JSON.parse(s)); } catch { return no('Load failed.'); } notify(); return ok(); },
  },
};

// ---- shell --------------------------------------------------------------------------------------
const host = document.getElementById('screen')!;
const barEl = document.getElementById('bar-in')!;
const SCREENS: Array<{ id: ScreenId; label: string }> = [{ id: 'company', label: 'Company' }, { id: 'market', label: 'Market' }, { id: 'lab', label: 'Lab' }, { id: 'records', label: 'Records' }];
let cleanup: (() => void) | null = null;
const tb = tabs(SCREENS, (id) => select(id as ScreenId), screenId);
barEl.appendChild(tb);
select = (id, params) => {
  cleanup?.(); host.replaceChildren(); host.scrollTop = 0; screenId = id; tb.select(id, true);
  const mount = { company: mountCompanyScreen, market: mountMarketScreen, lab: mountLabScreen, records: mountRecordsScreen }[id as 'company' | 'market' | 'lab' | 'records'];
  cleanup = mount(host, app, params as never);
};
select('company');
(window as unknown as { __demo: unknown }).__demo = { app, select, state, h };

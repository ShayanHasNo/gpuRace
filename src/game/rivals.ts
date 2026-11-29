/**
 * Rival companies: who they are, the chips they design, and when they launch them.
 *
 * Rival chips are real GpuDesigns laid out procedurally on the grid and scored by the
 * same simulator as the player's, so they obey the same physics and the same tradeoffs.
 * Everything is pure and deterministic: randomness only comes from makeRng with seeds
 * derived from the game seed, the rival and the month.
 *
 * Floorplan used by the generator (mirrored top/bottom around a central band):
 *
 *   [memctl strip on the die edge] [memctl] [memctl] ...      <- one per vertical slice
 *   [ L2 cache slice              ] [ L2   ] [ L2   ] ...      <- the cache spine
 *   [L1][ compute cluster ][fixed]  ...                        <- k cluster rows
 *   [L1][ compute cluster ][fixed]  ...
 *   [pwr][router][sched][clk][router][pwr] ...                 <- central band
 *   ... mirror of the top half, memctl strips on the bottom edge ...
 *
 * Each executor links to its slice's L2 (through its private L1 when there is one), each
 * L2 to its memctl, and each executor to the scheduler, through its slice's router once
 * executor counts get large.
 */
import { evaluate } from '../sim/evaluate';
import { analyzeLayout } from '../sim/layout';
import { WORKLOAD_BY_ID } from '../sim/workloads';
import { makeRng, type Rng } from '../sim/rng';
import type {
  Block,
  CacheBlock,
  ComputeBlock,
  FixedFn,
  CoolerTech,
  GpuDesign,
  Link,
  ProcessNode,
  SchedPolicy,
  TechCatalog,
} from '../sim/types';
import { COOLER_ORDER, NODE_ORDER } from '../sim/catalog';
import { computeSpec, warrantyFailureRate } from './spec';
import type { GameState, NewsItem, Product, Rival } from './types';

export type Archetype = 'brute' | 'frugal' | 'fixed' | 'cachey';

interface ArchetypeTraits {
  /** Months behind the leading process node. */
  nodeLag: number;
  /** Die edge length relative to the era's typical die. */
  dieScale: number;
  /** Supply voltage as a fraction of the node's nominal. */
  voltage: number;
  guardband: number;
  /** Cooler tier offset relative to the era's mainstream cooler. */
  coolerOffset: number;
  /** Memory installed relative to the era's typical board, and memctl edge share. */
  memScale: number;
  memEdge: number;
  /** Price as a multiple of unit cost. */
  margin: number;
  /** Rows of L2 spine per half. */
  l2Rows: number;
  /** Uses a private L1 per cluster. */
  l1: boolean;
  /** Share of the cooler's capacity the die is sized to burn. */
  powerBudget: number;
}

const TRAITS: Record<Archetype, ArchetypeTraits> = {
  brute: { nodeLag: 0, dieScale: 1.0, voltage: 1.05, guardband: 0.08, coolerOffset: 1, memScale: 2, memEdge: 0.9, margin: 2.1, l2Rows: 1, l1: false, powerBudget: 0.6 },
  frugal: { nodeLag: 8, dieScale: 0.9, voltage: 0.9, guardband: 0.12, coolerOffset: -1, memScale: 0.75, memEdge: 0.5, margin: 1.45, l2Rows: 1, l1: false, powerBudget: 0.3 },
  fixed: { nodeLag: 6, dieScale: 0.95, voltage: 1.0, guardband: 0.1, coolerOffset: 0, memScale: 1, memEdge: 0.8, margin: 1.8, l2Rows: 1, l1: false, powerBudget: 0.5 },
  cachey: { nodeLag: 3, dieScale: 0.95, voltage: 1.0, guardband: 0.1, coolerOffset: 0, memScale: 1, memEdge: 0.7, margin: 1.9, l2Rows: 2, l1: true, powerBudget: 0.5 },
};

const ARCHETYPES: Archetype[] = ['brute', 'frugal', 'fixed', 'cachey'];
const MAX_BLOCKS = 40;
const MAX_DIE = 32;

const clampN = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const traitsOf = (archetype: string): ArchetypeTraits => TRAITS[archetype as Archetype] ?? TRAITS.fixed;

/** Small stable string hash (FNV-1a) for seed derivation. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function seedFor(seed: number, ...parts: (string | number)[]): number {
  return hash(`${seed >>> 0}:${parts.join(':')}`);
}

// ---------------------------------------------------------------------------
// Era: what technology a competitor plausibly has in a given month
// ---------------------------------------------------------------------------

/** Months per process-node step at the leading edge (n250 in 1998, n3 around 2022). */
export const NODE_STEP_MONTHS = 32;

export function nodeAt(month: number, lagMonths = 0): string {
  const i = clampN(Math.floor((month - lagMonths) / NODE_STEP_MONTHS), 0, NODE_ORDER.length - 1);
  return NODE_ORDER[i];
}

/** Board memory by era. Stacked memory goes to the big-die archetype once it exists. */
function memoryAt(month: number, archetype: Archetype): string {
  if (archetype === 'brute') {
    if (month >= 290) return 'hbm3';
    if (month >= 214) return 'hbm';
  }
  if (month >= 318) return 'gddr7';
  if (month >= 246) return 'gddr6';
  if (month >= 126) return 'gddr5';
  if (month >= 72) return 'gddr3';
  if (month >= 24) return 'ddr';
  return 'sdr';
}

/** Typical installed memory in GB: doubling every 2 years to 1 GB, then every ~3.5 years. */
function memoryGBAt(month: number): number {
  const toOneGB = 24 * Math.log2(1 / 0.064); // ~95 months
  if (month <= toOneGB) return 0.064 * Math.pow(2, month / 24);
  return Math.min(64, Math.pow(2, (month - toOneGB) / 42));
}

function coolerAt(month: number, offset: number): string {
  const tier = 1 + (month >= 54 ? 1 : 0) + (month >= 140 ? 1 : 0) + (month >= 230 ? 1 : 0) + (month >= 320 ? 1 : 0);
  // Desktop boards always have at least a fan; phase-change chillers are not a retail product.
  const i = clampN(tier + offset, 1, 5);
  return COOLER_ORDER[i];
}

/** Era progress, 0 in 1998, 1 in 2028, slightly beyond afterwards. */
const eraT = (month: number) => clampN(month / 360, 0, 1.2);

// ---------------------------------------------------------------------------
// Rivals
// ---------------------------------------------------------------------------

const ROSTER: { id: string; name: string; archetype: Archetype; philosophy: string }[] = [
  {
    id: 'titanforge',
    name: 'Titanforge',
    archetype: 'brute',
    philosophy: 'Bigger is better: the largest dies the fab will print, packed with compute clusters, driven hard and cooled harder.',
  },
  {
    id: 'pebble',
    name: 'Pebble Micro',
    archetype: 'frugal',
    philosophy: 'Small, cool, cheap. Low voltage on mature nodes and modest dies that sell by the million.',
  },
  {
    id: 'hardwire',
    name: 'Hardwire Labs',
    archetype: 'fixed',
    philosophy: 'Why emulate what you can etch? Dedicated fixed-function engines for the workloads that matter.',
  },
  {
    id: 'lattice',
    name: 'Lattice Logic',
    archetype: 'cachey',
    philosophy: 'Latency is the enemy. Deep cache hierarchies, wide-issue cores and a deadline-driven scheduler.',
  },
];

export function initialRivals(seed: number): Rival[] {
  const rng = makeRng(seedFor(seed, 'rivals'));
  return ROSTER.map((r) => ({
    id: r.id,
    name: r.name,
    philosophy: r.philosophy,
    archetype: r.archetype,
    reputation: 45 + rng.int(0, 10),
    cash: 20_000_000 + rng.int(0, 10) * 1_000_000,
    nextLaunchMonth: 0,
    generation: 0,
  }));
}

// ---------------------------------------------------------------------------
// Procedural designer
// ---------------------------------------------------------------------------

/** Multiply by a seeded factor in [1 - spread, 1 + spread]. */
const jitter = (rng: Rng, v: number, spread = 0.15) => v * (1 - spread + 2 * spread * rng.next());

function schedulerPolicy(a: Archetype, t: number): SchedPolicy {
  switch (a) {
    case 'brute':
      return t < 0.15 ? 'roundrobin' : 'worksteal';
    case 'frugal':
      return t < 0.3 ? 'static' : 'roundrobin';
    case 'fixed':
      return t < 0.25 ? 'roundrobin' : 'worksteal';
    case 'cachey':
      return 'deadline';
  }
}

function fixedFns(a: Archetype, month: number): FixedFn[] {
  if (a !== 'fixed') return [];
  // Ordered by priority: the newest engines take the most slots.
  const fns: FixedFn[] = [];
  if (month >= 230) fns.push('rt');
  if (month >= 160) fns.push('mat');
  fns.push('ras');
  if (month >= 230) fns.push('rt');
  if (month >= 30) fns.push('tex');
  return fns;
}

export interface DiePlan {
  nodeId: string;
  voltage: number;
  /** Die edge in cells before seeded variation. */
  side: number;
  /** Fraction of each cluster slot filled with logic (the rest is left dark to cool). */
  fill: number;
  /** Rough relative throughput the plan buys; used to choose between nodes. */
  merit: number;
}

/**
 * Choose node, voltage, die size and logic fill. A competitor uses the newest node it has
 * access to (its archetype's lag behind the leading edge) unless an older one it also has
 * would give more throughput inside its power and heat budget; it never goes back more
 * than two steps. Die edge grows with the era, capped by the cooler budget; on leaky late
 * nodes cluster slots are only partly filled ("dark silicon") so heat density stays below
 * what the cooler can pull out of each cell.
 */
export function planDie(
  tech: TechCatalog,
  month: number,
  archetype: string,
  cooler: CoolerTech | undefined,
  depth: number,
  issue: number,
  vJitter = 1,
): DiePlan[] {
  const tr = traitsOf(archetype);
  const newest = NODE_ORDER.indexOf(nodeAt(month, tr.nodeLag));
  const ambient = cooler ? cooler.ambientC : 35;
  const tj = 95;
  // Lateral spreading lets a cell shed somewhat more than its own conductance to ambient.
  const coolPerCell = 1.6 * (cooler ? cooler.cellWPerK : 0.004) * Math.max(10, tj - ambient);
  const budgetW = (cooler ? cooler.maxWatts : 60) * tr.powerBudget;
  const eraSide = (10 + 18 * Math.min(1, month / 300)) * tr.dieScale;
  const plans: DiePlan[] = [];
  for (let i = newest; i >= Math.max(0, newest - 2); i--) {
    const node = tech.nodes[NODE_ORDER[i]];
    if (!node) continue;
    // Late leaky nodes run below nominal voltage.
    const vFactor = tr.voltage * (node.leakWPerUnit > 2e-5 ? 0.9 : 1) * vJitter;
    const v = Number(clampN(node.vNominal * vFactor, node.vMin, node.vMax).toFixed(3));
    const est = estimateCell(node, v, depth, issue, tj);
    // Every block leaks (caches, controllers, even power regions); only empty cells are free.
    // Cluster slots are ~60% of the die, the rest is always occupied.
    const fill = clampN((coolPerCell / Math.max(1e-9, est.watts) - 0.4) / 0.6, 0.3, 1);
    const wattsPerDieCell = est.watts * (0.4 + 0.6 * fill);
    const side = clampN(Math.min(eraSide, Math.sqrt(budgetW / wattsPerDieCell)), 8, MAX_DIE);
    // A plan whose heat density the cooler cannot hold runs away thermally: heavy penalty.
    const overheat = Math.max(1, wattsPerDieCell / coolPerCell);
    const merit = (side * side * 0.6 * fill * node.density * est.fGHz) / Math.pow(overheat, 6);
    // Newer nodes get a 15% preference (marketing, and the estimate is conservative).
    plans.push({ nodeId: node.id, voltage: v, side, fill, merit: merit * Math.pow(1.15, i - newest + 2) });
  }
  plans.sort((x, y) => y.merit - x.merit);
  return plans.length ? plans : [{ nodeId: NODE_ORDER[0], voltage: 2.5, side: 10, fill: 1, merit: 0 }];
}

/**
 * Rough watts per cell of busy logic and its clock, used only to size dies. Mirrors the
 * shape of the simulator's power model (dynamic C V^2 f plus leakage that doubles every
 * leakDoublingC) at a typical hot-spot temperature.
 */
function estimateCell(node: ProcessNode, v: number, depth: number, issue: number, tempC: number): { watts: number; fGHz: number } {
  const vth = node.vth;
  const vv = Math.max(v, vth + 0.03);
  const vf = vv / Math.pow(vv - vth, 1.3) / (node.vNominal / Math.pow(node.vNominal - vth, 1.3));
  const gate = node.gateDelayPs * vf * (1 + 0.0012 * (tempC - 25));
  const levels = 110 / Math.max(3, depth) + 3 + 2.5 * Math.log2(Math.max(1, issue));
  const fGHz = 1000 / (levels * gate + 30);
  const dyn = 0.25 * node.switchNjPerUnit * v * v * fGHz * 1.12;
  const leak = node.leakWPerUnit * Math.pow(v / node.vNominal, 2) * Math.pow(2, (tempC - 25) / node.leakDoublingC);
  return { watts: node.density * (dyn + leak), fGHz };
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Generate a rival's chip for this month. Candidate plans (node, voltage, die size, logic
 * fill) come from planDie; each is built and checked on the classic game benchmark with
 * the real simulator, and the first that runs without cooking itself is kept. If none
 * does, the plan is shrunk until it does (or the best-scoring attempt is used).
 */
export function rivalDesign(rival: Rival, month: number, tech: TechCatalog, seed: number): GpuDesign {
  const a = (ARCHETYPES as string[]).includes(rival.archetype) ? (rival.archetype as Archetype) : 'fixed';
  const tr = TRAITS[a];
  const t = eraT(month);
  const pre = makeRng(seedFor(seed, 'plan', rival.id, month, rival.generation));
  const cooler = tech.coolers[coolerAt(month, tr.coolerOffset)];
  const plans = planDie(tech, month, a, cooler, depthFor(a, t), issueFor(a, t), jitter(pre, 1, 0.03));
  const ctx = { tech, swBudget: 0.5, maturity: 0.5, seed };
  const healthy = (d: GpuDesign) => {
    const r = evaluate(d, WORKLOAD_BY_ID.raster, ctx);
    const ok = r.valid && r.peakTempC <= MAX_SAFE_TEMP && r.throttle < 0.1 && warrantyFailureRate(d, r, tech) <= MAX_FAILURE;
    return { ok, score: r.score };
  };
  // The two most promising plans as drawn; the better healthy one wins.
  let best: { design: GpuDesign; score: number } | null = null;
  let fallback: { design: GpuDesign; score: number } | null = null;
  for (const p of plans.slice(0, 2)) {
    const design = buildDesign(rival, month, tech, seed, p);
    const h = healthy(design);
    if (h.ok && (!best || h.score > best.score)) best = { design, score: h.score };
    if (!fallback || h.score > fallback.score) fallback = { design, score: h.score };
  }
  if (best) return best.design;
  // Nothing healthy: shrink the die, thin the logic and back off the voltage until it is.
  for (const p of plans.slice(0, 2)) {
    let q = p;
    for (let i = 0; i < 3; i++) {
      // First back off the voltage, then shrink the die and thin the logic.
      q = i === 0
        ? { ...q, voltage: Number((q.voltage * 0.95).toFixed(3)) }
        : { ...q, side: q.side * 0.85, fill: Math.max(0.3, q.fill * 0.8) };
      const design = buildDesign(rival, month, tech, seed, q);
      if (healthy(design).ok) return design;
    }
  }
  return fallback!.design;
}

const MAX_FAILURE = 0.06;
const MAX_SAFE_TEMP = 98;

const depthFor = (a: Archetype, t: number) => ({ brute: 6 + 8 * t, frugal: 4 + 4 * t, fixed: 5 + 6 * t, cachey: 5 + 5 * t })[a];
const issueFor = (a: Archetype, t: number) => ({ brute: 1 + 1.5 * t, frugal: 1 + 0.5 * t, fixed: 1 + t, cachey: 1.6 + 3 * t })[a];

function buildDesign(rival: Rival, month: number, tech: TechCatalog, seed: number, plan: DiePlan): GpuDesign {
  const a = (ARCHETYPES as string[]).includes(rival.archetype) ? (rival.archetype as Archetype) : 'fixed';
  const tr = TRAITS[a];
  const rng = makeRng(seedFor(seed, 'design', rival.id, month, rival.generation));
  const t = eraT(month);

  const memory = memoryAt(month, a);
  const mem = tech.memories[memory];
  const coolerId = coolerAt(month, tr.coolerOffset);
  const depthBase = depthFor(a, t);
  const issueBase = issueFor(a, t);
  const nodeId = plan.nodeId;
  const voltage = plan.voltage;
  const fill = plan.fill;

  // ---- Die and grid plan -------------------------------------------------------------
  const side = plan.side + rng.int(-1, 1);
  const W = clampN(Math.round(side), 8, MAX_DIE);
  const H = clampN(Math.round(side * jitter(rng, 1, 0.05)), 8, MAX_DIE);
  const bandH = 2;
  const halfTop = Math.floor((H - bandH) / 2);
  const halfBot = H - bandH - halfTop;
  const bandY = halfTop;
  const fns = fixedFns(a, month);
  const powerCount = clampN(Math.round(W / 12), 1, 2);
  const l2Rows = Math.min(tr.l2Rows, Math.max(1, Math.min(halfTop, halfBot) - 3));
  const clusterRows = Math.min(halfTop, halfBot) - 1 - l2Rows;
  // Per cluster slot: the compute block and its L1 if any. The first slot of each
  // half-slice also carries a fixed-function engine when the archetype uses them.
  const perCluster = 1 + (tr.l1 ? 1 : 0);
  const fixedPerHalf = fns.length > 0 ? 1 : 0;
  // Per half-slice: memctl, L2, local power; plus k cluster slots.
  const blockCount = (ss: number, kk: number) => {
    const routers = 2 * ss * (kk + fixedPerHalf) > 6 ? ss : 0;
    return 2 * ss * (3 + kk * perCluster + fixedPerHalf) + routers + 2 + powerCount;
  };
  // Choose slices and clusters per half-slice so the block budget holds.
  let S = clampN(Math.round(W / 7), 2, 4);
  let k = clampN(Math.floor(clusterRows / 2), 1, 3);
  while (blockCount(S, k) > MAX_BLOCKS && (k > 1 || S > 2)) {
    if (k > 1) k--;
    else S--;
  }
  const useRouters = 2 * S * (k + fixedPerHalf) > 6;
  const sliceX: number[] = [];
  const sliceW: number[] = [];
  {
    let x = 0;
    for (let i = 0; i < S; i++) {
      const w = Math.floor(W / S) + (i < W % S ? 1 : 0);
      sliceX.push(x);
      sliceW.push(w);
      x += w;
    }
  }

  const blocks: Block[] = [];
  const links: Link[] = [];
  const link = (x: string, y: string, lanes: number) =>
    links.push({ a: x, b: y, lanes: clampN(Math.round(lanes), 1, 64), medium: 'metal' });

  // ---- Central band --------------------------------------------------------------------
  const free = new Array<boolean>(W).fill(true);
  const take = (x: number, w: number) => {
    for (let i = x; i < x + w; i++) free[i] = false;
  };
  const nearestFree = (target: number, w: number): number => {
    let best = -1;
    let bd = Infinity;
    for (let x = 0; x + w <= W; x++) {
      let ok = true;
      for (let i = x; i < x + w; i++) ok = ok && free[i];
      if (!ok) continue;
      const d = Math.abs(x + w / 2 - target);
      if (d < bd) {
        bd = d;
        best = x;
      }
    }
    return best;
  };
  const cx = Math.floor(W / 2);
  const schedW = W >= 16 ? 3 : 2;
  const schedX = cx - Math.floor(schedW / 2) - 1;
  const policy = schedulerPolicy(a, t);
  blocks.push({
    id: 'sched',
    kind: 'scheduler',
    x: schedX,
    y: bandY,
    w: schedW,
    h: bandH,
    policy,
    queueDepth: clampN(Math.round(jitter(rng, 16 + 112 * t)), 8, 256),
  });
  take(schedX, schedW);
  const clockTech = a === 'frugal' && t > 0.5 ? 'resonant' : a === 'cachey' && t > 0.3 ? 'mesh' : 'htree';
  const clkX = schedX + schedW;
  blocks.push({ id: 'clk', kind: 'clock', x: clkX, y: bandY, w: 1, h: 1, tech: clockTech, targetGHz: null });
  take(clkX, 1);

  const routerIds: string[] = [];
  if (useRouters) {
    for (let s = 0; s < S; s++) {
      const x = nearestFree(sliceX[s] + sliceW[s] / 2, 1);
      if (x < 0) continue;
      take(x, 1);
      const id = `rt${s}`;
      blocks.push({
        id,
        kind: 'router',
        x,
        y: bandY,
        w: 1,
        h: bandH,
        arbitration: a === 'cachey' ? 'priority' : 'roundrobin',
        bufferDepth: clampN(Math.round(jitter(rng, 4 + 8 * t)), 1, 32),
      });
      routerIds[s] = id;
      link(id, 'sched', 4 + 4 * t);
    }
  }
  for (let p = 0; p < powerCount; p++) {
    const target = ((p + 0.5) * W) / powerCount;
    let x = nearestFree(target, 2);
    let w = 2;
    if (x < 0) {
      x = nearestFree(target, 1);
      w = 1;
    }
    if (x < 0) break;
    take(x, w);
    blocks.push({ id: `pwr${p}`, kind: 'power', x, y: bandY, w, h: bandH, voltage });
  }
  // Leftover band cells: extra power delivery where it fits (no extra block if over budget).

  // ---- Slices ----------------------------------------------------------------------------
  const unitsBase = (): ComputeBlock['units'] => {
    switch (a) {
      case 'brute':
        return { alu: 2, fp: 3, vec: 2 + 3 * t, tex: 3, bp: 0.3 + 0.7 * t };
      case 'frugal':
        return { alu: 2, fp: 3, vec: 1, tex: 2.5, bp: 0.3 + 0.3 * t };
      case 'fixed':
        return { alu: 2, fp: 3, vec: 1.5 + t, tex: 1.5, bp: 0.4 + 0.6 * t };
      case 'cachey':
        return { alu: 2.5, fp: 3, vec: 1.5 + t, tex: 2.5, bp: 1 + t };
    }
  };
  const lanesBase = 6 + 18 * t;
  const memW = (w: number) => {
    const per = mem.stacked ? 2 : Math.max(1, mem.edgeCellsPerChannel);
    const want = Math.max(per, Math.round(w * tr.memEdge));
    return clampN(want - (want % per), per, w);
  };

  let slotIndex = 0;
  let execCount = 0;
  for (let s = 0; s < S; s++) {
    for (let half = 0; half < 2; half++) {
      const top = half === 0;
      const hh = top ? halfTop : halfBot;
      const x0 = sliceX[s];
      const sw = sliceW[s];
      // Rows counted from the die edge inward.
      const rowY = (fromEdge: number, h: number) => (top ? fromEdge : H - fromEdge - h);
      const tag = `${s}${top ? 't' : 'b'}`;

      const mw = memW(sw);
      const mx = x0 + Math.floor((sw - mw) / 2);
      const mcId = `mc${tag}`;
      blocks.push({ id: mcId, kind: 'memctl', x: mx, y: rowY(0, 1), w: mw, h: 1 });

      const l2Id = `l2${tag}`;
      // Local power delivery beside the L2 slice (alternating sides) spreads supply current
      // across the die so no grid edge carries too much (electromigration).
      const pw = sw >= 6 ? 2 : 1;
      const pwLeft = (s + half) % 2 === 0;
      blocks.push({
        id: `pw${tag}`,
        kind: 'power',
        x: pwLeft ? x0 : x0 + sw - pw,
        y: rowY(1, l2Rows),
        w: pw,
        h: l2Rows,
        voltage,
      });
      const l2: CacheBlock = {
        id: l2Id,
        kind: 'cache',
        x: x0 + (pwLeft ? pw : 0),
        y: rowY(1, l2Rows),
        w: sw - pw,
        h: l2Rows,
        assoc: a === 'cachey' ? 8 : a === 'frugal' ? 2 : 4,
        lineBytes: a === 'brute' ? 128 : 64,
        cell: a === 'cachey' && t > 0.4 ? 'edram' : 'sram',
      };
      blocks.push(l2);
      link(mcId, l2Id, lanesBase * (a === 'brute' ? 1.5 : 1));

      const rows = hh - 1 - l2Rows;
      const kk = Math.min(k, rows);
      for (let c = 0; c < kk; c++) {
        const ch = Math.floor(rows / kk) + (c < rows % kk ? 1 : 0);
        const before = c * Math.floor(rows / kk) + Math.min(c, rows % kk);
        const slot: Rect = { x: x0, y: rowY(1 + l2Rows + before, ch), w: sw, h: ch };
        const id = `cu${tag}${c}`;
        let cxs = slot.x;
        let cws = slot.w;
        let memSide = l2Id;
        if (tr.l1 && cws >= 4) {
          const lw = cws >= 7 ? 2 : 1;
          const l1Id = `l1${tag}${c}`;
          blocks.push({
            id: l1Id,
            kind: 'cache',
            x: cxs,
            y: slot.y,
            w: lw,
            h: slot.h,
            assoc: 4,
            lineBytes: 64,
            cell: 'fast-sram',
          });
          link(l2Id, l1Id, lanesBase);
          memSide = l1Id;
          cxs += lw;
          cws -= lw;
        }
        const fn = fns.length > 0 && c === 0 ? fns[slotIndex++ % fns.length] : undefined;
        if (fn && cws >= 3) {
          const share = (fn === 'rt' || fn === 'mat' ? 0.45 : 0.3) * Math.min(1, 0.6 + 4 * t);
          const fw = Math.max(1, Math.round(cws * share * Math.sqrt(fill)));
          const fid = `ff${tag}${c}`;
          blocks.push({
            id: fid,
            kind: 'fixed',
            x: cxs + cws - fw,
            y: slot.y,
            w: fw,
            h: slot.h,
            fn,
            pipelineDepth: clampN(Math.round(jitter(rng, 4 + 6 * t)), 2, 16),
          });
          link(l2Id, fid, lanesBase);
          link(useRouters ? routerIds[s] ?? 'sched' : 'sched', fid, 2);
          execCount++;
          cws -= fw;
        }
        const ub = unitsBase();
        const units = {
          alu: jitter(rng, ub.alu),
          fp: jitter(rng, ub.fp),
          vec: jitter(rng, ub.vec),
          tex: jitter(rng, ub.tex),
          bp: jitter(rng, ub.bp),
        };
        // Dark silicon: leave part of the slot empty when the node runs too hot to fill it.
        const cw = fill < 1 ? clampN(Math.round(cws * fill), Math.min(2, cws), cws) : cws;
        blocks.push({
          id,
          kind: 'compute',
          x: cxs + Math.floor((cws - cw) / 2),
          y: slot.y,
          w: cw,
          h: slot.h,
          pipelineDepth: clampN(Math.round(jitter(rng, depthBase)), 3, 24),
          issueWidth: clampN(Math.round(jitter(rng, issueBase, 0.2)), 1, 8),
          units,
        });
        link(memSide, id, lanesBase);
        link(useRouters ? routerIds[s] ?? 'sched' : 'sched', id, 2);
        execCount++;
      }
    }
  }

  const softFocus = {
    shader: jitter(rng, 1, 0.5),
    batch: jitter(rng, a === 'brute' ? 1.3 : 0.8, 0.5),
    hints: jitter(rng, a === 'fixed' ? 1.5 : 1, 0.5),
    locality: jitter(rng, a === 'cachey' ? 1.5 : 1, 0.5),
  };

  const design: GpuDesign = {
    name: `${rival.name} ${modelName(rival, month)}`,
    dieW: W,
    dieH: H,
    blocks,
    links,
    pkg: {
      node: nodeId,
      memory,
      memoryGB: Number((memoryGBAt(month) * tr.memScale * jitter(rng, 1, 0.1)).toPrecision(3)),
      cooler: coolerId,
      vrmPhases: clampN(Math.round((a === 'brute' ? 6 : 4) + 12 * t * (a === 'frugal' ? 0.5 : 1)), 2, 24),
      guardband: Number(clampN(jitter(rng, tr.guardband, 0.2), 0, 0.3).toFixed(3)),
      cacheRedundancy: Number((0.03 + 0.07 * Math.min(1, t)).toFixed(3)),
    },
    software: { focus: softFocus },
  };
  void execCount;
  return design;
}

const MODEL_WORDS: Record<Archetype, string> = {
  brute: 'Colossus',
  frugal: 'Breeze',
  fixed: 'Etch',
  cachey: 'Prism',
};

function modelName(rival: Rival, month: number): string {
  const a = (rival.archetype as Archetype) in MODEL_WORDS ? (rival.archetype as Archetype) : 'fixed';
  const num = (rival.generation + 1) * 100 + (month % 7) * 10;
  return `${MODEL_WORDS[a]} ${num}`;
}

// ---------------------------------------------------------------------------
// Monthly tick
// ---------------------------------------------------------------------------

/** Rival software budget and driver maturity at a given generation (1 = first chip). */
export function rivalSoftware(generation: number): { swBudget: number; maturity: number } {
  return {
    swBudget: Math.min(0.95, 0.3 + 0.05 * generation),
    maturity: Math.min(0.95, 0.4 + 0.06 * generation),
  };
}

/** Round a price to a retail-looking figure ending in 9. */
function retailPrice(p: number): number {
  if (p < 100) return Math.max(9, Math.round(p / 10) * 10 - 1);
  if (p < 1000) return Math.round(p / 10) * 10 - 1;
  return Math.round(p / 100) * 100 - 1;
}

export function rivalTick(
  state: GameState,
  tech: TechCatalog,
): { products: Product[]; rivals: Rival[]; news: NewsItem[] } {
  const products: Product[] = [];
  const news: NewsItem[] = [];
  const month = state.month;
  const rivals = state.rivals.map((r) => {
    if (month < r.nextLaunchMonth) return { ...r };
    const generation = r.generation + 1;
    const next: Rival = { ...r, generation };
    const rng = makeRng(seedFor(state.seed, 'launch', r.id, month, generation));
    // The design for generation g is drawn with the rival's previous generation count.
    const design = rivalDesign(r, month, tech, state.seed);
    const sw = rivalSoftware(generation);
    const spec = computeSpec(design, tech, { ...sw, seed: seedFor(state.seed, 'spec', r.id, generation) });
    const tr = traitsOf(r.archetype);
    const price = retailPrice(spec.unitCost * jitter(rng, tr.margin, 0.08));
    const id = `${r.id}-g${generation}`;
    products.push({
      id,
      owner: r.id,
      name: design.name,
      design,
      status: 'selling',
      orderedMonth: month,
      readyMonth: month,
      launchMonth: month,
      price,
      monthlyBuild: 0,
      inventory: 0,
      spec,
      unitsSold: 0,
      revenue: 0,
      lastSales: {},
    });
    next.nextLaunchMonth = month + rng.int(10, 20);
    const best = Object.entries(spec.scores).sort((x, y) => y[1] - x[1])[0];
    news.push({
      month,
      tone: 'neutral',
      text: `${r.name} launches the ${design.name} at $${price}${best ? `, strongest in ${best[0]}` : ''}.`,
    });
    return next;
  });
  return { products, rivals, news };
}

/** True when a generated design passes structural validation. Exposed for tests/tools. */
export function isValidDesign(design: GpuDesign, tech: TechCatalog): boolean {
  return analyzeLayout(design, tech).valid;
}

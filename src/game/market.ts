/**
 * The market: who buys what each month.
 *
 * Each segment's monthly demand is split over every product on sale by a logit share of
 * appeal, against an outside option ("buy nothing / keep the old card"). Appeal is
 * exp(utility); utility adds up how the product compares with the best on sale per
 * benchmark (log scale), its price against the segment's budget, its power draw against
 * what the segment tolerates, its warranty failure rate, its driver compatibility, its
 * owner's reputation and its age. Pure and deterministic: nothing here mutates state.
 */
import type { GameState, MarketSegment, MonthSales, Product } from './types';

/** Workload ids used as benchmarks. */
export const BENCHMARKS = ['raster', 'raytrace', 'compute', 'matrix', 'esports', 'mobile', 'workstation'] as const;

const w = (m: Partial<Record<(typeof BENCHMARKS)[number], number>>): Record<string, number> => {
  const out: Record<string, number> = {};
  let sum = 0;
  for (const b of BENCHMARKS) sum += m[b] ?? 0;
  for (const b of BENCHMARKS) out[b] = (m[b] ?? 0) / (sum || 1);
  return out;
};

export const SEGMENTS: MarketSegment[] = [
  {
    id: 'oem',
    name: 'OEM & office',
    description: 'Office PCs and prebuilt boxes. Buyers want it cheap, cool and working; performance barely registers.',
    baseUnits: 500_000,
    growth: 0.02,
    benchmarkWeights: w({ raster: 0.5, esports: 0.2, mobile: 0.2, workstation: 0.1 }),
    budget: 120,
    budgetGrowth: 0.045,
    priceSensitivity: 0.95,
    powerSensitivity: 0.6,
    reliabilitySensitivity: 0.8,
    compatibilitySensitivity: 0.9,
    powerComfortW: 15,
    powerGrowth: 0.03,
  },
  {
    id: 'budget',
    name: 'Budget gamers',
    description: 'Mainstream players buying the best frames per dollar they can find. Price-driven, but they notice speed.',
    baseUnits: 250_000,
    growth: 0.06,
    benchmarkWeights: w({ raster: 0.65, esports: 0.25, compute: 0.05, workstation: 0.05 }),
    budget: 180,
    budgetGrowth: 0.045,
    priceSensitivity: 0.75,
    powerSensitivity: 0.4,
    reliabilitySensitivity: 0.5,
    compatibilitySensitivity: 0.8,
    powerComfortW: 30,
    powerGrowth: 0.06,
  },
  {
    id: 'enthusiast',
    name: 'Enthusiast gamers',
    description: 'They read every review and buy the fastest card going. Price matters little, power less.',
    baseUnits: 50_000,
    growth: 0.08,
    benchmarkWeights: w({ raster: 0.75, esports: 0.1, compute: 0.1, workstation: 0.05 }),
    budget: 450,
    budgetGrowth: 0.05,
    priceSensitivity: 0.3,
    powerSensitivity: 0.15,
    reliabilitySensitivity: 0.4,
    compatibilitySensitivity: 0.6,
    powerComfortW: 60,
    powerGrowth: 0.09,
  },
  {
    id: 'esports',
    name: 'Esports & competitive',
    description: 'Competitive players chasing frame rate and consistent frame times on small scenes. A small crowd that grows fast.',
    baseUnits: 25_000,
    growth: 0.1,
    benchmarkWeights: w({ esports: 0.75, raster: 0.25 }),
    budget: 300,
    budgetGrowth: 0.04,
    priceSensitivity: 0.5,
    powerSensitivity: 0.25,
    reliabilitySensitivity: 0.5,
    compatibilitySensitivity: 0.9,
    powerComfortW: 50,
    powerGrowth: 0.07,
  },
  {
    id: 'workstation',
    name: 'Workstation & creative',
    description: 'Studios and engineers: versatile performance across rendering, simulation and encoding, rock-solid drivers, and no failures.',
    baseUnits: 15_000,
    growth: 0.06,
    benchmarkWeights: w({ workstation: 0.6, compute: 0.2, raster: 0.1, raytrace: 0.1 }),
    budget: 1200,
    budgetGrowth: 0.03,
    priceSensitivity: 0.2,
    powerSensitivity: 0.2,
    reliabilitySensitivity: 0.9,
    compatibilitySensitivity: 1,
    powerComfortW: 80,
    powerGrowth: 0.07,
  },
  {
    id: 'hpc',
    name: 'HPC & scientific',
    description: 'Labs and supercomputer builders buying vector throughput by the rack. They pay well but count every watt.',
    baseUnits: 2_000,
    growth: 0.18,
    benchmarkWeights: w({ compute: 0.7, matrix: 0.15, workstation: 0.15 }),
    budget: 2500,
    budgetGrowth: 0.04,
    priceSensitivity: 0.15,
    powerSensitivity: 0.35,
    reliabilitySensitivity: 0.9,
    compatibilitySensitivity: 0.5,
    powerComfortW: 100,
    powerGrowth: 0.08,
  },
  {
    id: 'ai',
    name: 'AI & datacentre',
    description: 'Neural-network training clusters. A curiosity until the early 2010s, then the most valuable market there is.',
    baseUnits: 300,
    growth: 0.05,
    benchmarkWeights: w({ matrix: 0.8, compute: 0.2 }),
    budget: 3000,
    budgetGrowth: 0.08,
    priceSensitivity: 0.1,
    powerSensitivity: 0.4,
    reliabilitySensitivity: 0.8,
    compatibilitySensitivity: 0.4,
    powerComfortW: 150,
    powerGrowth: 0.1,
  },
  {
    id: 'mobile',
    name: 'Mobile & embedded',
    description: 'Handhelds, laptops and set-top boxes. Strict power limits come first; anything that runs hot is not even considered.',
    baseUnits: 80_000,
    growth: 0.12,
    benchmarkWeights: w({ mobile: 0.8, raster: 0.2 }),
    budget: 110,
    budgetGrowth: 0.035,
    priceSensitivity: 0.7,
    powerSensitivity: 1,
    reliabilitySensitivity: 0.6,
    compatibilitySensitivity: 0.7,
    powerComfortW: 8,
    powerGrowth: 0.04,
  },
];

export const SEGMENT_BY_ID: Record<string, MarketSegment> = Object.fromEntries(SEGMENTS.map((s) => [s.id, s]));

// ---------------------------------------------------------------------------
// Time-varying tastes and demand
// ---------------------------------------------------------------------------

/**
 * Taste shifts. Each entry moves a share of the segment's weight onto one benchmark,
 * ramping linearly between two months (the rest of the weights shrink proportionally):
 *
 *   enthusiast   raytrace  0% before 2018 (month 240) -> 30% by 2024 (month 312)
 *   budget       raytrace  0% before 2020 (month 264) -> 15% by 2027 (month 348)
 *   esports      raytrace  0% before 2022 (month 288) ->  5% by 2028 (month 360)
 *   workstation  raytrace 10% in 2014 (month 192)     -> 25% by 2022 (month 288)
 *   workstation  matrix    0% before 2016 (month 216) -> 10% by 2024 (month 312)
 *   hpc          matrix   15% in 2012 (month 168)     -> 40% by 2022 (month 288)
 */
export const WEIGHT_SHIFTS: { segment: string; bench: string; from: number; to: number; startShare: number; endShare: number }[] = [
  { segment: 'enthusiast', bench: 'raytrace', from: 240, to: 312, startShare: 0, endShare: 0.3 },
  { segment: 'budget', bench: 'raytrace', from: 264, to: 348, startShare: 0, endShare: 0.15 },
  { segment: 'esports', bench: 'raytrace', from: 288, to: 360, startShare: 0, endShare: 0.05 },
  { segment: 'workstation', bench: 'raytrace', from: 192, to: 288, startShare: 0.1, endShare: 0.25 },
  { segment: 'workstation', bench: 'matrix', from: 216, to: 312, startShare: 0, endShare: 0.1 },
  { segment: 'hpc', bench: 'matrix', from: 168, to: 288, startShare: 0.15, endShare: 0.4 },
];

/** A segment's benchmark weights in a given month (see WEIGHT_SHIFTS). Sums to 1. */
export function segmentWeightsAt(segment: MarketSegment, month: number): Record<string, number> {
  const out: Record<string, number> = { ...segment.benchmarkWeights };
  for (const s of WEIGHT_SHIFTS) {
    if (s.segment !== segment.id) continue;
    const k = Math.min(1, Math.max(0, (month - s.from) / Math.max(1, s.to - s.from)));
    const target = s.startShare + (s.endShare - s.startShare) * k;
    const current = out[s.bench] ?? 0;
    const rest = 1 - current;
    for (const b of Object.keys(out)) {
      if (b === s.bench) continue;
      out[b] = rest > 0 ? (out[b] * (1 - target)) / rest : 0;
    }
    out[s.bench] = target;
  }
  return out;
}

/**
 * Yearly growth overrides by segment: from each listed month on, the growth rate changes.
 * AI/datacentre: +5%/yr until 2012, explosive (x1.6/yr) to 2024, then +15%/yr.
 * HPC levels off to +6%/yr after 2015.
 */
const GROWTH_SCHEDULE: Record<string, { from: number; growth: number }[]> = {
  ai: [
    { from: 168, growth: 0.6 },
    { from: 312, growth: 0.15 },
  ],
  hpc: [{ from: 204, growth: 0.06 }],
};

/** Demand multiplier from month 0 to `month`, compounding yearly growth (continuously). */
function growthFactor(segment: MarketSegment, month: number): number {
  const sched = GROWTH_SCHEDULE[segment.id] ?? [];
  let factor = 1;
  let rate = segment.growth;
  let t = 0;
  for (const step of sched) {
    if (month <= step.from) break;
    factor *= Math.pow(1 + rate, (step.from - t) / 12);
    t = step.from;
    rate = step.growth;
  }
  return factor * Math.pow(1 + rate, (Math.max(0, month) - t) / 12);
}

/** Units the segment wants to buy this month. Mild seasonality peaks in November/December. */
export function segmentDemand(segment: MarketSegment, month: number): number {
  const season = 1 + 0.15 * Math.cos((2 * Math.PI * ((month % 12) - 10.5)) / 12);
  return segment.baseUnits * growthFactor(segment, month) * season;
}

export function segmentBudget(segment: MarketSegment, month: number): number {
  return segment.budget * Math.pow(1 + segment.budgetGrowth, Math.max(0, month) / 12);
}

export function segmentPowerComfort(segment: MarketSegment, month: number): number {
  return segment.powerComfortW * Math.pow(1 + segment.powerGrowth, Math.max(0, month) / 12);
}

// ---------------------------------------------------------------------------
// Appeal
// ---------------------------------------------------------------------------

/** Utility of the outside option (buy nothing). A product at utility 0 sells to ~60%. */
export const OUTSIDE_UTILITY = -0.4;
/** Utility lost per month on sale. */
const STALENESS_PER_MONTH = 0.025;

export interface AppealContext {
  /** Best score per benchmark among products currently on sale. */
  bestScores: Record<string, number>;
  /** 0..100 */
  ownerReputation: number;
}

/**
 * Utility of a product to a segment (log appeal). Zero is "as fast as the best on sale,
 * at budget, at the comfortable power draw, reliable, mature drivers, average maker".
 */
export function productUtility(product: Product, segment: MarketSegment, month: number, context: AppealContext): number {
  const spec = product.spec;
  const weights = segmentWeightsAt(segment, month);

  // Performance against the best on sale, in doublings: 2x slower costs `perfK` utility.
  const perfK = 1.2 + 2.6 * (1 - segment.priceSensitivity);
  let perf = 0;
  let any = 0;
  for (const [b, wt] of Object.entries(weights)) {
    if (wt <= 0) continue;
    const best = context.bestScores[b] ?? 0;
    if (!(best > 0)) continue;
    const r = Math.max(1e-4, (spec.scores[b] ?? 0) / best);
    perf += wt * Math.log2(Math.min(2, r));
    any += wt;
  }
  if (any > 0 && !(perf > -40)) return -Infinity;

  // Price against budget: cheaper helps with diminishing returns; above budget hurts
  // quadratically, so a card at 3x budget is out of the running.
  const p = Math.max(1e-3, product.price) / segmentBudget(segment, month);
  const priceU =
    p <= 1
      ? -segment.priceSensitivity * 1.5 * Math.log2(p)
      : -segment.priceSensitivity * 3 * Math.log2(p) - (0.3 + segment.priceSensitivity) * 2.5 * (p - 1) * (p - 1);

  // Power against comfort: a little credit below, a steep penalty above.
  const q = Math.max(0, spec.powerW) / segmentPowerComfort(segment, month);
  const powerU =
    q <= 1
      ? segment.powerSensitivity * 0.4 * (1 - q)
      : -segment.powerSensitivity * 4 * Math.pow(q - 1, 1.5) - segment.powerSensitivity * 1.5 * (q - 1);

  const relU = -segment.reliabilitySensitivity * 25 * Math.max(0, spec.failureRate);
  const compU = -segment.compatibilitySensitivity * 6 * (1 - Math.min(1, Math.max(0, spec.compatibility)));
  const repU = ((context.ownerReputation - 50) / 50) * 0.8;
  const age = product.launchMonth === null ? 0 : Math.max(0, month - product.launchMonth);
  const ageU = -STALENESS_PER_MONTH * age;

  return perfK * perf + priceU + powerU + relU + compU + repU + ageU;
}

/** Non-negative attractiveness of a product to a segment: exp(utility). */
export function productAppeal(
  product: Product,
  segment: MarketSegment,
  month: number,
  context: AppealContext,
): number {
  const u = productUtility(product, segment, month, context);
  if (!Number.isFinite(u)) return 0;
  return Math.exp(Math.min(30, u));
}

// ---------------------------------------------------------------------------
// Monthly sales
// ---------------------------------------------------------------------------

/** Best score per benchmark among the given products. */
export function bestScores(products: readonly Product[]): Record<string, number> {
  const best: Record<string, number> = {};
  for (const p of products) {
    for (const [b, s] of Object.entries(p.spec.scores)) {
      if (Number.isFinite(s) && s > (best[b] ?? 0)) best[b] = s;
    }
  }
  return best;
}

function ownerReputation(state: GameState, owner: string): number {
  if (owner === 'player') return state.reputation;
  return state.rivals.find((r) => r.id === owner)?.reputation ?? 50;
}

/**
 * Split every segment's demand over the products on sale. Player products cannot sell
 * more than inventory + this month's build; when capped, the shortfall is lost (buyers
 * do not wait). Rivals are assumed to build what they sell. Units are whole numbers.
 */
export function simulateMonth(state: GameState): MonthSales {
  const selling = state.products.filter((p) => p.status === 'selling');
  const best = bestScores(selling);
  const units: Record<string, Record<string, number>> = {};
  for (const p of selling) units[p.id] = {};
  const outside = Math.exp(OUTSIDE_UTILITY);

  for (const seg of SEGMENTS) {
    const demand = segmentDemand(seg, state.month);
    const appeal = selling.map((p) =>
      productAppeal(p, seg, state.month, { bestScores: best, ownerReputation: ownerReputation(state, p.owner) }),
    );
    const total = appeal.reduce((s, a) => s + a, 0) + outside;
    selling.forEach((p, i) => {
      units[p.id][seg.id] = (demand * appeal[i]) / total;
    });
  }

  // Supply caps for the player's products, then whole units.
  for (const p of selling) {
    const bySeg = units[p.id];
    let sum = 0;
    for (const v of Object.values(bySeg)) sum += v;
    let scale = 1;
    if (p.owner === 'player') {
      const cap = Math.max(0, Math.floor(p.inventory + p.monthlyBuild));
      if (sum > cap) scale = sum > 0 ? cap / sum : 0;
    }
    for (const k of Object.keys(bySeg)) bySeg[k] = Math.floor(bySeg[k] * scale);
  }
  return { units };
}

/**
 * Monthly reputation change for the player, roughly within -2..+2:
 *   + market share of units sold (break-even around 15%),
 *   + 0.3 per benchmark where a player product on sale holds the best score,
 *   - for warranty failures above 3% (weighted by units sold),
 *   - a slow fade while the player has nothing on sale.
 */
export function reputationDelta(state: GameState, sales: MonthSales): number {
  const selling = state.products.filter((p) => p.status === 'selling');
  const mine = selling.filter((p) => p.owner === 'player');
  if (mine.length === 0) return -0.2;

  let all = 0;
  let ours = 0;
  let failUnits = 0;
  for (const p of selling) {
    let n = 0;
    for (const v of Object.values(sales.units[p.id] ?? {})) n += v;
    all += n;
    if (p.owner === 'player') {
      ours += n;
      failUnits += n * p.spec.failureRate;
    }
  }
  const share = all > 0 ? ours / all : 0;
  let delta = 2 * (share - 0.15);

  const best = bestScores(selling);
  const myBest = bestScores(mine);
  for (const b of Object.keys(best)) {
    if (best[b] > 0 && (myBest[b] ?? 0) >= best[b]) delta += 0.3;
  }

  const failure = ours > 0 ? failUnits / ours : Math.max(...mine.map((p) => p.spec.failureRate));
  delta -= 20 * Math.max(0, failure - 0.03);

  return Math.max(-3, Math.min(3, delta));
}

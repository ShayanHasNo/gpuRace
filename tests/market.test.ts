import { describe, expect, it } from 'vitest';
import {
  SEGMENTS,
  SEGMENT_BY_ID,
  productAppeal,
  reputationDelta,
  segmentDemand,
  segmentWeightsAt,
  simulateMonth,
} from '../src/game/market';
import type { GameState, Product, ProductSpec } from '../src/game/types';
import { starterDesign } from '../src/sim/presets';

const BASE_SCORES = { raster: 100, raytrace: 10, compute: 50, matrix: 5, esports: 150, mobile: 300, workstation: 10 };

function product(id: string, opts: Omit<Partial<Product>, 'spec'> & { spec?: Partial<ProductSpec>; scale?: number } = {}): Product {
  const scale = opts.scale ?? 1;
  const scores: Record<string, number> = {};
  for (const [k, v] of Object.entries(BASE_SCORES)) scores[k] = v * scale;
  const spec: ProductSpec = {
    scores,
    powerW: 20,
    peakTempC: 70,
    failureRate: 0.01,
    compatibility: 0.95,
    yield: 0.8,
    unitCost: 50,
    family: 'f',
    ...opts.spec,
  };
  const { spec: _s, scale: _c, ...rest } = opts;
  return {
    id,
    owner: 'rivalA',
    name: id,
    design: starterDesign(),
    status: 'selling',
    orderedMonth: 0,
    readyMonth: 0,
    launchMonth: 0,
    price: 100,
    monthlyBuild: 1e9,
    inventory: 0,
    unitsSold: 0,
    revenue: 0,
    lastSales: {},
    ...rest,
    spec,
  };
}

function state(products: Product[], month = 0): GameState {
  return {
    version: 1,
    seed: 7,
    month,
    companyName: 'Test',
    cash: 1e6,
    reputation: 50,
    staff: { engineers: 1, researchers: 1, driverDevs: 1 },
    research: { done: [], active: null, progress: 0, queue: [] },
    features: [],
    designs: [],
    products,
    rivals: [
      { id: 'rivalA', name: 'A', philosophy: '', archetype: 'brute', reputation: 50, cash: 0, nextLaunchMonth: 99, generation: 1 },
      { id: 'rivalB', name: 'B', philosophy: '', archetype: 'frugal', reputation: 50, cash: 0, nextLaunchMonth: 99, generation: 1 },
    ],
    maturity: {},
    records: {},
    news: [],
    finance: [],
    nextId: 1,
    gameOver: false,
  };
}

const total = (units: Record<string, number> | undefined) => Object.values(units ?? {}).reduce((s, v) => s + v, 0);

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
}

describe('segments', () => {
  it('has six to eight segments with weights summing to 1 using known benchmarks', () => {
    expect(SEGMENTS.length).toBeGreaterThanOrEqual(6);
    expect(SEGMENTS.length).toBeLessThanOrEqual(8);
    const ids = ['raster', 'raytrace', 'compute', 'matrix', 'esports', 'mobile', 'workstation'];
    for (const s of SEGMENTS) {
      const sum = Object.values(s.benchmarkWeights).reduce((a, b) => a + b, 0);
      expect(sum).toBeCloseTo(1, 6);
      for (const k of Object.keys(s.benchmarkWeights)) expect(ids).toContain(k);
      for (const m of [0, 200, 300, 400]) {
        const ws = segmentWeightsAt(s, m);
        expect(Object.values(ws).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
      }
    }
  });

  it('ray tracing only matters to gamers later', () => {
    const e = SEGMENT_BY_ID.enthusiast;
    expect(segmentWeightsAt(e, 0).raytrace ?? 0).toBe(0);
    expect(segmentWeightsAt(e, 200).raytrace ?? 0).toBe(0);
    expect(segmentWeightsAt(e, 330).raytrace).toBeGreaterThan(0.2);
  });

  it('AI demand is tiny before 2012 and explodes after', () => {
    const ai = SEGMENT_BY_ID.ai;
    const at = (m: number) => segmentDemand(ai, m);
    expect(at(150)).toBeLessThan(0.01 * segmentDemand(SEGMENT_BY_ID.budget, 150));
    expect(at(300) / at(168)).toBeGreaterThan(100);
  });

  it('demand grows over the years with mild seasonality', () => {
    const b = SEGMENT_BY_ID.budget;
    expect(segmentDemand(b, 120)).toBeGreaterThan(segmentDemand(b, 0));
    const months = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((m) => segmentDemand(b, m) / Math.pow(1.06, m / 12));
    expect(Math.max(...months) / Math.min(...months)).toBeLessThan(1.5);
    expect(months[11]).toBeGreaterThan(months[5]);
  });
});

describe('appeal and sales', () => {
  const ctx = { bestScores: { ...BASE_SCORES, raster: 200, esports: 300 }, ownerReputation: 50 };

  it('cheaper wins OEM', () => {
    const cheap = product('cheap', { price: 40 });
    const pricey = product('pricey', { price: 120 });
    const s = simulateMonth(state([cheap, pricey]));
    expect(s.units.cheap.oem).toBeGreaterThan(3 * s.units.pricey.oem);
  });

  it('faster wins enthusiasts', () => {
    const fast = product('fast', { scale: 2, price: 300 });
    const slow = product('slow', { scale: 1, price: 300 });
    const s = simulateMonth(state([fast, slow]));
    expect(s.units.fast.enthusiast).toBeGreaterThan(3 * s.units.slow.enthusiast);
  });

  it('power-hungry loses mobile', () => {
    const cool = product('cool', { spec: { powerW: 4 }, price: 40 });
    const hot = product('hot', { scale: 2, spec: { powerW: 40 }, price: 40 });
    const s = simulateMonth(state([cool, hot]));
    expect(s.units.cool.mobile).toBeGreaterThan(20 * Math.max(1, s.units.hot.mobile));
    expect(productAppeal(hot, SEGMENT_BY_ID.mobile, 0, ctx)).toBeLessThan(1e-3);
  });

  it('a card priced far above budget gets ~0 appeal', () => {
    const p = product('p', { price: 3 * SEGMENT_BY_ID.enthusiast.budget, scale: 2 });
    expect(productAppeal(p, SEGMENT_BY_ID.enthusiast, 0, ctx)).toBeLessThan(0.01);
    expect(productAppeal(product('q', { price: 300, scale: 2 }), SEGMENT_BY_ID.enthusiast, 0, ctx)).toBeGreaterThan(0.3);
  });

  it('the outside option shrinks total sales when everything is overpriced', () => {
    const fair = [product('a', { price: 100 }), product('b', { price: 150, owner: 'rivalB' })];
    const gouge = [product('a', { price: 5000 }), product('b', { price: 6000, owner: 'rivalB' })];
    const sum = (st: GameState) => {
      const s = simulateMonth(st);
      return Object.values(s.units).reduce((acc, u) => acc + total(u), 0);
    };
    const fairUnits = sum(state(fair));
    const gougeUnits = sum(state(gouge));
    expect(gougeUnits).toBeLessThan(0.05 * fairUnits);
    // Even a fair market leaves some buyers on the sidelines.
    const demand = SEGMENTS.reduce((a, s) => a + segmentDemand(s, 0), 0);
    expect(fairUnits).toBeLessThan(demand);
  });

  it('a cheap efficient card and a halo card are both viable businesses', () => {
    const cheap = product('cheap', { price: 60, spec: { powerW: 12, unitCost: 30 } });
    const halo = product('halo', { scale: 2.2, price: 450, spec: { powerW: 70, unitCost: 150 }, owner: 'rivalB' });
    const s = simulateMonth(state([cheap, halo]));
    expect(s.units.halo.enthusiast).toBeGreaterThan(s.units.cheap.enthusiast);
    expect(s.units.cheap.oem).toBeGreaterThan(s.units.halo.oem);
    expect(s.units.cheap.budget).toBeGreaterThan(s.units.halo.budget);
    const profit = (p: Product) => total(s.units[p.id]) * (p.price - p.spec.unitCost);
    const pc = profit(cheap);
    const ph = profit(halo);
    expect(pc).toBeGreaterThan(0);
    expect(ph).toBeGreaterThan(0);
    expect(Math.max(pc, ph) / Math.min(pc, ph)).toBeLessThan(10);
  });

  it('specialising in one benchmark opens a niche', () => {
    const generalist = product('gen', { scale: 1.5, price: 2500 });
    const tensor = product('tensor', {
      price: 2500,
      spec: { scores: { ...BASE_SCORES, matrix: 60, compute: 60 } },
      owner: 'rivalB',
    });
    const s = simulateMonth(state([generalist, tensor], 240));
    expect(s.units.tensor.ai).toBeGreaterThan(3 * s.units.gen.ai);
    expect(s.units.gen.enthusiast).toBeGreaterThan(s.units.tensor.enthusiast);
  });

  it('no product is best for every segment', () => {
    const cheap = product('cheap', { price: 45, spec: { powerW: 5 } });
    const halo = product('halo', { scale: 2.5, price: 400, spec: { powerW: 60 } });
    const work = product('work', { scale: 1.6, price: 1100, spec: { powerW: 50, scores: { ...BASE_SCORES, workstation: 40, compute: 120 }, failureRate: 0.003 } });
    const s = simulateMonth(state([cheap, halo, work]));
    const winners = new Set(
      SEGMENTS.map((seg) => ['cheap', 'halo', 'work'].sort((a, b) => s.units[b][seg.id] - s.units[a][seg.id])[0]),
    );
    expect(winners.size).toBeGreaterThanOrEqual(3);
  });

  it('appeal decays slowly with age', () => {
    const fresh = product('fresh', { launchMonth: 100 });
    const old = product('old', { launchMonth: 70 });
    const seg = SEGMENT_BY_ID.budget;
    const a = productAppeal(fresh, seg, 100, ctx);
    const b = productAppeal(old, seg, 100, ctx);
    expect(b).toBeLessThan(a);
    expect(b).toBeGreaterThan(0.25 * a);
  });

  it('player sales respect inventory plus monthly build', () => {
    const p = product('mine', { owner: 'player', price: 60, inventory: 10, monthlyBuild: 5 });
    const s = simulateMonth(state([p, product('other', { price: 80 })]));
    expect(total(s.units.mine)).toBeLessThanOrEqual(15);
    expect(total(s.units.mine)).toBeGreaterThan(0);
    // Rivals build what they sell.
    expect(total(s.units.other)).toBeGreaterThan(1000);
    for (const v of Object.values(s.units.mine)) expect(Number.isInteger(v)).toBe(true);
  });

  it('ignores products that are not on sale', () => {
    const s = simulateMonth(state([product('a'), product('b', { status: 'discontinued' }), product('c', { status: 'tapeout' })]));
    expect(Object.keys(s.units)).toEqual(['a']);
  });

  it('is deterministic and does not mutate state', () => {
    const st = deepFreeze(state([product('a', { price: 60 }), product('b', { scale: 2, price: 300, owner: 'player', inventory: 500 })], 37));
    const s1 = simulateMonth(st);
    const s2 = simulateMonth(st);
    expect(s2).toEqual(s1);
    expect(() => reputationDelta(st, s1)).not.toThrow();
  });
});

describe('reputation', () => {
  it('rises with share and records, falls with failures', () => {
    const mine = product('mine', { owner: 'player', scale: 2, price: 90, inventory: 1e9 });
    const theirs = product('theirs', { price: 90 });
    const st = state([mine, theirs]);
    const good = reputationDelta(st, simulateMonth(st));
    expect(good).toBeGreaterThan(0);

    const flaky = product('mine', { owner: 'player', scale: 0.5, price: 90, inventory: 1e9, spec: { failureRate: 0.25 } });
    const st2 = state([flaky, theirs]);
    const bad = reputationDelta(st2, simulateMonth(st2));
    expect(bad).toBeLessThan(0);
    expect(Math.abs(good)).toBeLessThanOrEqual(3);
    expect(Math.abs(bad)).toBeLessThanOrEqual(3);
  });

  it('fades slowly with nothing on sale', () => {
    const st = state([product('theirs')]);
    const d = reputationDelta(st, simulateMonth(st));
    expect(d).toBeLessThan(0);
    expect(d).toBeGreaterThan(-1);
  });
});

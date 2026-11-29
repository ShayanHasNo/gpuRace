import { describe, expect, it } from 'vitest';
import { allocate } from '../src/sim/evaluate';
import { rng } from './helpers';

const NC = 7;

/**
 * Exact reference: maximise T subject to
 *   sum_r a[r][c] * rate[r][c] >= T * mix[c]   for every class with mix[c] > 0
 *   sum_c a[r][c] <= 1                          for every pool
 *   a >= 0
 * by dense tableau simplex with Bland's rule.
 */
function lpOptimum(rate: Float64Array, pools: number, mix: number[]): number {
  const want: number[] = [];
  for (let c = 0; c < NC; c++) if (mix[c] > 0) want.push(c);
  if (want.length === 0) return 0;
  let scale = 0;
  for (const x of rate) scale = Math.max(scale, x);
  if (scale <= 0) return 0;
  // Variables: a[r][c] for rate>0 and wanted c, then T.
  const vars: [number, number][] = [];
  for (let r = 0; r < pools; r++) for (const c of want) if (rate[r * NC + c] > 0) vars.push([r, c]);
  for (const c of want) if (!vars.some(([, cc]) => cc === c)) return 0;
  const nv = vars.length + 1;
  const tIdx = vars.length;
  const rows = want.length + pools;
  const cols = nv + rows; // structural + slack
  const tab: number[][] = [];
  for (let k = 0; k < want.length; k++) {
    const row = new Array(cols + 1).fill(0);
    want.forEach((c, j) => {
      if (j === k) row[tIdx] = mix[c];
    });
    vars.forEach(([r, c], v) => {
      if (c === want[k]) row[v] = -rate[r * NC + c] / scale;
    });
    row[nv + k] = 1;
    tab.push(row);
  }
  for (let r = 0; r < pools; r++) {
    const row = new Array(cols + 1).fill(0);
    vars.forEach(([rr], v) => {
      if (rr === r) row[v] = 1;
    });
    row[nv + want.length + r] = 1;
    row[cols] = 1;
    tab.push(row);
  }
  const obj = new Array(cols + 1).fill(0);
  obj[tIdx] = -1; // minimise -T
  const basis = Array.from({ length: rows }, (_, i) => nv + i);
  const eps = 1e-12;
  for (let guard = 0; guard < 20000; guard++) {
    let enter = -1;
    for (let j = 0; j < cols; j++) {
      if (obj[j] < -eps) {
        enter = j;
        break;
      }
    }
    if (enter < 0) break;
    let leave = -1;
    let best = Infinity;
    for (let i = 0; i < rows; i++) {
      if (tab[i][enter] > eps) {
        const ratio = tab[i][cols] / tab[i][enter];
        if (ratio < best - 1e-14 || (Math.abs(ratio - best) <= 1e-14 && basis[i] < basis[leave])) {
          best = ratio;
          leave = i;
        }
      }
    }
    if (leave < 0) throw new Error('LP unbounded');
    const pv = tab[leave][enter];
    for (let j = 0; j <= cols; j++) tab[leave][j] /= pv;
    for (let i = 0; i < rows; i++) {
      if (i === leave) continue;
      const f = tab[i][enter];
      if (f !== 0) for (let j = 0; j <= cols; j++) tab[i][j] -= f * tab[leave][j];
    }
    const f = obj[enter];
    for (let j = 0; j <= cols; j++) obj[j] -= f * tab[leave][j];
    basis[leave] = enter;
  }
  return obj[cols] * scale;
}

interface Instance {
  rate: Float64Array;
  pools: number;
  mix: number[];
}

/**
 * `sparse` is the chance that a general (non-specialist) pool cannot do a given class at all.
 * The evaluator itself only builds dense general pools plus single-class fixed pools, so the
 * default 0 is the realistic family; sparse > 0 is a stress family.
 */
function randomInstance(rand: () => number, sparse = 0): Instance {
  const pools = 1 + Math.floor(rand() * 8);
  const rate = new Float64Array(pools * NC);
  const mix = new Array<number>(NC).fill(0);
  const nWanted = 1 + Math.floor(rand() * NC);
  const order = [...Array(NC).keys()].sort(() => rand() - 0.5);
  const wanted = order.slice(0, nWanted);
  let total = 0;
  for (const c of wanted) {
    // Occasionally a tiny share.
    mix[c] = rand() < 0.2 ? 1e-4 + rand() * 1e-3 : 0.05 + rand();
    total += mix[c];
  }
  for (const c of wanted) mix[c] /= total;
  for (let r = 0; r < pools; r++) {
    const kind = rand();
    if (kind < 0.08) continue; // zero row
    const base = Math.pow(10, 7 + rand() * 4);
    if (kind < 0.3) {
      // Specialist: can do exactly one class.
      rate[r * NC + Math.floor(rand() * NC)] = base;
    } else {
      for (let c = 0; c < NC; c++) {
        if (rand() < sparse) continue;
        rate[r * NC + c] = base * Math.pow(10, -2 * rand()) * (0.3 + rand());
      }
    }
  }
  return { rate, pools, mix };
}

function solve(inst: Instance, warm = false, y = new Float64Array(NC)) {
  const out = new Float64Array(inst.pools * NC);
  const T = allocate(inst.rate, inst.pools, inst.mix, out, y, warm);
  return { T, out, y };
}

function produced(inst: Instance, out: Float64Array): number {
  let t = Infinity;
  for (let c = 0; c < NC; c++) {
    if (inst.mix[c] <= 0) continue;
    let p = 0;
    for (let r = 0; r < inst.pools; r++) p += out[r * NC + c] * inst.rate[r * NC + c];
    t = Math.min(t, p / inst.mix[c]);
  }
  return Number.isFinite(t) ? t : 0;
}

describe('allocate vs exact LP', () => {
  const N = 400;
  const rand = rng0(12345);
  const ratios: number[] = [];
  const infeasible: Instance[] = [];
  const failures: string[] = [];

  function rng0(seed: number) {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const instances = Array.from({ length: N }, () => randomInstance(rand));

  it('the reference LP itself is sane on a hand-made case', () => {
    // Two pools; pool0 does class0 at 10 and class1 at 5, pool1 does class1 at 10 only. mix 0.5/0.5.
    const rate = Float64Array.from([10, 5, 0, 0, 0, 0, 0, 0, 10, 0, 0, 0, 0, 0]);
    const mix = [0.5, 0.5, 0, 0, 0, 0, 0];
    // pool1 all to class1 (10), pool0 all to class0 (10): T = 20.
    expect(lpOptimum(rate, 2, mix)).toBeCloseTo(20, 9);
  });

  const ratioOf = new Map<number, number>();
  it('never exceeds the optimum, and the mean ratio is >= 0.995', () => {
    let over = 0;
    for (let i = 0; i < N; i++) {
      const inst = instances[i];
      const opt = lpOptimum(inst.rate, inst.pools, inst.mix);
      const { T } = solve(inst);
      expect(Number.isFinite(T) && T >= 0, `#${i}: T=${T}`).toBe(true);
      if (opt <= 0) {
        infeasible.push(inst);
        expect(T, `#${i} infeasible`).toBe(0);
        continue;
      }
      if (T > opt * (1 + 1e-6)) over++;
      ratios.push(T / opt);
      ratioOf.set(i, T / opt);
    }
    expect(over).toBe(0);
    expect(ratios.length).toBeGreaterThan(N / 2);
    const mean = ratios.reduce((s, x) => s + x, 0) / ratios.length;
    expect(mean).toBeGreaterThanOrEqual(0.995);
  });

  // FINDING: allocate() sometimes stops well short of the LP optimum even on dense pools plus
  // single-class pools (see the report). Kept as it.fails so it flips loudly when fixed.
  it.fails('the worst-case ratio is >= 0.93', () => {
    const bad: string[] = [];
    for (let i = 0; i < N; i++) {
      const inst = instances[i];
      const opt = lpOptimum(inst.rate, inst.pools, inst.mix);
      if (opt <= 0) continue;
      const r = solve(inst).T / opt;
      if (r < 0.93) bad.push(`#${i}:${r.toFixed(3)}`);
    }
    expect(bad, bad.join(' ')).toEqual([]);
  });

  it('the sample includes infeasible, single-pool, zero-row and tiny-share cases', () => {
    expect(infeasible.length).toBeGreaterThan(0);
    expect(instances.some((x) => x.pools === 1)).toBe(true);
    expect(instances.some((x) => Array.from({ length: x.pools }, (_, r) => x.rate.subarray(r * NC, r * NC + NC).every((v) => v === 0)).some(Boolean))).toBe(true);
    expect(instances.some((x) => x.mix.some((m) => m > 0 && m < 2e-3))).toBe(true);
  });

  it('returned allocation rows sum to at most 1 and reproduce the returned T', () => {
    for (let i = 0; i < N; i++) {
      const inst = instances[i];
      const { T, out } = solve(inst);
      for (let r = 0; r < inst.pools; r++) {
        let s = 0;
        for (let c = 0; c < NC; c++) {
          expect(out[r * NC + c]).toBeGreaterThanOrEqual(0);
          s += out[r * NC + c];
        }
        expect(s, `#${i} row ${r}`).toBeLessThanOrEqual(1 + 1e-9);
      }
      const t2 = produced(inst, out);
      if (T === 0) expect(t2, `#${i}`).toBeLessThanOrEqual(1e-9 * Math.max(1, ...inst.rate));
      else expect(Math.abs(t2 - T) / T, `#${i} T=${T} reproduced=${t2}`).toBeLessThan(1e-6);
    }
  });

  it('is deterministic', () => {
    for (let i = 0; i < 60; i++) {
      const a = solve(instances[i]);
      const b = solve(instances[i]);
      expect(b.T).toBe(a.T);
      expect(Array.from(b.out)).toEqual(Array.from(a.out));
    }
  });

  it('does not depend on stale warm-start state when warm = false', () => {
    const junk = new Float64Array(NC).fill(17);
    for (let i = 0; i < 60; i++) {
      const a = solve(instances[i]);
      const b = solve(instances[i], false, junk.slice());
      expect(b.T).toBe(a.T);
    }
  });

  // FINDING: warm-starting from the prices of the *same* instance can land far from the optimum.
  it.fails('warm starts from the solved prices stay close to the cold answer', () => {
    for (let i = 0; i < 100; i++) {
      const inst = instances[i];
      const cold = solve(inst);
      if (cold.T <= 0) continue;
      const warm = solve(inst, true, cold.y.slice());
      const opt = lpOptimum(inst.rate, inst.pools, inst.mix);
      expect(warm.T, `#${i}`).toBeLessThanOrEqual(opt * (1 + 1e-6));
      expect(warm.T / opt, `#${i}`).toBeGreaterThan(0.93);
    }
  });
});

describe('allocate edge cases', () => {
  const run = (rate: number[], pools: number, mix: number[]) => {
    const inst = { rate: Float64Array.from(rate), pools, mix };
    return { inst, ...solve(inst) };
  };
  const row = (v: Partial<Record<number, number>>) => {
    const r = new Array(NC).fill(0);
    for (const [k, x] of Object.entries(v)) r[Number(k)] = x;
    return r;
  };

  it('a class nobody can produce gives 0', () => {
    const r = run([...row({ 0: 5, 1: 5 }), ...row({ 0: 3 })], 2, [0.5, 0.25, 0.25, 0, 0, 0, 0]);
    expect(r.T).toBe(0);
  });

  it('all-zero rates give 0 and do not produce NaN', () => {
    const r = run(new Array(2 * NC).fill(0), 2, [1, 0, 0, 0, 0, 0, 0]);
    expect(r.T).toBe(0);
    for (const v of r.out) expect(Number.isFinite(v)).toBe(true);
  });

  it('an all-zero mix gives 0', () => {
    expect(run(row({ 0: 5 }), 1, new Array(NC).fill(0)).T).toBe(0);
  });

  it('single-class mix: T is the sum of the pools rates for that class', () => {
    const r = run([...row({ 2: 3 }), ...row({ 2: 4, 0: 100 }), ...row({ 2: 5, 1: 9 })], 3, [0, 0, 1, 0, 0, 0, 0]);
    expect(r.T).toBeCloseTo(12, 6);
    for (let p = 0; p < 3; p++) expect(r.out[p * NC + 2]).toBeCloseTo(1, 9);
  });

  it('single pool single class', () => {
    const r = run(row({ 4: 7 }), 1, [0, 0, 0, 0, 1, 0, 0]);
    expect(r.T).toBeCloseTo(7, 9);
  });

  it('single pool, two classes: time splits so both meet the mix', () => {
    // rates 6 and 3, mix 0.5/0.5: a0*6 = a1*3, a0 + a1 = 1 -> a0 = 1/3, T = 2/0.5 = 4.
    const r = run(row({ 0: 6, 1: 3 }), 1, [0.5, 0.5, 0, 0, 0, 0, 0]);
    expect(r.T).toBeCloseTo(4, 5);
    expect(r.out[0]).toBeCloseTo(1 / 3, 4);
    expect(r.out[1]).toBeCloseTo(2 / 3, 4);
  });

  it('two specialists are used fully', () => {
    const r = run([...row({ 0: 10 }), ...row({ 3: 20 })], 2, [0.5, 0, 0, 0.5, 0, 0, 0]);
    expect(r.T).toBeCloseTo(20, 6);
  });

  it('a tiny mix share does not starve the dominant classes', () => {
    const rate = [...row({ 0: 1e9, 1: 1e8, 6: 1e7 }), ...row({ 0: 5e8, 6: 1e8 })];
    const mix = [0.7, 0.2999, 0, 0, 0, 0, 1e-4];
    const r = run(rate, 2, mix);
    expect(r.T).toBeGreaterThan(0);
    expect(produced(r.inst, r.out)).toBeCloseTo(r.T, -3);
  });

  it('scaling all rates scales T linearly', () => {
    const base = [...row({ 0: 6, 1: 3, 2: 1 }), ...row({ 1: 8, 2: 2 })];
    const mix = [0.3, 0.4, 0.3, 0, 0, 0, 0];
    const a = run(base, 2, mix).T;
    const b = run(base.map((x) => x * 1000), 2, mix).T;
    expect(b / a).toBeCloseTo(1000, 3);
  });

  it('adding a pool never lowers T (monotone in capacity)', () => {
    const r1 = run([...row({ 0: 6, 1: 3 })], 1, [0.5, 0.5, 0, 0, 0, 0, 0]);
    const r2 = run([...row({ 0: 6, 1: 3 }), ...row({ 0: 1, 1: 1 })], 2, [0.5, 0.5, 0, 0, 0, 0, 0]);
    expect(r2.T).toBeGreaterThanOrEqual(r1.T * (1 - 1e-6));
  });

  it('varies smoothly: a 0.1% rate change moves T by under 1%', () => {
    const rand = rng(77);
    for (let i = 0; i < 40; i++) {
      const inst = randomInstance(rand);
      const a = solve(inst).T;
      if (a <= 0) continue;
      const bumped = { ...inst, rate: inst.rate.map((x) => x * (1 + 0.001 * (rand() - 0.5) * 2)) };
      const b = solve(bumped).T;
      expect(Math.abs(b - a) / a, `#${i}`).toBeLessThan(0.01);
    }
  });
});

describe('allocate: general pools that cannot do every wanted class (not built by evaluate())', () => {
  // The evaluator only builds dense general pools plus single-class fixed pools, but the
  // function's contract is an LP solution for any rate matrix. These small cases have exact
  // optima that are easy to verify by hand.
  const G = 1e9;
  const make = (rows: number[][], mix: number[]) => {
    const rate = new Float64Array(rows.length * NC);
    rows.forEach((r, i) => r.forEach((v, c) => (rate[i * NC + c] = v * G)));
    const m = new Array<number>(NC).fill(0);
    mix.forEach((v, c) => (m[c] = v));
    return { rate, pools: rows.length, mix: m };
  };

  it('hand-checked: [[2,0,8],[0,3,6]] with equal thirds has optimum 6 G (x = 2: a0 = 1, a1 = 2/3, remainder to class 2)', () => {
    const inst = make([[2, 0, 8], [0, 3, 6]], [1 / 3, 1 / 3, 1 / 3]);
    expect(lpOptimum(inst.rate, inst.pools, inst.mix)).toBeCloseTo(6 * G, -3);
  });

  // FINDING: observed T = 0.59 G against an optimum of 6 G.
  it.fails('reaches >= 0.93 of the optimum on [[2,0,8],[0,3,6]]', () => {
    const inst = make([[2, 0, 8], [0, 3, 6]], [1 / 3, 1 / 3, 1 / 3]);
    expect(solve(inst).T / lpOptimum(inst.rate, inst.pools, inst.mix)).toBeGreaterThanOrEqual(0.93);
  });

  // FINDING: observed T = 2.03 G against an optimum of 12 G.
  it.fails('reaches >= 0.93 of the optimum on [[8,4,3],[7,0,10]]', () => {
    const inst = make([[8, 4, 3], [7, 0, 10]], [1 / 3, 1 / 3, 1 / 3]);
    expect(solve(inst).T / lpOptimum(inst.rate, inst.pools, inst.mix)).toBeGreaterThanOrEqual(0.93);
  });

  // FINDING: partially sparse random instances (35% zero entries) have mean ratio ~0.90 and
  // about one in six below 0.93.
  it.fails('stress family with 35% zero entries meets mean >= 0.995 and worst >= 0.93', () => {
    const rand = rng(2024);
    const rs: number[] = [];
    for (let i = 0; i < 300; i++) {
      const inst = randomInstance(rand, 0.35);
      const opt = lpOptimum(inst.rate, inst.pools, inst.mix);
      if (opt <= 0) continue;
      rs.push(solve(inst).T / opt);
    }
    expect(rs.reduce((s, x) => s + x, 0) / rs.length).toBeGreaterThanOrEqual(0.995);
    expect(Math.min(...rs)).toBeGreaterThanOrEqual(0.93);
  });
});

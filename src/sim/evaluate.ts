/**
 * The coupled performance / timing / power / thermal evaluation.
 *
 * evaluate() iterates a fixed point over: block voltages and temperatures -> timing ->
 * clocks -> memory latency along each executor's route -> work allocation -> traffic and
 * contention -> power -> heat and supply droop -> back to timing.
 *
 * There are no per-part performance stats. Every number below is a physical-style cost;
 * what a design scores comes from how those costs interact on the floorplan.
 */
import { analyzeLayout, clamp, type Layout } from './layout';
import { solvePdn } from './pdn';
import { solveThermal } from './thermal';
import type {
  BlockReport,
  Bottleneck,
  EvalContext,
  GpuDesign,
  LinkReport,
  OpClass,
  Precision,
  PowerSource,
  Report,
  SchedPolicy,
  Workload,
} from './types';
import { OP_CLASSES, SW_OPTS } from './types';

export const MODEL = {
  /** Capacity units for one issue-width-1 general lane. */
  laneUnits: 1000,
  /** Lane area grows as issueWidth^this. */
  issueAreaExp: 1.35,
  /** Capacity units per lane of a fixed-function block. */
  fixedLaneUnits: 250,
  /** Logic levels in a general op and in a fixed-function op, before pipelining. */
  logicLevels: 110,
  fixedLevels: 50,
  /** Latch overhead per stage, in logic levels, and area fraction per stage. */
  latchLevels: 3,
  latchAreaPerStage: 0.012,
  /** Junction temperature where throttling starts. */
  tjMax: 100,
  /** Miss curve: cache holding this fraction of the working set misses half the time. */
  halfMissFraction: 0.002,
  /** Bytes moved by one memory touch that has no cache behind it. */
  touchBytes: 16,
  opticalGbpsPerLane: 25,
  opticalPsPerCell: 7,
  opticalWattsPerLane: 0.03,
  /** Link switching energy per lane per cell per cycle at 1 V, relative to one logic unit. */
  linkUnitsPerLaneCell: 4,
  /** Datapath area added per extra numeric format, as a fraction. */
  formatAreaTax: 0.07,
  routerUnitsPerGbps: 25,
  cacheUnitsPerGbps: 12,
  memctlUnitsPerGbps: 10,
  /** Minimum and maximum rounds of the coupled fixed point. */
  iterations: 6,
  maxIterations: 40,
};

export type Exec = 'alu' | 'fp' | 'vec' | 'tex';
const EXEC: readonly Exec[] = ['alu', 'fp', 'vec', 'tex'];

/** Ops per lane-cycle a unit kind achieves on each op class. */
export const EFF: Record<Exec, Record<OpClass, number>> = {
  alu: { alu: 1.0, fp: 0.08, vec: 0.03, tex: 0.1, rt: 0.45, mat: 0.02, ras: 0.35 },
  fp: { alu: 0.25, fp: 1.0, vec: 0.25, tex: 0.2, rt: 0.3, mat: 0.15, ras: 0.4 },
  vec: { alu: 0.15, fp: 0.5, vec: 1.0, tex: 0.25, rt: 0.12, mat: 0.6, ras: 0.25 },
  tex: { alu: 0.02, fp: 0.05, vec: 0.03, tex: 1.0, rt: 0.02, mat: 0.02, ras: 0.05 },
};

/** How much of the workload's branch rate applies to each op class. */
export const BRANCHY: Record<OpClass, number> = { alu: 1, fp: 0.1, vec: 0.05, tex: 0.05, rt: 1.5, mat: 0.02, ras: 0.4 };

export interface PolicyTraits {
  /** Logic levels per stage of the dispatch loop. */
  levels: number;
  /** Capacity units needed to dispatch one task per cycle. */
  unitsPerTask: number;
  /** How close allocation gets to the global optimum, 0..1. */
  allocation: number;
  /** How well load is balanced under bursts, 0..1. */
  balance: number;
  /** How well worst-case frame time is protected, 0..1. */
  tail: number;
}

export const POLICY: Record<SchedPolicy, PolicyTraits> = {
  static: { levels: 10, unitsPerTask: 120000, allocation: 0.5, balance: 0.1, tail: 0.2 },
  roundrobin: { levels: 14, unitsPerTask: 160000, allocation: 0.35, balance: 0.45, tail: 0.4 },
  worksteal: { levels: 20, unitsPerTask: 320000, allocation: 0.85, balance: 0.9, tail: 0.6 },
  deadline: { levels: 28, unitsPerTask: 560000, allocation: 0.75, balance: 0.7, tail: 1.0 },
  tiled: { levels: 22, unitsPerTask: 400000, allocation: 0.65, balance: 0.5, tail: 0.4 },
};

/** Elements per vector lane relative to fp32, and storage bits, by numeric format. */
export const FORMAT_PACK: Record<Precision, number> = { fp64: 0.5, fp32: 1, fp16: 2, bf16: 2, int8: 4, int4: 8 };
export const FORMAT_BITS: Record<Precision, number> = { fp64: 64, fp32: 32, fp16: 16, bf16: 16, int8: 8, int4: 4 };

/** Miss fraction for a cache of `bytes`, log-interpolated on a measured curve. */
function missFromCurve(curve: { bytes: number; miss: number }[], bytes: number): number {
  if (bytes <= curve[0].bytes) {
    // Below the smallest measured size: head towards a certain miss at zero capacity.
    return curve[0].miss + (1 - curve[0].miss) * (1 - bytes / curve[0].bytes);
  }
  for (let i = 1; i < curve.length; i++) {
    if (bytes <= curve[i].bytes) {
      const t = Math.log(bytes / curve[i - 1].bytes) / Math.log(curve[i].bytes / curve[i - 1].bytes);
      return curve[i - 1].miss + (curve[i].miss - curve[i - 1].miss) * t;
    }
  }
  return curve[curve.length - 1].miss;
}

const NC = OP_CLASSES.length;

/**
 * Split each pool's time between op classes to maximise T subject to
 *   sum_r a[r][c] * rate[r][c] >= T * mix[c].
 *
 * Solved through its dual: find class prices p minimising sum_r max_c(p_c * rate[r][c])
 * with sum_c mix_c p_c = 1. The max is smoothed with a beta-norm, which makes each pool's
 * allocation a softmax over classes, and the smooth problem is solved by damped Newton in
 * log-price space. The result is deterministic and varies smoothly with the rates.
 * `y` holds log prices and is reused as a warm start. Returns T; allocation goes to `out`.
 */
export function allocate(
  rate: Float64Array,
  pools: number,
  mix: number[],
  out: Float64Array,
  y: Float64Array,
  warm: boolean,
): number {
  const size = pools * NC;
  if (A_lr.length < size) {
    A_lr = new Float64Array(size * 2);
    A_w = new Float64Array(size * 2);
    A_sm = new Float64Array(pools * 2);
    A_flex = new Int32Array(pools * 2);
  }
  const lr = A_lr;
  const w = A_w;
  const sm = A_sm;
  const act = A_act;
  const flex = A_flex;
  const off = A_off;
  let ca = 0;
  let scale = 0;
  for (let i = 0; i < size; i++) if (rate[i] > scale) scale = rate[i];
  out.fill(0, 0, size);
  for (let c = 0; c < NC; c++) {
    if (mix[c] <= 0) continue;
    let any = 0;
    for (let r = 0; r < pools; r++) any += rate[r * NC + c];
    if (any <= 0 || scale <= 0) return 0;
    act[ca++] = c;
  }
  if (ca === 0) return 0;

  // Pools that can only do one of the wanted classes are not a choice: fixed offsets.
  let nf = 0;
  for (let k = 0; k < ca; k++) off[k] = 0;
  for (let r = 0; r < pools; r++) {
    let only = -1;
    let n = 0;
    for (let k = 0; k < ca; k++) {
      if (rate[r * NC + act[k]] > 0) {
        only = k;
        n++;
      }
    }
    if (n === 1) {
      off[only] += rate[r * NC + act[only]] / scale;
      out[r * NC + act[only]] = 1;
    } else if (n > 1) {
      flex[nf++] = r;
    }
  }
  const offsetOnly = (): number => {
    let t = Infinity;
    for (let k = 0; k < ca; k++) t = Math.min(t, (off[k] * scale) / mix[act[k]]);
    return t;
  };
  if (nf === 0) return offsetOnly();

  for (let i = 0; i < nf; i++) {
    const base = flex[i] * NC;
    for (let k = 0; k < ca; k++) {
      const x = rate[base + act[k]];
      lr[i * NC + k] = x > 0 ? Math.log(x / scale) : -Infinity;
    }
  }
  if (!warm) for (let c = 0; c < NC; c++) y[c] = 0;

  const v = A_v;
  const vf = A_vf;
  const q = A_q;
  const g = A_g;
  const Hm = A_H;
  const d = A_d;
  const yt = A_yt;
  const m = A_M;

  // f(y) = log(S + B) - log M. Fills w (softmax allocation), sm, and when `full` v, vf, q.
  const value = (yy: Float64Array, beta: number, full: boolean): number => {
    let S = 0;
    if (full) for (let k = 0; k < ca; k++) vf[k] = 0;
    for (let i = 0; i < nf; i++) {
      const base = i * NC;
      let lmax = -Infinity;
      for (let k = 0; k < ca; k++) {
        const l = yy[act[k]] + lr[base + k];
        if (l > lmax) lmax = l;
      }
      let sum = 0;
      for (let k = 0; k < ca; k++) {
        const e = beta * (yy[act[k]] + lr[base + k] - lmax);
        const x = e > -40 ? Math.exp(e) : 0;
        w[base + k] = x;
        sum += x;
      }
      const s = Math.exp(lmax + Math.log(sum) / beta);
      sm[i] = s;
      S += s;
      for (let k = 0; k < ca; k++) {
        const x = w[base + k] / sum;
        w[base + k] = x;
        if (full) vf[k] += s * x;
      }
    }
    let M = 0;
    let B = 0;
    for (let k = 0; k < ca; k++) {
      const pk = Math.exp(yy[act[k]]);
      M += mix[act[k]] * pk;
      B += off[k] * pk;
    }
    if (full) {
      for (let k = 0; k < ca; k++) {
        const pk = Math.exp(yy[act[k]]);
        q[k] = (mix[act[k]] * pk) / M;
        v[k] = vf[k] + off[k] * pk;
      }
    }
    A_S = S + B;
    return Math.log(S + B) - Math.log(M);
  };
  // Keep prices in a sane window: a class in forced surplus wants price zero.
  const tidy = (yy: Float64Array): void => {
    let hi = -Infinity;
    for (let k = 0; k < ca; k++) if (yy[act[k]] > hi) hi = yy[act[k]];
    for (let k = 0; k < ca; k++) yy[act[k]] = Math.max(yy[act[k]] - hi, -30);
  };

  let mu = 1e-3;
  const stages = warm ? 1 : 4;
  for (let stage = 0; stage < stages; stage++) {
    const beta = warm ? 30 : stage === 0 ? 4 : stage === 1 ? 9 : stage === 2 ? 18 : 30;
    const steps = warm ? 8 : stage === stages - 1 ? 10 : 5;
    for (let it = 0; it < steps; it++) {
      const f0 = value(y, beta, true);
      const S = A_S;
      let gmax = 0;
      for (let k = 0; k < ca; k++) {
        g[k] = v[k] / S - q[k];
        // A class pinned at the price floor that still wants to go lower is settled.
        if (y[act[k]] <= -30 && g[k] > 0) g[k] = 0;
        const rel = Math.abs(g[k]) / (q[k] + 1e-15);
        if (rel > gmax) gmax = rel;
      }
      if (gmax < 1e-4) break;
      for (let i = 0; i < ca * ca; i++) Hm[i] = 0;
      for (let i = 0; i < nf; i++) {
        const coef = ((beta - 1) * sm[i]) / S;
        const base = i * NC;
        for (let k = 0; k < ca; k++) {
          const wk = w[base + k];
          if (wk < 1e-12) continue;
          const row = k * ca;
          for (let j = 0; j < ca; j++) Hm[row + j] -= coef * wk * w[base + j];
        }
      }
      for (let k = 0; k < ca; k++) {
        for (let j = 0; j < ca; j++) Hm[k * ca + j] += q[k] * q[j] - (v[k] * v[j]) / (S * S) + 1 / ca;
        Hm[k * ca + k] += v[k] / S + ((beta - 1) * vf[k]) / S - q[k];
      }
      let accepted = false;
      for (let tries = 0; tries < 8 && !accepted; tries++) {
        for (let k = 0; k < ca; k++) {
          for (let j = 0; j < ca; j++) m[k * (ca + 1) + j] = Hm[k * ca + j] + (k === j ? mu : 0);
          m[k * (ca + 1) + ca] = -g[k];
        }
        if (solveLinear(m, ca, d)) {
          let dmax = 0;
          for (let k = 0; k < ca; k++) if (Math.abs(d[k]) > dmax) dmax = Math.abs(d[k]);
          const lim = dmax > 3 ? 3 / dmax : 1;
          yt.set(y);
          for (let k = 0; k < ca; k++) yt[act[k]] += lim * d[k];
          tidy(yt);
          const f1 = value(yt, beta, false);
          if (Number.isFinite(f1) && f1 <= f0 - 1e-13) {
            y.set(yt);
            mu = Math.max(mu / 5, 1e-9);
            accepted = true;
            continue;
          }
        }
        mu *= 10;
      }
      if (!accepted) break;
    }
  }

  // Polish: the smoothed dual balances "virtual" production. Now balance what the softmax
  // allocation really produces, with a few Newton steps on the log production ratios.
  // Classes whose forced production alone already exceeds the rest are left out.
  const beta = 30;
  const prod = A_v;
  const F = A_g;
  const surplus = A_surplus;
  const measure = (yy: Float64Array): number => {
    value(yy, beta, false);
    let lo = Infinity;
    let hi = -Infinity;
    let t = Infinity;
    for (let k = 0; k < ca; k++) {
      let p = off[k];
      for (let i = 0; i < nf; i++) p += w[i * NC + k] * Math.exp(lr[i * NC + k]);
      prod[k] = p;
      const ratio = p / mix[act[k]];
      if (ratio < t) t = ratio;
      F[k] = Math.log(Math.max(ratio, 1e-300));
      if (surplus[k]) continue;
      if (F[k] < lo) lo = F[k];
      if (F[k] > hi) hi = F[k];
    }
    A_S = hi - lo;
    return t * scale;
  };
  const save = (): void => {
    A_yBest.set(y);
    for (let i = 0; i < nf; i++) {
      for (let k = 0; k < ca; k++) out[flex[i] * NC + act[k]] = w[i * NC + k];
    }
  };
  for (let k = 0; k < ca; k++) surplus[k] = 0;
  let best = measure(y);
  let nSurplus = 0;
  for (let k = 0; k < ca; k++) {
    if ((off[k] * scale) / mix[act[k]] > best * 1.02) {
      surplus[k] = 1;
      nSurplus++;
      y[act[k]] = -60;
    }
  }
  if (nSurplus > 0) best = measure(y);
  save();
  // Two strategies from the same start, keeping the better result: Newton (fast, good when
  // every class has slope) and damped least squares (survives saturated classes).
  const y0 = A_y0;
  const yBest = A_yBest;
  const sur0 = A_sur0;
  y0.set(y);
  yBest.set(y);
  sur0.set(surplus);
  const nSurplus0 = nSurplus;
  let firstSpread = Infinity;
  for (let mode = 0; mode < 2; mode++) {
  y.set(y0);
  surplus.set(sur0);
  nSurplus = nSurplus0;
  measure(y);
  let spread = A_S;
  let lambda = 1e-3;
  // The second strategy is only worth running if the first left classes unbalanced.
  if (mode === 1 && firstSpread < 1e-3) break;
  let stall = 0;
  let lastBest = best;
  let lastSpread = Infinity;
  for (let it = 0; it < (mode === 0 ? 24 : 60) && spread > 1e-6 && ca - nSurplus > 1 && stall < 14; it++) {
    stall = best > lastBest * (1 + 1e-5) || spread < lastSpread * 0.99 ? 0 : stall + 1;
    lastBest = best;
    lastSpread = spread;
    // Re-check which classes are covered by forced production alone at the current T.
    let changed = false;
    for (let k = 0; k < ca; k++) {
      const forced = (off[k] * scale) / mix[act[k]];
      if (!surplus[k] && forced > best * 1.02) {
        surplus[k] = 1;
        nSurplus++;
        y[act[k]] = -60;
        changed = true;
      } else if (surplus[k] && forced < best * 0.98) {
        let lo = 0;
        for (let j = 0; j < ca; j++) if (!surplus[j]) lo = Math.min(lo, y[act[j]]);
        surplus[k] = 0;
        nSurplus--;
        y[act[k]] = lo - 1;
        changed = true;
      }
    }
    if (changed) {
      const t = measure(y);
      spread = A_S;
      if (t > best) {
        best = t;
        save();
      }
      if (ca - nSurplus <= 1) break;
    }
    // A class nobody is producing has no gradient to follow: lift its price until it
    // ties for first choice in the pool where that costs least.
    let starved = false;
    for (let k = 0; k < ca; k++) {
      if (surplus[k] || F[k] > -40) continue;
      let gap = Infinity;
      for (let i = 0; i < nf; i++) {
        if (lr[i * NC + k] === -Infinity) continue;
        let lmax = -Infinity;
        for (let j = 0; j < ca; j++) lmax = Math.max(lmax, y[act[j]] + lr[i * NC + j]);
        gap = Math.min(gap, lmax - (y[act[k]] + lr[i * NC + k]));
      }
      if (Number.isFinite(gap)) {
        y[act[k]] += gap;
        starved = true;
      }
    }
    if (starved) {
      const t = measure(y);
      spread = A_S;
      if (t > best) {
        best = t;
        save();
      }
      continue;
    }
    let mean = 0;
    for (let k = 0; k < ca; k++) if (!surplus[k]) mean += F[k];
    mean /= ca - nSurplus;
    // Jacobian of the log production ratios with respect to log prices.
    const J = Hm;
    for (let i = 0; i < ca * ca; i++) J[i] = 0;
    for (let k = 0; k < ca; k++) {
      if (surplus[k]) continue;
      const row = k * ca;
      const pk = Math.max(prod[k], 1e-300);
      for (let i = 0; i < nf; i++) {
        const wk = w[i * NC + k];
        if (wk === 0) continue;
        const x = (beta * Math.exp(lr[i * NC + k]) * wk) / pk;
        for (let j = 0; j < ca; j++) if (!surplus[j]) J[row + j] -= x * w[i * NC + j];
        J[row + k] += x;
      }
    }
    // Levenberg-Marquardt step: (J'J + lambda I) d = -J'r. Saturated classes have empty
    // rows, so plain Newton is singular here; the damping keeps the step sane.
    let diag = 0;
    for (let a = 0; a < ca; a++) {
      let s = 0;
      for (let k = 0; k < ca; k++) s += J[k * ca + a] * J[k * ca + a];
      if (s > diag) diag = s;
    }
    if (diag <= 0) break;
    let moved = false;
    // First try a plain Newton step: fast when every class has slope.
    for (let k = 0; k < ca; k++) {
      const row = k * (ca + 1);
      for (let j = 0; j < ca; j++) m[row + j] = surplus[k] ? (j === k ? 1 : 0) : J[k * ca + j] + (surplus[j] ? 0 : 1 / ca);
      if (!surplus[k]) m[row + k] += 1e-9;
      m[row + ca] = surplus[k] ? 0 : -(F[k] - mean);
    }
    if (mode === 0 && solveLinear(m, ca, d)) {
      let dmax = 0;
      for (let k = 0; k < ca; k++) if (Math.abs(d[k]) > dmax) dmax = Math.abs(d[k]);
      let step = dmax > 4 ? 4 / dmax : 1;
      for (let tries = 0; tries < 6 && !moved; tries++) {
        yt.set(y);
        for (let k = 0; k < ca; k++) if (!surplus[k]) yt[act[k]] += step * d[k];
        const t = measure(yt);
        if (A_S < spread || t > best) {
          y.set(yt);
          spread = A_S;
          if (t > best) {
            best = t;
            save();
          }
          moved = true;
        }
        step *= 0.4;
      }
    }
    // Newton is singular or useless when a class has no slope: fall back to damped steps.
    if (!moved) measure(y);
    for (let tries = 0; mode === 1 && tries < 7 && !moved; tries++) {
      for (let a = 0; a < ca; a++) {
        for (let c = 0; c < ca; c++) {
          let s = 0;
          for (let k = 0; k < ca; k++) s += J[k * ca + a] * J[k * ca + c];
          m[a * (ca + 1) + c] = s + (a === c ? lambda * diag : 0);
        }
        let rhs = 0;
        for (let k = 0; k < ca; k++) if (!surplus[k]) rhs -= J[k * ca + a] * (F[k] - mean);
        m[a * (ca + 1) + ca] = rhs;
      }
      if (solveLinear(m, ca, d)) {
        let dmax = 0;
        for (let k = 0; k < ca; k++) if (Math.abs(d[k]) > dmax) dmax = Math.abs(d[k]);
        const lim = dmax > 0.15 ? 0.15 / dmax : 1;
        yt.set(y);
        for (let k = 0; k < ca; k++) if (!surplus[k]) yt[act[k]] += lim * d[k];
        const t = measure(yt);
        if (A_S < spread || t > best) {
          y.set(yt);
          spread = A_S;
          if (t > best) {
            best = t;
            save();
          }
          moved = true;
          lambda = Math.max(lambda / 4, 1e-8);
          break;
        }
      }
      lambda *= 8;
    }
    if (!moved) break;
    measure(y);
  }
  if (mode === 0) firstSpread = spread;
  }
  y.set(yBest);
  // Leave the warm-start prices well conditioned.
  tidy(y);
  best = Number.isFinite(best) ? Math.max(best, 0) : 0;
  if (!warm) {
    // A second pass from the solved prices cleans up the rare early stop.
    const again = new Float64Array(size);
    const t2 = allocate(rate, pools, mix, again, y, true);
    if (t2 > best) {
      best = t2;
      out.set(again.subarray(0, size));
    }
  }
  return best;
}

let A_lr = new Float64Array(64 * NC);
let A_w = new Float64Array(64 * NC);
let A_sm = new Float64Array(64);
let A_flex = new Int32Array(64);
let A_S = 0;
const A_y0 = new Float64Array(NC);
const A_yBest = new Float64Array(NC);
const A_sur0 = new Uint8Array(NC);
const A_act = new Int32Array(NC);
const A_off = new Float64Array(NC);
const A_surplus = new Uint8Array(NC);
const A_v = new Float64Array(NC);
const A_vf = new Float64Array(NC);
const A_q = new Float64Array(NC);
const A_g = new Float64Array(NC);
const A_d = new Float64Array(NC);
const A_yt = new Float64Array(NC);
const A_H = new Float64Array(NC * NC);
const A_M = new Float64Array(NC * (NC + 1));

/** Solve the n x n system stored row-major with its right-hand side in column n. */
function solveLinear(m: Float64Array, n: number, x: Float64Array): boolean {
  const s = n + 1;
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let k = col + 1; k < n; k++) if (Math.abs(m[k * s + col]) > Math.abs(m[piv * s + col])) piv = k;
    if (Math.abs(m[piv * s + col]) < 1e-14) return false;
    if (piv !== col) {
      for (let j = 0; j <= n; j++) {
        const tmp = m[col * s + j];
        m[col * s + j] = m[piv * s + j];
        m[piv * s + j] = tmp;
      }
    }
    for (let k = col + 1; k < n; k++) {
      const f = m[k * s + col] / m[col * s + col];
      if (f === 0) continue;
      for (let j = col; j <= n; j++) m[k * s + j] -= f * m[col * s + j];
    }
  }
  for (let k = n - 1; k >= 0; k--) {
    let acc = m[k * s + n];
    for (let j = k + 1; j < n; j++) acc -= m[k * s + j] * x[j];
    x[k] = acc / m[k * s + k];
  }
  return true;
}

function softMin(a: number, b: number): number {
  return Math.pow(Math.pow(a, -3) + Math.pow(b, -3), -1 / 3);
}

function emptyReport(layout: Layout, workload: Workload): Report {
  const cells = layout.design.dieW * layout.design.dieH;
  const safe = Math.max(1, Math.min(cells, 32 * 32));
  return {
    workloadId: workload.id,
    valid: false,
    issues: layout.issues,
    score: 0,
    fps: 0,
    frameTimeMs: { p50: 0, p99: 0 },
    opsPerSec: 0,
    timeSec: 0,
    peakOpsPerSec: 0,
    energyJ: 0,
    powerW: 0,
    efficiency: 0,
    peakTempC: layout.cooler.ambientC,
    throttle: 0,
    compatibility: 0,
    bottlenecks: [],
    blocks: [],
    links: [],
    overlay: {
      w: layout.design.dieW,
      h: layout.design.dieH,
      tempC: new Float32Array(safe).fill(layout.cooler.ambientC),
      powerW: new Float32Array(safe),
      voltage: new Float32Array(safe),
      congestion: new Float32Array(safe),
    },
    peakCurrentDensity: 0,
  };
}

/** Software gains per optimisation, each 0..1 with diminishing returns. */
export function softwareGains(design: GpuDesign, ctx: EvalContext): Record<string, number> {
  let total = 0;
  for (const o of SW_OPTS) total += Math.max(0, design.software.focus[o] ?? 0);
  const budget = clamp(ctx.swBudget, 0, 1) * (0.5 + 0.5 * clamp(ctx.maturity, 0, 1));
  const out: Record<string, number> = {};
  for (const o of SW_OPTS) {
    const share = total > 0 ? Math.max(0, design.software.focus[o] ?? 0) / total : 0;
    out[o] = 1 - Math.exp(-3 * share * budget);
  }
  return out;
}

export function evaluate(design: GpuDesign, workload: Workload, ctx: EvalContext, pre?: Layout): Report {
  const L = pre ?? analyzeLayout(design, ctx.tech);
  if (!L.valid) return emptyReport(L, workload);
  const { node, mem, cooler, blocks } = L;
  const n = blocks.length;
  const W = design.dieW;
  const H = design.dieH;
  const cells = W * H;
  const pkg = design.pkg;
  const guard = clamp(pkg.guardband, 0, 0.3);
  const sw = softwareGains(design, ctx);
  const mix = OP_CLASSES.map((c) => Math.max(0, workload.mix[c]));
  const taskOps = workload.taskOps * (1 + 3 * sw.batch);

  // ---- Static per-block quantities -------------------------------------------------
  const units = blocks.map((_, i) => L.area[i] * node.density);
  const capacityKB = blocks.map((b, i) => {
    if (b.kind !== 'cache') return 0;
    const cell = L.cacheCell[i]!;
    const assoc = clamp(b.assoc, 1, 16);
    return units[i] * cell.kbPerUnit * (1 - clamp(pkg.cacheRedundancy, 0, 0.2)) * (1 - 0.03 * Math.log2(assoc));
  });
  const execs = L.executors.filter((e) => L.memRoute[e] && L.schedRoute[e]);
  const schedOf = blocks.map((_, i) => {
    const r = L.schedRoute[i];
    return r ? r.nodes[r.nodes.length - 1] : -1;
  });

  // Pools: one per (compute block, unit kind) and one per fixed block.
  interface Pool {
    exec: number;
    kind: Exec | null;
    lanes: number;
  }
  const pools: Pool[] = [];
  const poolsOf: number[][] = blocks.map(() => []);
  const lanesOf = blocks.map(() => 0);
  const bpPerLane = blocks.map(() => 0);
  for (const e of execs) {
    const b = blocks[e];
    if (b.kind === 'compute') {
      const depth = clamp(b.pipelineDepth, 3, 24);
      const iw = clamp(b.issueWidth, 1, 8);
      const u = units[e] * Math.max(0.2, 1 - MODEL.latchAreaPerStage * depth);
      let wsum = 0;
      for (const k of ['alu', 'fp', 'vec', 'tex', 'bp'] as const) wsum += Math.max(0, b.units[k] ?? 0);
      if (wsum <= 0) continue;
      const laneCost = MODEL.laneUnits * Math.pow(iw, MODEL.issueAreaExp);
      for (const k of EXEC) {
        const lanes = (u * Math.max(0, b.units[k] ?? 0)) / wsum / laneCost;
        if (lanes <= 0) continue;
        poolsOf[e].push(pools.length);
        pools.push({ exec: e, kind: k, lanes });
        lanesOf[e] += lanes;
      }
      const bpUnits = (u * Math.max(0, b.units.bp ?? 0)) / wsum;
      bpPerLane[e] = lanesOf[e] > 0 ? bpUnits / lanesOf[e] : 0;
    } else if (b.kind === 'fixed') {
      const lanes = units[e] / MODEL.fixedLaneUnits;
      poolsOf[e].push(pools.length);
      pools.push({ exec: e, kind: null, lanes });
      lanesOf[e] = lanes;
    }
  }
  const P = pools.length;
  // Numeric format handling per executor: packing gain if native, conversion loss if not,
  // and an area tax for every extra format the datapath carries.
  const precision: Precision = workload.precision ?? 'fp32';
  const formatFactor = blocks.map((b) => {
    if (b.kind !== 'compute' && !(b.kind === 'fixed' && b.fn === 'mat')) return 1;
    const formats = b.formats && b.formats.length ? b.formats : (['fp32'] as Precision[]);
    const tax = 1 / (1 + MODEL.formatAreaTax * (formats.length - 1));
    if (formats.includes(precision)) return FORMAT_PACK[precision] * tax;
    // Not native: widen to the narrowest supported format that can hold it, or emulate.
    let best = 0;
    for (const f of formats) if (FORMAT_BITS[f] >= FORMAT_BITS[precision]) best = Math.max(best, FORMAT_PACK[f]);
    return (best > 0 ? best * 0.8 : 0.2) * tax;
  });

  // ---- Iteration state -------------------------------------------------------------
  const V = blocks.map((_, i) => {
    const p = L.powerOf[i] >= 0 ? blocks[L.powerOf[i]] : null;
    return p && p.kind === 'power' ? clamp(p.voltage, node.vMin, node.vMax) : node.vNominal;
  });
  const srcV = V.slice();
  const T = blocks.map(() => 60);
  let throttleScale = 1;
  const linkRho = L.links.map(() => 0);
  const blockRho = blocks.map(() => 0); // routers, memory controllers, schedulers
  const execShare = blocks.map(() => (execs.length ? 1 / execs.length : 0));
  const cacheAccess: Map<number, number>[] = blocks.map(() => new Map()); // cache -> executor -> touches/s

  const fmax = blocks.map(() => 0);
  const clock = blocks.map(() => 0);
  const linkDelay = L.links.map(() => 0);
  const linkCap = L.links.map(() => 0);
  const linkFlow = L.links.map(() => 0);
  const blockFlow = blocks.map(() => 0);
  const dyn = blocks.map(() => 0);
  const leak = blocks.map(() => 0);
  const util = blocks.map(() => 0);
  const ops = blocks.map(() => 0);
  const hitRate = blocks.map(() => 0);
  const hitWeight = blocks.map(() => 0);
  const share = blocks.map(() => ({ execute: 0, branch: 0, memory: 0, dispatch: 0, idle: 1 }));
  const limiter = new Map<number, number>(); // clock block -> block limiting its domain

  const rate = new Float64Array(P * NC);
  const alloc = new Float64Array(P * NC);
  const local = new Float64Array(4 * NC);
  const price = new Float64Array(NC);
  const localPrices = new Float64Array(n * NC);
  const localRate = new Float64Array(4 * NC);
  const powerMap = new Float32Array(cells);
  const currentMap = new Float32Array(cells);
  let tempMap: Float32Array = new Float32Array(cells).fill(60);
  let voltMap: Float32Array = new Float32Array(cells);
  const sources: PowerSource[] = [];
  for (const b of blocks) {
    if (b.kind === 'power') sources.push({ x: b.x, y: b.y, w: b.w, h: b.h, voltage: clamp(b.voltage, node.vMin, node.vMax) });
  }

  // Group power blocks into rails by voltage, and assign every cell to its block's rail.
  const rails: PowerSource[][] = [];
  const railOfBlock = new Map<number, number>();
  blocks.forEach((b, i) => {
    if (b.kind !== 'power') return;
    const v = clamp(b.voltage, node.vMin, node.vMax);
    let r = rails.findIndex((g) => Math.abs(g[0].voltage - v) < 1e-6);
    if (r < 0) {
      r = rails.length;
      rails.push([]);
    }
    rails[r].push({ x: b.x, y: b.y, w: b.w, h: b.h, voltage: v });
    railOfBlock.set(i, r);
  });
  const cellRail = new Int32Array(cells).fill(-1);
  const railCurrent = new Float32Array(cells);
  for (let c = 0; c < cells; c++) {
    const bi = L.occupied[c];
    if (bi >= 0) cellRail[c] = railOfBlock.get(blocks[bi].kind === 'power' ? bi : L.powerOf[bi]) ?? 0;
  }

  let throughput = 0;
  let lastOpt = 0;
  let prevThroughput = -1;
  let prevPeak = -1e9;
  let prevThrottle = 1;
  let serialRate = 0;
  let totalPower = 0;
  let peakTemp = cooler.ambientC;
  let peakJ = 0;
  let pdnLoss = 0;
  let feasScale = 1;
  let widthFactor = 1;
  let memCapFactor = 1;
  let balanceFactor = 1;
  let tailQuality = 0;
  let worstRhoKey = '';
  let worstRho = 0;
  let allocLoss = 0;

  // Per executor and per class stall bookkeeping (cycles per op).
  const stallBranch = new Float64Array(n * NC);
  const stallMem = new Float64Array(n * NC);
  const stallDisp = new Float64Array(n);
  const opsClass = new Float64Array(n * NC);
  const linkOver = L.links.map(() => 1);
  const blockOver = blocks.map(() => 1);
  const feasOf = blocks.map(() => 1);
  // Per executor route traffic: bytes per random / stream touch on each route link.
  const segRandom: number[][] = blocks.map(() => []);
  const segStream: number[][] = blocks.map(() => []);

  const workingSet = workload.workingSetBytes * (1 - 0.4 * sw.locality);
  const curve = workload.missCurve && workload.missCurve.length > 0 ? workload.missCurve : null;

  for (let iter = 0; iter < MODEL.maxIterations; iter++) {
    // ---- Timing --------------------------------------------------------------------
    for (let i = 0; i < n; i++) {
      const b = blocks[i];
      const v = Math.max(V[i], node.vth + 0.03);
      const vf =
        (v / Math.pow(v - node.vth, 1.3)) / (node.vNominal / Math.pow(node.vNominal - node.vth, 1.3));
      const gate = node.gateDelayPs * vf * (1 + 0.0012 * (T[i] - 25));
      const ct = L.clockTech[i];
      const skew = ct ? ct.skewPsPerCell * L.clockDist[i] + ct.jitterPs : 0;
      const over = ct ? ct.stageOverheadLevels : 0;
      const wire = 0.25 * (b.w + b.h) * node.wireDelayPsPerCell;
      let levels = 0;
      switch (b.kind) {
        case 'compute': {
          const d = clamp(b.pipelineDepth, 3, 24);
          const iw = clamp(b.issueWidth, 1, 8);
          levels = MODEL.logicLevels / d + MODEL.latchLevels + 2.5 * Math.log2(iw);
          break;
        }
        case 'fixed':
          levels = MODEL.fixedLevels / clamp(b.pipelineDepth, 2, 16) + MODEL.latchLevels;
          break;
        case 'router':
          levels = 12 + 2 * Math.log2(Math.max(2, L.adj[i].length)) + 0.3 * clamp(b.bufferDepth, 1, 32) +
            (b.arbitration === 'priority' ? 5 : b.arbitration === 'roundrobin' ? 2 : 0);
          break;
        case 'scheduler':
          levels = POLICY[b.policy].levels + 1.5 * Math.log2(clamp(b.queueDepth, 4, 256));
          break;
        case 'memctl':
          levels = 18;
          break;
        default:
          levels = 0;
      }
      fmax[i] = levels > 0 ? 1000 / ((levels + over) * gate + wire + skew) : 0;
    }
    limiter.clear();
    const domainClock = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      if (fmax[i] <= 0) continue;
      const d = L.clockOf[i];
      const cur = domainClock.get(d);
      if (cur === undefined || fmax[i] < cur) {
        domainClock.set(d, fmax[i]);
        limiter.set(d, i);
      }
    }
    for (const [d, f] of domainClock) {
      const cb = blocks[d];
      let fd = f * (1 - guard) * throttleScale;
      if (cb.kind === 'clock' && cb.targetGHz !== null && cb.targetGHz > 0) fd = Math.min(fd, cb.targetGHz);
      domainClock.set(d, fd);
    }
    // A domain with nothing timed in it (say, a lone cache) runs at the slowest real clock.
    let slowest = Infinity;
    for (const f of domainClock.values()) if (f < slowest) slowest = f;
    if (!Number.isFinite(slowest)) slowest = 0;
    for (let i = 0; i < n; i++) clock[i] = domainClock.get(L.clockOf[i]) ?? slowest;
    const period = (i: number) => (clock[i] > 0 ? 1000 / clock[i] : 1e6);

    // ---- Links ---------------------------------------------------------------------
    L.links.forEach((l, li) => {
      const fa = clock[l.a] || clock[l.b];
      const fb = clock[l.b] || clock[l.a];
      const sync = L.clockOf[l.a] !== L.clockOf[l.b] ? 1.5 * Math.max(period(l.a), period(l.b)) : 0;
      if (l.optical) {
        linkDelay[li] = 8 * node.gateDelayPs + l.length * MODEL.opticalPsPerCell + sync;
        linkCap[li] = l.lanes * MODEL.opticalGbpsPerLane;
      } else {
        linkDelay[li] = l.length * node.wireDelayPsPerCell * l.delayPenalty + sync;
        linkCap[li] = l.lanes * Math.min(fa, fb);
      }
    });
    // M/M/1 delay up to 80% load, then a linear continuation so overload keeps getting worse.
    const queue = (rho: number) => (rho < 0.8 ? 1 / (1 - rho) : 5 + 25 * (rho - 0.8));
    const gamma = Math.max(0.4, 1 / (iter + 2));

    // ---- Memory latency along each executor's route --------------------------------
    hitRate.fill(0);
    hitWeight.fill(0);
    for (const e of execs) {
      const route = L.memRoute[e]!;
      const b = blocks[e];
      const sched = blocks[schedOf[e]];
      const tiled = sched.kind === 'scheduler' && sched.policy === 'tiled';
      const ws = Math.max(1, workingSet * (tiled ? 0.6 : 1) * Math.sqrt(clamp(execShare[e], 1e-6, 1)));
      // Tiled binning writes and re-reads per-tile lists: extra memory traffic.
      const traffic = tiled ? 1.25 : 1;
      let g = 1; // fraction of random touches still unresolved
      let gs = 1; // fraction of stream touches that still need a fetch
      let cmax = 0;
      let path = 0;
      let paid = 0; // path already charged to an earlier level
      let latRandom = 0;
      let latStream = 0;
      let lineBehind = MODEL.touchBytes;
      segRandom[e].length = 0;
      segStream[e].length = 0;
      for (let k = 0; k < route.links.length; k++) {
        const li = route.links[k];
        const at = route.nodes[k];
        segRandom[e].push(g * lineBehind * traffic);
        segStream[e].push(g * MODEL.touchBytes * traffic);
        path += linkDelay[li] * queue(linkRho[li]);
        const nb = blocks[at];
        if (nb.kind === 'router') {
          const rho = blockRho[at] * (1 + workload.burstiness * (4 / (4 + clamp(nb.bufferDepth, 1, 32))));
          const hol = nb.arbitration === 'fifo' ? 1 + 0.5 * workload.burstiness : 1;
          path += period(at) * (1 + queue(rho) * hol);
        } else if (nb.kind === 'cache') {
          const cell = L.cacheCell[at]!;
          const assoc = clamp(nb.assoc, 1, 16);
          const line = clamp(nb.lineBytes, 32, 512);
          const acc = cacheAccess[at];
          let total = 0;
          for (const v of acc.values()) total += v;
          const mine = acc.get(e) ?? 0;
          let users = 0;
          for (const x of execs) if (L.memRoute[x]!.nodes.includes(at)) users++;
          const s = total > 0 && mine > 0 ? mine / total : 1 / Math.max(1, users);
          // Conflict misses: few ways waste part of the array.
          const ceff = capacityKB[at] * 1024 * Math.pow(s, 0.7) * Math.min(1, Math.sqrt(64 / line)) * (1 - 0.3 / assoc);
          cmax = Math.max(cmax, ceff) + 0.3 * Math.min(cmax, ceff);
          const alpha = workload.localityAlpha;
          const gNew = Math.min(
            g,
            curve
              ? missFromCurve(curve, (cmax * workload.workingSetBytes) / ws)
              : 1 / (1 + Math.pow(cmax / (MODEL.halfMissFraction * ws), alpha)),
          );
          const access =
            (8 + 2.2 * Math.log2(Math.max(2, capacityKB[at])) + 1.5 * Math.log2(assoc)) *
              node.gateDelayPs *
              cell.delayFactor +
            0.25 * (nb.w + nb.h) * node.wireDelayPsPerCell +
            0.5 * period(e);
          // Every touch that gets this far pays the trip from the previous level and the
          // lookup here, hit or miss; a busy cache also makes it wait for a port.
          const level = 2 * (path - paid) + access * queue(blockRho[at]);
          paid = path;
          latRandom += g * level;
          latStream += gs * level;
          hitRate[at] += (1 - gNew / g) * (mine || 1);
          hitWeight[at] += mine || 1;
          g = gNew;
          // A stream fetches one line per line's worth of touches: long lines amortise it.
          gs = gNew * Math.min(1, MODEL.touchBytes / line);
          lineBehind = line;
        } else if (nb.kind === 'memctl') {
          const level = 2 * (path - paid) + mem.latencyNs * 1000 * queue(blockRho[at]) + 2 * period(at);
          paid = path;
          latRandom += g * level;
          latStream += gs * level;
        }
      }
      // Prefetching hides most, not all, of a stream's latency.
      latStream *= 0.15;
      const per = period(e);
      const iw = b.kind === 'compute' ? clamp(b.issueWidth, 1, 8) : 1;
      const mlp = b.kind === 'compute' ? 1 + 0.5 * (iw - 1) : 4;
      const depth = b.kind === 'compute' ? clamp(b.pipelineDepth, 3, 24) : 0;
      const mispredict =
        workload.branchEntropy * (0.08 + 0.92 / (1 + bpPerLane[e] / (0.1 * MODEL.laneUnits)));
      for (let c = 0; c < NC; c++) {
        const cls = OP_CLASSES[c];
        const touches = workload.memPerOp[cls];
        stallMem[e * NC + c] =
          (touches * ((1 - workload.streamFraction) * latRandom + workload.streamFraction * latStream)) / per / mlp;
        stallBranch[e * NC + c] =
          b.kind === 'compute' ? Math.min(1, workload.branchRate * BRANCHY[cls]) * mispredict * depth * 0.7 : 0;
      }
      // Dispatch: a round trip to the scheduler per task.
      const sr = L.schedRoute[e]!;
      let dpath = 0;
      for (let k = 0; k < sr.links.length; k++) {
        dpath += linkDelay[sr.links[k]];
        if (k < sr.links.length - 1) {
          // A task hand-off crossing a router waits behind data traffic there, unless the
          // router arbitrates by priority, in which case dispatch messages go first.
          const rb = blocks[sr.nodes[k]];
          const wait = rb.kind === 'router' && rb.arbitration !== 'priority' ? queue(blockRho[sr.nodes[k]]) : 1;
          dpath += period(sr.nodes[k]) * (1 + wait);
        }
      }
      const sblock = schedOf[e];
      stallDisp[e] = ((2 * dpath + period(sblock) * 2 * queue(blockRho[sblock])) / per) / taskOps;
    }

    // ---- Pool rates and work allocation -------------------------------------------
    rate.fill(0);
    for (let r = 0; r < P; r++) {
      const p = pools[r];
      const e = p.exec;
      const b = blocks[e];
      const f = clock[e] * 1e9;
      const iw = b.kind === 'compute' ? clamp(b.issueWidth, 1, 8) : 1;
      const usable = b.kind === 'compute' ? softMin(iw, clamp(workload.ilp, 1, 8)) : 1;
      for (let c = 0; c < NC; c++) {
        const cls = OP_CLASSES[c];
        let eff: number;
        if (p.kind) {
          eff = EFF[p.kind][cls];
          if (cls === 'fp' || cls === 'vec' || cls === 'alu') eff /= 1 - 0.25 * sw.shader;
          // Data-parallel work on the vector datapath depends on the numeric format.
          if (p.kind === 'vec' && (cls === 'vec' || cls === 'mat')) eff *= formatFactor[e];
        } else {
          eff = b.kind === 'fixed' && b.fn === cls ? 1 : 0;
          if (eff > 0 && cls === 'mat') eff *= formatFactor[e];
        }
        const stall = stallBranch[e * NC + c] + stallMem[e * NC + c] + stallDisp[e];
        rate[r * NC + c] = (f * p.lanes * eff * usable) / (1 + usable * stall);
      }
    }
    let tOpt = allocate(rate, P, mix, alloc, price, iter > 0);
    // A warm start that lands well below the last answer has gone wrong: solve from scratch.
    if (iter > 0 && tOpt < 0.85 * lastOpt) tOpt = allocate(rate, P, mix, alloc, price, false);
    lastOpt = tOpt;
    // Naive allocation: every compute block balances the mix on its own.
    let allocQ = 0;
    let allocW = 0;
    for (const e of execs) {
      const b = blocks[e];
      const s = blocks[schedOf[e]];
      const base = s.kind === 'scheduler' ? POLICY[s.policy].allocation : 0.5;
      const q = 1 - (1 - base) * (1 - 0.7 * sw.hints);
      allocQ += q * lanesOf[e];
      allocW += lanesOf[e];
      if (b.kind !== 'compute' || q >= 0.999) continue;
      const ps = poolsOf[e];
      for (let j = 0; j < ps.length; j++) {
        for (let c = 0; c < NC; c++) localRate[j * NC + c] = rate[ps[j] * NC + c];
      }
      const lp = localPrices.subarray(e * NC, e * NC + NC);
      allocate(localRate, ps.length, mix, local, lp, iter > 0);
      for (let j = 0; j < ps.length; j++) {
        for (let c = 0; c < NC; c++) {
          const idx = ps[j] * NC + c;
          alloc[idx] = q * alloc[idx] + (1 - q) * local[j * NC + c];
        }
      }
    }
    const produced = new Float64Array(NC);
    for (let r = 0; r < P; r++) for (let c = 0; c < NC; c++) produced[c] += alloc[r * NC + c] * rate[r * NC + c];
    let t = Infinity;
    for (let c = 0; c < NC; c++) if (mix[c] > 0) t = Math.min(t, produced[c] / mix[c]);
    if (!Number.isFinite(t)) t = 0;
    allocLoss = tOpt > 0 ? 1 - t / tOpt : 0;
    void allocQ;
    void allocW;

    // Global factors: bursts, parallel width, memory capacity.
    let balW = 0;
    let bal = 0;
    let tail = 0;
    let lanesTotal = 0;
    for (const e of execs) {
      const s = blocks[schedOf[e]];
      if (s.kind !== 'scheduler') continue;
      const tr = POLICY[s.policy];
      const depthHelp = 1 - 0.3 * Math.exp(-clamp(s.queueDepth, 4, 256) / 48);
      // Work stealing degrades when the thief is far from the queue.
      const far = s.policy === 'worksteal' ? 1 / (1 + (stallDisp[e] * taskOps) / 40) : 1;
      bal += tr.balance * depthHelp * far * lanesOf[e];
      tail += tr.tail * lanesOf[e];
      balW += lanesOf[e];
      lanesTotal += lanesOf[e];
    }
    const balanceQ = balW > 0 ? bal / balW : 0;
    tailQuality = balW > 0 ? tail / balW : 0;
    balanceFactor = 1 - workload.burstiness * (1 - balanceQ) * 0.35;
    widthFactor = Math.pow(1 + Math.pow(lanesTotal / Math.max(1, workload.parallelWidth), 4), -0.25);
    const memBytes = Math.max(0.001, pkg.memoryGB) * 1024 * 1024 * 1024;
    memCapFactor = Math.min(1, Math.sqrt(memBytes / workload.workingSetBytes));
    t *= balanceFactor * widthFactor * memCapFactor;
    const scaleAll = balanceFactor * widthFactor * memCapFactor;

    // ---- Traffic -------------------------------------------------------------------
    linkFlow.fill(0);
    blockFlow.fill(0);
    opsClass.fill(0);
    for (const m of cacheAccess) m.clear();
    const schedTasks = blocks.map(() => 0);
    let opsTotal = 0;
    for (const e of execs) {
      let eOps = 0;
      let touches = 0;
      let busy = 0;
      let wExec = 0;
      let wBr = 0;
      let wMem = 0;
      let wDisp = 0;
      const b = blocks[e];
      const usable = b.kind === 'compute' ? softMin(clamp(b.issueWidth, 1, 8), clamp(workload.ilp, 1, 8)) : 1;
      for (const r of poolsOf[e]) {
        let poolBusy = 0;
        for (let c = 0; c < NC; c++) {
          if (mix[c] <= 0 || produced[c] <= 0) continue;
          const used = Math.min(1, (t * mix[c]) / (produced[c] * scaleAll || 1)) * scaleAll;
          const a = alloc[r * NC + c] * used;
          const o = a * rate[r * NC + c];
          eOps += o;
          opsClass[e * NC + c] += o;
          touches += o * workload.memPerOp[OP_CLASSES[c]];
          poolBusy += a;
          const sb = usable * stallBranch[e * NC + c];
          const sm = usable * stallMem[e * NC + c];
          const sd = usable * stallDisp[e];
          const tot = 1 + sb + sm + sd;
          const wgt = a * pools[r].lanes;
          wExec += wgt / tot;
          wBr += (wgt * sb) / tot;
          wMem += (wgt * sm) / tot;
          wDisp += (wgt * sd) / tot;
        }
        busy += poolBusy * pools[r].lanes;
      }
      const ln = Math.max(lanesOf[e], 1e-9);
      ops[e] = eOps;
      util[e] = clamp(busy / ln, 0, 1);
      share[e] = {
        execute: wExec / ln,
        branch: wBr / ln,
        memory: wMem / ln,
        dispatch: wDisp / ln,
        idle: Math.max(0, 1 - (wExec + wBr + wMem + wDisp) / ln),
      };
      opsTotal += eOps;
      schedTasks[schedOf[e]] += eOps / taskOps;
      const route = L.memRoute[e]!;
      const rnd = touches * (1 - workload.streamFraction);
      const str = touches * workload.streamFraction;
      for (let k = 0; k < route.links.length; k++) {
        const bytes = (rnd * segRandom[e][k] + str * segStream[e][k]) / 1e9; // GB/s
        linkFlow[route.links[k]] += bytes;
        const at = route.nodes[k];
        blockFlow[at] += bytes;
        if (blocks[at].kind === 'cache') {
          const g = segStream[e][k] / MODEL.touchBytes;
          cacheAccess[at].set(e, (cacheAccess[at].get(e) ?? 0) + touches * g);
        }
      }
    }
    for (const e of execs) execShare[e] = opsTotal > 0 ? execShare[e] + gamma * (ops[e] / opsTotal - execShare[e]) : execShare[e];

    // Contention. The damped load feeds queueing delay next round; the raw overload says
    // how much of the offered traffic a resource can really carry.
    worstRho = 0;
    worstRhoKey = '';
    const note = (rho: number, key: string) => {
      if (rho > worstRho) {
        worstRho = rho;
        worstRhoKey = key;
      }
    };
    L.links.forEach((_, li) => {
      const rho = linkCap[li] > 0 ? linkFlow[li] / linkCap[li] : linkFlow[li] > 0 ? 1e6 : 0;
      linkOver[li] = Math.max(1, rho);
      linkRho[li] += gamma * (Math.min(rho, 3) - linkRho[li]);
      note(rho, 'link');
    });
    for (let i = 0; i < n; i++) {
      const b = blocks[i];
      let rho = 0;
      let kindKey = '';
      if (b.kind === 'router') {
        rho = blockFlow[i] / Math.max(1e-9, (units[i] * clock[i]) / MODEL.routerUnitsPerGbps);
        kindKey = 'router';
      } else if (b.kind === 'cache') {
        // A cache array has limited read ports.
        rho = blockFlow[i] / Math.max(1e-9, (units[i] * clock[i]) / MODEL.cacheUnitsPerGbps);
        kindKey = 'cache';
      } else if (b.kind === 'memctl') {
        const bw = L.channelsOf[i] * mem.gbpsPerChannel;
        const logic = (units[i] * clock[i]) / MODEL.memctlUnitsPerGbps;
        const rb = blockFlow[i] / Math.max(1e-9, bw);
        const rl = blockFlow[i] / Math.max(1e-9, logic);
        rho = Math.max(rb, rl);
        kindKey = rb >= rl ? 'memory-bandwidth' : 'memctl';
      } else if (b.kind === 'scheduler') {
        const cap = (units[i] * clock[i] * 1e9) / POLICY[b.policy].unitsPerTask;
        const extra = b.policy === 'worksteal' ? 1 + workload.burstiness : b.policy === 'tiled' ? 1.3 : 1;
        rho = (schedTasks[i] * extra) / Math.max(1e-9, cap);
        kindKey = 'dispatch';
      } else continue;
      util[i] = clamp(rho, 0, 1);
      blockOver[i] = Math.max(1, rho);
      blockRho[i] += gamma * (Math.min(rho, 3) - blockRho[i]);
      note(rho, kindKey);
    }
    // Each executor is held to what the most overloaded resource on its routes can carry.
    const delivered = new Float64Array(NC);
    for (const e of execs) {
      let over = blockOver[schedOf[e]];
      const route = L.memRoute[e]!;
      for (let k = 0; k < route.links.length; k++) {
        over = Math.max(over, linkOver[route.links[k]], blockOver[route.nodes[k]]);
      }
      feasOf[e] = 1 / over;
      for (let c = 0; c < NC; c++) delivered[c] += opsClass[e * NC + c] * feasOf[e];
    }
    let tFeas = Infinity;
    for (let c = 0; c < NC; c++) if (mix[c] > 0) tFeas = Math.min(tFeas, delivered[c] / mix[c]);
    if (!Number.isFinite(tFeas)) tFeas = 0;
    throughput = Math.min(t, tFeas);
    feasScale = t > 0 ? throughput / t : 1;

    // Single-lane rate for the serial part of the work: the best compute block. It needs a
    // whole lane, uses only unit kinds the block really has, and suffers the same limits
    // on its route as everything else.
    serialRate = 0;
    for (const e of execs) {
      const b = blocks[e];
      if (b.kind !== 'compute') continue;
      const usable = softMin(clamp(b.issueWidth, 1, 8), clamp(workload.ilp, 1, 8));
      let wsum = 0;
      for (const k of EXEC) wsum += Math.max(0, b.units[k] ?? 0);
      let time = 0;
      for (let c = 0; c < NC; c++) {
        if (mix[c] <= 0) continue;
        let best = 0;
        for (const k of EXEC) if ((b.units[k] ?? 0) >= 0.05 * wsum) best = Math.max(best, EFF[k][OP_CLASSES[c]]);
        const stall = stallBranch[e * NC + c] + stallMem[e * NC + c];
        time += best > 0 ? (mix[c] * (1 + usable * stall)) / (best * usable) : Infinity;
      }
      if (time > 0 && Number.isFinite(time)) {
        const r = ((clock[e] * 1e9) / time) * Math.min(1, lanesOf[e]) * feasOf[e] * memCapFactor;
        if (r > serialRate) serialRate = r;
      }
    }

    // ---- Power ---------------------------------------------------------------------
    powerMap.fill(0);
    totalPower = 0;
    for (let i = 0; i < n; i++) {
      const b = blocks[i];
      const ct = L.clockTech[i];
      let activity = 0;
      let leakFactor = 1;
      switch (b.kind) {
        case 'compute':
        case 'fixed':
          activity = 0.08 + 0.55 * util[i] * feasOf[i];
          break;
        case 'cache':
          activity = 0.03 + 0.25 * clamp(util[i], 0, 1) * feasScale;
          leakFactor = L.cacheCell[i]!.leakFactor;
          break;
        case 'router':
        case 'scheduler':
        case 'memctl':
          activity = 0.1 + 0.5 * util[i];
          break;
        case 'clock':
          activity = 0.5;
          break;
        default:
          activity = 0;
          leakFactor = 0.2;
      }
      const f = b.kind === 'cache' || b.kind === 'clock' ? clock[i] || domainClock.get(L.clockOf[i]) || 0 : clock[i];
      dyn[i] = units[i] * activity * node.switchNjPerUnit * V[i] * V[i] * f * (1 + (ct ? ct.powerFraction : 0));
      leak[i] =
        units[i] * node.leakWPerUnit * leakFactor * Math.pow(V[i] / node.vNominal, 2) *
        Math.pow(2, (Math.min(T[i], 250) - 25) / node.leakDoublingC);
      if (b.kind === 'memctl') {
        const ch = L.channelsOf[i];
        dyn[i] += ch * mem.wattsPerChannel * (0.2 + 0.8 * util[i]);
        if (mem.stacked) dyn[i] += ch * mem.stackHeatPerChannel * (0.3 + 0.7 * util[i]);
      }
    }
    L.links.forEach((l, li) => {
      const u = clamp(linkRho[li], 0, 1);
      const va = V[l.a];
      const p = l.optical
        ? l.lanes * MODEL.opticalWattsPerLane
        : l.lanes * l.length * MODEL.linkUnitsPerLaneCell * (0.05 + 0.5 * u) * node.switchNjPerUnit * va * va *
          Math.min(clock[l.a] || clock[l.b], clock[l.b] || clock[l.a]);
      dyn[l.a] += p / 2;
      dyn[l.b] += p / 2;
    });
    for (let i = 0; i < n; i++) {
      const b = blocks[i];
      const p = dyn[i] + leak[i];
      totalPower += p;
      const per = p / L.area[i];
      for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) powerMap[y * W + x] = per;
    }

    // ---- Heat and supply -----------------------------------------------------------
    const th = solveThermal({ w: W, h: H, powerW: powerMap, node, cooler });
    tempMap = th.tempC;
    peakTemp = th.peakC;
    for (let c = 0; c < cells; c++) {
      const bi = L.occupied[c];
      const v = bi >= 0 ? Math.max(V[bi], node.vth) : node.vNominal;
      currentMap[c] = powerMap[c] / v;
    }
    // Each supply voltage has its own grid: domains at different voltages are isolated.
    const phases = clamp(pkg.vrmPhases, 2, 24);
    if (rails.length === 1) {
      const pd = solvePdn({ w: W, h: H, currentA: currentMap, sources, node, vrmPhases: phases });
      voltMap = pd.voltage;
      peakJ = pd.peakCurrentDensity;
      pdnLoss = pd.lossW;
    } else {
      peakJ = 0;
      pdnLoss = 0;
      voltMap = new Float32Array(cells);
      for (let r = 0; r < rails.length; r++) {
        let any = false;
        for (let c = 0; c < cells; c++) {
          railCurrent[c] = cellRail[c] === r ? currentMap[c] : 0;
          if (railCurrent[c] > 0) any = true;
        }
        if (!any) continue;
        // Phases are shared out by how many power blocks each rail has.
        const share = Math.max(1, Math.round((phases * rails[r].length) / sources.length));
        const pd = solvePdn({ w: W, h: H, currentA: railCurrent, sources: rails[r], node, vrmPhases: share });
        for (let c = 0; c < cells; c++) if (cellRail[c] === r) voltMap[c] = pd.voltage[c];
        peakJ = Math.max(peakJ, pd.peakCurrentDensity);
        pdnLoss += pd.lossW;
      }
    }
    for (let i = 0; i < n; i++) {
      const b = blocks[i];
      let tSum = 0;
      let vMin = Infinity;
      for (let y = b.y; y < b.y + b.h; y++) {
        for (let x = b.x; x < b.x + b.w; x++) {
          tSum += tempMap[y * W + x];
          vMin = Math.min(vMin, voltMap[y * W + x]);
        }
      }
      T[i] = 0.5 * T[i] + 0.5 * Math.min(250, tSum / L.area[i]);
      V[i] = 0.5 * V[i] + 0.5 * clamp(vMin, 0, srcV[i]);
    }

    // ---- Throttling ----------------------------------------------------------------
    // Stop once throughput, temperature and throttling have all settled.
    const settled =
      Math.abs(throughput - prevThroughput) <= 0.003 * Math.max(throughput, 1e-30) &&
      Math.abs(peakTemp - prevPeak) < 0.3 &&
      Math.abs(throttleScale - prevThrottle) < 0.002;
    prevThroughput = throughput;
    prevPeak = peakTemp;
    prevThrottle = throttleScale;
    if (iter >= MODEL.iterations - 1 && settled) break;
    if (iter < MODEL.maxIterations - 1) {
      // The throttle moves both ways: down when the chip is over its temperature or power
      // limit, back up when it has room, so it settles with the binding limit just met
      // instead of keeping a cut made by an early overshoot.
      let s = Infinity;
      if (peakTemp > cooler.ambientC + 1) {
        s = Math.pow((MODEL.tjMax - cooler.ambientC) / (peakTemp - cooler.ambientC), 0.7);
      }
      const board = totalPower + pdnLoss;
      if (workload.powerCapW !== null && board > 0) {
        s = Math.min(s, Math.pow(workload.powerCapW / board, 0.9));
      }
      if (Number.isFinite(s) && (s < 1 || throttleScale < 1)) {
        // Cut at full strength, recover at half strength: approaching the limit from below
        // is gentler on the coupled solve than overshooting it.
        const step = s < 1 ? clamp(s, 0.3, 1) : Math.sqrt(clamp(s, 1, 1.6));
        throttleScale = clamp(throttleScale * step, 0.02, 1);
      }
    }
  }

  // ---- Results ---------------------------------------------------------------------
  // Theoretical peak: the same hardware and clocks with every stall removed.
  for (let r = 0; r < P; r++) {
    const p = pools[r];
    const e = p.exec;
    const b = blocks[e];
    const usable = b.kind === 'compute' ? softMin(clamp(b.issueWidth, 1, 8), clamp(workload.ilp, 1, 8)) : 1;
    const f0 = throttleScale > 0 ? (clock[e] * 1e9) / throttleScale : 0;
    for (let c = 0; c < NC; c++) {
      const cls = OP_CLASSES[c];
      let eff: number;
      if (p.kind) {
        eff = EFF[p.kind][cls];
        if (cls === 'fp' || cls === 'vec' || cls === 'alu') eff /= 1 - 0.25 * sw.shader;
        if (p.kind === 'vec' && (cls === 'vec' || cls === 'mat')) eff *= formatFactor[e];
      } else {
        eff = b.kind === 'fixed' && b.fn === cls ? (cls === 'mat' ? formatFactor[e] : 1) : 0;
      }
      rate[r * NC + c] = f0 * p.lanes * eff * usable;
    }
  }
  const peakOps = allocate(rate, P, mix, alloc, price, false);
  const boardPower = totalPower + pdnLoss;
  // Whatever the loop could not throttle away is paid here.
  let residual = 1;
  if (peakTemp > MODEL.tjMax + 0.5) {
    residual *= Math.pow((MODEL.tjMax - cooler.ambientC) / (peakTemp - cooler.ambientC), 1.5);
  }
  if (workload.powerCapW !== null && boardPower > workload.powerCapW * 1.01) {
    residual *= Math.pow(workload.powerCapW / boardPower, 1.5);
  }
  residual = clamp(residual, 0, 1);
  const tPar = throughput * residual;
  const sRate = serialRate * residual;
  const serialOps = workload.opsPerFrame * workload.serialFraction;
  const parOps = workload.opsPerFrame - serialOps;
  const frameSec = tPar > 0 && sRate > 0 ? serialOps / sRate + parOps / tPar : Infinity;
  const fps = Number.isFinite(frameSec) && frameSec > 0 ? 1 / frameSec : 0;
  const throttle = 1 - throttleScale * residual;
  const p50 = fps > 0 ? 1000 / fps : 0;
  const jitter =
    workload.burstiness * (1.6 - 1.3 * tailQuality) * (1 + Math.min(worstRho, 1)) + 0.8 * throttle + 0.3 * sw.batch;
  const p99 = p50 * (1 + Math.max(0, jitter));
  const lw = clamp(workload.latencyWeight, 0, 1);
  const effFps = fps > 0 ? 1 / ((1 - lw) / fps + (lw * p99) / 1000) : 0;
  const score = (1000 * effFps) / workload.refFps;

  // Compatibility: unusual architectures need mature drivers.
  const exotic =
    (blocks.some((b) => b.kind === 'scheduler' && b.policy === 'tiled') ? 1 : 0) +
    (blocks.some((b) => b.kind === 'clock' && b.tech === 'async') ? 1 : 0) +
    (L.links.some((l) => l.optical) ? 0.5 : 0) +
    (blocks.filter((b) => b.kind === 'clock').length > 2 ? 0.5 : 0) +
    (blocks.filter((b) => b.kind === 'fixed').length > 0 ? 0.5 : 0);
  const maturity = clamp(ctx.maturity, 0, 1);
  const compatibility = clamp(0.6 + 0.4 * maturity - 0.08 * exotic * (1 - maturity), 0, 1);

  // Bottlenecks: where the lanes' time went, plus the global limits.
  let lanesAll = 0;
  const agg = { execute: 0, branch: 0, memory: 0, dispatch: 0, idle: 0 };
  for (const e of execs) {
    lanesAll += lanesOf[e];
    for (const k of Object.keys(agg) as (keyof typeof agg)[]) agg[k] += share[e][k] * lanesOf[e];
  }
  const bn: Bottleneck[] = [];
  const add = (key: string, label: string, s: number) => {
    if (s > 0.02) bn.push({ key, label, share: s });
  };
  if (lanesAll > 0) {
    add('memory-latency', 'Execution lanes are stalled waiting on memory.', agg.memory / lanesAll);
    add('branch', 'Mispredicted branches are flushing the pipelines.', agg.branch / lanesAll);
    add('dispatch', 'Lanes wait for the scheduler to hand them work.', agg.dispatch / lanesAll);
  }
  add('parallel-width', 'There are more lanes than the workload has independent tasks.', 1 - widthFactor);
  add('burst-balance', 'Bursty load is not being spread evenly across executors.', 1 - balanceFactor);
  add('allocation', 'Work is landing on hardware that is poor at it.', allocLoss);
  add('memory-capacity', 'The working set does not fit in installed memory.', 1 - memCapFactor);
  if (feasScale < 0.999) {
    const labels: Record<string, string> = {
      link: 'A link is saturated.',
      cache: 'A cache cannot serve lookups fast enough.',
      router: 'A router is saturated.',
      'memory-bandwidth': 'Memory bandwidth is exhausted.',
      memctl: 'A memory controller is too small for its traffic.',
      dispatch: 'A scheduler cannot dispatch tasks fast enough.',
    };
    add(`saturated:${worstRhoKey}`, labels[worstRhoKey] ?? 'A shared resource is saturated.', 1 - feasScale);
  }
  if (throttle > 0.02) {
    const capped = workload.powerCapW !== null && boardPower >= workload.powerCapW * 0.97;
    add(capped ? 'power-cap' : 'thermal', capped ? 'The board power limit is holding the clock down.' : 'The chip is throttling to stay under its temperature limit.', throttle);
  }
  if (workload.serialFraction > 0 && frameSec > 0 && Number.isFinite(frameSec) && sRate > 0) {
    add('serial', 'The serial part of each frame runs on a single lane.', serialOps / sRate / frameSec);
  }
  bn.sort((a, b) => b.share - a.share);

  const blockReports: BlockReport[] = blocks.map((b, i) => {
    const r: BlockReport = {
      id: b.id,
      kind: b.kind,
      clockDomain: L.clockOf[i] >= 0 ? blocks[L.clockOf[i]].id : null,
      powerDomain: L.powerOf[i] >= 0 ? blocks[L.powerOf[i]].id : null,
      fmaxGHz: fmax[i],
      clockGHz: clock[i],
      voltage: V[i],
      tempC: T[i],
      dynamicW: dyn[i],
      leakageW: leak[i],
      utilisation: util[i],
      opsPerSec: ops[i] * feasOf[i] * residual,
    };
    if (b.kind === 'compute' || b.kind === 'fixed') r.timeShare = share[i];
    if (b.kind === 'cache') {
      r.hitRate = hitWeight[i] > 0 ? hitRate[i] / hitWeight[i] : 0;
      r.capacityKB = capacityKB[i];
    }
    return r;
  });
  const linkReports: LinkReport[] = L.links.map((l, li) => ({
    a: blocks[l.a].id,
    b: blocks[l.b].id,
    lengthCells: l.length,
    delayPs: linkDelay[li],
    utilisation: linkCap[li] > 0 ? linkFlow[li] / linkCap[li] : 0,
    congestion: l.congestion,
  }));

  const issues = L.issues.slice();
  if (peakTemp > 200) {
    issues.push({
      severity: 'error',
      code: 'thermal-runaway',
      message: 'Leakage heats the chip faster than the cooler can remove it: thermal runaway. Lower the voltage, shrink the logic or fit a bigger cooler.',
    });
  }
  for (const [d, i] of limiter) {
    if (blocks[i].kind !== 'compute' && blocks[i].kind !== 'fixed') {
      issues.push({
        severity: 'warning',
        code: 'clock-limited',
        message: `${blocks[i].id} is the slowest block in clock domain ${blocks[d]?.id ?? '?'} and sets its frequency.`,
        blockId: blocks[i].id,
      });
    }
  }

  return {
    workloadId: workload.id,
    valid: true,
    issues,
    score: Number.isFinite(score) ? score : 0,
    fps,
    frameTimeMs: { p50, p99 },
    opsPerSec: tPar,
    timeSec: fps > 0 ? 1 / fps : 0,
    peakOpsPerSec: peakOps,
    energyJ: fps > 0 ? boardPower / fps : 0,
    powerW: boardPower,
    efficiency: boardPower > 0 && Number.isFinite(score) ? score / boardPower : 0,
    peakTempC: Math.min(peakTemp, 999),
    throttle: clamp(throttle, 0, 1),
    compatibility,
    bottlenecks: bn,
    blocks: blockReports,
    links: linkReports,
    overlay: { w: W, h: H, tempC: tempMap, powerW: powerMap.slice(), voltage: voltMap, congestion: L.congestion },
    peakCurrentDensity: peakJ,
  };
}

export function evaluateSuite(design: GpuDesign, workloads: readonly Workload[], ctx: EvalContext): Report[] {
  const layout = analyzeLayout(design, ctx.tech);
  return workloads.map((w) => evaluate(design, w, ctx, layout));
}

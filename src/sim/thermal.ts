/**
 * Steady-state 2D thermal solver.
 *
 * Model: every cell is a node at temperature T_i with
 *   - heat input P_i (W),
 *   - conductance gc to ambient through the cooler (cooler.cellWPerK, W/K),
 *   - conductance gl = node.lateralWPerK + cooler.spreadWPerK to each of its 4 neighbours.
 * Die edges are adiabatic. We solve G·θ = P for the rise θ = T - ambient with
 * Jacobi-preconditioned conjugate gradient (G is symmetric positive definite).
 *
 * Cooler saturation: if total heat Q exceeds cooler.maxWatts, gc is multiplied by
 * (maxWatts / Q)^SAT_EXP, so temperatures rise roughly as Q^(1+SAT_EXP) past the limit.
 *
 * Accuracy: CG stops once ||r||_2 < TOL_C * gc, which bounds the 2-norm of the
 * temperature error (hence every cell's error) by TOL_C degrees.
 */
import type { ThermalInput, ThermalResult } from './types';

const SAT_EXP = 2;
const TOL_C = 0.05;
/** Floor on cooler conductance so a zero/broken cooler still gives finite temperatures. */
const MIN_GC = 1e-9;

// Scratch buffers reused across calls (grown on demand) to avoid per-call allocation.
let cap = 0;
let X = new Float64Array(0);
let R = new Float64Array(0);
let Z = new Float64Array(0);
let Pd = new Float64Array(0);
let AP = new Float64Array(0);
let D = new Float64Array(0);

function ensure(n: number): void {
  if (n <= cap) return;
  cap = n;
  X = new Float64Array(n);
  R = new Float64Array(n);
  Z = new Float64Array(n);
  Pd = new Float64Array(n);
  AP = new Float64Array(n);
  D = new Float64Array(n);
}

export function solveThermal(input: ThermalInput): ThermalResult {
  const { w, h, powerW, node, cooler } = input;
  const n = w * h;
  const ambient = cooler.ambientC;
  const tempC = new Float32Array(n);
  if (n === 0) return { tempC, peakC: ambient, meanC: ambient, saturated: false };
  ensure(n);

  let total = 0;
  for (let i = 0; i < n; i++) total += powerW[i];
  const saturated = total > cooler.maxWatts;
  let gc = cooler.cellWPerK;
  if (saturated) gc *= Math.pow(Math.max(cooler.maxWatts, 0) / total, SAT_EXP);
  gc = Math.max(gc, MIN_GC);
  const gl = Math.max(node.lateralWPerK + cooler.spreadWPerK, 0);

  // Diagonal of G, and initial residual r = P (x0 = 0).
  let rr = 0;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const deg = (x > 0 ? 1 : 0) + (x < w - 1 ? 1 : 0) + (y > 0 ? 1 : 0) + (y < h - 1 ? 1 : 0);
      D[i] = gc + deg * gl;
      X[i] = 0;
      const r = powerW[i];
      R[i] = r;
      rr += r * r;
    }
  }

  const tol2 = (TOL_C * gc) * (TOL_C * gc);
  if (rr > tol2) {
    let rz = 0;
    for (let i = 0; i < n; i++) {
      Z[i] = R[i] / D[i];
      Pd[i] = Z[i];
      rz += R[i] * Z[i];
    }
    const maxIter = 4 * n + 50;
    for (let it = 0; it < maxIter; it++) {
      // AP = G·Pd
      let pAp = 0;
      for (let y = 0, i = 0; y < h; y++) {
        for (let x = 0; x < w; x++, i++) {
          const p = Pd[i];
          let s = gc * p;
          if (x > 0) s += gl * (p - Pd[i - 1]);
          if (x < w - 1) s += gl * (p - Pd[i + 1]);
          if (y > 0) s += gl * (p - Pd[i - w]);
          if (y < h - 1) s += gl * (p - Pd[i + w]);
          AP[i] = s;
          pAp += p * s;
        }
      }
      if (!(pAp > 0)) break;
      const alpha = rz / pAp;
      rr = 0;
      let rzNew = 0;
      for (let i = 0; i < n; i++) {
        X[i] += alpha * Pd[i];
        const r = R[i] - alpha * AP[i];
        R[i] = r;
        rr += r * r;
        const z = r / D[i];
        Z[i] = z;
        rzNew += r * z;
      }
      if (rr <= tol2) break;
      const beta = rzNew / rz;
      rz = rzNew;
      for (let i = 0; i < n; i++) Pd[i] = Z[i] + beta * Pd[i];
    }
  }

  let peak = -Infinity;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    tempC[i] = ambient + Math.max(X[i], 0);
    const t = tempC[i]; // read back so peakC matches the stored float32 exactly
    if (t > peak) peak = t;
    sum += t;
  }
  return { tempC, peakC: peak, meanC: sum / n, saturated };
}

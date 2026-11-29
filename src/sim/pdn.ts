/**
 * Resistive power-delivery-network solver.
 *
 * Model: every cell is a node joined to its 4 neighbours by g = 1 / node.gridOhmsPerCell.
 * Every cell covered by a PowerSource is tied to that source's voltage through
 *   R_src = SRC_OHM_PHASE / vrmPhases   (per source cell; models bumps + board regulator),
 * and each cell sinks currentA[i]. Full nodal analysis (G·V = g_src·V_src − I) is solved with
 * Jacobi-preconditioned conjugate gradient, so current can flow between domains at
 * different voltages through the shared grid.
 *
 * Outputs:
 *   worstDroop   max over loaded cells of (V_ref − V) / V_ref, where V_ref is the voltage of the
 *                nearest source (Manhattan distance to its rectangle; ties go to the higher voltage).
 *   peakCurrentDensity  largest |current| through any single grid edge, A.
 *   lossW        I²R in grid edges and source resistances, plus regulator conversion loss
 *                Σ_src V·|I| · (REG_BASE + REG_PER_A · I_total / vrmPhases).
 *
 * Calibration (SRC_OHM_PHASE = 0.006): 10x10 die, 1 A/cell, one 2x2 source in the middle,
 * 6 phases → 25 A per source cell → 25 mV across the source resistance alone (2.5 % at 1 V);
 * 2 phases triple that, 16 phases cut it to under 1 %. The grid adds its own droop on top.
 */
import type { PdnInput, PdnResult } from './types';

const SRC_OHM_PHASE = 0.006;
const REG_BASE = 0.02;
const REG_PER_A = 0.002;
/** CG stops at ||r|| < REL_TOL·||b||. */
const REL_TOL = 1e-6;

let cap = 0;
let X = new Float64Array(0);
let R = new Float64Array(0);
let Z = new Float64Array(0);
let Pd = new Float64Array(0);
let AP = new Float64Array(0);
let D = new Float64Array(0);
let GS = new Float64Array(0);
let VS = new Float64Array(0);
let SRC = new Int32Array(0);

function ensure(n: number): void {
  if (n <= cap) return;
  cap = n;
  X = new Float64Array(n);
  R = new Float64Array(n);
  Z = new Float64Array(n);
  Pd = new Float64Array(n);
  AP = new Float64Array(n);
  D = new Float64Array(n);
  GS = new Float64Array(n);
  VS = new Float64Array(n);
  SRC = new Int32Array(n);
}

export function solvePdn(input: PdnInput): PdnResult {
  const { w, h, currentA, sources, node } = input;
  const n = w * h;
  const voltage = new Float32Array(n);
  if (n === 0) return { voltage, worstDroop: sources.length ? 0 : 1, peakCurrentDensity: 0, lossW: 0 };
  ensure(n);

  const phases = Math.max(1, input.vrmPhases);
  const g = 1 / Math.max(node.gridOhmsPerCell, 1e-9);
  const gsrc = phases / SRC_OHM_PHASE;

  // Attach source cells; reference source per cell = nearest rectangle.
  let anySource = false;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      GS[i] = 0;
      let best = -1;
      let bestD = Infinity;
      for (let s = 0; s < sources.length; s++) {
        const src = sources[s];
        const dx = x < src.x ? src.x - x : x >= src.x + src.w ? x - (src.x + src.w - 1) : 0;
        const dy = y < src.y ? src.y - y : y >= src.y + src.h ? y - (src.y + src.h - 1) : 0;
        const d = dx + dy;
        if (d < bestD || (d === bestD && src.voltage > sources[best].voltage)) {
          bestD = d;
          best = s;
        }
      }
      SRC[i] = best;
      if (best >= 0 && bestD === 0 && sources[best].w > 0 && sources[best].h > 0) {
        GS[i] = gsrc;
        VS[i] = Math.max(sources[best].voltage, 0);
        anySource = true;
      }
    }
  }
  if (!anySource) return { voltage, worstDroop: 1, peakCurrentDensity: 0, lossW: 0 };

  // b = gs·Vs − I; initial guess x0 = reference source voltage per cell.
  let bb = 0;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const deg = (x > 0 ? 1 : 0) + (x < w - 1 ? 1 : 0) + (y > 0 ? 1 : 0) + (y < h - 1 ? 1 : 0);
      D[i] = GS[i] + deg * g;
      const b = GS[i] * VS[i] - currentA[i];
      AP[i] = b;
      bb += b * b;
      X[i] = Math.max(sources[SRC[i]].voltage, 0);
    }
  }
  // r = b − A·x0
  let rr = 0;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const v = X[i];
      let s = GS[i] * v;
      if (x > 0) s += g * (v - X[i - 1]);
      if (x < w - 1) s += g * (v - X[i + 1]);
      if (y > 0) s += g * (v - X[i - w]);
      if (y < h - 1) s += g * (v - X[i + w]);
      const r = AP[i] - s;
      R[i] = r;
      rr += r * r;
    }
  }

  const tol2 = REL_TOL * REL_TOL * Math.max(bb, 1e-30);
  if (rr > tol2) {
    let rz = 0;
    for (let i = 0; i < n; i++) {
      Z[i] = R[i] / D[i];
      Pd[i] = Z[i];
      rz += R[i] * Z[i];
    }
    const maxIter = 4 * n + 50;
    for (let it = 0; it < maxIter; it++) {
      let pAp = 0;
      for (let y = 0, i = 0; y < h; y++) {
        for (let x = 0; x < w; x++, i++) {
          const p = Pd[i];
          let s = GS[i] * p;
          if (x > 0) s += g * (p - Pd[i - 1]);
          if (x < w - 1) s += g * (p - Pd[i + 1]);
          if (y > 0) s += g * (p - Pd[i - w]);
          if (y < h - 1) s += g * (p - Pd[i + w]);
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

  // Post-process: edge currents/losses, source currents, droop.
  let peak = 0;
  let loss = 0;
  let worst = 0;
  let srcLoss = 0;
  let totalSrcI = 0;
  let regPower = 0;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const v = X[i];
      if (x < w - 1) {
        const ie = g * (v - X[i + 1]);
        const a = Math.abs(ie);
        if (a > peak) peak = a;
        loss += ie * ie / g;
      }
      if (y < h - 1) {
        const ie = g * (v - X[i + w]);
        const a = Math.abs(ie);
        if (a > peak) peak = a;
        loss += ie * ie / g;
      }
      if (GS[i] > 0) {
        const is = GS[i] * (VS[i] - v);
        srcLoss += is * is / GS[i];
        totalSrcI += Math.abs(is);
        regPower += VS[i] * Math.abs(is);
      }
      const vc = v > 0 ? v : 0;
      voltage[i] = vc;
      if (currentA[i] !== 0) {
        const vref = sources[SRC[i]].voltage;
        if (vref > 0) {
          const d = (vref - vc) / vref;
          if (d > worst) worst = d;
        }
      }
    }
  }
  const regLoss = regPower * (REG_BASE + REG_PER_A * (totalSrcI / phases));
  return { voltage, worstDroop: worst, peakCurrentDensity: peak, lossW: loss + srcLoss + regLoss };
}

import { describe, it, expect } from 'vitest';
import { solveThermal } from '../src/sim/thermal';
import type { CoolerTech, ProcessNode } from '../src/sim/types';

const node: ProcessNode = {
  id: 'n', name: 'Test node', density: 10, gateDelayPs: 20, wireDelayPsPerCell: 5,
  switchNjPerUnit: 0.01, leakWPerUnit: 0.001, leakDoublingC: 20, vNominal: 1, vMin: 0.7,
  vMax: 1.2, vth: 0.35, defectsPerCell: 0.001, speedSigma: 0.05, routingLanesPerCell: 32,
  gridOhmsPerCell: 0.004, emLimitAPerCell: 8, lateralWPerK: 0.08, waferCost: 5000,
  maskCost: 1e6, waferCells: 70000,
};
const cooler: CoolerTech = {
  id: 'c', name: 'Test cooler', cellWPerK: 0.01, spreadWPerK: 0.05, maxWatts: 200,
  ambientC: 35, cost: 10,
};

const W = 20, H = 20;
const uniform = (v: number) => new Float32Array(W * H).fill(v);
const hotspot = (watts: number) => {
  const p = new Float32Array(W * H);
  p[10 * W + 10] = watts;
  return p;
};

describe('solveThermal', () => {
  it('zero power gives ambient everywhere', () => {
    const r = solveThermal({ w: W, h: H, powerW: uniform(0), node, cooler });
    for (const t of r.tempC) expect(t).toBe(35);
    expect(r.peakC).toBe(35);
    expect(r.meanC).toBe(35);
    expect(r.saturated).toBe(false);
  });

  it('uniform power gives the analytic uniform rise', () => {
    const r = solveThermal({ w: W, h: H, powerW: uniform(0.2), node, cooler });
    for (const t of r.tempC) expect(t).toBeCloseTo(35 + 0.2 / 0.01, 1);
  });

  it('balances energy: heat through the cooler equals total power', () => {
    const p = new Float32Array(W * H);
    for (let i = 0; i < p.length; i++) p[i] = ((i * 37) % 11) * 0.05;
    const total = p.reduce((a, b) => a + b, 0);
    const r = solveThermal({ w: W, h: H, powerW: p, node, cooler });
    expect(r.saturated).toBe(false);
    let out = 0;
    for (const t of r.tempC) out += cooler.cellWPerK * (t - cooler.ambientC);
    expect(Math.abs(out - total) / total).toBeLessThan(0.01);
  });

  it('a hot spot is hotter than far cells, and lateral conductance flattens it', () => {
    const r = solveThermal({ w: W, h: H, powerW: hotspot(5), node, cooler });
    const centre = r.tempC[10 * W + 10];
    const corner = r.tempC[0];
    expect(centre).toBeGreaterThan(corner + 5);
    expect(r.peakC).toBe(centre);
    const better = solveThermal({
      w: W, h: H, powerW: hotspot(5), node: { ...node, lateralWPerK: 0.8 }, cooler,
    });
    expect(better.tempC[10 * W + 10]).toBeLessThan(centre);
    expect(better.tempC[10 * W + 10] - better.tempC[0]).toBeLessThan(centre - corner);
  });

  it('cooler saturation raises temperatures sharply', () => {
    const below = solveThermal({ w: W, h: H, powerW: uniform(190 / (W * H)), node, cooler });
    const above = solveThermal({ w: W, h: H, powerW: uniform(400 / (W * H)), node, cooler });
    expect(below.saturated).toBe(false);
    expect(above.saturated).toBe(true);
    const riseBelow = below.meanC - 35;
    const riseAbove = above.meanC - 35;
    // Linear would be ~2.1x; with (max/Q)^2 degradation it is ~8.4x.
    expect(riseAbove / riseBelow).toBeGreaterThan(6);
  });

  it('stays finite with a dead cooler and degenerate inputs', () => {
    const dead = { ...cooler, cellWPerK: 0, maxWatts: 0 };
    const r = solveThermal({ w: W, h: H, powerW: hotspot(10), node, cooler: dead });
    for (const t of r.tempC) expect(Number.isFinite(t)).toBe(true);
    const one = solveThermal({ w: 1, h: 1, powerW: new Float32Array([1]), node, cooler });
    expect(one.tempC[0]).toBeCloseTo(135, 1);
  });

  it('is deterministic', () => {
    const a = solveThermal({ w: W, h: H, powerW: hotspot(3), node, cooler });
    const b = solveThermal({ w: W, h: H, powerW: hotspot(3), node, cooler });
    expect(Array.from(a.tempC)).toEqual(Array.from(b.tempC));
  });

  it('1000 solves on 20x20 finish quickly', () => {
    const p = new Float32Array(W * H);
    for (let i = 0; i < p.length; i++) p[i] = ((i * 13) % 7) * 0.1;
    const t0 = performance.now();
    for (let k = 0; k < 1000; k++) solveThermal({ w: W, h: H, powerW: p, node, cooler });
    const ms = performance.now() - t0;
    console.log(`thermal: ${(ms / 1000).toFixed(4)} ms per 20x20 solve`);
    expect(ms).toBeLessThan(2000);
  });
});

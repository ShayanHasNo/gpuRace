import { describe, it, expect } from 'vitest';
import { solvePdn } from '../src/sim/pdn';
import type { PdnInput, PowerSource, ProcessNode } from '../src/sim/types';

const node: ProcessNode = {
  id: 'n', name: 'Test node', density: 10, gateDelayPs: 20, wireDelayPsPerCell: 5,
  switchNjPerUnit: 0.01, leakWPerUnit: 0.001, leakDoublingC: 20, vNominal: 1, vMin: 0.7,
  vMax: 1.2, vth: 0.35, defectsPerCell: 0.001, speedSigma: 0.05, routingLanesPerCell: 32,
  gridOhmsPerCell: 0.004, emLimitAPerCell: 8, lateralWPerK: 0.08, waferCost: 5000,
  maskCost: 1e6, waferCells: 70000,
};

const N = 10;
const load = (a: number) => new Float32Array(N * N).fill(a);
const centre: PowerSource = { x: 4, y: 4, w: 2, h: 2, voltage: 1 };
const run = (over: Partial<PdnInput> = {}) =>
  solvePdn({ w: N, h: N, currentA: load(1), sources: [centre], node, vrmPhases: 6, ...over });
const droopAt = (v: Float32Array, x: number, y: number, vs = 1) => (vs - v[y * N + x]) / vs;

describe('solvePdn', () => {
  it('droop grows with distance from the source', () => {
    const r = run();
    const near = droopAt(r.voltage, 4, 4);
    const mid = droopAt(r.voltage, 2, 2);
    const far = droopAt(r.voltage, 0, 0);
    expect(near).toBeLessThan(mid);
    expect(mid).toBeLessThan(far);
    expect(r.worstDroop).toBeCloseTo(Math.max(far, droopAt(r.voltage, 9, 9)), 5);
    console.log(`pdn 10x10 1A/cell 6 phases: worst droop ${(r.worstDroop * 100).toFixed(2)}%, ` +
      `peak edge ${r.peakCurrentDensity.toFixed(1)} A, loss ${r.lossW.toFixed(2)} W`);
  });

  it('more phases means less droop and less loss', () => {
    const p2 = run({ vrmPhases: 2 });
    const p6 = run({ vrmPhases: 6 });
    const p16 = run({ vrmPhases: 16 });
    console.log(`droop 2/6/16 phases: ${[p2, p6, p16].map((r) => (r.worstDroop * 100).toFixed(2)).join('% / ')}%`);
    expect(p2.worstDroop).toBeGreaterThan(p6.worstDroop + 0.02);
    expect(p16.worstDroop).toBeLessThan(p6.worstDroop - 0.01);
    expect(p2.lossW).toBeGreaterThan(p6.lossW);
    expect(p16.lossW).toBeLessThan(p6.lossW);
  });

  it('two spread sources beat one central source of the same total area', () => {
    const one = run({ sources: [{ x: 3, y: 4, w: 4, h: 2, voltage: 1 }] });
    const two = run({
      sources: [
        { x: 1, y: 4, w: 2, h: 2, voltage: 1 },
        { x: 7, y: 4, w: 2, h: 2, voltage: 1 },
      ],
    });
    expect(two.worstDroop).toBeLessThan(one.worstDroop);
  });

  it('obeys Kirchhoff: source current equals total load', () => {
    const cur = new Float32Array(N * N);
    for (let i = 0; i < cur.length; i++) cur[i] = (i % 5) * 0.4;
    const sources = [centre];
    const r = solvePdn({ w: N, h: N, currentA: cur, sources, node, vrmPhases: 6 });
    const total = cur.reduce((a, b) => a + b, 0);
    let srcI = 0;
    const gs = 6 / 0.006;
    for (let y = 4; y < 6; y++) for (let x = 4; x < 6; x++) srcI += gs * (1 - r.voltage[y * N + x]);
    expect(Math.abs(srcI - total) / total).toBeLessThan(1e-3);
  });

  it('current flows between domains at different voltages', () => {
    const r = solvePdn({
      w: N, h: N, currentA: load(0), node, vrmPhases: 6,
      sources: [
        { x: 0, y: 0, w: 2, h: 2, voltage: 1.0 },
        { x: 8, y: 8, w: 2, h: 2, voltage: 0.8 },
      ],
    });
    expect(r.peakCurrentDensity).toBeGreaterThan(1);
    expect(r.lossW).toBeGreaterThan(0);
    expect(r.worstDroop).toBe(0); // no loaded cells
  });

  it('no sources: zero voltage, full droop, no loss', () => {
    const r = run({ sources: [] });
    expect(Array.from(r.voltage).every((v) => v === 0)).toBe(true);
    expect(r.worstDroop).toBe(1);
    expect(r.lossW).toBe(0);
  });

  it('never returns negative or NaN voltages under absurd load', () => {
    const r = run({ currentA: load(1000) });
    for (const v of r.voltage) {
      expect(Number.isNaN(v)).toBe(false);
      expect(v).toBeGreaterThanOrEqual(0);
    }
    expect(Number.isFinite(r.worstDroop)).toBe(true);
  });

  it('is fast on 20x20', () => {
    const cur = new Float32Array(400).fill(0.5);
    const src: PowerSource[] = [{ x: 9, y: 9, w: 2, h: 2, voltage: 1 }];
    const t0 = performance.now();
    for (let k = 0; k < 1000; k++) solvePdn({ w: 20, h: 20, currentA: cur, sources: src, node, vrmPhases: 8 });
    const ms = performance.now() - t0;
    console.log(`pdn: ${(ms / 1000).toFixed(4)} ms per 20x20 solve`);
    expect(ms).toBeLessThan(2000);
  });
});

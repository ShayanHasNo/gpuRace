import { describe, expect, it } from 'vitest';
import { COOLER_ORDER, MEMORY_ORDER, NODE_ORDER, TECH } from '../src/sim/catalog';
import { WORKLOADS, WORKLOAD_BY_ID } from '../src/sim/workloads';
import { OP_CLASSES } from '../src/sim/types';
import { LIBRARY_BY_ID, prepare } from '../src/workloads';

const nodes = NODE_ORDER.map((id) => TECH.nodes[id]);

function numbers(obj: object, path = ''): [string, number][] {
  const out: [string, number][] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'number') out.push([`${path}${k}`, v]);
    else if (v && typeof v === 'object') out.push(...numbers(v, `${path}${k}.`));
  }
  return out;
}

describe('catalog', () => {
  it('order arrays match tables', () => {
    expect(NODE_ORDER).toEqual(['n250', 'n180', 'n130', 'n90', 'n65', 'n45', 'n28', 'n16', 'n7', 'n3']);
    expect([...NODE_ORDER].sort()).toEqual(Object.keys(TECH.nodes).sort());
    expect(MEMORY_ORDER).toEqual(['sdr', 'ddr', 'gddr3', 'gddr5', 'gddr6', 'gddr7', 'hbm', 'hbm3']);
    expect([...MEMORY_ORDER].sort()).toEqual(Object.keys(TECH.memories).sort());
    expect(COOLER_ORDER).toEqual([
      'passive', 'alu-fan', 'copper-tower', 'vapor-chamber', 'aio-liquid', 'custom-loop', 'phase-change',
    ]);
    expect([...COOLER_ORDER].sort()).toEqual(Object.keys(TECH.coolers).sort());
    expect(Object.keys(TECH.cacheCells).sort()).toEqual(['edram', 'fast-sram', 'sram', 'sttram']);
    expect(Object.keys(TECH.clocks).sort()).toEqual(['async', 'htree', 'mesh', 'resonant']);
  });

  it('record keys match ids', () => {
    for (const table of [TECH.nodes, TECH.memories, TECH.coolers, TECH.cacheCells, TECH.clocks]) {
      for (const [k, v] of Object.entries(table)) expect(v.id).toBe(k);
    }
  });

  it('anchors', () => {
    const n = TECH.nodes;
    expect(n.n250.density).toBe(100);
    expect(n.n250.gateDelayPs).toBe(60);
    expect(n.n250.waferCells).toBe(28000);
    expect(n.n180.waferCells).toBe(28000);
    expect(n.n130.waferCells).toBe(64000);
    expect(n.n250.vNominal).toBe(2.5);
    expect(n.n3.vNominal).toBe(0.7);
    expect(n.n250.vth).toBeCloseTo(0.5, 9);
    expect(n.n3.vth).toBeCloseTo(0.3, 9);
    expect(n.n250.defectsPerCell).toBeCloseTo(0.004, 9);
    expect(n.n3.defectsPerCell).toBeCloseTo(0.012, 9);
    expect(n.n250.routingLanesPerCell).toBe(24);
    expect(n.n3.routingLanesPerCell).toBe(80);
    expect(TECH.coolers['phase-change'].ambientC).toBe(-10);
    expect(TECH.memories.gddr7.edgeCellsPerChannel).toBe(3);
    expect(TECH.memories.hbm.stacked).toBe(true);
  });

  it('node monotonic rules', () => {
    for (let i = 1; i < nodes.length; i++) {
      const a = nodes[i - 1];
      const b = nodes[i];
      expect(b.density).toBeGreaterThan(a.density);
      expect(b.gateDelayPs).toBeLessThan(a.gateDelayPs);
      expect(b.switchNjPerUnit).toBeLessThan(a.switchNjPerUnit);
      expect(b.vNominal).toBeLessThan(a.vNominal);
      expect(b.vth).toBeLessThan(a.vth);
      expect(b.defectsPerCell).toBeGreaterThan(a.defectsPerCell);
      expect(b.speedSigma).toBeGreaterThan(a.speedSigma);
      expect(b.routingLanesPerCell).toBeGreaterThan(a.routingLanesPerCell);
      expect(b.gridOhmsPerCell).toBeGreaterThan(a.gridOhmsPerCell);
      expect(b.emLimitAPerCell).toBeGreaterThan(a.emLimitAPerCell);
      expect(b.waferCost).toBeGreaterThan(a.waferCost);
      expect(b.maskCost).toBeGreaterThan(a.maskCost);
    }
    const idx = (id: string) => NODE_ORDER.indexOf(id);
    // wire delay falls to n45, flat at n28, then rises
    for (let i = 1; i <= idx('n45'); i++) expect(nodes[i].wireDelayPsPerCell).toBeLessThan(nodes[i - 1].wireDelayPsPerCell);
    expect(TECH.nodes.n28.wireDelayPsPerCell).toBe(TECH.nodes.n45.wireDelayPsPerCell);
    for (let i = idx('n16'); i < nodes.length; i++) {
      expect(nodes[i].wireDelayPsPerCell).toBeGreaterThan(nodes[i - 1].wireDelayPsPerCell);
    }
    // leakage per cell climbs to n28, drops at n16, then rises again
    const perCell = (n: (typeof nodes)[number]) => n.leakWPerUnit * n.density;
    for (let i = 1; i <= idx('n28'); i++) expect(perCell(nodes[i])).toBeGreaterThan(perCell(nodes[i - 1]));
    expect(perCell(TECH.nodes.n16)).toBeLessThan(perCell(TECH.nodes.n28));
    for (let i = idx('n7'); i < nodes.length; i++) expect(perCell(nodes[i])).toBeGreaterThan(perCell(nodes[i - 1]));
  });

  it('voltages are consistent', () => {
    for (const n of nodes) {
      expect(n.vMin).toBeLessThan(n.vNominal);
      expect(n.vNominal).toBeLessThan(n.vMax);
      expect(n.vMin).toBeGreaterThan(n.vth);
      expect(n.vMin).toBeGreaterThanOrEqual(0.6 * n.vNominal - 1e-9);
    }
  });

  it('memories get faster and cheaper per GB within the gddr line', () => {
    const line = ['sdr', 'ddr', 'gddr3', 'gddr5', 'gddr6', 'gddr7'].map((id) => TECH.memories[id]);
    for (let i = 1; i < line.length; i++) {
      expect(line[i].gbpsPerChannel).toBeGreaterThan(line[i - 1].gbpsPerChannel);
      expect(line[i].latencyNs).toBeLessThan(line[i - 1].latencyNs);
      expect(line[i].wattsPerChannel).toBeGreaterThan(line[i - 1].wattsPerChannel);
      expect(line[i].dollarsPerGB).toBeLessThan(line[i - 1].dollarsPerGB);
      expect(line[i].dollarsPerChannel).toBeGreaterThan(line[i - 1].dollarsPerChannel);
    }
    for (const m of Object.values(TECH.memories)) {
      if (m.stacked) {
        expect(m.edgeCellsPerChannel).toBe(0);
        expect(m.channelsPerCell).toBeGreaterThan(0);
      } else {
        expect(m.channelsPerCell).toBe(0);
        expect(m.stackHeatPerChannel).toBe(0);
      }
    }
  });

  it('coolers: cost and conductance rise with tier', () => {
    const c = COOLER_ORDER.map((id) => TECH.coolers[id]);
    for (let i = 1; i < c.length; i++) {
      expect(c[i].cellWPerK).toBeGreaterThan(c[i - 1].cellWPerK);
      expect(c[i].cost).toBeGreaterThan(c[i - 1].cost);
    }
  });

  it('every numeric field is finite and non-negative', () => {
    for (const table of Object.values(TECH)) {
      for (const entry of Object.values(table)) {
        for (const [path, v] of numbers(entry as object)) {
          expect(Number.isFinite(v), path).toBe(true);
          if (path !== 'ambientC') expect(v, path).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });
});

describe('workloads', () => {
  it('has seven unique ids', () => {
    expect(WORKLOADS).toHaveLength(7);
    const ids = WORKLOADS.map((w) => w.id);
    expect(new Set(ids).size).toBe(7);
    expect(ids).toEqual(['raster', 'raytrace', 'compute', 'matrix', 'esports', 'mobile', 'workstation']);
    for (const w of WORKLOADS) expect(WORKLOAD_BY_ID[w.id]).toBe(w);
  });

  it('mixes sum to 1', () => {
    for (const w of WORKLOADS) {
      const sum = OP_CLASSES.reduce((s, k) => s + w.mix[k], 0);
      // The generator re-rounds the largest class to 5 significant figures, so the sum is only exact to ~1e-5.
      expect(Math.abs(sum - 1), w.id).toBeLessThan(1e-5);
      for (const k of OP_CLASSES) {
        expect(w.mix[k], `${w.id}.${k}`).toBeGreaterThanOrEqual(0);
        expect(w.mix[k], `${w.id}.${k}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it('memPerOp is finite and non-negative, and zero-mix classes are not charged', () => {
    for (const w of WORKLOADS) {
      for (const k of OP_CLASSES) {
        expect(Number.isFinite(w.memPerOp[k]), `${w.id}.${k}`).toBe(true);
        expect(w.memPerOp[k], `${w.id}.${k}`).toBeGreaterThanOrEqual(0);
        expect(w.memPerOp[k], `${w.id}.${k}`).toBeLessThanOrEqual(4);
        if (w.mix[k] === 0) expect(w.memPerOp[k], `${w.id}.${k}`).toBe(0);
      }
    }
  });

  it('numbers are finite and in range; text present and unique', () => {
    for (const w of WORKLOADS) {
      expect(w.name.length, w.id).toBeGreaterThan(0);
      expect(w.description.length, w.id).toBeGreaterThan(20);
      for (const [path, v] of numbers(w)) {
        expect(Number.isFinite(v), `${w.id}.${path}`).toBe(true);
        expect(v, `${w.id}.${path}`).toBeGreaterThanOrEqual(0);
      }
      expect(w.ilp, w.id).toBeGreaterThanOrEqual(1);
      expect(w.ilp, w.id).toBeLessThanOrEqual(8);
      expect(w.latencyWeight, w.id).toBeLessThanOrEqual(1);
      expect(w.burstiness, w.id).toBeLessThanOrEqual(1);
      expect(w.branchRate, w.id).toBeLessThanOrEqual(1);
      expect(w.branchEntropy, w.id).toBeLessThanOrEqual(1);
      expect(w.streamFraction, w.id).toBeLessThanOrEqual(1);
      expect(w.serialFraction, w.id).toBeLessThan(1);
      expect(w.parallelWidth, w.id).toBeGreaterThanOrEqual(1);
      expect(w.workingSetBytes, w.id).toBeGreaterThan(0);
      expect(w.opsPerFrame, w.id).toBeGreaterThan(0);
      expect(w.taskOps, w.id).toBeGreaterThan(0);
      expect(w.refFps, w.id).toBeGreaterThan(0);
    }
    expect(new Set(WORKLOADS.map((w) => w.name)).size).toBe(WORKLOADS.length);
    expect(new Set(WORKLOADS.map((w) => w.description)).size).toBe(WORKLOADS.length);
    expect(WORKLOAD_BY_ID.mobile.powerCapW).toBe(5);
  });

  it('every workload carries a measured miss curve: ascending sizes, miss in [0,1], non-increasing', () => {
    for (const w of WORKLOADS) {
      const c = w.missCurve;
      expect(c, w.id).toBeDefined();
      expect(c!.length, w.id).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < c!.length; i++) {
        expect(c![i].bytes, `${w.id}[${i}]`).toBeGreaterThan(0);
        expect(c![i].miss, `${w.id}[${i}]`).toBeGreaterThanOrEqual(0);
        expect(c![i].miss, `${w.id}[${i}]`).toBeLessThanOrEqual(1);
        if (i > 0) {
          expect(c![i].bytes, `${w.id}[${i}]`).toBeGreaterThan(c![i - 1].bytes);
          expect(c![i].miss, `${w.id}[${i}]`).toBeLessThanOrEqual(c![i - 1].miss + 1e-12);
        }
      }
    }
  });

  it('generated descriptors match a fresh derivation (compute preset)', () => {
    // PRESETS.compute in tools/derive-workloads.ts: nbody, 16384 particles, 2 steps, fp32, seed 1,
    // commandFraction 0.005 folded in as extra serial alu work.
    const commandFraction = 0.005;
    const prepared = prepare(LIBRARY_BY_ID.nbody, { particles: 16384, steps: 2 }, 'fp32', 1);
    expect(prepared.validation.pass).toBe(true);
    const d = prepared.descriptor;
    const expected = Object.fromEntries(OP_CLASSES.map((k) => [k, d.mix[k] * (1 - commandFraction)])) as Record<string, number>;
    expected.alu += commandFraction;
    const got = WORKLOAD_BY_ID.compute;
    for (const k of OP_CLASSES) expect(Math.abs(got.mix[k] - expected[k]), `mix.${k}`).toBeLessThan(1e-4);
    expect(got.serialFraction).toBeCloseTo(d.serialFraction * (1 - commandFraction) + commandFraction, 4);
    expect(got.precision).toBe('fp32');
  });
});

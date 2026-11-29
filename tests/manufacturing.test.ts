import { describe, expect, it } from 'vitest';
import { manufacture, memoryChannels, perimeterCells, diesPerWafer } from '../src/sim/manufacturing';
import type { Block, GpuDesign, TechCatalog } from '../src/sim/types';

const tech: TechCatalog = {
  nodes: {
    n7: {
      id: 'n7', name: 'N7', density: 10, gateDelayPs: 15, wireDelayPsPerCell: 8, switchNjPerUnit: 0.001,
      leakWPerUnit: 0.001, leakDoublingC: 20, vNominal: 0.9, vMin: 0.6, vMax: 1.1, vth: 0.3,
      defectsPerCell: 0.002, speedSigma: 0.05, routingLanesPerCell: 16, gridOhmsPerCell: 0.001,
      emLimitAPerCell: 1, lateralWPerK: 0.1, waferCost: 9000, maskCost: 2e7, waferCells: 70000,
    },
    n3: {
      id: 'n3', name: 'N3', density: 30, gateDelayPs: 10, wireDelayPsPerCell: 9, switchNjPerUnit: 0.0005,
      leakWPerUnit: 0.002, leakDoublingC: 18, vNominal: 0.75, vMin: 0.5, vMax: 0.95, vth: 0.25,
      defectsPerCell: 0.004, speedSigma: 0.09, routingLanesPerCell: 12, gridOhmsPerCell: 0.002,
      emLimitAPerCell: 0.6, lateralWPerK: 0.1, waferCost: 18000, maskCost: 5e7, waferCells: 70000,
    },
  },
  memories: {
    gddr: {
      id: 'gddr', name: 'GDDR', gbpsPerChannel: 64, latencyNs: 90, wattsPerChannel: 2, edgeCellsPerChannel: 2,
      stacked: false, channelsPerCell: 0, stackHeatPerChannel: 0, dollarsPerGB: 4, dollarsPerChannel: 3,
    },
    hbm: {
      id: 'hbm', name: 'HBM', gbpsPerChannel: 200, latencyNs: 100, wattsPerChannel: 3, edgeCellsPerChannel: 0,
      stacked: true, channelsPerCell: 0.5, stackHeatPerChannel: 1, dollarsPerGB: 12, dollarsPerChannel: 20,
    },
  },
  coolers: { air: { id: 'air', name: 'Air', cellWPerK: 0.01, spreadWPerK: 0.05, maxWatts: 250, ambientC: 25, cost: 30 } },
  cacheCells: {
    sram: { id: 'sram', name: 'SRAM', kbPerUnit: 1, delayFactor: 1, leakFactor: 1, defectFactor: 1.5 },
  },
  clocks: {},
};

function design(over: Partial<GpuDesign> = {}, pkg: Partial<GpuDesign['pkg']> = {}): GpuDesign {
  const blocks: Block[] = [
    { id: 'c0', kind: 'compute', x: 2, y: 2, w: 6, h: 6, pipelineDepth: 8, issueWidth: 2, units: { alu: 1, fp: 1, vec: 1, tex: 1, bp: 0 } },
    { id: 'l2', kind: 'cache', x: 8, y: 2, w: 4, h: 6, assoc: 8, lineBytes: 64, cell: 'sram' },
    { id: 'mc', kind: 'memctl', x: 0, y: 0, w: 4, h: 1 },
  ];
  return {
    name: 't', dieW: 16, dieH: 16, blocks, links: [],
    pkg: { node: 'n7', memory: 'gddr', memoryGB: 8, cooler: 'air', vrmPhases: 6, guardband: 0.1, cacheRedundancy: 0, ...pkg },
    software: { focus: { shader: 1, batch: 1, hints: 1, locality: 1 } },
    ...over,
  };
}
const run = (d: GpuDesign) => manufacture({ design: d, tech, fmaxGHz: 2, seed: 1 });

describe('dies per wafer and defect yield', () => {
  it('bigger die -> fewer dies, with proportionally larger edge loss', () => {
    const a = diesPerWafer(70000, 100);
    const b = diesPerWafer(70000, 400);
    expect(b).toBeLessThan(a);
    // edge loss fraction grows with die area
    expect(1 - b / (70000 / 400)).toBeGreaterThan(1 - a / (70000 / 100));
    expect(diesPerWafer(70000, 1e6)).toBe(0);
    expect(diesPerWafer(70000, 0)).toBe(0);
  });
  it('bigger die -> lower defect yield and higher cost', () => {
    const s = run(design());
    const l = run(design({ dieW: 28, dieH: 28 }));
    expect(l.diesPerWafer).toBeLessThan(s.diesPerWafer);
    expect(l.defectYield).toBeLessThan(s.defectYield);
    expect(l.dieCost).toBeGreaterThan(s.dieCost);
    expect(l.tapeoutCost).toBeGreaterThan(s.tapeoutCost);
  });
  it('cache redundancy raises yield with diminishing returns', () => {
    const ys = [0, 0.05, 0.1, 0.15, 0.2].map((r) => run(design({}, { cacheRedundancy: r })).defectYield);
    for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThan(ys[i - 1]);
    for (let i = 2; i < ys.length; i++) expect(ys[i] - ys[i - 1]).toBeLessThan(ys[i - 1] - ys[i - 2]);
  });
  it('logic is more sensitive than empty die area', () => {
    const empty = run(design({ blocks: [] }));
    expect(empty.defectYield).toBeGreaterThan(run(design()).defectYield);
  });
});

describe('speed yield and bins', () => {
  it('zero guardband is about 50%, guardband raises speed yield', () => {
    expect(run(design({}, { guardband: 0 })).speedYield).toBeCloseTo(0.5, 5);
    const ys = [0, 0.03, 0.06, 0.1, 0.2].map((g) => run(design({}, { guardband: g })).speedYield);
    for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThan(ys[i - 1]);
  });
  it('higher-sigma node needs more guardband', () => {
    expect(run(design({}, { node: 'n3', guardband: 0.06 })).speedYield).toBeLessThan(
      run(design({}, { node: 'n7', guardband: 0.06 })).speedYield,
    );
  });
  it('bigger die has wider speed spread', () => {
    expect(run(design({ dieW: 30, dieH: 30 }, { guardband: 0.06 })).speedYield).toBeLessThan(
      run(design({}, { guardband: 0.06 })).speedYield,
    );
  });
  it('bins sum to 1 and are ordered', () => {
    for (const g of [0, 0.05, 0.1, 0.3]) {
      const r = run(design({}, { guardband: g }));
      expect(r.bins).toHaveLength(4);
      expect(r.bins.reduce((s, b) => s + b.share, 0)).toBeCloseTo(1, 9);
      for (let i = 1; i < 4; i++) expect(r.bins[i].relativeClock).toBeGreaterThan(r.bins[i - 1].relativeClock);
      for (const b of r.bins) expect(b.share).toBeGreaterThanOrEqual(0);
    }
    // at zero guardband most passing dies sit in the bottom bin
    const r0 = run(design({}, { guardband: 0 }));
    expect(r0.bins[0].share).toBeGreaterThan(r0.bins[3].share);
  });
  it('yield = defectYield * speedYield and unitCost = die + board', () => {
    const r = run(design());
    expect(r.yield).toBeCloseTo(r.defectYield * r.speedYield, 12);
    expect(r.unitCost).toBeCloseTo(r.dieCost + r.boardCost, 9);
    expect(r.dieCost).toBeCloseTo(9000 / (r.diesPerWafer * r.yield), 6);
  });
});

describe('memory channels', () => {
  const mc = (x: number, y: number, w: number, h: number) => design({ blocks: [{ id: 'm', kind: 'memctl', x, y, w, h }] });
  it('counts perimeter cells: corner vs edge vs interior', () => {
    expect(perimeterCells({ x: 0, y: 0, w: 2, h: 2 }, 16, 16)).toBe(3);
    expect(perimeterCells({ x: 5, y: 0, w: 2, h: 2 }, 16, 16)).toBe(2);
    expect(perimeterCells({ x: 5, y: 5, w: 2, h: 2 }, 16, 16)).toBe(0);
    expect(perimeterCells({ x: 14, y: 14, w: 2, h: 2 }, 16, 16)).toBe(3);
    expect(perimeterCells({ x: 0, y: 0, w: 16, h: 16 }, 16, 16)).toBe(60);
    expect(memoryChannels(mc(0, 0, 4, 2), tech)).toBe(2); // 5 cells / 2
    expect(memoryChannels(mc(6, 14, 4, 2), tech)).toBe(2); // 4 cells / 2
    expect(memoryChannels(mc(6, 6, 4, 2), tech)).toBe(0);
  });
  it('stacked memory scales with controller area', () => {
    const d = mc(6, 6, 4, 2);
    d.pkg.memory = 'hbm';
    expect(memoryChannels(d, tech)).toBe(4); // floor(8 * 0.5)
  });
  it('more channels and optical lanes cost more board', () => {
    const few = run(mc(6, 0, 2, 1));
    const many = run(mc(0, 0, 8, 1));
    expect(many.boardCost).toBeGreaterThan(few.boardCost);
    const metal = design({ links: [{ a: 'c0', b: 'l2', lanes: 32, medium: 'metal' }] });
    const optical = design({ links: [{ a: 'c0', b: 'l2', lanes: 32, medium: 'optical' }] });
    expect(run(optical).boardCost - run(metal).boardCost).toBeCloseTo(32 * 0.4, 9);
  });
});

describe('robustness', () => {
  it('unknown tech ids fall back to the first catalog entry', () => {
    const d = design({ blocks: [{ id: 'l', kind: 'cache', x: 0, y: 0, w: 2, h: 2, assoc: 1, lineBytes: 64, cell: '??' }] },
      { node: '??', memory: '??', cooler: '??' });
    const r = run(d);
    const ref = run(design({ blocks: [{ id: 'l', kind: 'cache', x: 0, y: 0, w: 2, h: 2, assoc: 1, lineBytes: 64, cell: 'sram' }] }));
    expect(r).toEqual(ref);
  });
  it('empty catalog does not throw', () => {
    const empty: TechCatalog = { nodes: {}, memories: {}, coolers: {}, cacheCells: {}, clocks: {} };
    const r = manufacture({ design: design(), tech: empty, fmaxGHz: 1, seed: 0 });
    expect(Number.isFinite(r.unitCost)).toBe(true);
  });
  it('zero yield or zero dies gives finite capped cost', () => {
    const huge = run(design({ dieW: 300, dieH: 300 }));
    expect(huge.diesPerWafer).toBe(0);
    expect(huge.dieCost).toBe(1e9);
    expect(Number.isFinite(huge.unitCost)).toBe(true);
    const zero = run(design({ dieW: 0, dieH: 0, blocks: [] }));
    expect(zero.dieCost).toBe(1e9);
    for (const v of Object.values(zero)) if (typeof v === 'number') expect(Number.isNaN(v)).toBe(false);
  });
  it('is deterministic', () => {
    expect(run(design())).toEqual(run(design()));
  });
});

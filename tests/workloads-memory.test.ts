import { describe, expect, it } from 'vitest';
import { TECH } from '../src/sim/catalog';
import { starterDesign } from '../src/sim/presets';
import type { Precision, Workload } from '../src/sim/types';
import { OP_CLASSES } from '../src/sim/types';
import { MEMORY_WORKLOADS, gather, memcpy, pointerChase, scatter } from '../src/workloads/library/memory';
import { histogram, radixSort } from '../src/workloads/library/sort';
import { prepare, simulate } from '../src/workloads/bench';
import { Recorder } from '../src/workloads/probe';
import type { Config, RealWorkload } from '../src/workloads/types';

const CTX = { tech: TECH, swBudget: 0.2, maturity: 0.3, seed: 1 };

/** Miss fraction the descriptor predicts for a cache of `bytes` (largest curve point not above it). */
function missAt(d: Workload, bytes: number): number {
  const curve = d.missCurve ?? [];
  let m = curve.length ? curve[0].miss : 1;
  for (const p of curve) if (p.bytes <= bytes) m = p.miss;
  return m;
}

function sameStructure(a: Recorder, b: Recorder) {
  expect(Array.from(a.opCount)).toEqual(Array.from(b.opCount));
  expect(a.regions.map((r) => r.bytes)).toEqual(b.regions.map((r) => r.bytes));
  expect(a.taskCount).toBe(b.taskCount);
  expect(a.serialOps).toBe(b.serialOps);
  expect(a.ilpWidth).toBe(b.ilpWidth);
  expect(a.branchCount).toBe(b.branchCount);
}

function conformance(w: RealWorkload, cfg: Config, precision: Precision) {
  describe(`${w.id} ${JSON.stringify(cfg)} ${precision}`, () => {
    it('passes validation and yields a sane descriptor', () => {
      const p = prepare(w, cfg, precision, 7);
      expect(p.validation.pass).toBe(true);
      const d = p.descriptor;
      const mix = OP_CLASSES.reduce((s, c) => s + d.mix[c], 0);
      expect(mix).toBeCloseTo(1, 9);
      for (const v of [d.parallelWidth, d.serialFraction, d.ilp, d.branchRate, d.branchEntropy, d.workingSetBytes, d.streamFraction, d.taskOps])
        expect(Number.isFinite(v)).toBe(true);
      for (const c of OP_CLASSES) expect(Number.isFinite(d.memPerOp[c])).toBe(true);
      const r = simulate(p, starterDesign(), CTX);
      expect(Number.isFinite(r.timeSec)).toBe(true);
      expect(r.timeSec).toBeGreaterThan(0);
    });
    it('count() matches run()', () => {
      const input = w.generateInput(cfg, 3);
      const ran = new Recorder(false);
      w.run(input, cfg, precision, ran);
      const counted = new Recorder(false);
      w.count!(cfg, precision, counted);
      sameStructure(ran, counted);
    });
    it('is deterministic', () => {
      const a = prepare(w, cfg, precision, 5);
      const b = prepare(w, cfg, precision, 5);
      expect(JSON.stringify(a.descriptor)).toBe(JSON.stringify(b.descriptor));
      expect(a.validation).toEqual(b.validation);
    });
    it('fails validation when the output is corrupted', () => {
      const input = w.generateInput(cfg, 3);
      const out = w.run(input, cfg, precision, new Recorder(false)) as unknown as Int32Array | Uint32Array;
      const ref = w.reference(input, cfg);
      expect(w.validate(out, ref, precision).pass).toBe(true);
      const bad = out.slice();
      bad[Math.floor(bad.length / 2)] ^= 1;
      expect(w.validate(bad, ref, precision).pass).toBe(false);
    });
  });
}

describe('memory workloads', () => {
  it('exports four workloads', () => {
    expect(MEMORY_WORKLOADS.map((w) => w.id)).toEqual(['memcpy', 'gather', 'scatter', 'pointerChase']);
  });
  for (const w of MEMORY_WORKLOADS) conformance(w, { megabytes: 1, locality: 'uniform', indexSpread: 64 }, 'fp32');
  conformance(gather as unknown as RealWorkload, { megabytes: 1, locality: 'clustered', indexSpread: 16 }, 'fp32');
  conformance(scatter as unknown as RealWorkload, { megabytes: 1, locality: 'sorted', indexSpread: 16 }, 'fp32');

  it('pointerChase is one serial chain', () => {
    const p = prepare(pointerChase as unknown as RealWorkload, { megabytes: 1, locality: 'uniform', indexSpread: 64 }, 'fp32', 1);
    expect(p.descriptor.serialFraction).toBeGreaterThan(0.99);
    expect(p.descriptor.ilp).toBe(1);
    expect(p.descriptor.parallelWidth).toBe(1);
  });

  it('gather: sorted indices miss far less than uniform ones at 1/16 of the table', () => {
    const cfg = { megabytes: 1, indexSpread: 64 };
    const uniform = prepare(gather as unknown as RealWorkload, { ...cfg, locality: 'uniform' }, 'fp32', 1);
    const sorted = prepare(gather as unknown as RealWorkload, { ...cfg, locality: 'sorted' }, 'fp32', 1);
    const cache = (512 * 1024) / 16;
    const mu = missAt(uniform.descriptor, cache);
    const ms = missAt(sorted.descriptor, cache);
    expect(ms).toBeLessThan(mu * 0.6);
  });

  it('memcpy at a size that is verified at a reduced footprint still counts the full size', () => {
    const p = prepare(memcpy as unknown as RealWorkload, { megabytes: 128, locality: 'uniform', indexSpread: 64 }, 'fp32', 1);
    expect(p.validation.pass).toBe(true);
    expect(p.notes.length).toBeGreaterThan(0);
    expect(p.totals.workingSetBytes).toBe(128 * 1024 * 1024);
  });

  it('count() scales to the largest footprint', () => {
    for (const w of MEMORY_WORKLOADS) {
      const rec = new Recorder(false);
      w.count!({ megabytes: 4096, locality: 'uniform', indexSpread: 64 }, 'fp32', rec);
      expect(rec.totalOps).toBeGreaterThan(0);
      expect(Number.isFinite(rec.workingSetBytes)).toBe(true);
    }
  });
});

describe('radixSort', () => {
  conformance(radixSort as unknown as RealWorkload, { count: 1 << 12 }, 'fp32');
  it('is verified at a reduced size when asked for more, with exact counts', () => {
    const w = radixSort as unknown as RealWorkload;
    const rec = new Recorder(false);
    w.count!({ count: 1 << 26 }, 'fp32', rec);
    expect(rec.opCount[0]).toBeGreaterThan((1 << 26) * 4 * 5);
    expect(w.execConfig!({ count: 1 << 26 })).toEqual({ count: 1 << 22 });
  });
  it('has a serial prefix scan', () => {
    const p = prepare(radixSort as unknown as RealWorkload, { count: 1 << 12 }, 'fp32', 1);
    expect(p.descriptor.serialFraction).toBeGreaterThan(0);
  });
});

describe('histogram', () => {
  conformance(histogram as unknown as RealWorkload, { count: 1 << 14, bins: 256, distribution: 'uniform' }, 'fp32');
  conformance(histogram as unknown as RealWorkload, { count: 1 << 14, bins: 4096, distribution: 'zipf' }, 'fp32');

  it('a small bin table misses far less than a 2^20-bin one at a 64 KB cache', () => {
    const w = histogram as unknown as RealWorkload;
    const small = prepare(w, { count: 1 << 18, bins: 256, distribution: 'uniform' }, 'fp32', 1);
    const big = prepare(w, { count: 1 << 18, bins: 1 << 20, distribution: 'uniform' }, 'fp32', 1);
    // Both runs are fully traced here, so the curves are not rescaled.
    const a = missAt(small.descriptor, 64 * 1024);
    const b = missAt(big.descriptor, 64 * 1024);
    expect(a).toBeLessThan(b * 0.5);
  });

  it('zipf data is cached better than uniform data over the same bins', () => {
    const w = histogram as unknown as RealWorkload;
    const u = prepare(w, { count: 1 << 18, bins: 1 << 16, distribution: 'uniform' }, 'fp32', 1);
    const z = prepare(w, { count: 1 << 18, bins: 1 << 16, distribution: 'zipf' }, 'fp32', 1);
    expect(missAt(z.descriptor, 64 * 1024)).toBeLessThan(missAt(u.descriptor, 64 * 1024));
  });
});

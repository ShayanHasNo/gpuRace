import { describe, expect, it } from 'vitest';
import { fmtBytes, fmtFlops, fmtOps, fmtRate, fmtRel, fmtSI, fmtTime, hashString, logTicks, preparedKey } from '../src/ui/bench/format';
import { missAt, explain, BOTTLENECKS } from '../src/ui/bench/explain';
import { compareSummary, sameInputs } from '../src/ui/bench/summary';
import { LIBRARY_BY_ID, defaultConfig, prepare, simulate } from '../src/workloads';
import { starterDesign } from '../src/sim/presets';
import { TECH } from '../src/sim/catalog';
import type { GpuDesign } from '../src/sim/types';

describe('bench formatting', () => {
  it('chooses sensible units', () => {
    expect(fmtTime(3.2e-8)).toBe('32 ns');
    expect(fmtTime(4.5e-5)).toBe('45 µs');
    expect(fmtTime(0.0189)).toBe('18.9 ms');
    expect(fmtTime(2.02)).toBe('2.02 s');
    expect(fmtTime(600)).toBe('10 min');
    expect(fmtSI(3e-12, 'J')).toBe('3 pJ');
    expect(fmtSI(0.319, 'J')).toBe('319 mJ');
    expect(fmtFlops(2.1e12)).toBe('2.1 TFLOPS');
    expect(fmtOps(1.15e8)).toBe('115 M ops/s');
    expect(fmtRate(9.63e8)).toBe('963 MB/s');
    expect(fmtBytes(196608)).toBe('192 KB');
    expect(fmtRel(10, 5)).toBe('-50%');
  });
  it('keys identical inputs identically regardless of key order', () => {
    expect(preparedKey('m', 1, { a: 1, b: 2 }, 'fp32', 1)).toBe(preparedKey('m', 1, { b: 2, a: 1 }, 'fp32', 1));
    expect(preparedKey('m', 1, { a: 1 }, 'fp32', 1)).not.toBe(preparedKey('m', 1, { a: 1 }, 'fp16', 1));
    expect(hashString('x')).toMatch(/^[0-9a-f]{8}$/);
    expect(logTicks(100, 1e6, 4).every((t) => t >= 100 && t <= 1e6)).toBe(true);
  });
  it('interpolates the miss curve', () => {
    const c = [{ bytes: 1024, miss: 1 }, { bytes: 4096, miss: 0 }];
    expect(missAt(c, 2048)).toBeCloseTo(0.5);
    expect(missAt(c, 1)).toBe(1);
    expect(missAt(c, 1e9)).toBe(0);
  });
  it('explains every bottleneck key the simulator emits', () => {
    for (const k of ['memory-latency', 'branch', 'dispatch', 'parallel-width', 'burst-balance', 'allocation', 'memory-capacity', 'thermal', 'power-cap', 'serial',
      'saturated:link', 'saturated:router', 'saturated:cache', 'saturated:memory-bandwidth', 'saturated:memctl', 'saturated:dispatch']) expect(BOTTLENECKS[k]).toBeDefined();
    expect(explain('weird', 'Something odd.').noun).toBe('something odd');
  });
});

describe('compare summary', () => {
  it('is built from the numbers of two runs on identical inputs', () => {
    const w = LIBRARY_BY_ID.matmul;
    const p = prepare(w, defaultConfig(w), 'fp32', 1);
    const a = starterDesign();
    const b: GpuDesign = structuredClone(a);
    b.name = 'Matrix';
    b.blocks.push({ id: 'mat0', kind: 'fixed', fn: 'mat', x: 7, y: 0, w: 3, h: 3, pipelineDepth: 6 });
    b.links.push({ a: 'sched0', b: 'mat0', lanes: 2, medium: 'metal' }, { a: 'cache0', b: 'mat0', lanes: 8, medium: 'metal' });
    const ctx = { tech: TECH, swBudget: 0.3, maturity: 0.5, seed: 1 };
    const ra = simulate(p, a, ctx), rb = simulate(p, b, ctx);
    expect(sameInputs(ra, rb)).toBe(true);
    const s = compareSummary({ label: 'Mk I', r: ra, design: a }, { label: 'Matrix', r: rb, design: b });
    expect(s.length).toBeGreaterThanOrEqual(2);
    expect(s.length).toBeLessThanOrEqual(3);
    const fast = ra.timeSec < rb.timeSec ? 'Mk I' : 'Matrix';
    expect(s[0]).toContain(`${fast} finishes`);
  });
});

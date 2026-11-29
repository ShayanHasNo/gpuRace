/**
 * Model property tests, end to end: every number here comes from really running a workload
 * (prepare: compute, verify, trace) and asking the hardware model how a design executes it
 * (simulate). Each test first establishes its precondition from the report (the run really is
 * compute-bound, bandwidth-bound, cache-sensitive ...) and only then asserts the consequence,
 * so a failure says which part of the chain moved.
 *
 * Thresholds are set with margin below the values measured when the tests were written; the
 * measured numbers are quoted in the comments.
 */
import { describe, expect, it } from 'vitest';
import { missAt } from '../src/ui/bench/explain';
import { TECH } from '../src/sim/catalog';
import { analyzeLayout } from '../src/sim/layout';
import { starterDesign } from '../src/sim/presets';
import type { Block, GpuDesign, Precision } from '../src/sim/types';
import { LIBRARY_BY_ID, defaultConfig, prepare, simulate, type BenchResult, type Prepared } from '../src/workloads';
import { Recorder } from '../src/workloads/probe';
import type { Config } from '../src/workloads/types';

const ctx = { tech: TECH, swBudget: 0.2, maturity: 0.3, seed: 1 };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const memo = new Map<string, Prepared>();
/** prepare() with the workload's defaults under the overrides; cached because tracing is the slow part. */
function prep(id: string, cfg: Config = {}, precision: Precision = 'fp32', seed = 1): Prepared {
  const key = JSON.stringify([id, cfg, precision, seed]);
  let p = memo.get(key);
  if (!p) {
    const w = LIBRARY_BY_ID[id]!;
    p = prepare(w, { ...defaultConfig(w), ...cfg }, precision, seed);
    memo.set(key, p);
  }
  return p;
}

interface Opts {
  /** Width in cells of each of the two compute blocks (3 cells tall). */
  coreW?: number;
  cacheW?: number;
  cacheH?: number;
  /** Height of the memory controller column on the left die edge: 2 cells = 1 SDR channel. */
  memH?: number;
  node?: string;
  memory?: string;
  cooler?: string;
  volt?: number;
  /** Numeric formats of both compute blocks. */
  formats?: Precision[];
  /** Add a fixed matrix block with these formats, linked to the scheduler and the cache. */
  mat?: Precision[];
}

/**
 * A variant of the starter design on a 16 x 10 die. Layout: memory controller column, cache,
 * scheduler column, two compute blocks, clock and power in the middle band (so growing the
 * cores never moves them), and room on the right for a matrix block.
 */
function variant(o: Opts = {}): GpuDesign {
  const d = structuredClone(starterDesign());
  const coreW = o.coreW ?? 4, cacheW = o.cacheW ?? 2, cacheH = o.cacheH ?? 4, memH = o.memH ?? 4;
  const sx = 1 + cacheW; // scheduler column
  const core = (id: string, y: number): Block => ({
    id, kind: 'compute', x: sx + 1, y, w: coreW, h: 3, pipelineDepth: 5, issueWidth: 1,
    units: { alu: 2, fp: 3, vec: 1, tex: 3, bp: 0.5 }, ...(o.formats ? { formats: o.formats } : {}),
  });
  d.dieW = 16;
  d.dieH = 10;
  d.blocks = [
    { id: 'mem0', kind: 'memctl', x: 0, y: Math.floor((10 - memH) / 2), w: 1, h: memH },
    { id: 'cache0', kind: 'cache', x: 1, y: Math.floor((10 - cacheH) / 2), w: cacheW, h: cacheH, assoc: 2, lineBytes: 64, cell: 'sram' },
    core('core0', 1),
    core('core1', 6),
    { id: 'sched0', kind: 'scheduler', x: sx, y: 4, w: 1, h: 2, policy: 'static', queueDepth: 16 },
    { id: 'clk0', kind: 'clock', x: sx + 2, y: 4, w: 1, h: 1, tech: 'htree', targetGHz: null },
    { id: 'pwr0', kind: 'power', x: sx + 4, y: 4, w: 2, h: 2, voltage: o.volt ?? 2.5 },
  ];
  d.links = [
    { a: 'mem0', b: 'cache0', lanes: 8, medium: 'metal' },
    { a: 'cache0', b: 'core0', lanes: 8, medium: 'metal' },
    { a: 'cache0', b: 'core1', lanes: 8, medium: 'metal' },
    { a: 'sched0', b: 'core0', lanes: 2, medium: 'metal' },
    { a: 'sched0', b: 'core1', lanes: 2, medium: 'metal' },
  ];
  if (o.mat) {
    d.blocks.push({ id: 'mat0', kind: 'fixed', fn: 'mat', x: sx + 7, y: 4, w: 3, h: 2, pipelineDepth: 6, formats: o.mat });
    d.links.push({ a: 'sched0', b: 'mat0', lanes: 2, medium: 'metal' }, { a: 'cache0', b: 'mat0', lanes: 8, medium: 'metal' });
  }
  d.pkg = { ...d.pkg, node: o.node ?? 'n250', memory: o.memory ?? 'sdr', memoryGB: 2, cooler: o.cooler ?? 'alu-fan' };
  return d;
}

/** Simulate on a design whose layout is checked first, so a broken variant cannot pass silently. */
function bench(d: GpuDesign, p: Prepared): BenchResult {
  expect(analyzeLayout(d, TECH).valid, `layout of ${d.name} (${d.pkg.node}, ${d.pkg.memory})`).toBe(true);
  const r = simulate(p, d, ctx);
  expect(r.valid).toBe(true);
  return r;
}

const share = (r: BenchResult, key: string) => r.report.bottlenecks.find((b) => b.key === key)?.share ?? 0;
const blockUtil = (r: BenchResult, id: string) => r.report.blocks.find((b) => b.id === id)!.utilisation;
const gain = (after: BenchResult, before: BenchResult) => after.opsPerSec / before.opsPerSec;

// Preparing and tracing the larger workloads takes a few hundred ms each.
const T = 60_000;

// ---------------------------------------------------------------------------
// 1. Compute area
// ---------------------------------------------------------------------------

describe('compute area', { timeout: T }, () => {
  // Measured (ops/s, base = 4-cell-wide cores, doubled = 8): nbody 2.49e8 -> 4.71e8 (x1.89);
  // memcpy 64 MB 2.58e7 -> 3.10e7 (x1.20); gather 64 MB 3.07e7 -> 4.40e7 (x1.43); matmul 512
  // untiled 7.68e7 -> 1.26e8 (x1.65).
  const base = variant({ memH: 2 });
  const doubled = variant({ memH: 2, coreW: 8 });
  const nbody = prep('nbody', { particles: 2048, steps: 2 });
  let computeBoundGain = 0;

  it('doubling the cores nearly doubles a compute-bound run', () => {
    const a = bench(base, nbody), b = bench(doubled, nbody);
    // Precondition: executing, not waiting. Cache-resident (80 KB working set in an 88 KB cache), no memory stall in the report.
    expect(a.utilisation).toBeGreaterThan(0.9);
    expect(share(a, 'memory-latency')).toBeLessThan(0.05);
    expect(blockUtil(a, 'mem0')).toBeLessThan(0.01);
    computeBoundGain = gain(b, a);
    expect(computeBoundGain).toBeGreaterThan(1.7);
    expect(b.peakOpsPerSec / a.peakOpsPerSec).toBeGreaterThan(1.7);
  });

  it('does much less for a run limited by memory bandwidth (memcpy)', () => {
    const p = prep('memcpy', { megabytes: 64 });
    const a = bench(base, p), b = bench(doubled, p);
    // Precondition: the memory controller is nearly saturated, the cores are nearly idle, and the stall is memory.
    expect(blockUtil(a, 'mem0')).toBeGreaterThan(0.6);
    expect(a.utilisation).toBeLessThan(0.2);
    expect(a.report.bottlenecks[0]!.key).toBe('memory-latency');
    expect(gain(b, a)).toBeLessThan(1.35);
    // peak throughput doubled, so the gain was available and the memory system refused it
    expect(b.peakOpsPerSec / a.peakOpsPerSec).toBeGreaterThan(1.7);
    expect(gain(b, a)).toBeLessThan(computeBoundGain - 0.4);
  });

  it('does less for a run limited by memory latency (random gather)', () => {
    const p = prep('gather', { megabytes: 64, locality: 'uniform' });
    const a = bench(base, p), b = bench(doubled, p);
    expect(a.utilisation).toBeLessThan(0.15);
    expect(share(a, 'memory-latency')).toBeGreaterThan(0.8);
    // More cores overlap more misses, so some gain remains; it is still far below the compute-bound gain.
    expect(gain(b, a)).toBeLessThan(1.6);
    expect(gain(b, a)).toBeLessThan(computeBoundGain - 0.3);
  });

  it('does less for a large untiled matrix multiply', () => {
    const p = prep('matmul', { size: 512, tile: 0, batch: 1 });
    const a = bench(base, p), b = bench(doubled, p);
    // Precondition: well under peak, and the biggest named loss is the memory stall (41-44% measured).
    expect(a.utilisation).toBeLessThan(0.6);
    expect(a.report.bottlenecks[0]!.key).toBe('memory-latency');
    // Weaker than the other two: x1.65 against x1.89 (the model lets extra cores hide some latency).
    expect(gain(b, a)).toBeLessThan(computeBoundGain - 0.15);
  });
});

// ---------------------------------------------------------------------------
// 2. Memory bandwidth
// ---------------------------------------------------------------------------

describe('memory bandwidth', { timeout: T }, () => {
  // Measured: memcpy 64 MB, 1 SDR channel 2.58e7 ops/s; 2 channels 4.24e7 (x1.65); DDR 4.47e7 (x1.73);
  // nbody is unchanged (x1.000) in all three.
  const one = variant({ memH: 2 });
  const two = variant({ memH: 4 });
  const ddr = variant({ memH: 2, memory: 'ddr' });

  it('more controller edge cells or faster memory speed up a bandwidth-bound run', () => {
    const p = prep('memcpy', { megabytes: 64 });
    const a = bench(one, p);
    expect(blockUtil(a, 'mem0')).toBeGreaterThan(0.7);
    expect(a.utilisation).toBeLessThan(0.1);
    const more = bench(two, p), faster = bench(ddr, p);
    expect(blockUtil(more, 'mem0')).toBeLessThan(blockUtil(a, 'mem0'));
    expect(gain(more, a)).toBeGreaterThan(1.4);
    expect(gain(faster, a)).toBeGreaterThan(1.4);
  });

  it('streaming adds and a large gather also gain from bandwidth', () => {
    const add = prep('vecAdd', { length: 16777216 });
    const a = bench(one, add);
    expect(blockUtil(a, 'mem0')).toBeGreaterThan(0.6);
    expect(gain(bench(two, add), a)).toBeGreaterThan(1.25); // measured x1.41
    expect(gain(bench(ddr, add), a)).toBeGreaterThan(1.3); // measured x1.50
  });

  it('does nothing for a cache-resident compute-bound run', () => {
    const p = prep('nbody', { particles: 2048, steps: 2 });
    const a = bench(one, p);
    // Precondition: no traffic reaches memory at all.
    expect(blockUtil(a, 'mem0')).toBeLessThan(0.01);
    expect(a.utilisation).toBeGreaterThan(0.9);
    expect(gain(bench(two, p), a)).toBeCloseTo(1, 2);
    expect(gain(bench(ddr, p), a)).toBeCloseTo(1, 2);
  });
});

// ---------------------------------------------------------------------------
// 3. Cache size
// ---------------------------------------------------------------------------

describe('cache size', { timeout: T }, () => {
  // Tiled matmul 256, tile 64: the measured miss curve is 43% at 14 KB, 5% at 28 KB and flat after.
  // Caches of 22 KB (1x2 cells), 44 KB (2x2) and 133 KB (2x6) on this node:
  // 6.98e7 -> 1.07e8 ops/s (x1.53) for 22 -> 44 KB, then x1.01 for 44 -> 133 KB.
  const small = variant({ cacheW: 1, cacheH: 2 });
  const mid = variant({ cacheW: 2, cacheH: 2 });
  const large = variant({ cacheW: 2, cacheH: 6 });
  const capKB = (r: BenchResult) => r.report.blocks.find((b) => b.id === 'cache0')!.capacityKB!;

  it('a bigger cache helps where the measured miss curve falls', () => {
    const p = prep('matmul', { size: 256, tile: 64, batch: 1 });
    const a = bench(small, p), b = bench(mid, p);
    const curve = p.descriptor.missCurve!;
    // Precondition: the two capacities straddle the drop in the workload's own miss curve.
    const missA = missAt(curve, capKB(a) * 1024)!, missB = missAt(curve, capKB(b) * 1024)!;
    expect(capKB(b)).toBeGreaterThan(capKB(a) * 1.9);
    expect(missA - missB).toBeGreaterThan(0.1); // interpolated: about 0.19 -> 0.05
    expect(gain(b, a)).toBeGreaterThan(1.3);
  });

  it('and stops helping once the curve is flat', () => {
    const p = prep('matmul', { size: 256, tile: 64, batch: 1 });
    const b = bench(mid, p), c = bench(large, p);
    const curve = p.descriptor.missCurve!;
    expect(missAt(curve, capKB(b) * 1024)! - missAt(curve, capKB(c) * 1024)!).toBeLessThan(0.05);
    expect(gain(c, b)).toBeLessThan(1.05);
  });

  it('does not help pure streaming (memcpy, colour conversion)', () => {
    for (const [id, cfg] of [['memcpy', { megabytes: 16 }], ['colorConvert', { width: 512, height: 512 }]] as [string, Config][]) {
      const p = prep(id, cfg);
      // Precondition: a measured curve that never leaves ~100% misses over the whole range of caches that fit on the die.
      expect(Math.min(...p.descriptor.missCurve!.map((m) => m.miss)), id).toBeGreaterThan(0.99);
      const a = bench(small, p), b = bench(large, p);
      expect(capKB(b), id).toBeGreaterThan(capKB(a) * 5);
      expect(gain(b, a), id).toBeGreaterThan(0.99);
      expect(gain(b, a), id).toBeLessThan(1.01);
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Fixed matrix block and numeric formats
// ---------------------------------------------------------------------------

describe('fixed matrix block', { timeout: T }, () => {
  // Measured vs the same die without it (ops/s ratio): fp16 matmul x8.77 with a native fp16 block;
  // fp32 matmul x1.97 on the same fp16-only block but x4.72 on an fp32 block; rasterize x0.98; radix sort x0.92.
  const none = variant();
  const mat16 = variant({ mat: ['fp16'] });
  const mat32 = variant({ mat: ['fp32'] });

  it('speeds up fp16 matmul a lot', () => {
    const p = prep('matmul', { size: 256, tile: 32, batch: 1 }, 'fp16');
    expect(p.descriptor.mix.mat).toBeGreaterThan(0.9); // the work really is matrix work
    expect(p.validation.pass).toBe(true);
    expect(gain(bench(mat16, p), bench(none, p))).toBeGreaterThan(5);
  });

  it('speeds up fp32 matmul less: the block has no native fp32, so there is no packing gain', () => {
    const p16 = prep('matmul', { size: 256, tile: 32, batch: 1 }, 'fp16');
    const p32 = prep('matmul', { size: 256, tile: 32, batch: 1 }, 'fp32');
    const g16 = gain(bench(mat16, p16), bench(none, p16));
    const g32 = gain(bench(mat16, p32), bench(none, p32));
    expect(g32).toBeGreaterThan(1); // still dense matrix hardware
    expect(g32).toBeLessThan(g16 / 2);
    // the same fp32 work on a block that does list fp32 gains more than on the fp16-only block
    expect(gain(bench(mat32, p32), bench(none, p32))).toBeGreaterThan(g32 * 1.5);
  });

  it('does nothing for rasterize or radix sort (and costs a little area, heat and clock)', () => {
    for (const [id, cfg] of [['rasterize', { width: 320, height: 240, triangles: 1024 }], ['radixSort', { count: 262144 }]] as [string, Config][]) {
      const p = prep(id, cfg);
      expect(p.descriptor.mix.mat, id).toBe(0); // no matrix work to accelerate
      const g = gain(bench(mat16, p), bench(none, p));
      expect(g, id).toBeLessThan(1.02);
      expect(g, id).toBeGreaterThan(0.85);
    }
  });
});

describe('compute block formats', { timeout: T }, () => {
  // Measured: int8 convolution 2.73e8 -> 7.44e8 ops/s (x2.73) with ['fp32', 'int8']; the same die on fp32
  // work: nbody x0.965, fp32 convolution x0.966. Every further format costs more (five formats: x0.88 on nbody).
  const plain = variant();
  const int8 = variant({ formats: ['fp32', 'int8'] });
  const many = variant({ formats: ['int8', 'fp32', 'bf16', 'fp16', 'fp64'] });

  it('adding int8 speeds up int8 convolution', () => {
    const p = prep('convolve', { width: 512, height: 512, kernel: 'gauss5', mode: 'full' }, 'int8');
    expect(p.validation.pass).toBe(true);
    expect(p.descriptor.mix.vec).toBeGreaterThan(0.5);
    const a = bench(plain, p);
    expect(a.utilisation).toBeGreaterThan(0.9); // compute-bound, so packing shows up in the result
    expect(gain(bench(int8, p), a)).toBeGreaterThan(2);
  });

  it('and slightly slows fp32 work (area tax)', () => {
    const cases: [string, Config][] = [['nbody', { particles: 2048, steps: 2 }], ['convolve', { width: 512, height: 512, kernel: 'gauss5', mode: 'full' }]];
    for (const [id, cfg] of cases) {
      const p = prep(id, cfg, 'fp32');
      const a = bench(plain, p);
      expect(a.utilisation, id).toBeGreaterThan(0.9);
      const g = gain(bench(int8, p), a);
      expect(g, id).toBeLessThan(1);
      expect(g, id).toBeGreaterThan(0.9);
      expect(gain(bench(many, p), a), id).toBeLessThan(g); // more formats, more tax
    }
  });
});

// ---------------------------------------------------------------------------
// 5. Thermal throttling
// ---------------------------------------------------------------------------

describe('thermal throttling', { timeout: T }, () => {
  it('a passive heatsink at high voltage throttles; a vapor chamber does not', () => {
    // Measured (nbody, 8-cell cores, 3.1 V on a 2.5 V node): passive 1.41e8 ops/s, throttle 0.73;
    // vapor chamber 5.39e8, throttle 0.
    const p = prep('nbody', { particles: 2048, steps: 2 });
    const hot = bench(variant({ coreW: 8, volt: 3.1, cooler: 'passive' }), p);
    const cool = bench(variant({ coreW: 8, volt: 3.1, cooler: 'vapor-chamber' }), p);
    expect(cool.report.throttle).toBe(0);
    expect(cool.report.bottlenecks.some((b) => b.key === 'thermal')).toBe(false);
    expect(hot.report.throttle).toBeGreaterThan(0.3);
    expect(hot.report.bottlenecks[0]!.key).toBe('thermal');
    expect(hot.opsPerSec).toBeLessThan(cool.opsPerSec * 0.5);
    expect(hot.peakTempC).toBeGreaterThan(cool.peakTempC);
  });
});

// ---------------------------------------------------------------------------
// 6. Correctness gate
// ---------------------------------------------------------------------------

describe('correctness gate', { timeout: T }, () => {
  const d = variant();

  it('an honest run is valid', () => {
    const r = simulate(prep('matmul', { size: 64, tile: 32, batch: 1 }), d, ctx);
    expect(r.prepared.validation.pass).toBe(true);
    expect(r.valid).toBe(true);
  });

  it('a wrong answer is not a result, however fast it was', () => {
    const w = LIBRARY_BY_ID.matmul!;
    const cfg = { ...defaultConfig(w), size: 64, tile: 32, batch: 1 };
    const input = w.generateInput(cfg, 1);
    const output = w.run(input, cfg, 'fp32', new Recorder(false)) as Float64Array;
    const reference = w.reference(input, cfg) as Float64Array;
    expect(w.validate(output, reference, 'fp32').pass).toBe(true);
    // Tamper with one element of the output and validate it for real.
    const bad = Float64Array.from(output);
    bad[100] += 1;
    const verdict = w.validate(bad, reference, 'fp32');
    expect(verdict.pass).toBe(false);
    expect(verdict.maxError).toBeGreaterThan(verdict.tolerance);

    const honest = prep('matmul', { size: 64, tile: 32, batch: 1 });
    const tampered: Prepared = { ...honest, validation: verdict };
    const good = simulate(honest, d, ctx), r = simulate(tampered, d, ctx);
    // The hardware model is untouched (same time, still finite) but the result no longer counts.
    expect(r.timeSec).toBe(good.timeSec);
    expect(Number.isFinite(r.timeSec) && r.timeSec > 0).toBe(true);
    expect(r.report.valid).toBe(true);
    expect(r.valid).toBe(false);
    expect(good.valid).toBe(true);
  });

  it('an invalid design is not a result either', () => {
    const broken = structuredClone(d);
    broken.blocks = broken.blocks.filter((b) => b.kind !== 'scheduler');
    broken.links = broken.links.filter((l) => l.a !== 'sched0' && l.b !== 'sched0');
    const r = simulate(prep('matmul', { size: 64, tile: 32, batch: 1 }), broken, ctx);
    expect(r.report.valid).toBe(false);
    expect(r.valid).toBe(false);
  });

  it('a format that cannot hold the answer fails verification on its own', () => {
    // fp16 overflows (max 65504) on a large dot product of big values; int4 is coarse. Whatever the verdict,
    // valid must equal "verified on a valid design".
    for (const precision of ['fp16', 'int4'] as Precision[]) {
      const p = prep('matmul', { size: 128, tile: 32, batch: 1 }, precision);
      const r = simulate(p, d, ctx);
      expect(r.valid).toBe(p.validation.pass && r.report.valid && r.timeSec > 0);
    }
  });
});

// ---------------------------------------------------------------------------
// 7. Reproducibility
// ---------------------------------------------------------------------------

describe('reproducibility', { timeout: T }, () => {
  const d = variant({ mat: ['fp16'] });
  const numbers = (r: BenchResult) => ({
    timeSec: r.timeSec, opsPerSec: r.opsPerSec, peakOpsPerSec: r.peakOpsPerSec, utilisation: r.utilisation, flops: r.flops,
    bytesPerSec: r.bytesPerSec, powerW: r.powerW, energyJ: r.energyJ, energyPerOp: r.energyPerOp, peakTempC: r.peakTempC, valid: r.valid,
    bottlenecks: r.report.bottlenecks, score: r.report.score,
  });

  it('the same workload, config, precision, seed and design give identical numbers, from scratch', () => {
    const w = LIBRARY_BY_ID.matmul!;
    const cfg = { ...defaultConfig(w), size: 128, tile: 32, batch: 1 };
    // Two independent prepare() calls, not a cached one.
    const p1 = prepare(w, cfg, 'fp16', 7), p2 = prepare(w, cfg, 'fp16', 7);
    expect(p2.descriptor).toEqual(p1.descriptor);
    expect(p2.totals).toEqual(p1.totals);
    expect(p2.validation).toEqual(p1.validation);
    const r1 = simulate(p1, d, ctx), r2 = simulate(p2, structuredClone(d), ctx);
    expect(numbers(r2)).toEqual(numbers(r1));
    expect(r1.timeSec).toBeGreaterThan(0);
  });

  it('a different seed changes the inputs but not the operation counts (matmul)', () => {
    const w = LIBRARY_BY_ID.matmul!;
    const cfg = { ...defaultConfig(w), size: 64, tile: 32, batch: 1 };
    const a = w.generateInput(cfg, 1) as { a: Float64Array; b: Float64Array };
    const b = w.generateInput(cfg, 2) as { a: Float64Array; b: Float64Array };
    expect(Array.from(b.a)).not.toEqual(Array.from(a.a));
    expect(Array.from(b.b)).not.toEqual(Array.from(a.b));
    const p1 = prep('matmul', { size: 64, tile: 32, batch: 1 }, 'fp32', 1);
    const p2 = prep('matmul', { size: 64, tile: 32, batch: 1 }, 'fp32', 2);
    expect(p2.totals.ops).toBe(p1.totals.ops);
    expect(p2.totals.tasks).toBe(p1.totals.tasks);
    expect(p2.descriptor.mix).toEqual(p1.descriptor.mix);
    expect(p2.descriptor.opsPerFrame).toBe(p1.descriptor.opsPerFrame);
    expect(p2.descriptor.workingSetBytes).toBe(p1.descriptor.workingSetBytes);
    expect(p1.validation.pass && p2.validation.pass).toBe(true);
    // and the hardware numbers follow from the (identical) descriptor
    expect(simulate(p2, d, ctx).opsPerSec).toBeCloseTo(simulate(p1, d, ctx).opsPerSec, 6);
  });
});

// ---------------------------------------------------------------------------
// 8. Problem size: good at one size, bad at another
// ---------------------------------------------------------------------------

describe('problem size crossover', { timeout: T }, () => {
  // A: more compute (8-cell cores), 11 KB cache, 1 memory channel.
  // B: half the compute (4-cell cores), 88 KB cache, 4 memory channels.
  // Tiled matmul (tile 32) ops/s, measured:
  //   size  128:  A 1.92e8   B 1.13e8   A ahead by x1.69
  //   size  512:  A 3.64e7   B 6.81e7   B ahead by x1.87
  //   size 1024:  A 1.74e7   B 3.86e7   B ahead by x2.22
  // (At size 2048 the order flips back, A x1.25: see the last test.)
  const A = variant({ coreW: 8, cacheW: 1, cacheH: 1, memH: 2 });
  const B = variant({ coreW: 4, cacheW: 2, cacheH: 4, memH: 8 });
  const at = (size: number) => prep('matmul', { size, tile: 32, batch: 1 });

  it('A wins small matmul, B wins large matmul', () => {
    const smallA = bench(A, at(128)), smallB = bench(B, at(128));
    const bigA = bench(A, at(512)), bigB = bench(B, at(512));
    expect(smallA.opsPerSec).toBeGreaterThan(smallB.opsPerSec * 1.3);
    expect(bigB.opsPerSec).toBeGreaterThan(bigA.opsPerSec * 1.3);
    // The reversal is not noise: the reports say why.
    const cacheA = (r: BenchResult) => r.report.blocks.find((b) => b.id === 'cache0')!;
    expect(cacheA(smallA).capacityKB!).toBeLessThan(cacheA(smallB).capacityKB!);
    // On the small problem both are working near their peak; on the large one A is mostly waiting on memory.
    expect(smallA.utilisation).toBeGreaterThan(0.6);
    expect(bigA.utilisation).toBeLessThan(bigB.utilisation * 0.7);
    expect(share(bigA, 'memory-latency')).toBeGreaterThan(share(smallA, 'memory-latency') + 0.2);
    // and A really does have the higher ceiling at both sizes
    expect(bigA.peakOpsPerSec).toBeGreaterThan(bigB.peakOpsPerSec * 1.5);
  });

  it('the same holds at 1024', () => {
    expect(bench(B, at(1024)).opsPerSec).toBeGreaterThan(bench(A, at(1024)).opsPerSec * 1.5);
  });

  it.fails('the order stays reversed at 2048 (it does not: A is ahead again by x1.25)', () => {
    // Recorded as a known quirk, not a feature: at 2048 the trace is stretched ~20x from a 96 x 96 run and both
    // designs sit on the flat tail of the stretched curve, so the larger compute wins again. If this starts
    // passing the stretch or the memory model changed; revisit the comment above.
    expect(bench(B, at(2048)).opsPerSec).toBeGreaterThan(bench(A, at(2048)).opsPerSec);
  });
});

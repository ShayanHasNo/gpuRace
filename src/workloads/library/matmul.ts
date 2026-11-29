/**
 * Dense matrix multiplication C = A x B, tiled, optionally batched.
 * The exemplar workload: other workloads follow this file's structure.
 */
import type { Precision } from '../../sim/types';
import { makeRng } from '../../sim/rng';
import { BYTES, compare, isInteger, quantize, relativeTolerance, roundArray } from '../precision';
import type { Probe, RealWorkload, Validation } from '../types';

interface Cfg extends Record<string, number | string> {
  /** Matrices are size x size. */
  size: number;
  /** Tile edge in elements; 0 = no tiling (whole rows). */
  tile: number;
  /** Independent multiplications in one run. */
  batch: number;
}

interface Input {
  a: Float64Array;
  b: Float64Array;
}

/** Largest size that is really multiplied; bigger problems are verified at this size. */
const EXEC_MAX = 384;
/** Largest size whose memory accesses are traced. */
const TRACE_MAX = 96;

const tileOf = (cfg: Cfg) => (cfg.tile > 0 ? Math.min(cfg.tile, cfg.size) : cfg.size);

/** Regions, structure and operation counts. Shared by run() and count() so they always agree. */
function account(cfg: Cfg, precision: Precision, probe: Probe): { a: number; b: number; c: number } {
  const n = cfg.size;
  const bytes = n * n * BYTES[precision] * cfg.batch;
  const regions = { a: probe.region('A', bytes), b: probe.region('B', bytes), c: probe.region('C', bytes) };
  const t = tileOf(cfg);
  const tiles = Math.ceil(n / t);
  // One multiply-accumulate per (i, k, j); one loop-control op per inner row segment.
  probe.ops('mat', n * n * n * cfg.batch);
  probe.ops('alu', n * n * tiles * cfg.batch);
  // Every tile of C (or every row, when untiled) can be produced independently.
  probe.tasks((cfg.tile > 0 ? tiles * tiles : n) * cfg.batch);
  probe.ilp(8);
  return regions;
}

export const matmul: RealWorkload<Cfg, Input, Float64Array> = {
  id: 'matmul',
  name: 'Matrix multiply',
  family: 'matrix',
  version: 1,
  description:
    'Multiplies two dense square matrices. The inner loop is a multiply-accumulate over rows of B into rows of C, so it rewards matrix or vector hardware, and how much of B and C stays in cache depends on the tile size.',
  unit: 'multiply',
  floatingPoint: true,
  precisions: ['fp64', 'fp32', 'fp16', 'bf16', 'int8', 'int4'],
  params: [
    { key: 'size', label: 'Matrix size', help: 'Rows and columns of A, B and C. Work grows with the cube; data with the square.', kind: 'int', values: [16, 32, 64, 128, 256, 384, 512, 1024, 2048, 4096, 8192], default: 128 },
    { key: 'tile', label: 'Tile size', help: 'Elements per tile edge. Small tiles keep the active part of B and C in cache; 0 sweeps whole rows.', kind: 'int', values: [0, 8, 16, 32, 64, 128, 256], default: 32 },
    { key: 'batch', label: 'Batch', help: 'Independent multiplications run together. More batch means more parallel work and more data.', kind: 'int', values: [1, 2, 4, 8, 16], default: 1 },
  ],

  generateInput(cfg, seed) {
    const rng = makeRng(seed);
    const n = Math.min(cfg.size, EXEC_MAX);
    const a = new Float64Array(n * n);
    const b = new Float64Array(n * n);
    for (let i = 0; i < a.length; i++) a[i] = rng.next() * 2 - 1;
    for (let i = 0; i < b.length; i++) b[i] = rng.next() * 2 - 1;
    return { a, b };
  },

  execConfig(cfg) {
    return cfg.size <= EXEC_MAX ? cfg : { ...cfg, size: EXEC_MAX, tile: cfg.tile > 0 ? Math.min(cfg.tile, EXEC_MAX) : 0 };
  },

  traceConfig(cfg) {
    if (cfg.size <= TRACE_MAX && cfg.batch === 1) return cfg;
    const size = Math.min(cfg.size, TRACE_MAX);
    // Keep the tile the same fraction of the matrix so the reuse pattern is preserved.
    const tile = cfg.tile > 0 ? Math.max(4, Math.round((cfg.tile * size) / cfg.size)) : 0;
    return { size, tile, batch: 1 };
  },

  count(cfg, precision, probe) {
    account(cfg, precision, probe);
  },

  run(input, cfg, precision, probe) {
    const n = cfg.size;
    const regions = account(cfg, precision, probe);
    const eb = BYTES[precision];
    const t = tileOf(cfg);
    const out = new Float64Array(n * n);

    // Inputs in the working format; accumulation one step wider, as real hardware does.
    let a: ArrayLike<number>;
    let b: ArrayLike<number>;
    let acc: Float32Array | Float64Array | Int32Array;
    let scale = 1;
    if (isInteger(precision)) {
      const qa = quantize(input.a, precision);
      const qb = quantize(input.b, precision);
      a = qa.q;
      b = qb.q;
      scale = qa.scale * qb.scale;
      acc = new Int32Array(n * n);
    } else {
      a = roundArray(input.a, precision);
      b = roundArray(input.b, precision);
      acc = precision === 'fp64' ? new Float64Array(n * n) : new Float32Array(n * n);
    }

    for (let i0 = 0; i0 < n; i0 += t) {
      for (let j0 = 0; j0 < n; j0 += t) {
        const j1 = Math.min(n, j0 + t);
        for (let k0 = 0; k0 < n; k0 += t) {
          const k1 = Math.min(n, k0 + t);
          const i1 = Math.min(n, i0 + t);
          for (let i = i0; i < i1; i++) {
            for (let k = k0; k < k1; k++) {
              const aik = a[i * n + k];
              const bRow = k * n;
              const cRow = i * n;
              for (let j = j0; j < j1; j++) acc[cRow + j] += aik * b[bRow + j];
              if (probe.tracing) {
                probe.touch(regions.a, (i * n + k) * eb, eb, 'mat');
                probe.run(regions.b, (bRow + j0) * eb, (j1 - j0) * eb, 'mat');
                probe.run(regions.c, (cRow + j0) * eb, (j1 - j0) * eb, 'mat');
              }
            }
          }
        }
      }
    }
    for (let i = 0; i < out.length; i++) out[i] = acc[i] * scale;
    return out;
  },

  reference(input, cfg) {
    const n = cfg.size;
    const out = new Float64Array(n * n);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < n; k++) {
        const aik = input.a[i * n + k];
        for (let j = 0; j < n; j++) out[i * n + j] += aik * input.b[k * n + j];
      }
    }
    return out;
  },

  validate(output, reference, precision): Validation {
    const n = Math.round(Math.sqrt(reference.length));
    return compare(output, reference, relativeTolerance(precision, n));
  },

  visual(input, output, cfg) {
    const n = cfg.size;
    return {
      kind: 'matrices',
      a: { rows: n, cols: n, data: input.a },
      b: { rows: n, cols: n, data: input.b },
      c: { rows: n, cols: n, data: output },
      tile: tileOf(cfg),
    };
  },
};

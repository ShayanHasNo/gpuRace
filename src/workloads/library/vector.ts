/**
 * Vector workloads: elementwise add and multiply, SAXPY, dot product, sum reduction and prefix
 * sum, on 1-D arrays of 2^10 .. 2^26 elements.
 *
 * Execution is capped at 2^22 elements (the rest is counted in closed form, see count()) and
 * the memory trace at 2^14. All work is organised in chunks of CHUNK elements, the unit that
 * one task (a workgroup) handles; the reduction and scan trees run inside a chunk and the
 * chunk results are combined afterwards.
 *
 * Numeric formats: inputs and elementwise results are held in the working precision. Sums
 * accumulate wider, as real hardware does (fp16 and bf16 into fp32, int8 into int32 and then a
 * final scale), so a long reduction does not overflow a half-precision accumulator.
 *
 * Validation is against an fp64 reference, relative to the largest reference value:
 * elementwise results use a per-format rounding bound, sums and scans a per-format bound for
 * accumulated error (see ELEM_TOL and SUM_TOL).
 */
import type { Precision } from '../../sim/types';
import { makeRng } from '../../sim/rng';
import { BYTES, compare, isInteger, roundArray, roundTo } from '../precision';
import type { ParamSpec, Probe, RealWorkload, Validation, Visual } from '../types';

/** Elements handled by one task. */
const CHUNK = 1024;
const EXEC_MAX = 1 << 22;
const TRACE_MAX = 1 << 14;
/** Elements per vector instruction: one address / loop-control op per this many. */
const VEC_WIDTH = 4;

interface Cfg extends Record<string, number | string> {
  length: number;
}

const lengthParam: ParamSpec = {
  key: 'length',
  label: 'Length',
  help: 'Number of elements. Work and data both grow in proportion; there is no reuse, so large sizes are bandwidth-bound.',
  kind: 'int',
  values: Array.from({ length: 17 }, (_, i) => 2 ** (10 + i)),
  default: 2 ** 20,
};

const ALL_PRECISIONS: Precision[] = ['fp64', 'fp32', 'fp16', 'bf16', 'int8'];

/** Allowed error for an elementwise result, relative to the largest reference value. */
const ELEM_TOL: Record<Precision, number> = { fp64: 1e-12, fp32: 3e-7, fp16: 2.5e-3, bf16: 2e-2, int8: 3e-2, int4: 0.3 };
/** Allowed error for an accumulated sum or scan, relative to the largest reference value. */
const SUM_TOL: Record<Precision, number> = { fp64: 1e-11, fp32: 1e-5, fp16: 2e-3, bf16: 1.5e-2, int8: 1e-2, int4: 0.1 };

/** Bytes of one accumulator element. */
const accBytes = (p: Precision): number => (p === 'fp64' ? 8 : 4);

const chunksOf = (n: number) => Math.ceil(n / CHUNK);
const pow2ceil = (n: number) => (n <= 1 ? 1 : 2 ** Math.ceil(Math.log2(n)));
const toF64 = (a: ArrayLike<number>): Float64Array => (a instanceof Float64Array ? a : Float64Array.from(a));

const execConfig = (cfg: Cfg): Cfg => (cfg.length <= EXEC_MAX ? cfg : { ...cfg, length: EXEC_MAX });
const traceConfig = (cfg: Cfg): Cfg => (cfg.length <= TRACE_MAX ? cfg : { ...cfg, length: TRACE_MAX });

/** At most 512 evenly spaced points of an array, for drawing. */
function downsample(a: ArrayLike<number>, max = 512): Float64Array {
  const n = a.length;
  const stride = Math.max(1, Math.ceil(n / max));
  const out = new Float64Array(Math.ceil(n / stride));
  for (let i = 0; i < out.length; i++) out[i] = a[i * stride];
  return out;
}

interface VecIn {
  x: Float64Array;
  y: Float64Array;
  /** Scalar multiplier (SAXPY only). */
  a: number;
}

/** Signed data for elementwise work, non-negative data for sums (so the result is well conditioned). */
function makeInput(cfg: Cfg, seed: number, signed: boolean): VecIn {
  const rng = makeRng(seed);
  const n = cfg.length;
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  if (signed) {
    for (let i = 0; i < n; i++) x[i] = rng.next() * 2 - 1;
    for (let i = 0; i < n; i++) y[i] = rng.next() * 2 - 1;
  } else {
    for (let i = 0; i < n; i++) x[i] = rng.next();
    for (let i = 0; i < n; i++) y[i] = rng.next();
  }
  return { x, y, a: 1 + rng.next() };
}

/** int8 codes at a given scale. */
function quantizeAt(data: ArrayLike<number>, scale: number): Int8Array {
  const q = new Int8Array(data.length);
  for (let i = 0; i < q.length; i++) {
    const v = Math.round(data[i] / scale);
    q[i] = v > 127 ? 127 : v < -127 ? -127 : v;
  }
  return q;
}

const peakOf = (...arrays: ArrayLike<number>[]): number => {
  let peak = 0;
  for (const a of arrays) for (let i = 0; i < a.length; i++) peak = Math.max(peak, Math.abs(a[i]));
  return peak;
};

/** In-place pairwise tree sum of buf[0..m); the result is left in buf[0]. Exactly m - 1 additions. */
function pairwise(buf: Float32Array | Float64Array | Int32Array, m: number): void {
  while (m > 1) {
    const h = m >> 1;
    const base = m - h;
    for (let i = 0; i < h; i++) buf[i] += buf[base + i];
    m = base;
  }
}

// ---------------------------------------------------------------------------------------------
// Elementwise: vecAdd, vecMul, saxpy
// ---------------------------------------------------------------------------------------------

type ElemKind = 'add' | 'mul' | 'saxpy';

function elemAccount(kind: ElemKind, cfg: Cfg, precision: Precision, probe: Probe) {
  const n = cfg.length;
  const bytes = n * BYTES[precision];
  const regions = { x: probe.region('x', bytes), y: probe.region('y', bytes), out: probe.region('out', bytes) };
  // int8 needs a dequantising multiply per term; SAXPY in int8 also scales its product.
  const perElement = precision === 'int8' ? (kind === 'saxpy' ? 3 : 2) : 1;
  probe.ops('vec', n * perElement);
  probe.ops('alu', Math.ceil(n / VEC_WIDTH));
  probe.tasks(chunksOf(n));
  probe.ilp(8);
  return regions;
}

function elementwise(
  kind: ElemKind,
  id: string,
  name: string,
  description: string,
): RealWorkload<Cfg, VecIn, Float64Array> {
  return {
    id,
    name,
    family: 'vector',
    version: 1,
    description,
    unit: 'array',
    floatingPoint: true,
    precisions: ALL_PRECISIONS,
    params: [lengthParam],
    generateInput: (cfg, seed) => makeInput(cfg, seed, true),
    execConfig,
    traceConfig,
    count: (cfg, p, probe) => void elemAccount(kind, cfg, p, probe),

    run(input, cfg, precision, probe) {
      const n = cfg.length;
      const reg = elemAccount(kind, cfg, precision, probe);
      const eb = BYTES[precision];
      let out: Float64Array;
      if (isInteger(precision)) {
        const s = Math.max(peakOf(input.x, input.y), 1e-30) / 127;
        const qx = quantizeAt(input.x, s);
        const qy = quantizeAt(input.y, s);
        out = new Float64Array(n);
        if (kind === 'add') {
          for (let i = 0; i < n; i++) out[i] = (qx[i] + qy[i]) * s;
        } else if (kind === 'mul') {
          const s2 = s * s;
          for (let i = 0; i < n; i++) out[i] = qx[i] * qy[i] * s2;
        } else {
          const sa = Math.abs(input.a) / 127;
          const qa = Math.round(input.a / sa);
          const sp = sa * s;
          for (let i = 0; i < n; i++) out[i] = qa * qx[i] * sp + qy[i] * s;
        }
      } else {
        const x = roundArray(input.x, precision);
        const y = roundArray(input.y, precision);
        const o = precision === 'fp64' ? new Float64Array(n) : new Float32Array(n);
        if (kind === 'add') for (let i = 0; i < n; i++) o[i] = x[i] + y[i];
        else if (kind === 'mul') for (let i = 0; i < n; i++) o[i] = x[i] * y[i];
        else {
          const a = roundTo(input.a, precision);
          for (let i = 0; i < n; i++) o[i] = a * x[i] + y[i];
        }
        out = toF64(precision === 'fp16' || precision === 'bf16' ? roundArray(o, precision) : o);
      }
      if (probe.tracing) {
        for (let s = 0; s < n; s += CHUNK) {
          const len = Math.min(CHUNK, n - s) * eb;
          probe.run(reg.x, s * eb, len, 'vec');
          probe.run(reg.y, s * eb, len, 'vec');
          probe.run(reg.out, s * eb, len, 'vec');
        }
      }
      return out;
    },

    reference(input, cfg) {
      const out = new Float64Array(cfg.length);
      for (let i = 0; i < out.length; i++) {
        out[i] = kind === 'add' ? input.x[i] + input.y[i] : kind === 'mul' ? input.x[i] * input.y[i] : input.a * input.x[i] + input.y[i];
      }
      return out;
    },

    validate: (out, ref, p) => compare(out, ref, ELEM_TOL[p]),

    visual: (input, output): Visual => ({
      kind: 'vectors',
      inputs: [
        { label: 'x', data: downsample(input.x) },
        { label: 'y', data: downsample(input.y) },
      ],
      output: { label: kind === 'add' ? 'x + y' : kind === 'mul' ? 'x * y' : `${input.a.toFixed(2)}x + y`, data: downsample(output) },
    }),
  };
}

export const vecAdd = elementwise(
  'add',
  'vecAdd',
  'Vector add',
  'Adds two long arrays element by element. One operation per three memory accesses and no reuse, so it measures memory bandwidth rather than arithmetic.',
);
export const vecMul = elementwise(
  'mul',
  'vecMul',
  'Vector multiply',
  'Multiplies two long arrays element by element. Like vector add, almost all of the time is spent streaming data, so it rewards memory bandwidth far more than extra arithmetic units.',
);
export const saxpy = elementwise(
  'saxpy',
  'saxpy',
  'SAXPY',
  'Computes a*x + y over two long arrays: one fused multiply-add per element and three memory streams. A classic bandwidth benchmark with a little more arithmetic than a plain add.',
);

// ---------------------------------------------------------------------------------------------
// Reductions: dot, reduceSum
// ---------------------------------------------------------------------------------------------

interface Reduced {
  /** The result. */
  total: number;
  /** One partial result per chunk (the output of the in-chunk tree). */
  partials: Float64Array;
}

function reduceAccount(withProduct: boolean, cfg: Cfg, precision: Precision, probe: Probe) {
  const n = cfg.length;
  const eb = BYTES[precision];
  const t = chunksOf(n);
  const regions = {
    x: probe.region('x', n * eb),
    y: withProduct ? probe.region('y', n * eb) : -1,
    partials: probe.region('chunk partials', t * accBytes(precision)),
  };
  // Products (dot only), then an exact tree of n - 1 additions: n - t inside chunks and t - 1
  // across them. int8 adds one dequantising multiply for the final result.
  probe.ops('vec', (withProduct ? n : 0) + (n - 1) + (precision === 'int8' ? 1 : 0));
  probe.ops('alu', Math.ceil(n / VEC_WIDTH));
  probe.tasks(t);
  // The last levels of the combining tree have too few operands to spread over lanes.
  if (t > 1) probe.serial(Math.ceil(Math.log2(t)));
  probe.ilp(8);
  return regions;
}

function validateReduced(out: Reduced, ref: Reduced, p: Precision): Validation {
  const parts = compare(out.partials, ref.partials, SUM_TOL[p]);
  const total = compare([out.total], [ref.total], SUM_TOL[p]);
  return {
    pass: parts.pass && total.pass,
    maxError: Math.max(parts.maxError, total.maxError),
    meanError: total.meanError,
    tolerance: total.tolerance,
    detail: `total: ${total.detail}; chunk partials: ${parts.detail}`,
  };
}

function reduction(withProduct: boolean, id: string, name: string, description: string): RealWorkload<Cfg, VecIn, Reduced> {
  return {
    id,
    name,
    family: 'vector',
    version: 1,
    description,
    unit: 'array',
    floatingPoint: true,
    precisions: ALL_PRECISIONS,
    params: [lengthParam],
    generateInput: (cfg, seed) => makeInput(cfg, seed, false),
    execConfig,
    traceConfig,
    count: (cfg, p, probe) => void reduceAccount(withProduct, cfg, p, probe),

    run(input, cfg, precision, probe) {
      const n = cfg.length;
      const reg = reduceAccount(withProduct, cfg, precision, probe);
      const eb = BYTES[precision];
      const t = chunksOf(n);
      const int = isInteger(precision);
      let x: ArrayLike<number>;
      let y: ArrayLike<number> = [];
      let scale = 1;
      if (int) {
        const s = Math.max(peakOf(input.x, withProduct ? input.y : []), 1e-30) / 127;
        x = quantizeAt(input.x, s);
        if (withProduct) y = quantizeAt(input.y, s);
        scale = withProduct ? s * s : s;
      } else {
        x = roundArray(input.x, precision);
        if (withProduct) y = roundArray(input.y, precision);
      }
      // In-chunk tree at accumulator width.
      const scratch = int ? new Int32Array(CHUNK) : precision === 'fp64' ? new Float64Array(CHUNK) : new Float32Array(CHUNK);
      const partial = int || precision === 'fp64' ? new Float64Array(t) : new Float32Array(t);
      for (let c = 0; c < t; c++) {
        const s0 = c * CHUNK;
        const m = Math.min(CHUNK, n - s0);
        if (withProduct) for (let i = 0; i < m; i++) scratch[i] = x[s0 + i] * y[s0 + i];
        else for (let i = 0; i < m; i++) scratch[i] = x[s0 + i];
        pairwise(scratch, m);
        partial[c] = scratch[0];
        if (probe.tracing) {
          probe.run(reg.x, s0 * eb, m * eb, 'vec');
          if (withProduct) probe.run(reg.y, s0 * eb, m * eb, 'vec');
          probe.touch(reg.partials, c * accBytes(precision), accBytes(precision), 'vec');
        }
      }
      // Cross-chunk tree over the partials.
      if (probe.tracing) probe.run(reg.partials, 0, t * accBytes(precision), 'vec');
      const partials = new Float64Array(t);
      for (let c = 0; c < t; c++) partials[c] = partial[c] * scale;
      pairwise(partial, t);
      return { total: partial[0] * scale, partials };
    },

    reference(input, cfg) {
      const n = cfg.length;
      const t = chunksOf(n);
      const partials = new Float64Array(t);
      let total = 0;
      for (let c = 0; c < t; c++) {
        let s = 0;
        for (let i = c * CHUNK; i < Math.min(n, (c + 1) * CHUNK); i++) s += withProduct ? input.x[i] * input.y[i] : input.x[i];
        partials[c] = s;
        total += s;
      }
      return { total, partials };
    },

    validate: (out, ref, p) => validateReduced(out, ref, p),

    visual: (input, output): Visual => ({
      kind: 'vectors',
      inputs: withProduct
        ? [
            { label: 'x', data: downsample(input.x) },
            { label: 'y', data: downsample(input.y) },
          ]
        : [{ label: 'x', data: downsample(input.x) }],
      output: { label: `chunk partial sums (total ${output.total.toPrecision(7)})`, data: downsample(output.partials) },
    }),
  };
}

export const dot = reduction(
  true,
  'dot',
  'Dot product',
  'Multiplies two arrays element by element and sums the products with a tree reduction: each chunk is reduced in parallel, then the chunk results are combined. Streams two arrays for two operations per element, so it is bandwidth-bound unless arithmetic is weak.',
);
export const reduceSum = reduction(
  false,
  'reduceSum',
  'Sum reduction',
  'Adds up one long array with a pairwise tree: chunks are summed in parallel and the partial sums combined. One read and one addition per element, so memory bandwidth dominates; the narrowing tree at the end is the only serial part.',
);

// ---------------------------------------------------------------------------------------------
// Prefix sum
// ---------------------------------------------------------------------------------------------

/** Operation counts of the three-phase work-efficient (Blelloch) inclusive scan. */
function scanCounts(n: number) {
  const t = chunksOf(n);
  let adds = 0;
  let moves = 0;
  for (let c = 0; c < t; c++) {
    const m = Math.min(CHUNK, n - c * CHUNK);
    const pm = pow2ceil(m);
    adds += 2 * (pm - 1) + m; // up-sweep, down-sweep, exclusive -> inclusive
    moves += pm - 1; // the swaps of the down-sweep
  }
  let phase2 = 0;
  let phase3 = 0;
  if (t > 1) {
    const pt = pow2ceil(t);
    phase2 = 2 * (pt - 1) + (pt - 1); // sweeps on the chunk totals plus their swaps
    adds += 2 * (pt - 1);
    moves += pt - 1;
    phase3 = n - Math.min(n, CHUNK); // every chunk but the first adds its offset
    adds += phase3;
  }
  return { t, adds, moves, phase2 };
}

function scanAccount(cfg: Cfg, precision: Precision, probe: Probe) {
  const n = cfg.length;
  const eb = BYTES[precision];
  const ab = accBytes(precision);
  const { t, adds, moves, phase2 } = scanCounts(n);
  const regions = {
    x: probe.region('input', n * eb),
    out: probe.region('prefix sums', n * ab),
    sums: probe.region('chunk totals', t * ab),
  };
  probe.ops('vec', adds + (precision === 'int8' ? n : 0));
  probe.ops('alu', moves + Math.ceil(n / VEC_WIDTH));
  probe.tasks(t);
  // The scan of the chunk totals is a dependence chain across chunks, and every chunk's tree
  // is a chain of log2(chunk) levels up and down.
  probe.serial(phase2 + 2 * Math.log2(pow2ceil(Math.min(n, CHUNK))));
  probe.ilp(4);
  return regions;
}

/** Exclusive Blelloch scan of buf[0..pm) in place (pm a power of two); returns the total. */
function blelloch(buf: Float32Array | Float64Array | Int32Array, pm: number): number {
  for (let d = 1; d < pm; d <<= 1) {
    for (let i = 2 * d - 1; i < pm; i += 2 * d) buf[i] += buf[i - d];
  }
  const total = buf[pm - 1];
  buf[pm - 1] = 0;
  for (let d = pm >> 1; d >= 1; d >>= 1) {
    for (let i = 2 * d - 1; i < pm; i += 2 * d) {
      const t = buf[i - d];
      buf[i - d] = buf[i];
      buf[i] += t;
    }
  }
  return total;
}

export const prefixSum: RealWorkload<Cfg, VecIn, Float64Array> = {
  id: 'prefixSum',
  name: 'Prefix sum (scan)',
  family: 'vector',
  version: 1,
  description:
    'Computes the running total of a long array with the work-efficient up-sweep/down-sweep scan: each chunk is scanned by a tree, the chunk totals are scanned, and the offsets are added back. It does about three operations per element and has a real dependence chain across chunks, so it exposes both bandwidth and serial limits.',
  unit: 'array',
  floatingPoint: true,
  precisions: ALL_PRECISIONS,
  params: [lengthParam],
  generateInput: (cfg, seed) => makeInput(cfg, seed, false),
  execConfig,
  traceConfig,
  count: (cfg, p, probe) => void scanAccount(cfg, p, probe),

  run(input, cfg, precision, probe) {
    const n = cfg.length;
    const reg = scanAccount(cfg, precision, probe);
    const eb = BYTES[precision];
    const ab = accBytes(precision);
    const tr = probe.tracing;
    const t = chunksOf(n);
    const int = isInteger(precision);
    let x: ArrayLike<number>;
    let scale = 1;
    if (int) {
      scale = Math.max(peakOf(input.x), 1e-30) / 127;
      x = quantizeAt(input.x, scale);
    } else {
      x = roundArray(input.x, precision);
    }
    const mk = (len: number) => (int ? new Int32Array(len) : precision === 'fp64' ? new Float64Array(len) : new Float32Array(len));
    const out = mk(n);
    const totals = mk(t);
    const scratch = mk(CHUNK);

    // Phase 1: scan every chunk.
    for (let c = 0; c < t; c++) {
      const s0 = c * CHUNK;
      const m = Math.min(CHUNK, n - s0);
      const pm = pow2ceil(m);
      for (let i = 0; i < m; i++) scratch[i] = x[s0 + i];
      for (let i = m; i < pm; i++) scratch[i] = 0;
      totals[c] = blelloch(scratch, pm);
      for (let i = 0; i < m; i++) out[s0 + i] = scratch[i] + x[s0 + i];
      if (tr) {
        probe.run(reg.x, s0 * eb, m * eb, 'vec');
        probe.run(reg.out, s0 * ab, m * ab, 'vec');
      }
    }
    // Phase 2: scan the chunk totals; phase 3: add each chunk's offset.
    if (t > 1) {
      const pt = pow2ceil(t);
      const offs = mk(pt);
      for (let c = 0; c < t; c++) offs[c] = totals[c];
      blelloch(offs, pt);
      if (tr) {
        probe.run(reg.sums, 0, t * ab, 'vec');
        probe.run(reg.sums, 0, t * ab, 'vec');
      }
      for (let c = 1; c < t; c++) {
        const s0 = c * CHUNK;
        const m = Math.min(CHUNK, n - s0);
        const o = offs[c];
        for (let i = 0; i < m; i++) out[s0 + i] += o;
        if (tr) {
          probe.run(reg.out, s0 * ab, m * ab, 'vec');
          probe.run(reg.out, s0 * ab, m * ab, 'vec');
        }
      }
    }
    if (int) {
      const f = new Float64Array(n);
      for (let i = 0; i < n; i++) f[i] = out[i] * scale;
      return f;
    }
    return toF64(out);
  },

  reference(input, cfg) {
    const out = new Float64Array(cfg.length);
    let s = 0;
    for (let i = 0; i < out.length; i++) {
      s += input.x[i];
      out[i] = s;
    }
    return out;
  },

  validate: (out, ref, p) => compare(out, ref, SUM_TOL[p]),

  visual: (input, output): Visual => ({
    kind: 'vectors',
    inputs: [{ label: 'x', data: downsample(input.x) }],
    output: { label: 'inclusive prefix sum', data: downsample(output) },
  }),
};

export const VECTOR_WORKLOADS: RealWorkload[] = [vecAdd, vecMul, dot, reduceSum, prefixSum, saxpy].map(
  (w) => w as unknown as RealWorkload,
);

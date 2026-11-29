/**
 * Data-parallel integer workloads: LSD radix sort and a histogram.
 * Both are integer work on 32-bit words, so only 'fp32' (the word width) is offered.
 */
import { makeRng } from '../../sim/rng';
import type { Probe, RealWorkload, Validation } from '../types';

interface SortCfg extends Record<string, number | string> {
  /** Number of 32-bit keys. */
  count: number;
}
interface HistCfg extends Record<string, number | string> {
  /** Number of values in the stream. */
  count: number;
  /** Number of histogram bins (a power of two). */
  bins: number;
  distribution: string;
}

const WORD = 4;
const RADIX_BITS = 8;
const RADIX = 1 << RADIX_BITS;
const PASSES = 32 / RADIX_BITS;
const SORT_EXEC_MAX = 1 << 22;
const SORT_TRACE_MAX = 1 << 15;
const HIST_EXEC_MAX = 1 << 22;
const HIST_TRACE_MAX = 1 << 20;

function exact(output: ArrayLike<number>, reference: ArrayLike<number>, what: string): Validation {
  if (output.length !== reference.length) {
    return { pass: false, maxError: Infinity, meanError: Infinity, tolerance: 0, detail: 'Output has the wrong size.' };
  }
  let bad = 0;
  for (let i = 0; i < reference.length; i++) if (output[i] !== reference[i]) bad++;
  return {
    pass: bad === 0,
    maxError: bad,
    meanError: reference.length ? bad / reference.length : 0,
    tolerance: 0,
    detail: bad === 0 ? `all ${reference.length} ${what} match exactly` : `${bad} of ${reference.length} ${what} differ`,
  };
}

// ---------------------------------------------------------------------------------------------
// radix sort
// ---------------------------------------------------------------------------------------------

/** Per element and pass: counting pass 2 ops (digit, increment); scatter pass 3 (digit, offset, bump). */
const COUNT_OPS = 2;
const SCATTER_OPS = 3;

function accountSort(cfg: SortCfg, probe: Probe): { a: number; b: number; bins: number } {
  const n = cfg.count;
  const regions = {
    a: probe.region('keys A', n * WORD),
    b: probe.region('keys B', n * WORD),
    bins: probe.region('bins', RADIX * WORD),
  };
  probe.ops('alu', PASSES * ((COUNT_OPS + SCATTER_OPS) * n + RADIX));
  // The exclusive scan over the 256 bins of each pass is a serial chain.
  probe.serial(PASSES * RADIX);
  // Blocks of 1024 keys are counted and scattered independently (offsets come from the scan).
  probe.tasks(Math.ceil(n / 1024));
  probe.ilp(2);
  return regions;
}

export const radixSort: RealWorkload<SortCfg, Uint32Array, Uint32Array> = {
  id: 'radixSort',
  name: 'Radix sort',
  family: 'data',
  version: 1,
  description:
    'Sorts 32-bit keys with four 8-bit least-significant-digit passes: count digits, scan 256 bins, scatter keys to their final slots. Mostly integer work with a serial scan and a scatter whose destinations are data-dependent.',
  unit: 'sort',
  floatingPoint: false,
  precisions: ['fp32'],
  params: [
    {
      key: 'count',
      label: 'Keys',
      help: 'How many 32-bit keys are sorted. Work and data grow linearly; large sorts stop fitting in cache.',
      kind: 'int',
      min: 1 << 10,
      max: 1 << 26,
      values: [1 << 10, 1 << 12, 1 << 14, 1 << 16, 1 << 18, 1 << 20, 1 << 22, 1 << 24, 1 << 26],
      default: 1 << 18,
    },
  ],

  generateInput(cfg, seed) {
    const rng = makeRng(seed);
    const keys = new Uint32Array(cfg.count);
    for (let i = 0; i < keys.length; i++) keys[i] = (rng.next() * 4294967296) >>> 0;
    return keys;
  },
  execConfig(cfg) {
    return cfg.count <= SORT_EXEC_MAX ? cfg : { count: SORT_EXEC_MAX };
  },
  traceConfig(cfg) {
    return cfg.count <= SORT_TRACE_MAX ? cfg : { count: SORT_TRACE_MAX };
  },
  count(cfg, _precision, probe) {
    accountSort(cfg, probe);
  },

  run(input, cfg, _precision, probe) {
    const n = cfg.count;
    const r = accountSort(cfg, probe);
    const bins = new Uint32Array(RADIX);
    let src = Uint32Array.from(input);
    let dst = new Uint32Array(n);
    let srcRegion = r.a;
    let dstRegion = r.b;
    for (let pass = 0; pass < PASSES; pass++) {
      const shift = pass * RADIX_BITS;
      bins.fill(0);
      // Counting pass: stream the keys, increment the bin of each digit.
      for (let i = 0; i < n; i++) {
        const d = (src[i] >>> shift) & (RADIX - 1);
        bins[d]++;
        if (probe.tracing) {
          probe.run(srcRegion, i * WORD, WORD, 'alu');
          probe.touch(r.bins, d * WORD, WORD, 'alu');
        }
      }
      // Exclusive prefix sum over the bins.
      let sum = 0;
      for (let d = 0; d < RADIX; d++) {
        const c = bins[d];
        bins[d] = sum;
        sum += c;
      }
      if (probe.tracing) probe.run(r.bins, 0, RADIX * WORD, 'alu');
      // Scatter pass: each key goes to its final slot for this digit.
      for (let i = 0; i < n; i++) {
        const k = src[i];
        const d = (k >>> shift) & (RADIX - 1);
        const pos = bins[d]++;
        dst[pos] = k;
        if (probe.tracing) {
          probe.run(srcRegion, i * WORD, WORD, 'alu');
          probe.touch(r.bins, d * WORD, WORD, 'alu');
          probe.touch(dstRegion, pos * WORD, WORD, 'alu');
        }
      }
      const t = src;
      src = dst;
      dst = t;
      const tr = srcRegion;
      srcRegion = dstRegion;
      dstRegion = tr;
    }
    return src;
  },

  reference(input) {
    return Uint32Array.from(input).sort();
  },
  validate(output, reference): Validation {
    // Equal to the sorted copy of the input exactly when sorted and a permutation of it.
    return exact(output, reference, 'keys');
  },
  visual(_input, output) {
    const values = new Uint32Array(128);
    for (let i = 0; i < values.length; i++) values[i] = output[Math.floor((i * output.length) / values.length)];
    return { kind: 'bars', values, caption: '128 evenly spaced keys of the sorted output: a rising ramp when the sort is right.' };
  },
};

// ---------------------------------------------------------------------------------------------
// histogram
// ---------------------------------------------------------------------------------------------

function accountHist(cfg: HistCfg, probe: Probe): { stream: number; table: number } {
  const regions = {
    stream: probe.region('values', cfg.count * WORD),
    table: probe.region('bins', cfg.bins * WORD),
  };
  // Per value: mask to a bin, increment it.
  probe.ops('alu', 2 * cfg.count);
  probe.tasks(Math.ceil(cfg.count / 4096));
  probe.ilp(2);
  return regions;
}

/** Zipf(1) sampler over `bins` ranks; ranks are scattered over the bins by an odd multiplier. */
function zipfStream(count: number, bins: number, rng: ReturnType<typeof makeRng>): Uint32Array {
  const cdf = new Float64Array(bins);
  let total = 0;
  for (let k = 0; k < bins; k++) {
    total += 1 / (k + 1);
    cdf[k] = total;
  }
  const out = new Uint32Array(count);
  const mask = bins - 1;
  for (let i = 0; i < count; i++) {
    const u = rng.next() * total;
    let lo = 0;
    let hi = bins - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cdf[mid] < u) lo = mid + 1;
      else hi = mid;
    }
    out[i] = Math.imul(lo, 0x9e3779b1) & mask;
  }
  return out;
}

export const histogram: RealWorkload<HistCfg, Uint32Array, Uint32Array> = {
  id: 'histogram',
  name: 'Histogram',
  family: 'data',
  version: 1,
  description:
    'Counts a stream of values into N bins. The stream is read sequentially; every increment is a data-dependent access to the bin table, so a table that fits in cache is fast and a huge one thrashes it. Zipf data concentrates hits on a few bins.',
  unit: 'histogram',
  floatingPoint: false,
  precisions: ['fp32'],
  params: [
    {
      key: 'count',
      label: 'Values',
      help: 'Length of the input stream.',
      kind: 'int',
      min: 1 << 12,
      max: 1 << 26,
      values: [1 << 12, 1 << 14, 1 << 16, 1 << 18, 1 << 20, 1 << 22, 1 << 24, 1 << 26],
      default: 1 << 20,
    },
    {
      key: 'bins',
      label: 'Bins',
      help: 'Size of the bin table (4 bytes per bin). Compare it with the cache.',
      kind: 'int',
      min: 16,
      max: 1 << 20,
      values: [16, 64, 256, 1024, 4096, 16384, 65536, 262144, 1 << 20],
      default: 256,
    },
    {
      key: 'distribution',
      label: 'Distribution',
      help: 'Uniform spreads hits evenly; Zipf sends most of them to a handful of bins, which stay cached.',
      kind: 'choice',
      choices: [
        { value: 'uniform', label: 'Uniform' },
        { value: 'zipf', label: 'Zipf' },
      ],
      default: 'uniform',
    },
  ],

  generateInput(cfg, seed) {
    const rng = makeRng(seed);
    if (cfg.distribution === 'zipf') return zipfStream(cfg.count, cfg.bins, rng);
    const out = new Uint32Array(cfg.count);
    const mask = cfg.bins - 1;
    for (let i = 0; i < out.length; i++) out[i] = ((rng.next() * 4294967296) >>> 0) & mask;
    return out;
  },
  execConfig(cfg) {
    return cfg.count <= HIST_EXEC_MAX ? cfg : { ...cfg, count: HIST_EXEC_MAX };
  },
  traceConfig(cfg) {
    return cfg.count <= HIST_TRACE_MAX ? cfg : { ...cfg, count: HIST_TRACE_MAX };
  },
  count(cfg, _precision, probe) {
    accountHist(cfg, probe);
  },

  run(input, cfg, _precision, probe) {
    const r = accountHist(cfg, probe);
    const n = cfg.count;
    const mask = cfg.bins - 1;
    const out = new Uint32Array(cfg.bins);
    for (let i = 0; i < n; i++) {
      const b = input[i] & mask;
      out[b]++;
      if (probe.tracing) {
        probe.run(r.stream, i * WORD, WORD, 'alu');
        probe.touch(r.table, b * WORD, WORD, 'alu');
      }
    }
    return out;
  },

  reference(input, cfg) {
    const counts = new Float64Array(cfg.bins);
    for (let i = 0; i < input.length; i++) counts[input[i] % cfg.bins] += 1;
    return Uint32Array.from(counts);
  },
  validate(output, reference): Validation {
    return exact(output, reference, 'bins');
  },
  visual(_input, output) {
    const groups = Math.min(256, output.length);
    const per = output.length / groups;
    const values = new Uint32Array(groups);
    for (let i = 0; i < output.length; i++) values[Math.floor(i / per)] += output[i];
    return { kind: 'bars', values, caption: `Bin counts (${output.length} bins${groups < output.length ? `, merged into ${groups} bars` : ''}).` };
  },
};

export const SORT_WORKLOADS: RealWorkload[] = [radixSort as unknown as RealWorkload, histogram as unknown as RealWorkload];

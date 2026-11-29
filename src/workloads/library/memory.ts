/**
 * Memory-system workloads: sequential copy, gather, scatter and pointer chasing.
 *
 * All four work on 32-bit words, so they are only offered at 'fp32' (the word width). The
 * `megabytes` parameter is the total footprint of every region the workload touches.
 */
import type { Precision } from '../../sim/types';
import { makeRng, type Rng } from '../../sim/rng';
import type { Probe, RealWorkload, Validation } from '../types';

interface Cfg extends Record<string, number | string> {
  /** Total footprint of the workload's regions, in MB (32-bit words). */
  megabytes: number;
  /** Gather/scatter index pattern: 'uniform' | 'clustered' | 'sorted'. */
  locality: string;
  /** For 'clustered': width of the window the indices wander in, in KB of table. */
  indexSpread: number;
}

/** Largest footprint that is really computed; bigger ones are verified at this size. */
const EXEC_MAX_MB = 64;
/** Largest footprint whose memory accesses are traced. */
const TRACE_MAX_MB = 1;
const WORD = 4;
const WORDS_PER_MB = (1 << 20) / WORD;
/** A pointer chase follows at most this many hops per run, however large the table. */
const CHASE_STEPS_MAX = 1 << 22;

const MB_VALUES = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096];

const totalWords = (cfg: Cfg) => cfg.megabytes * WORDS_PER_MB;

function execConfig(cfg: Cfg): Cfg {
  return cfg.megabytes <= EXEC_MAX_MB ? cfg : { ...cfg, megabytes: EXEC_MAX_MB };
}

function traceConfig(cfg: Cfg): Cfg {
  if (cfg.megabytes <= TRACE_MAX_MB) return cfg;
  // The cluster window keeps the same fraction of the (smaller) table.
  const spread = Math.max(0.0625, cfg.indexSpread / cfg.megabytes);
  return { ...cfg, megabytes: TRACE_MAX_MB, indexSpread: spread };
}

/** Exact-equality validation shared by the workloads. */
function exact(output: ArrayLike<number>, reference: ArrayLike<number>): Validation {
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
    detail: bad === 0 ? `all ${reference.length} words match exactly` : `${bad} of ${reference.length} words differ`,
  };
}

/** `count` evenly spaced samples of an array, for the bar display. */
function sample(data: ArrayLike<number>, count = 128): Uint32Array {
  const out = new Uint32Array(Math.min(count, data.length));
  for (let i = 0; i < out.length; i++) out[i] = data[Math.floor((i * data.length) / out.length)] >>> 0;
  return out;
}

const LOCALITY_CHOICES = [
  { value: 'uniform', label: 'Uniform random' },
  { value: 'clustered', label: 'Clustered (random walk in a window)' },
  { value: 'sorted', label: 'Sorted' },
];
const MB_PARAM = {
  key: 'megabytes',
  label: 'Footprint (MB)',
  help: 'Total size of every array the workload touches. Compare it with the cache sizes of the design.',
  kind: 'int' as const,
  min: 1,
  max: 4096,
  values: MB_VALUES,
  default: 16,
};
const LOCALITY_PARAMS = [
  {
    key: 'locality',
    label: 'Index locality',
    help: 'Uniform indices hit anywhere in the table; clustered ones wander inside a window; sorted ones sweep the table once.',
    kind: 'choice' as const,
    choices: LOCALITY_CHOICES,
    default: 'uniform',
  },
  {
    key: 'indexSpread',
    label: 'Cluster window (KB)',
    help: 'For clustered indices: how much of the table the indices can reach from where they currently are.',
    kind: 'int' as const,
    min: 1,
    max: 65536,
    values: [4, 16, 64, 256, 1024, 4096, 16384],
    default: 64,
  },
];

// ---------------------------------------------------------------------------------------------
// memcpy
// ---------------------------------------------------------------------------------------------

interface CopyInput {
  data: Int32Array;
}

function accountCopy(cfg: Cfg, probe: Probe): { src: number; dst: number; words: number } {
  const words = totalWords(cfg) / 2;
  const src = probe.region('source', words * WORD);
  const dst = probe.region('destination', words * WORD);
  // One 16-byte vector load/store pair per four words.
  probe.ops('alu', words / 4);
  probe.tasks(Math.ceil(words / 1024));
  probe.ilp(4);
  return { src, dst, words };
}

export const memcpy: RealWorkload<Cfg, CopyInput, Int32Array> = {
  id: 'memcpy',
  name: 'Memory copy',
  family: 'memory',
  version: 1,
  description:
    'Copies one large array to another with sequential loads and stores. There is almost no arithmetic, so the result is set by memory bandwidth and by how well the design streams.',
  unit: 'copy',
  floatingPoint: false,
  precisions: ['fp32'],
  params: [MB_PARAM],

  generateInput(cfg, seed) {
    const rng = makeRng(seed);
    const data = new Int32Array(totalWords(cfg) / 2);
    for (let i = 0; i < data.length; i++) data[i] = rng.int(0, 0x3fffffff);
    return { data };
  },
  execConfig,
  traceConfig,
  count(cfg, _precision, probe) {
    accountCopy(cfg, probe);
  },

  run(input, cfg, _precision: Precision, probe) {
    const r = accountCopy(cfg, probe);
    const src = input.data;
    const dst = new Int32Array(r.words);
    const chunk = 1024;
    for (let i0 = 0; i0 < r.words; i0 += chunk) {
      const i1 = Math.min(r.words, i0 + chunk);
      for (let i = i0; i < i1; i++) dst[i] = src[i];
      if (probe.tracing) {
        probe.run(r.src, i0 * WORD, (i1 - i0) * WORD, 'alu');
        probe.run(r.dst, i0 * WORD, (i1 - i0) * WORD, 'alu');
      }
    }
    return dst;
  },

  reference(input) {
    return input.data.slice();
  },
  validate(output, reference) {
    return exact(output, reference);
  },
  visual(_input, output) {
    return { kind: 'bars', values: sample(output), caption: '128 evenly spaced words of the copied array.' };
  },
};

// ---------------------------------------------------------------------------------------------
// gather / scatter
// ---------------------------------------------------------------------------------------------

interface IndexInput {
  /** Gather: the table read from. Scatter: the values written. */
  data: Int32Array;
  index: Int32Array;
  /** Table length in words. */
  table: number;
}

function tableWords(cfg: Cfg): { table: number; lookups: number } {
  const n = totalWords(cfg);
  return { table: n / 2, lookups: n / 4 };
}

function makeIndex(lookups: number, table: number, cfg: Cfg, rng: Rng): Int32Array {
  const index = new Int32Array(lookups);
  const locality = cfg.locality;
  if (locality === 'clustered') {
    const window = Math.max(16, Math.min(table, Math.round(cfg.indexSpread * 256)));
    let centre = Math.floor((table - window) / 2);
    for (let i = 0; i < lookups; i++) {
      centre += rng.int(-32, 32);
      if (centre < 0) centre = 0;
      else if (centre > table - window) centre = table - window;
      index[i] = centre + Math.floor(rng.next() * window);
    }
  } else {
    for (let i = 0; i < lookups; i++) index[i] = rng.int(0, table - 1);
    if (locality === 'sorted') index.sort();
  }
  return index;
}

function generateIndexInput(cfg: Cfg, seed: number, dataWords: 'table' | 'lookups'): IndexInput {
  const rng = makeRng(seed);
  const { table, lookups } = tableWords(cfg);
  const data = new Int32Array(dataWords === 'table' ? table : lookups);
  for (let i = 0; i < data.length; i++) data[i] = rng.int(0, 0x3fffffff);
  return { data, index: makeIndex(lookups, table, cfg, rng), table };
}

function accountIndexed(cfg: Cfg, probe: Probe, table: string, stream: string) {
  const w = tableWords(cfg);
  const regions = {
    table: probe.region(table, w.table * WORD),
    index: probe.region('index', w.lookups * WORD),
    stream: probe.region(stream, w.lookups * WORD),
  };
  // Per element: one address computation and one move.
  probe.ops('alu', 2 * w.lookups);
  probe.tasks(Math.ceil(w.lookups / 1024));
  probe.ilp(4);
  return { ...regions, lookups: w.lookups, tableWords: w.table };
}

export const gather: RealWorkload<Cfg, IndexInput, Int32Array> = {
  id: 'gather',
  name: 'Gather',
  family: 'memory',
  version: 1,
  description:
    'Reads out[i] = table[index[i]] through a seeded index array. The index and output are streams; the table reads are data-dependent, so the result depends on how local the indices are and on whether the table fits in cache.',
  unit: 'gather',
  floatingPoint: false,
  precisions: ['fp32'],
  params: [MB_PARAM, ...LOCALITY_PARAMS],

  generateInput(cfg, seed) {
    return generateIndexInput(cfg, seed, 'table');
  },
  execConfig,
  traceConfig,
  count(cfg, _precision, probe) {
    accountIndexed(cfg, probe, 'table', 'output');
  },

  run(input, cfg, _precision, probe) {
    const r = accountIndexed(cfg, probe, 'table', 'output');
    const { data: table, index } = input;
    const out = new Int32Array(r.lookups);
    for (let i = 0; i < r.lookups; i++) {
      const k = index[i];
      out[i] = table[k];
      if (probe.tracing) {
        // Real access order of one element: read its index, read the table, write the result.
        probe.run(r.index, i * WORD, WORD, 'alu');
        probe.touch(r.table, k * WORD, WORD, 'alu');
        probe.run(r.stream, i * WORD, WORD, 'alu');
      }
    }
    return out;
  },

  reference(input) {
    return Int32Array.from(input.index, (k) => input.data[k]);
  },
  validate(output, reference) {
    return exact(output, reference);
  },
  visual(input) {
    return {
      kind: 'bars',
      values: sample(input.index),
      caption: '128 evenly spaced entries of the index array: where in the table each gather read from.',
    };
  },
};

export const scatter: RealWorkload<Cfg, IndexInput, Int32Array> = {
  id: 'scatter',
  name: 'Scatter',
  family: 'memory',
  version: 1,
  description:
    'Writes out[index[i]] = value[i] through a seeded index array; later writes to the same slot win. Values and indices are streams, the writes are data-dependent, so locality of the indices decides how many writes land in cache.',
  unit: 'scatter',
  floatingPoint: false,
  precisions: ['fp32'],
  params: [MB_PARAM, ...LOCALITY_PARAMS],

  generateInput(cfg, seed) {
    return generateIndexInput(cfg, seed, 'lookups');
  },
  execConfig,
  traceConfig,
  count(cfg, _precision, probe) {
    accountIndexed(cfg, probe, 'destination', 'values');
  },

  run(input, cfg, _precision, probe) {
    const r = accountIndexed(cfg, probe, 'destination', 'values');
    const { data: values, index, table } = input;
    const out = new Int32Array(table);
    for (let i = 0; i < r.lookups; i++) {
      const k = index[i];
      out[k] = values[i];
      if (probe.tracing) {
        probe.run(r.index, i * WORD, WORD, 'alu');
        probe.run(r.stream, i * WORD, WORD, 'alu');
        probe.touch(r.table, k * WORD, WORD, 'alu');
      }
    }
    return out;
  },

  reference(input) {
    const out = new Int32Array(input.table);
    for (let i = 0; i < input.index.length; i++) out[input.index[i]] = input.data[i];
    return out;
  },
  validate(output, reference) {
    return exact(output, reference);
  },
  visual(input) {
    return {
      kind: 'bars',
      values: sample(input.index),
      caption: '128 evenly spaced entries of the index array: where in the destination each write went.',
    };
  },
};

// ---------------------------------------------------------------------------------------------
// pointer chase
// ---------------------------------------------------------------------------------------------

interface ChaseInput {
  /** next[i] is the word visited after i; the whole table is one cycle. */
  next: Int32Array;
}

const chaseSteps = (cfg: Cfg) => Math.min(totalWords(cfg), CHASE_STEPS_MAX);

function accountChase(cfg: Cfg, probe: Probe): { table: number; steps: number } {
  const n = totalWords(cfg);
  const steps = chaseSteps(cfg);
  const table = probe.region('table', n * WORD);
  // One load per hop (the address is the previous load's result).
  probe.ops('alu', steps);
  // Every hop needs the previous one: the whole run is a single dependent chain.
  probe.serial(steps);
  probe.tasks(1);
  probe.ilp(1);
  return { table, steps };
}

export const pointerChase: RealWorkload<Cfg, ChaseInput, Int32Array> = {
  id: 'pointerChase',
  name: 'Pointer chase',
  family: 'memory',
  version: 1,
  description:
    'Follows a random single-cycle permutation: each load address is the previous load\'s result, so nothing can overlap. It measures raw memory latency, not bandwidth (a run is capped at 4M hops however large the table).',
  unit: 'chase',
  floatingPoint: false,
  precisions: ['fp32'],
  params: [MB_PARAM],

  generateInput(cfg, seed) {
    const rng = makeRng(seed);
    const n = totalWords(cfg);
    // Sattolo's algorithm: a uniformly random permutation that is a single n-cycle.
    const order = new Int32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    for (let i = n - 1; i > 0; i--) {
      const j = rng.int(0, i - 1);
      const t = order[i];
      order[i] = order[j];
      order[j] = t;
    }
    const next = new Int32Array(n);
    for (let i = 0; i < n; i++) next[order[i]] = order[(i + 1) % n];
    return { next };
  },
  execConfig,
  traceConfig,
  count(cfg, _precision, probe) {
    accountChase(cfg, probe);
  },
  traits() {
    return { latencyWeight: 0.5 };
  },

  run(input, cfg, _precision, probe) {
    const r = accountChase(cfg, probe);
    const next = input.next;
    let p = 0;
    let fold = 0;
    for (let s = 0; s < r.steps; s++) {
      if (probe.tracing) probe.touch(r.table, p * WORD, WORD, 'alu');
      p = next[p];
      fold ^= p;
    }
    return Int32Array.of(p, fold);
  },

  reference(input, cfg) {
    const steps = chaseSteps(cfg);
    let p = 0;
    let fold = 0;
    for (let s = 0; s < steps; s++) {
      p = input.next[p];
      fold = fold ^ p;
    }
    return Int32Array.of(p, fold);
  },
  validate(output, reference) {
    return exact(output, reference);
  },
  visual(input) {
    const hops = new Uint32Array(128);
    let p = 0;
    for (let i = 0; i < hops.length; i++) {
      p = input.next[p];
      hops[i] = p;
    }
    return { kind: 'bars', values: hops, caption: 'The table positions of the first 128 hops: each lands somewhere unrelated to the last.' };
  },
};

export const MEMORY_WORKLOADS: RealWorkload[] = [
  memcpy as unknown as RealWorkload,
  gather as unknown as RealWorkload,
  scatter as unknown as RealWorkload,
  pointerChase as unknown as RealWorkload,
];

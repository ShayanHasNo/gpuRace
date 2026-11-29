/**
 * Turns what a workload reported about itself into the simulator's Workload descriptor.
 * Locality is measured: an LRU stack-distance pass over the recorded trace gives the miss
 * rate a cache of any size would see for this exact access order.
 */
import { BRANCHY } from '../sim/evaluate';
import { OP_CLASSES, type OpClass, type Precision, type Workload } from '../sim/types';
import { LINE_BYTES, type Recorder } from './probe';
import type { Traits } from './types';

/** Miss fraction by cache size, from an LRU stack-distance histogram of the trace. */
export function missCurve(rec: Recorder): { bytes: number; miss: number }[] {
  const n = rec.traceLength;
  if (n === 0) return [];
  const trace = rec.trace;
  let maxLine = 0;
  for (let i = 0; i < n; i++) if (trace[i] > maxLine) maxLine = trace[i];
  const last = new Int32Array(maxLine + 1).fill(-1);
  // Fenwick tree over time: a 1 at position t means "the line last used at t is still the
  // most recent use of that line". The count between two uses is the stack distance.
  const tree = new Int32Array(n + 1);
  const add = (i: number, v: number) => {
    for (i++; i <= n; i += i & -i) tree[i] += v;
  };
  const sum = (i: number) => {
    let s = 0;
    for (i++; i > 0; i -= i & -i) s += tree[i];
    return s;
  };
  // Histogram of distances in lines, by power of two; the last bucket is "never seen".
  const buckets = new Float64Array(34);
  for (let t = 0; t < n; t++) {
    const line = trace[t];
    const prev = last[line];
    if (prev < 0) {
      buckets[33]++;
    } else {
      const distance = sum(t - 1) - sum(prev);
      buckets[Math.min(32, distance <= 0 ? 0 : 32 - Math.clz32(distance))]++;
      add(prev, -1);
    }
    add(t, 1);
    last[line] = t;
  }
  // A cache of 2^k lines hits everything with distance below 2^k.
  const out: { bytes: number; miss: number }[] = [];
  let hits = buckets[0];
  for (let k = 0; k <= 32; k++) {
    const bytes = Math.pow(2, k) * LINE_BYTES;
    out.push({ bytes, miss: Math.max(0, 1 - hits / n) });
    hits += buckets[k + 1] ?? 0;
    if (bytes > (maxLine + 1) * LINE_BYTES * 2) break;
  }
  return out;
}

function binaryEntropy(p: number): number {
  if (p <= 0 || p >= 1) return 0;
  return -(p * Math.log2(p) + (1 - p) * Math.log2(1 - p));
}

export interface ProfileInput {
  id: string;
  name: string;
  description: string;
  /** Recorder from the full-size run (operation counts, structure, region sizes). */
  full: Recorder;
  /** Recorder from the traced run; the same object as `full` when the full run was traced. */
  traced: Recorder;
  precision: Precision;
  /** Factor applied to the traced curve's cache sizes; default is the working-set ratio. */
  stretch?: number;
  traits?: Traits;
}

/** Build the hardware-model descriptor. Every number comes from the two recorders. */
export function buildDescriptor(input: ProfileInput): Workload {
  const { full, traced } = input;
  const total = Math.max(1, full.totalOps);
  const zero = () => Object.fromEntries(OP_CLASSES.map((c) => [c, 0])) as Record<OpClass, number>;
  const mix = zero();
  const memPerOp = zero();
  let stream = 0;
  let random = 0;
  let branchWeight = 0;
  OP_CLASSES.forEach((c, i) => {
    mix[c] = full.opCount[i] / total;
    // Touches per op come from the traced run: the ratio does not change with problem size.
    const tOps = traced.opCount[i];
    memPerOp[c] = tOps > 0 ? (traced.streamTouches[i] + traced.randomTouches[i]) / tOps : 0;
    stream += traced.streamTouches[i];
    random += traced.randomTouches[i];
    branchWeight += full.opCount[i] * BRANCHY[c];
  });

  // The traced run may be a scaled-down problem: stretch its curve to the full working set.
  const ws = Math.max(LINE_BYTES, full.workingSetBytes);
  const scale = input.stretch ?? ws / Math.max(LINE_BYTES, traced.workingSetBytes);
  const curve = missCurve(traced).map((p) => ({ bytes: p.bytes * scale, miss: p.miss }));

  const tasks = Math.max(1, full.taskCount);
  const traits = input.traits ?? {};
  return {
    id: input.id,
    name: input.name,
    description: input.description,
    mix,
    parallelWidth: tasks,
    serialFraction: Math.min(0.999, full.serialOps / total),
    ilp: Math.min(8, Math.max(1, full.ilpWidth || 2)),
    branchRate: Math.min(1, branchWeight > 0 ? full.branchCount / branchWeight : 0),
    branchEntropy: full.branchCount > 0 ? binaryEntropy(full.branchTaken / full.branchCount) : 0,
    memPerOp,
    workingSetBytes: ws,
    localityAlpha: 1,
    missCurve: curve.length ? curve : undefined,
    precision: input.precision,
    streamFraction: stream + random > 0 ? stream / (stream + random) : 0,
    taskOps: Math.max(1, total / tasks),
    burstiness: traits.burstiness ?? 0.1,
    opsPerFrame: total,
    powerCapW: traits.powerCapW ?? null,
    latencyWeight: traits.latencyWeight ?? 0,
    refFps: 1,
  };
}

/**
 * Plain-language explanations for the simulator's bottleneck keys, op classes and workload traits.
 * Every sentence that quotes a number takes it from the run being explained.
 */
import type { BenchResult } from '../../workloads/bench';
import type { GpuDesign, OpClass, Precision } from '../../sim/types';
import { PAL } from '../../render/palette';
import { fmtBytes, fmtPct, sig3 } from './format';

export interface CacheInfo { id: string; kb: number; hit: number }

/** Facts about one run that explanations may quote. */
export interface ExplainCtx {
  workingSet: number;
  caches: CacheInfo[];
  /** Largest single cache in KB (0 when there is none). */
  largestKB: number;
  /** Miss rate of random touches for a cache the size of the largest one, from the measured curve. */
  missAtLargest: number | null;
  streamFraction: number;
  tasks: number;
  taskOps: number;
  policies: string[];
  maxDepth: number;
  memoryGB: number;
  powerCapW: number | null;
  powerW: number;
  peakTempC: number;
  serialFraction: number;
  precision: Precision;
  fixedFns: string[];
  fixedFormats: Precision[];
  hasMatOps: boolean;
}

/** Interpolated (in log size) miss rate of the measured curve at `bytes`. */
export function missAt(curve: { bytes: number; miss: number }[] | undefined, bytes: number): number | null {
  if (!curve || !curve.length || !(bytes > 0)) return null;
  if (bytes <= curve[0].bytes) return curve[0].miss;
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1], b = curve[i];
    if (bytes <= b.bytes) {
      const t = Math.log(bytes / a.bytes) / Math.log(b.bytes / a.bytes);
      return a.miss + (b.miss - a.miss) * t;
    }
  }
  return curve[curve.length - 1].miss;
}

export function explainCtx(r: BenchResult, design: GpuDesign | null): ExplainCtx {
  const d = r.prepared.descriptor;
  const caches: CacheInfo[] = r.report.blocks
    .filter((b) => b.kind === 'cache' && (b.capacityKB ?? 0) > 0)
    .map((b) => ({ id: b.id, kb: b.capacityKB ?? 0, hit: b.hitRate ?? 0 }));
  const largestKB = caches.reduce((m, c) => Math.max(m, c.kb), 0);
  const blocks = design?.blocks ?? [];
  return {
    workingSet: d.workingSetBytes,
    caches,
    largestKB,
    missAtLargest: largestKB > 0 ? missAt(d.missCurve, largestKB * 1024) : null,
    streamFraction: d.streamFraction,
    tasks: d.parallelWidth,
    taskOps: d.taskOps,
    policies: [...new Set(blocks.flatMap((b) => (b.kind === 'scheduler' ? [b.policy] : [])))],
    maxDepth: blocks.reduce((m, b) => (b.kind === 'compute' ? Math.max(m, b.pipelineDepth) : m), 0),
    memoryGB: design?.pkg.memoryGB ?? 0,
    powerCapW: d.powerCapW,
    powerW: r.powerW,
    peakTempC: r.peakTempC,
    serialFraction: d.serialFraction,
    precision: r.prepared.precision,
    fixedFns: [...new Set(blocks.flatMap((b) => (b.kind === 'fixed' ? [b.fn] : [])))],
    fixedFormats: [...new Set(blocks.flatMap((b) => (b.kind === 'fixed' ? (b.formats ?? ['fp32' as Precision]) : [])))],
    hasMatOps: d.mix.mat > 0,
  };
}

export interface Explanation {
  /** Short noun phrase for summaries: "memory latency". */
  noun: string;
  /** True when the share is a share of the lanes' time (rather than of throughput). */
  laneTime: boolean;
  why(c: ExplainCtx): string;
  experiment(c: ExplainCtx): string;
}

const policyText = (c: ExplainCtx) => (c.policies.length ? c.policies.join(' / ') : 'no');

const SATURATED: Record<string, Explanation> = {
  link: {
    noun: 'a saturated link', laneTime: false,
    why: () => 'One link carries more traffic than its lanes can move, so every request routed over it queues. The design is running slower than its executors could, just to keep that wire from overflowing.',
    experiment: () => 'Find the link with the highest utilisation in the editor and give it more lanes, or shorten the path so traffic does not share one wire. A cache next to the executors removes traffic from the long links.',
  },
  router: {
    noun: 'a saturated router', laneTime: false,
    why: () => 'A router is switching more traffic than its logic can handle per cycle.',
    experiment: () => 'Make the router larger (more area means more switching capacity), split traffic over two routers, or link busy executors directly to their cache.',
  },
  cache: {
    noun: 'cache port limits', laneTime: false,
    why: () => 'A cache answers lookups through a limited number of ports; this workload asks it for data faster than it can respond.',
    experiment: () => 'Give the cache more area (more banks, more ports) or split it into two caches each serving fewer executors.',
  },
  'memory-bandwidth': {
    noun: 'memory bandwidth', laneTime: false,
    why: (c) => `The DRAM channels cannot deliver data as fast as the executors consume it. ${fmtPct(c.streamFraction)} of this workload's memory touches are streams, which are bandwidth-bound by nature.`,
    experiment: () => 'Place more memory-controller cells along the die edge (each channel needs two or three edge cells, depending on the memory type; stacked memory instead scales with controller area), move to faster memory, or add cache so fewer touches reach DRAM.',
  },
  memctl: {
    noun: 'an undersized memory controller', laneTime: false,
    why: () => 'The memory controller logic, not the DRAM itself, is the limit: it is too small to process its traffic.',
    experiment: () => 'Make the memory controller block larger, or add a second controller.',
  },
  dispatch: {
    noun: 'scheduler throughput', laneTime: false,
    why: (c) => `The scheduler cannot issue tasks fast enough. Tasks here are about ${sig3(c.taskOps)} operations each, so it has to dispatch very often.`,
    experiment: () => 'Make the scheduler larger, pick a cheaper policy (static or round-robin dispatch fastest), add a second scheduler, or put driver budget into batching so tasks are bigger.',
  },
};

export const BOTTLENECKS: Record<string, Explanation> = {
  'memory-latency': {
    noun: 'memory latency', laneTime: true,
    why: (c) => {
      const ws = fmtBytes(c.workingSet);
      if (c.largestKB <= 0) return `Lanes stall whenever data has to come from DRAM, and this design has no cache at all: every one of the workload's touches over its ${ws} working set travels to memory and back.`;
      const fits = c.largestKB * 1024 >= c.workingSet;
      const miss = c.missAtLargest !== null ? ` The measured curve says a ${fmtBytes(c.largestKB * 1024)} cache still misses ${fmtPct(c.missAtLargest)} of random touches.` : '';
      return fits
        ? `The ${ws} working set fits in the ${fmtBytes(c.largestKB * 1024)} cache, so what remains is the time each hit and each first touch take.${miss}`
        : `The workload cycles through ${ws} but the largest cache holds ${fmtBytes(c.largestKB * 1024)}, so data falls out before it is used again and lanes wait on DRAM.${miss}`;
    },
    experiment: (c) => {
      const fits = c.largestKB * 1024 >= c.workingSet;
      return fits
        ? 'Raise issue width so each lane keeps more loads in flight, shorten the links between cores and cache, or use faster cache cells.'
        : `Grow the cache (or switch to denser eDRAM cells) until its marker on the miss curve passes the knee; or shrink the tile so the active part of the data fits. Wider issue keeps more loads in flight${c.streamFraction > 0.5 ? ', and longer cache lines help this mostly streaming access' : ''}.`;
    },
  },
  branch: {
    noun: 'branch mispredictions', laneTime: true,
    why: (c) => `Each mispredicted data-dependent branch flushes the pipeline; with pipelines up to ${c.maxDepth} stages deep, each flush throws away that many cycles of work.`,
    experiment: () => 'Spend some compute area on branch prediction (the bp unit share), or build shallower pipelines; both cut the cost of each flush.',
  },
  dispatch: {
    noun: 'waiting for the scheduler', laneTime: true,
    why: (c) => `Every task needs a round trip to the scheduler before a lane can start it. Tasks here are about ${sig3(c.taskOps)} operations, so the round trip is a visible part of each task.`,
    experiment: () => 'Place the scheduler right next to the cores with short links, or put driver budget into batching (bigger tasks, fewer round trips).',
  },
  'parallel-width': {
    noun: 'too few independent tasks', laneTime: false,
    why: (c) => `The workload offers ${sig3(c.tasks)} independent tasks at once. Lanes beyond that have nothing to do, however fast they are.`,
    experiment: () => 'Run a bigger problem or a larger batch to create more tasks (try a sweep), or spend the area on fewer, faster lanes: wider issue, higher clock.',
  },
  'burst-balance': {
    noun: 'uneven load balance', laneTime: false,
    why: (c) => `Work arrives in bursts and the ${policyText(c)} scheduling policy does not spread it evenly, so some executors sit idle while others queue.`,
    experiment: () => 'Try a work-stealing scheduler, or give the scheduler a deeper queue; both even out bursts.',
  },
  allocation: {
    noun: 'work on the wrong hardware', laneTime: false,
    why: (c) => {
      const fixed = c.fixedFns.length ? ` The design has fixed ${c.fixedFns.join('/')} hardware, but a ${policyText(c)} scheduler hands work out with little regard for what each executor is good at.` : ` The ${policyText(c)} scheduler hands work out with little regard for what each executor is good at.`;
      return `Some operations run on units that are poor at them, while better-suited units sit partly idle.${fixed}`;
    },
    experiment: (c) => {
      const fmt = c.hasMatOps && c.fixedFns.includes('mat') && !c.fixedFormats.includes(c.precision) ? ` Also add ${c.precision} to the matrix unit's formats: without it, ${c.precision} work runs unpacked.` : '';
      return `Switch the scheduler to work-stealing (best at placing work by type) or deadline, or put driver budget into hints.${fmt}`;
    },
  },
  'memory-capacity': {
    noun: 'too little installed memory', laneTime: false,
    why: (c) => `The working set is ${fmtBytes(c.workingSet)} but the board carries ${fmtBytes(c.memoryGB * 1024 ** 3)} of memory, so data has to be swapped in and out.`,
    experiment: () => 'Install more memory on the package, or run a smaller problem size.',
  },
  thermal: {
    noun: 'thermal throttling', laneTime: false,
    why: (c) => `The chip reaches ${c.peakTempC.toFixed(0)} °C and lowers its clock to stay under its temperature limit.`,
    experiment: () => 'Fit a better cooler, lower the supply voltage of the hottest power domain, or spread the hot cores apart so heat can escape sideways.',
  },
  'power-cap': {
    noun: 'the board power limit', laneTime: false,
    why: (c) => `This workload runs under a ${c.powerCapW ?? '?'} W board limit; the design wants more, so its clock is held down.`,
    experiment: () => 'Lower the supply voltage (power falls with its square), use a more efficient node, or spend the area on fixed-function units that do the same work for less energy.',
  },
  serial: {
    noun: 'serial work', laneTime: false,
    why: (c) => `${fmtPct(c.serialFraction, 1)} of the operations must run in order on one lane, and that part does not get faster with more lanes (Amdahl's law).`,
    experiment: () => 'Raise the clock or issue width of a single core; more cores will not help this part.',
  },
};

for (const [k, v] of Object.entries(SATURATED)) BOTTLENECKS[`saturated:${k}`] = v;

/** Explanation for any key, including unknown ones (falls back to the simulator's label). */
export function explain(key: string, label: string): Explanation {
  const hit = BOTTLENECKS[key];
  if (hit) return hit;
  if (key.startsWith('execute:')) {
    const cls = key.slice(8) as OpClass;
    return {
      noun: `${OP_NAMES[cls] ?? cls} throughput`, laneTime: false,
      why: () => `${label} The units that execute ${OP_NAMES[cls] ?? cls} work are the limit.`,
      experiment: () => `Give more of the compute area to the units that run ${OP_NAMES[cls] ?? cls}, or add a fixed-function block for it.`,
    };
  }
  if (key.startsWith('saturated:')) {
    return { noun: 'a saturated resource', laneTime: false, why: () => label, experiment: () => 'Find the most heavily used link or block in the per-block table and give it more capacity.' };
  }
  return { noun: label.replace(/\.$/, '').toLowerCase(), laneTime: false, why: () => label, experiment: () => 'Change one thing at a time and re-run on the same inputs to see whether this share shrinks.' };
}

const COLORS: Record<string, string> = {
  'memory-latency': PAL.volt3, branch: PAL.magenta, dispatch: PAL.violet, 'parallel-width': PAL.ink3,
  'burst-balance': PAL.teal, allocation: PAL.cu3, 'memory-capacity': PAL.volt4, thermal: PAL.heat2,
  'power-cap': PAL.warn, serial: PAL.info,
  'saturated:link': PAL.heat3, 'saturated:router': PAL.heat4, 'saturated:cache': PAL.volt2,
  'saturated:memory-bandwidth': PAL.heat1, 'saturated:memctl': PAL.au, 'saturated:dispatch': PAL.cu2,
};
const SPARE = [PAL.si5, PAL.tealHi, PAL.cu1, PAL.volt1, PAL.heat0];

/** Stable, muted colour per bottleneck key. */
export function bottleneckColor(key: string): string {
  const c = COLORS[key];
  if (c) return c;
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return SPARE[h % SPARE.length];
}

// ---------------------------------------------------------------------------
// Op classes and workload character
// ---------------------------------------------------------------------------

export const OP_NAMES: Record<OpClass, string> = {
  alu: 'integer / control', fp: 'scalar float', vec: 'vector math', tex: 'texture sampling',
  rt: 'ray traversal', mat: 'matrix MAC', ras: 'raster setup',
};

export const OP_STRESS: Record<OpClass, string> = {
  alu: 'Integer, address and loop-control arithmetic. Runs on the compute clusters\' ALU share; cheap, but every workload needs some.',
  fp: 'Scalar floating-point maths. Stresses the FP unit share of the compute clusters.',
  vec: 'Wide data-parallel maths. Stresses the vector datapath; narrow formats pack more elements per lane when the cores list them.',
  tex: 'Filtered texture sampling. Memory-heavy; wants texture units and cache close by.',
  rt: 'Ray and acceleration-structure traversal: branchy pointer chasing. Wants a fixed ray unit, branch prediction and low memory latency.',
  mat: 'Dense multiply-accumulate. A fixed matrix unit does this far more densely than general cores; vector units are second best.',
  ras: 'Primitive setup and rasterisation. Fixed raster hardware does it best.',
};

export const TRAIT_TIPS = {
  tasks: 'Independent tasks available at once. Executors beyond this number sit idle: it caps how much parallel hardware can help.',
  taskOps: 'Operations per schedulable task. Small tasks mean many scheduler round trips: they stress dispatch and scheduler placement.',
  serial: 'Share of operations that must run in order on one lane (Amdahl). Rewards a fast single core: clock and issue width.',
  ilp: 'Operations inside a task that can proceed at once (1..8). Caps how much a wider issue width can extract.',
  branch: 'Data-dependent branches per branchy op, and how unpredictable they are. Stresses branch prediction and pipeline depth.',
  ws: 'Bytes the workload cycles through. A cache this big holds everything; smaller caches miss as the curve shows.',
  stream: 'Sequential streams are prefetchable and bandwidth-bound; random touches are latency-bound and need cache.',
  touches: 'Memory touches per operation, weighted by the op mix. High values stress the cache and memory system.',
} as const;

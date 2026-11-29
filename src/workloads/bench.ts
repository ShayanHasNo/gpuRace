/**
 * The benchmark pipeline: really compute the workload, check it, profile it, then ask the
 * simulator how a GPU design would have executed it.
 *
 *   prepare()  - layers 1 and 3 plus the descriptor (independent of any GPU; cache and reuse it)
 *   simulate() - layer 2 for one design
 */
import { evaluate } from '../sim/evaluate';
import type { EvalContext, GpuDesign, Precision, Report, Workload } from '../sim/types';
import { TOUCH_BYTES, Recorder } from './probe';
import { buildDescriptor } from './profile';
import type { Config, RealWorkload, Validation, Visual } from './types';

export interface Prepared {
  workloadId: string;
  workloadVersion: number;
  name: string;
  unit: string;
  config: Config;
  precision: Precision;
  seed: number;
  /** What the hardware model consumes. */
  descriptor: Workload;
  validation: Validation;
  visual: Visual;
  /** Totals for one run of the workload at the requested size. */
  totals: {
    ops: number;
    /** Floating-point operations (a multiply-accumulate counts as two), 0 for integer work. */
    flops: number;
    /** Bytes read or written by the algorithm. */
    bytes: number;
    workingSetBytes: number;
    tasks: number;
  };
  /** Set when the result was verified, or the memory traced, at a smaller size than requested. */
  notes: string[];
}

const same = (a: Config, b: Config) => JSON.stringify(a) === JSON.stringify(b);

export function defaultConfig(w: RealWorkload): Config {
  const c: Config = {};
  for (const p of w.params) c[p.key] = p.default;
  return c;
}

export function prepare(w: RealWorkload, config: Config, precision: Precision, seed: number): Prepared {
  const notes: string[] = [];
  const exec = w.execConfig ? w.execConfig(config) : config;
  const traceCfg = w.traceConfig(config);

  // Layer 1: the real computation, checked against the double-precision reference.
  const traceInMain = same(exec, traceCfg);
  const main = new Recorder(traceInMain);
  const input = w.generateInput(exec, seed);
  const output = w.run(input, exec, precision, main);
  const reference = w.reference(input, exec);
  const validation = w.validate(output, reference, precision);
  const visual = w.visual(input, output, exec);

  // Counts for the requested size.
  let full = main;
  if (!same(exec, config)) {
    if (!w.count) throw new Error(`${w.id} shrinks its problem but cannot count the full size.`);
    full = new Recorder(false);
    w.count(config, precision, full);
    notes.push(`Result computed and verified at a reduced size (${describe(exec)}); operation counts are exact for the requested size.`);
  }

  // The memory trace.
  let traced = main;
  if (!traceInMain) {
    traced = new Recorder(true);
    w.run(w.generateInput(traceCfg, seed), traceCfg, precision, traced);
    if (!same(traceCfg, config)) {
      notes.push(
        w.traceStretch && w.traceStretch(config, traceCfg) === 1
          ? `Memory behaviour measured on a smaller run with the same structure (${describe(traceCfg)}).`
          : `Memory behaviour measured on a scaled-down run (${describe(traceCfg)}) and stretched to the requested size.`,
      );
    }
  }
  if (traced.truncated) notes.push('The memory trace reached its length limit; locality is measured on the first part of the run.');

  const descriptor = buildDescriptor({
    id: w.id,
    name: w.name,
    description: w.description,
    full,
    traced,
    precision,
    stretch: traced !== full && w.traceStretch ? w.traceStretch(config, traceCfg) : undefined,
    traits: w.traits?.(config),
  });

  const ops = full.totalOps;
  let touches = 0;
  for (const c of Object.keys(descriptor.mix) as (keyof typeof descriptor.mix)[]) {
    touches += descriptor.mix[c] * ops * descriptor.memPerOp[c];
  }
  const fpOps = ops * (descriptor.mix.fp + descriptor.mix.vec + 2 * descriptor.mix.mat);
  return {
    workloadId: w.id,
    workloadVersion: w.version,
    name: w.name,
    unit: w.unit,
    config,
    precision,
    seed,
    descriptor,
    validation,
    visual,
    totals: {
      ops,
      flops: w.floatingPoint && precision !== 'int8' && precision !== 'int4' ? fpOps : 0,
      bytes: touches * TOUCH_BYTES,
      workingSetBytes: full.workingSetBytes,
      tasks: Math.max(1, full.taskCount),
    },
    notes,
  };
}

function describe(c: Config): string {
  return Object.entries(c)
    .map(([k, v]) => `${k} ${v}`)
    .join(', ');
}

export interface BenchResult {
  prepared: Prepared;
  designName: string;
  report: Report;
  /** Seconds for one run of the workload on this design. */
  timeSec: number;
  opsPerSec: number;
  /** With every stall removed: what the execution hardware alone could do. */
  peakOpsPerSec: number;
  /** Achieved over theoretical, 0..1. */
  utilisation: number;
  /** Floating-point operations per second (0 for integer workloads). */
  flops: number;
  /** Bytes the algorithm moved per second. */
  bytesPerSec: number;
  powerW: number;
  energyJ: number;
  /** Joules per operation. */
  energyPerOp: number;
  peakTempC: number;
  /** A fast result that is wrong is not a result. */
  valid: boolean;
}

export function simulate(prepared: Prepared, design: GpuDesign, ctx: EvalContext): BenchResult {
  const report = evaluate(design, prepared.descriptor, ctx);
  const t = report.timeSec;
  const ok = report.valid && t > 0;
  return {
    prepared,
    designName: design.name,
    report,
    timeSec: t,
    opsPerSec: report.opsPerSec,
    peakOpsPerSec: report.peakOpsPerSec,
    utilisation: report.peakOpsPerSec > 0 ? Math.min(1, report.opsPerSec / report.peakOpsPerSec) : 0,
    flops: ok ? prepared.totals.flops / t : 0,
    bytesPerSec: ok ? prepared.totals.bytes / t : 0,
    powerW: report.powerW,
    energyJ: report.energyJ,
    energyPerOp: ok ? report.energyJ / prepared.totals.ops : 0,
    peakTempC: report.peakTempC,
    valid: ok && prepared.validation.pass,
  };
}

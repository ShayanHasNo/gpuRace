/**
 * Real computational workloads.
 *
 * Three layers, kept apart on purpose:
 *   1. Real computation: a workload really computes its result on typed arrays and is checked
 *      against a reference. This decides CORRECTNESS, never speed.
 *   2. Hardware model input: while computing, the workload tells a Probe what it did (how many
 *      operations of which kind, which memory it touched and in what order, how branchy and how
 *      parallel it was). profile.ts turns that into the simulator's Workload descriptor, and the
 *      simulator decides how fast a given GPU design would have run it. The time the host CPU
 *      took is never used.
 *   3. Visualisation: the workload hands back data the bench can draw.
 */
import type { OpClass, Precision } from '../sim/types';

export type Family = 'matrix' | 'image' | 'vector' | 'memory' | 'graphics' | 'science' | 'data';

export type Config = Record<string, number | string>;

export interface ParamSpec {
  key: string;
  label: string;
  /** One line on what the parameter changes about the computation. */
  help: string;
  kind: 'int' | 'choice';
  min?: number;
  max?: number;
  /** For ints offered as a list (e.g. powers of two), the allowed values. */
  values?: number[];
  choices?: { value: string; label: string }[];
  default: number | string;
}

/** Handle for a block of memory the workload reads or writes (a matrix, an image, a table). */
export type RegionId = number;

/**
 * What a workload reports about its own execution. Calls are cheap when `tracing` is false
 * (operation counts only); workloads may skip run()/touch() calls entirely in that case.
 */
export interface Probe {
  /** True when memory accesses are being recorded. */
  readonly tracing: boolean;
  /** Declare a data region and its size in bytes at the workload's precision. */
  region(name: string, bytes: number): RegionId;
  /** `count` operations of one class were executed. */
  ops(cls: OpClass, count: number): void;
  /** A sequential pass over [offset, offset + bytes) of a region, on behalf of ops of `cls`. */
  run(region: RegionId, offset: number, bytes: number, cls: OpClass): void;
  /** An isolated, data-dependent access (table lookup, pointer chase, gather). */
  touch(region: RegionId, offset: number, bytes: number, cls: OpClass): void;
  /** `count` data-dependent branches were executed, `taken` of them taken. */
  branches(count: number, taken: number): void;
  /** The work divides into `count` pieces that do not depend on each other. */
  tasks(count: number): void;
  /** `count` of the operations must happen in order on one lane (carries, final merges). */
  serial(count: number): void;
  /** Typical number of operations inside a task that can proceed at once, 1..8. */
  ilp(width: number): void;
}

export interface Validation {
  pass: boolean;
  /** Largest and mean absolute error against the reference, in the output's own units. */
  maxError: number;
  meanError: number;
  /** Error allowed for this precision. */
  tolerance: number;
  /** Short human-readable verdict, e.g. "max error 3.1e-4 within 1e-3". */
  detail: string;
}

export interface MatrixView {
  rows: number;
  cols: number;
  /** Row-major values. */
  data: Float64Array | Float32Array;
}

/** Data for drawing the workload. Every field must come from the real run. */
export type Visual =
  | { kind: 'matrices'; a: MatrixView; b: MatrixView; c: MatrixView; tile: number }
  | { kind: 'images'; width: number; height: number; source: Uint8ClampedArray; result: Uint8ClampedArray; outWidth?: number; outHeight?: number; caption: string }
  | { kind: 'vectors'; inputs: { label: string; data: Float64Array | Float32Array }[]; output: { label: string; data: Float64Array | Float32Array } }
  | { kind: 'scene'; width: number; height: number; image: Uint8ClampedArray; caption: string }
  | { kind: 'points'; x: Float32Array; y: Float32Array; caption: string }
  | { kind: 'bars'; values: Float64Array | Uint32Array; caption: string };

/** Per-workload traits the trace cannot reveal. */
export interface Traits {
  /** 0 steady .. 1 very bursty arrival of work. */
  burstiness?: number;
  /** 0 = judged on throughput, 1 = judged on worst-case completion time. */
  latencyWeight?: number;
  /** Board power limit the workload is run under, W. */
  powerCapW?: number | null;
}

export interface RealWorkload<C extends Config = Config, I = unknown, O = unknown> {
  id: string;
  name: string;
  family: Family;
  /** Bumped whenever the computation or its accounting changes. */
  version: number;
  description: string;
  params: ParamSpec[];
  precisions: Precision[];
  /** What one completed run is called and counted in: "multiply", "image", "frame". */
  unit: string;
  /** True if the arithmetic is floating point, so FLOPS is a meaningful unit. */
  floatingPoint: boolean;

  /** Deterministic input for a config and seed. */
  generateInput(config: C, seed: number): I;
  /** The real computation at the given precision, reporting what it does to the probe. */
  run(input: I, config: C, precision: Precision, probe: Probe): O;
  /** A straightforward double-precision implementation of the same task. */
  reference(input: I, config: C): O;
  validate(output: O, reference: O, precision: Precision): Validation;
  /**
   * A smaller config with the same access structure, used for the memory trace when the
   * requested one is too big to trace (return `config` unchanged when it is fine).
   */
  traceConfig(config: C): C;
  /**
   * The largest config that is really computed and checked. Default: the requested config.
   * When this shrinks the problem, `count` must be provided.
   */
  execConfig?(config: C): C;
  /**
   * Report regions, operation counts and structure for `config` in closed form, without
   * computing anything. Must agree exactly with what run() reports for configs it can execute.
   */
  count?(config: C, precision: Precision, probe: Probe): void;
  /**
   * How much longer reuse distances are at `config` than in the traced run. Default: the
   * ratio of working-set sizes, right when the whole access pattern scales with the data
   * (a tile that grows with the matrix). Return 1 when the reused structure has a fixed size
   * (a fixed tile, the same texture) and only the amount of work grows.
   */
  traceStretch?(config: C, traceConfig: C): number;
  traits?(config: C): Traits;
  visual(input: I, output: O, config: C): Visual;
}

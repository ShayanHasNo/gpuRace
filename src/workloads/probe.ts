/**
 * Recorder: the Probe implementation. Counts operations and, when tracing, keeps a
 * line-granular memory trace from which profile.ts measures locality.
 */
import { OP_CLASSES, type OpClass } from '../sim/types';
import type { Probe, RegionId } from './types';

/** Cache-line granularity of the trace, and the size of one "touch" in the simulator. */
export const LINE_BYTES = 64;
export const TOUCH_BYTES = 16;

const classIndex: Record<OpClass, number> = Object.fromEntries(OP_CLASSES.map((c, i) => [c, i])) as Record<OpClass, number>;

export class Recorder implements Probe {
  readonly tracing: boolean;
  readonly opCount = new Float64Array(OP_CLASSES.length);
  /** Touches (16-byte units) per class, split into sequential and isolated. */
  readonly streamTouches = new Float64Array(OP_CLASSES.length);
  readonly randomTouches = new Float64Array(OP_CLASSES.length);
  readonly regions: { name: string; bytes: number; base: number }[] = [];
  branchCount = 0;
  branchTaken = 0;
  taskCount = 0;
  serialOps = 0;
  ilpWidth = 0;
  /** Line indices in access order. */
  trace: Int32Array;
  traceLength = 0;
  /** True if the trace hit its budget and later accesses were not recorded. */
  truncated = false;
  private nextBase = 0;
  private lastLine = -1;
  private readonly budget: number;

  constructor(tracing: boolean, budget = 1_500_000) {
    this.tracing = tracing;
    this.budget = budget;
    this.trace = new Int32Array(tracing ? 1 << 16 : 0);
  }

  region(name: string, bytes: number): RegionId {
    const base = this.nextBase;
    this.regions.push({ name, bytes: Math.max(0, bytes), base });
    // Regions are page-aligned so they never share a line.
    this.nextBase += Math.ceil(Math.max(bytes, 1) / 4096) * 4096;
    return this.regions.length - 1;
  }

  ops(cls: OpClass, count: number): void {
    this.opCount[classIndex[cls]] += count;
  }

  run(region: RegionId, offset: number, bytes: number, cls: OpClass): void {
    if (bytes <= 0) return;
    this.streamTouches[classIndex[cls]] += bytes / TOUCH_BYTES;
    if (!this.tracing) return;
    const base = this.regions[region].base + offset;
    const first = Math.floor(base / LINE_BYTES);
    const last = Math.floor((base + bytes - 1) / LINE_BYTES);
    for (let l = first; l <= last; l++) this.push(l);
  }

  touch(region: RegionId, offset: number, bytes: number, cls: OpClass): void {
    this.randomTouches[classIndex[cls]] += Math.max(1, bytes / TOUCH_BYTES);
    if (!this.tracing) return;
    const base = this.regions[region].base + offset;
    const first = Math.floor(base / LINE_BYTES);
    const last = Math.floor((base + Math.max(bytes, 1) - 1) / LINE_BYTES);
    for (let l = first; l <= last; l++) this.push(l);
  }

  branches(count: number, taken: number): void {
    this.branchCount += count;
    this.branchTaken += taken;
  }

  tasks(count: number): void {
    this.taskCount += count;
  }

  serial(count: number): void {
    this.serialOps += count;
  }

  ilp(width: number): void {
    this.ilpWidth = width;
  }

  get totalOps(): number {
    let t = 0;
    for (let i = 0; i < this.opCount.length; i++) t += this.opCount[i];
    return t;
  }

  get workingSetBytes(): number {
    let t = 0;
    for (const r of this.regions) t += r.bytes;
    return t;
  }

  private push(line: number): void {
    // Consecutive hits on one line are a single access at line granularity.
    if (line === this.lastLine) return;
    this.lastLine = line;
    if (this.traceLength >= this.budget) {
      this.truncated = true;
      return;
    }
    if (this.traceLength === this.trace.length) {
      const grown = new Int32Array(Math.min(this.budget, this.trace.length * 2));
      grown.set(this.trace);
      this.trace = grown;
    }
    this.trace[this.traceLength++] = line;
  }
}

import { TECH } from '../src/sim/catalog';
import { starterDesign } from '../src/sim/presets';
import { evaluate } from '../src/sim/evaluate';
import { OP_CLASSES } from '../src/sim/types';
import { WORKLOAD_BY_ID } from '../src/sim/workloads';
import type {
  Block,
  ComputeBlock,
  EvalContext,
  GpuDesign,
  PackageConfig,
  Report,
  UnitKind,
  Workload,
} from '../src/sim/types';

export { TECH, starterDesign, WORKLOAD_BY_ID };

export function ctx(over: Partial<EvalContext> = {}): EvalContext {
  return { tech: TECH, swBudget: 0.2, maturity: 0.3, seed: 1, ...over };
}

export function clone<T>(x: T): T {
  return JSON.parse(JSON.stringify(x)) as T;
}

export function run(design: GpuDesign, workload: string, c: EvalContext = ctx()): Report {
  return evaluate(design, WORKLOAD_BY_ID[workload], c);
}

export function block<T extends Block = Block>(d: GpuDesign, id: string): T {
  const b = d.blocks.find((x) => x.id === id);
  if (!b) throw new Error(`no block ${id}`);
  return b as T;
}

export function blockReport(r: Report, id: string) {
  const b = r.blocks.find((x) => x.id === id);
  if (!b) throw new Error(`no block report ${id}`);
  return b;
}

/** Returns a copy of the design with block `id` patched. */
export function withBlock(d: GpuDesign, id: string, patch: Record<string, unknown>): GpuDesign {
  const out = clone(d);
  Object.assign(block(out, id), patch);
  return out;
}

export function withUnits(d: GpuDesign, id: string, units: Partial<Record<UnitKind, number>>): GpuDesign {
  const out = clone(d);
  const b = block<ComputeBlock>(out, id);
  b.units = { ...b.units, ...units };
  return out;
}

export function withPkg(d: GpuDesign, patch: Partial<PackageConfig>): GpuDesign {
  const out = clone(d);
  Object.assign(out.pkg, patch);
  return out;
}

export function withoutBlock(d: GpuDesign, id: string): GpuDesign {
  const out = clone(d);
  out.blocks = out.blocks.filter((b) => b.id !== id);
  out.links = out.links.filter((l) => l.a !== id && l.b !== id);
  return out;
}

export function withLinks(d: GpuDesign, links: GpuDesign['links']): GpuDesign {
  const out = clone(d);
  out.links = clone(links);
  return out;
}

export function setLanes(d: GpuDesign, a: string, b: string, lanes: number): GpuDesign {
  const out = clone(d);
  const l = out.links.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
  if (!l) throw new Error(`no link ${a}-${b}`);
  l.lanes = lanes;
  return out;
}

/** Applies a patch to every block of a kind. */
export function mapKind(d: GpuDesign, kind: Block['kind'], patch: Record<string, unknown>): GpuDesign {
  const out = clone(d);
  for (const b of out.blocks) if (b.kind === kind) Object.assign(b, patch);
  return out;
}

export function scaleDie(d: GpuDesign, dw: number, dh: number): GpuDesign {
  const out = clone(d);
  out.dieW += dw;
  out.dieH += dh;
  return out;
}

export function setVoltage(d: GpuDesign, v: number): GpuDesign {
  return mapKind(d, 'power', { voltage: v });
}

export function setFocus(d: GpuDesign, focus: Partial<GpuDesign['software']['focus']>): GpuDesign {
  const out = clone(d);
  out.software.focus = { shader: 0, batch: 0, hints: 0, locality: 0, ...focus };
  return out;
}

export function errorCodes(r: { issues: { severity: string; code: string }[] }): string[] {
  return r.issues.filter((i) => i.severity === 'error').map((i) => i.code);
}
export function warnCodes(r: { issues: { severity: string; code: string }[] }): string[] {
  return r.issues.filter((i) => i.severity === 'warning').map((i) => i.code);
}

/** Small seeded PRNG for tests (mulberry32). */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A hand-built benchmark that isolates one model property from the derived descriptors'
 * incidental characteristics. Starts from the derived 'raster' descriptor with the measured
 * `missCurve` dropped (so `localityAlpha` governs the miss rate) and every other field
 * overridable. `mix` and `memPerOp` may be given partially; omitted classes are 0, and the mix
 * is normalised to sum to 1.
 */
export function synthetic(
  over: Partial<Omit<Workload, 'mix' | 'memPerOp'>> & {
    mix?: Partial<Workload['mix']>;
    memPerOp?: Partial<Workload['memPerOp']>;
  } = {},
): Workload {
  const { mix: m, memPerOp: mp, ...rest } = over;
  const zero = () => Object.fromEntries(OP_CLASSES.map((c) => [c, 0])) as Workload['mix'];
  const mix = { ...zero(), ...(m ?? { alu: 0.25, fp: 0.25, tex: 0.25, ras: 0.25 }) };
  const total = OP_CLASSES.reduce((s, c) => s + mix[c], 0);
  for (const c of OP_CLASSES) mix[c] /= total;
  const out: Workload = {
    ...clone(WORKLOAD_BY_ID.raster),
    id: 'synthetic',
    name: 'Synthetic',
    localityAlpha: 1,
    memPerOp: { ...zero(), ...(mp ?? {}) },
    ...rest,
    mix,
  };
  delete out.missCurve;
  return out;
}

/** Evaluates a design against an arbitrary (e.g. synthetic) workload literal. */
export function runW(design: GpuDesign, workload: Workload, c: EvalContext = ctx()): Report {
  return evaluate(design, workload, c);
}

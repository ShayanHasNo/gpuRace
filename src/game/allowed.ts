/** Feature checks: what a design needs, and whether researched features cover it. */
import type { Feature } from './types';
import type { DesignIssue, GpuDesign } from '../sim/types';
import { SW_OPTS } from '../sim/types';
import { TECH } from '../sim/catalog';
import { RESEARCH } from './research';

const keyOf = (f: Feature) => f.slice(0, f.indexOf(':'));
const argOf = (f: Feature) => f.slice(f.indexOf(':') + 1);

export const NUMERIC_KEYS = ['die', 'depth', 'issue', 'assoc', 'vrm', 'lanes', 'blocks'] as const;
const NUMERIC = new Set<string>(NUMERIC_KEYS);
const isNumeric = (f: Feature) => NUMERIC.has(keyOf(f));

/** Highest unlocked number for a numeric key ('die', 'depth', ...), 0 if none. */
export function capOf(features: Feature[], key: string): number {
  let best = 0;
  const prefix = `${key}:`;
  for (const f of features) {
    if (!f.startsWith(prefix)) continue;
    const n = Number(f.slice(prefix.length));
    if (Number.isFinite(n) && n > best) best = n;
  }
  return best;
}

/** Categorical: membership. Numeric ('die:14'): true if any unlocked cap of that key is >= the number. */
export function featureAllowed(features: Feature[], feature: Feature): boolean {
  if (isNumeric(feature)) return capOf(features, keyOf(feature)) >= Number(argOf(feature));
  return features.includes(feature);
}

interface Requirement { feature: Feature; blockId?: string; context: string }

function requirements(design: GpuDesign): Requirement[] {
  const reqs: Requirement[] = [];
  const add = (feature: Feature, context: string, blockId?: string) => reqs.push({ feature, context, blockId });
  add(`node:${design.pkg.node}`, 'The chip is built on this process');
  add(`memory:${design.pkg.memory}`, 'The board uses this memory');
  add(`cooler:${design.pkg.cooler}`, 'The board uses this cooler');
  add(`die:${Math.max(design.dieW, design.dieH)}`, `The die is ${design.dieW}x${design.dieH} cells`);
  add(`vrm:${design.pkg.vrmPhases}`, `The board has ${design.pkg.vrmPhases} regulator phases`);
  add(`blocks:${design.blocks.length}`, `The design has ${design.blocks.length} blocks`);

  let clocks = 0, powers = 0;
  for (const b of design.blocks) {
    const ctx = `Block ${b.id}`;
    add(`block:${b.kind}`, ctx, b.id);
    switch (b.kind) {
      case 'compute':
        add(`depth:${b.pipelineDepth}`, `${ctx} has pipeline depth ${b.pipelineDepth}`, b.id);
        add(`issue:${b.issueWidth}`, `${ctx} has issue width ${b.issueWidth}`, b.id);
        break;
      case 'fixed': add(`fixed:${b.fn}`, ctx, b.id); break;
      case 'cache':
        add(`cell:${b.cell}`, ctx, b.id);
        add(`assoc:${b.assoc}`, `${ctx} has ${b.assoc} ways`, b.id);
        break;
      case 'router': add(`arb:${b.arbitration}`, ctx, b.id); break;
      case 'scheduler': add(`policy:${b.policy}`, ctx, b.id); break;
      case 'clock': clocks++; add(`clock:${b.tech}`, ctx, b.id); break;
      case 'power': powers++; break;
      default: break;
    }
  }
  if (clocks > 1) add('multi:clock', `The design has ${clocks} clock blocks`);
  if (powers > 1) add('multi:power', `The design has ${powers} power blocks`);

  let lanes = 0;
  const media = new Set<string>();
  for (const l of design.links) { lanes = Math.max(lanes, l.lanes); media.add(l.medium); }
  if (lanes > 0) add(`lanes:${lanes}`, `A link has ${lanes} lanes`);
  for (const m of media) add(`medium:${m}`, 'A link uses this medium');
  for (const o of SW_OPTS) if ((design.software.focus[o] ?? 0) > 0) add(`sw:${o}`, `Software focus on ${o}`);
  return reqs;
}

/** Every feature a design requires. Numeric ones appear once per key at their maximum value. */
export function featuresOf(design: GpuDesign): Feature[] {
  const out = new Set<Feature>();
  const maxes = new Map<string, number>();
  for (const r of requirements(design)) {
    if (isNumeric(r.feature)) {
      const k = keyOf(r.feature);
      maxes.set(k, Math.max(maxes.get(k) ?? 0, Number(argOf(r.feature))));
    } else out.add(r.feature);
  }
  for (const [k, v] of maxes) out.add(`${k}:${v}`);
  return [...out];
}

const NUMERIC_LABEL: Record<string, (n: number) => string> = {
  die: (n) => `Die up to ${n}x${n} cells`,
  depth: (n) => `Pipeline depth up to ${n} stages`,
  issue: (n) => `Issue width up to ${n}`,
  assoc: (n) => `Cache up to ${n}-way associative`,
  vrm: (n) => `Up to ${n} regulator phases`,
  lanes: (n) => `Links up to ${n} lanes wide`,
  blocks: (n) => `Up to ${n} blocks per design`,
};

const CAT_LABEL: Record<string, string> = {
  block: 'Block type', fixed: 'Fixed-function', policy: 'Scheduler policy', medium: 'Link medium',
  arb: 'Router arbitration', sw: 'Software focus', node: 'Process', memory: 'Memory', cooler: 'Cooler',
  cell: 'Cache cells', clock: 'Clock scheme',
};

const FIXED_FN: Record<string, string> = { tex: 'texturing', rt: 'ray traversal', mat: 'matrix math', ras: 'rasterisation' };
const SW_NAME: Record<string, string> = { shader: 'shader compiler', batch: 'driver batching', hints: 'scheduler hints', locality: 'locality reordering' };

/** Human-readable label for a feature string. */
export function describeFeature(feature: Feature): string {
  const key = keyOf(feature), arg = argOf(feature);
  if (isNumeric(feature)) return (NUMERIC_LABEL[key] ?? ((n) => `${key} ${n}`))(Number(arg));
  switch (key) {
    case 'node': return `Process: ${TECH.nodes[arg]?.name ?? arg}`;
    case 'memory': return `Memory: ${TECH.memories[arg]?.name ?? arg}`;
    case 'cooler': return `Cooler: ${TECH.coolers[arg]?.name ?? arg}`;
    case 'cell': return `Cache cells: ${TECH.cacheCells[arg]?.name ?? arg}`;
    case 'clock': return `Clock scheme: ${TECH.clocks[arg]?.name ?? arg}`;
    case 'block': return `Block type: ${arg}`;
    case 'fixed': return `Fixed-function ${FIXED_FN[arg] ?? arg} blocks`;
    case 'policy': return `Scheduler policy: ${arg}`;
    case 'medium': return `Link medium: ${arg}`;
    case 'arb': return `Router arbitration: ${arg}`;
    case 'sw': return `Software focus: ${SW_NAME[arg] ?? arg}`;
    case 'multi': return arg === 'clock' ? 'More than one clock domain' : 'More than one power domain';
    default: return `${CAT_LABEL[key] ?? key}: ${arg}`;
  }
}

/** Name of the cheapest research item that unlocks the feature, if any. */
function researchFor(feature: Feature): string | null {
  const num = isNumeric(feature);
  let best: { name: string; cap: number } | null = null;
  for (const r of RESEARCH) for (const u of r.unlocks) {
    if (num) {
      if (keyOf(u) !== keyOf(feature)) continue;
      const cap = Number(argOf(u));
      if (cap >= Number(argOf(feature)) && (!best || cap < best.cap)) best = { name: r.name, cap };
    } else if (u === feature) return r.name;
  }
  return best ? best.name : null;
}

/** One error (code 'needs-research') per unmet requirement. */
export function designIssuesForFeatures(design: GpuDesign, features: Feature[]): DesignIssue[] {
  const issues: DesignIssue[] = [];
  const seen = new Set<string>();
  for (const r of requirements(design)) {
    if (featureAllowed(features, r.feature)) continue;
    const numeric = isNumeric(r.feature);
    // numeric per-design keys report once at their max; per-block keys report per block
    const perBlock = numeric && r.blockId !== undefined;
    const dedupe = perBlock ? `${r.feature}@${r.blockId}` : numeric ? keyOf(r.feature) : r.feature;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    let feature = r.feature, context = r.context;
    if (numeric && !perBlock) {
      const k = keyOf(feature);
      const max = featuresOf(design).find((f) => keyOf(f) === k);
      if (max) { feature = max; }
    }
    const item = researchFor(feature);
    const have = numeric ? ` (you can currently reach ${capOf(features, keyOf(feature))})` : '';
    issues.push({
      severity: 'error',
      code: 'needs-research',
      message: `${context}. Research needed: ${describeFeature(feature)}${item ? ` ("${item}")` : ''}${have}.`,
      blockId: r.blockId,
    });
  }
  return issues;
}

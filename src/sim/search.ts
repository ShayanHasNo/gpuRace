/**
 * Evolutionary design search. Used by the balance tool to look for dominant builds;
 * pure and seeded so runs are reproducible.
 */
import { analyzeLayout } from './layout';
import type { Rng } from './rng';
import type {
  Arbitration,
  Block,
  BlockKind,
  FixedFn,
  GpuDesign,
  SchedPolicy,
  TechCatalog,
  UnitKind,
} from './types';

/** What the search is allowed to use (mirrors research unlocks). */
export interface SearchSpace {
  kinds: BlockKind[];
  fixedFns: FixedFn[];
  policies: SchedPolicy[];
  arbitrations: Arbitration[];
  cells: string[];
  clocks: string[];
  memories: string[];
  coolers: string[];
  optical: boolean;
  maxDie: number;
  maxDepth: number;
  maxIssue: number;
  maxAssoc: number;
  maxVrm: number;
  maxLanes: number;
  maxBlocks: number;
  multiClock: boolean;
  multiPower: boolean;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const clampInt = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)));

function free(design: GpuDesign, x: number, y: number, w: number, h: number, ignore?: string): boolean {
  if (x < 0 || y < 0 || w < 1 || h < 1 || x + w > design.dieW || y + h > design.dieH) return false;
  for (const b of design.blocks) {
    if (b.id === ignore) continue;
    if (x < b.x + b.w && b.x < x + w && y < b.y + b.h && b.y < y + h) return false;
  }
  return true;
}

function nearest(design: GpuDesign, from: Block, pred: (b: Block) => boolean): Block | null {
  let best: Block | null = null;
  let bd = Infinity;
  for (const b of design.blocks) {
    if (b.id === from.id || !pred(b)) continue;
    const d = Math.abs(b.x + b.w / 2 - from.x - from.w / 2) + Math.abs(b.y + b.h / 2 - from.y - from.h / 2);
    if (d < bd) {
      bd = d;
      best = b;
    }
  }
  return best;
}

function linked(design: GpuDesign, a: string, b: string): boolean {
  return design.links.some((l) => (l.a === a && l.b === b) || (l.a === b && l.b === a));
}

function addLink(design: GpuDesign, a: Block | null, b: Block | null, lanes: number, space: SearchSpace): void {
  if (!a || !b || a.id === b.id || linked(design, a.id, b.id)) return;
  design.links.push({ a: a.id, b: b.id, lanes: clampInt(lanes, 1, space.maxLanes), medium: 'metal' });
}

function newBlock(kind: BlockKind, id: string, x: number, y: number, w: number, h: number, rng: Rng, space: SearchSpace, design: GpuDesign): Block {
  const base = { id, x, y, w, h };
  switch (kind) {
    case 'compute':
      return {
        ...base,
        kind,
        pipelineDepth: rng.int(3, space.maxDepth),
        issueWidth: rng.int(1, space.maxIssue),
        units: { alu: rng.next() * 3, fp: rng.next() * 3, vec: rng.next() * 3, tex: rng.next() * 3, bp: rng.next() },
      };
    case 'fixed':
      return { ...base, kind, fn: rng.pick(space.fixedFns), pipelineDepth: rng.int(2, Math.min(16, space.maxDepth)) };
    case 'cache':
      return { ...base, kind, assoc: rng.pick([1, 2, 4, 8, 16].filter((a) => a <= space.maxAssoc)), lineBytes: rng.pick([32, 64, 128, 256]), cell: rng.pick(space.cells) };
    case 'memctl':
      return { ...base, kind };
    case 'router':
      return { ...base, kind, arbitration: rng.pick(space.arbitrations), bufferDepth: rng.int(1, 16) };
    case 'scheduler':
      return { ...base, kind, policy: rng.pick(space.policies), queueDepth: rng.pick([8, 16, 32, 64, 128]) };
    case 'clock':
      return { ...base, kind, tech: rng.pick(space.clocks), targetGHz: null };
    case 'power': {
      const v = design.blocks.find((b) => b.kind === 'power');
      return { ...base, kind, voltage: v && v.kind === 'power' ? v.voltage : 1 };
    }
  }
}

/** Apply one random edit. Returns false if the edit could not be made. */
function mutateOnce(d: GpuDesign, rng: Rng, space: SearchSpace, tech: TechCatalog): boolean {
  const node = tech.nodes[d.pkg.node];
  const roll = rng.next();
  const pickBlock = () => (d.blocks.length ? rng.pick(d.blocks) : null);

  if (roll < 0.22) {
    // Tweak a block parameter.
    const b = pickBlock();
    if (!b) return false;
    switch (b.kind) {
      case 'compute': {
        const r = rng.next();
        if (r < 0.3) b.pipelineDepth = clampInt(b.pipelineDepth + rng.int(-3, 3), 3, space.maxDepth);
        else if (r < 0.5) b.issueWidth = clampInt(b.issueWidth + rng.int(-1, 1), 1, space.maxIssue);
        else {
          const k = rng.pick<UnitKind>(['alu', 'fp', 'vec', 'tex', 'bp']);
          b.units[k] = Math.max(0, b.units[k] * (0.5 + rng.next() * 1.2) + (rng.next() < 0.2 ? 0.5 : 0));
          if (rng.next() < 0.1) b.units[k] = 0;
        }
        return true;
      }
      case 'fixed':
        if (rng.next() < 0.5) b.pipelineDepth = clampInt(b.pipelineDepth + rng.int(-2, 2), 2, Math.min(16, space.maxDepth));
        else b.fn = rng.pick(space.fixedFns);
        return true;
      case 'cache': {
        const r = rng.next();
        if (r < 0.4) b.assoc = rng.pick([1, 2, 4, 8, 16].filter((a) => a <= space.maxAssoc));
        else if (r < 0.75) b.lineBytes = rng.pick([32, 64, 128, 256, 512]);
        else b.cell = rng.pick(space.cells);
        return true;
      }
      case 'router':
        if (rng.next() < 0.5) b.arbitration = rng.pick(space.arbitrations);
        else b.bufferDepth = clampInt(b.bufferDepth + rng.int(-4, 4), 1, 32);
        return true;
      case 'scheduler':
        if (rng.next() < 0.6) b.policy = rng.pick(space.policies);
        else b.queueDepth = rng.pick([4, 8, 16, 32, 64, 128, 256]);
        return true;
      case 'clock':
        b.tech = rng.pick(space.clocks);
        return true;
      case 'power':
        b.voltage = Math.max(node.vMin, Math.min(node.vMax, b.voltage * (0.9 + rng.next() * 0.2)));
        return true;
      default:
        return false;
    }
  }
  if (roll < 0.36) {
    // Move.
    const b = pickBlock();
    if (!b) return false;
    const nx = b.x + rng.int(-3, 3);
    const ny = b.y + rng.int(-3, 3);
    if (!free(d, nx, ny, b.w, b.h, b.id)) return false;
    b.x = nx;
    b.y = ny;
    return true;
  }
  if (roll < 0.52) {
    // Resize.
    const b = pickBlock();
    if (!b) return false;
    const nw = b.w + rng.int(-1, 1);
    const nh = b.h + rng.int(-1, 1);
    const nx = b.x - (rng.next() < 0.5 && nw > b.w ? 1 : 0);
    const ny = b.y - (rng.next() < 0.5 && nh > b.h ? 1 : 0);
    if ((nw === b.w && nh === b.h) || !free(d, nx, ny, nw, nh, b.id)) return false;
    b.x = nx;
    b.y = ny;
    b.w = nw;
    b.h = nh;
    return true;
  }
  if (roll < 0.62) {
    // Add a block and wire it in sensibly.
    if (d.blocks.length >= space.maxBlocks) return false;
    let kinds = space.kinds;
    if (!space.multiClock) kinds = kinds.filter((k) => k !== 'clock' || !d.blocks.some((b) => b.kind === 'clock'));
    if (!space.multiPower) kinds = kinds.filter((k) => k !== 'power' || !d.blocks.some((b) => b.kind === 'power'));
    if (!space.fixedFns.length) kinds = kinds.filter((k) => k !== 'fixed');
    if (!kinds.length) return false;
    const kind = rng.pick(kinds);
    const w = rng.int(1, 4);
    const h = rng.int(1, 4);
    for (let tries = 0; tries < 12; tries++) {
      let x = rng.int(0, d.dieW - w);
      let y = rng.int(0, d.dieH - h);
      if (kind === 'memctl') {
        // Controllers want the edge.
        if (rng.next() < 0.5) x = rng.next() < 0.5 ? 0 : d.dieW - w;
        else y = rng.next() < 0.5 ? 0 : d.dieH - h;
      }
      if (!free(d, x, y, w, h)) continue;
      let n = d.blocks.length;
      while (d.blocks.some((b) => b.id === `${kind}${n}`)) n++;
      const b = newBlock(kind, `${kind}${n}`, x, y, w, h, rng, space, d);
      d.blocks.push(b);
      const lanes = rng.pick([2, 4, 8, 16]);
      if (kind === 'compute' || kind === 'fixed') {
        addLink(d, b, nearest(d, b, (o) => o.kind === 'scheduler' || o.kind === 'router'), 2, space);
        addLink(d, b, nearest(d, b, (o) => o.kind === 'cache' || o.kind === 'memctl' || o.kind === 'router'), lanes, space);
      } else if (kind === 'cache') {
        addLink(d, b, nearest(d, b, (o) => o.kind === 'memctl' || o.kind === 'cache'), lanes, space);
        addLink(d, b, nearest(d, b, (o) => o.kind === 'compute' || o.kind === 'fixed'), lanes, space);
      } else if (kind === 'memctl') {
        addLink(d, b, nearest(d, b, (o) => o.kind === 'cache' || o.kind === 'router'), lanes, space);
      } else if (kind === 'router') {
        addLink(d, b, nearest(d, b, (o) => o.kind === 'memctl' || o.kind === 'cache'), lanes, space);
        addLink(d, b, nearest(d, b, (o) => o.kind === 'compute' || o.kind === 'fixed'), lanes, space);
        addLink(d, b, nearest(d, b, (o) => o.kind === 'scheduler'), 2, space);
      } else if (kind === 'scheduler') {
        addLink(d, b, nearest(d, b, (o) => o.kind === 'compute' || o.kind === 'fixed'), 2, space);
      }
      return true;
    }
    return false;
  }
  if (roll < 0.68) {
    // Remove a block.
    const b = pickBlock();
    if (!b) return false;
    if (d.blocks.filter((o) => o.kind === b.kind).length <= 1 && b.kind !== 'cache' && b.kind !== 'router' && b.kind !== 'fixed') return false;
    d.blocks = d.blocks.filter((o) => o.id !== b.id);
    d.links = d.links.filter((l) => l.a !== b.id && l.b !== b.id);
    return true;
  }
  if (roll < 0.78) {
    // Add a link.
    const a = pickBlock();
    const b = pickBlock();
    if (!a || !b || a.id === b.id || linked(d, a.id, b.id)) return false;
    const passive = (k: BlockKind) => k === 'clock' || k === 'power';
    if (passive(a.kind) || passive(b.kind)) return false;
    d.links.push({ a: a.id, b: b.id, lanes: rng.pick([1, 2, 4, 8, 16, 32].filter((n) => n <= space.maxLanes)), medium: space.optical && rng.next() < 0.3 ? 'optical' : 'metal' });
    return true;
  }
  if (roll < 0.86) {
    // Change or remove a link.
    if (!d.links.length) return false;
    const i = rng.int(0, d.links.length - 1);
    const r = rng.next();
    if (r < 0.25) d.links.splice(i, 1);
    else if (r < 0.9) d.links[i].lanes = clampInt(d.links[i].lanes * (rng.next() < 0.5 ? 0.5 : 2), 1, space.maxLanes);
    else if (space.optical) d.links[i].medium = d.links[i].medium === 'metal' ? 'optical' : 'metal';
    return true;
  }
  if (roll < 0.95) {
    // Package and software.
    const r = rng.next();
    const p = d.pkg;
    if (r < 0.15) p.memory = rng.pick(space.memories);
    else if (r < 0.3) p.memoryGB = Math.max(0.008, p.memoryGB * rng.pick([0.5, 2]));
    else if (r < 0.45) p.cooler = rng.pick(space.coolers);
    else if (r < 0.58) p.vrmPhases = clampInt(p.vrmPhases + rng.int(-2, 2), 2, space.maxVrm);
    else if (r < 0.72) p.guardband = Math.max(0, Math.min(0.3, p.guardband + (rng.next() - 0.5) * 0.06));
    else if (r < 0.8) p.cacheRedundancy = Math.max(0, Math.min(0.2, p.cacheRedundancy + (rng.next() - 0.5) * 0.06));
    else {
      const k = rng.pick(['shader', 'batch', 'hints', 'locality'] as const);
      d.software.focus[k] = Math.max(0, d.software.focus[k] + (rng.next() - 0.5));
    }
    return true;
  }
  // Die size.
  const nw = clampInt(d.dieW + rng.int(-1, 1), 4, space.maxDie);
  const nh = clampInt(d.dieH + rng.int(-1, 1), 4, space.maxDie);
  if (d.blocks.some((b) => b.x + b.w > nw || b.y + b.h > nh)) return false;
  if (nw === d.dieW && nh === d.dieH) return false;
  d.dieW = nw;
  d.dieH = nh;
  return true;
}

/** A mutated copy with 1-3 edits that still passes layout validation, or null. */
export function mutate(design: GpuDesign, rng: Rng, space: SearchSpace, tech: TechCatalog): GpuDesign | null {
  const d = clone(design);
  const edits = rng.int(1, 3);
  let made = 0;
  for (let i = 0; i < edits * 4 && made < edits; i++) if (mutateOnce(d, rng, space, tech)) made++;
  if (!made) return null;
  return analyzeLayout(d, tech).valid ? d : null;
}

export interface SearchOptions {
  population: number;
  generations: number;
  children: number;
  onGeneration?: (gen: number, best: number) => void;
}

export interface Scored {
  design: GpuDesign;
  fitness: number;
}

/** (mu + lambda) evolution from one or more seed designs. Returns the final population, best first. */
export function evolve(
  seeds: GpuDesign[],
  fitness: (d: GpuDesign) => number,
  rng: Rng,
  space: SearchSpace,
  tech: TechCatalog,
  opts: SearchOptions,
): Scored[] {
  let pop: Scored[] = seeds.map((s) => ({ design: clone(s), fitness: fitness(s) }));
  for (let gen = 0; gen < opts.generations; gen++) {
    const next = pop.slice();
    for (const parent of pop) {
      for (let c = 0; c < opts.children; c++) {
        const child = mutate(parent.design, rng, space, tech);
        if (!child) continue;
        next.push({ design: child, fitness: fitness(child) });
      }
    }
    next.sort((a, b) => b.fitness - a.fitness);
    pop = next.slice(0, opts.population);
    opts.onGeneration?.(gen, pop[0].fitness);
  }
  return pop;
}

/** Compact structural description of a design, for comparing architectures. */
export function describe(design: GpuDesign, tech: TechCatalog): string {
  const node = tech.nodes[design.pkg.node];
  const count = (k: BlockKind) => design.blocks.filter((b) => b.kind === k);
  const area = (bs: Block[]) => bs.reduce((s, b) => s + b.w * b.h, 0);
  const comp = count('compute');
  const total = design.dieW * design.dieH;
  const pct = (bs: Block[]) => `${Math.round((100 * area(bs)) / total)}%`;
  let depth = 0;
  let issue = 0;
  const units = { alu: 0, fp: 0, vec: 0, tex: 0, bp: 0 };
  let ca = 0;
  for (const b of comp) {
    if (b.kind !== 'compute') continue;
    const a = b.w * b.h;
    ca += a;
    depth += b.pipelineDepth * a;
    issue += b.issueWidth * a;
    let s = 0;
    for (const k of Object.keys(units) as UnitKind[]) s += b.units[k];
    for (const k of Object.keys(units) as UnitKind[]) units[k] += s > 0 ? (b.units[k] / s) * a : 0;
  }
  const mixStr = (Object.keys(units) as UnitKind[]).map((k) => `${k}${ca ? Math.round((100 * units[k]) / ca) : 0}`).join(' ');
  const fixed = count('fixed').map((b) => (b.kind === 'fixed' ? `${b.fn}${b.w * b.h}` : '')).join(',');
  const sched = count('scheduler').map((b) => (b.kind === 'scheduler' ? b.policy : '')).join(',');
  const volts = count('power').map((b) => (b.kind === 'power' ? (b.voltage / node.vNominal).toFixed(2) : '')).join(',');
  const caches = count('cache');
  return [
    `${design.dieW}x${design.dieH}`,
    `compute ${comp.length} (${pct(comp)}) d${ca ? (depth / ca).toFixed(1) : 0} w${ca ? (issue / ca).toFixed(1) : 0} [${mixStr}]`,
    `fixed [${fixed}]`,
    `cache ${caches.length} (${pct(caches)})`,
    `memctl ${pct(count('memctl'))} ${design.pkg.memory} ${design.pkg.memoryGB}GB`,
    `router ${count('router').length}`,
    `sched ${sched}`,
    `clk ${count('clock').map((b) => (b.kind === 'clock' ? b.tech : '')).join(',')}`,
    `V x${volts}`,
    `${design.pkg.cooler} vrm${design.pkg.vrmPhases} gb${design.pkg.guardband.toFixed(2)}`,
    `links ${design.links.length}`,
  ].join(' | ');
}

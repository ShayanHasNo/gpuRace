/**
 * Structural analysis of a design: validation, geometry, clock/power domains, link routing,
 * congestion, and the routes work and data take through the link graph.
 * Everything here depends only on the design and the catalog, not on a workload.
 */
import type {
  Block,
  CacheCellTech,
  ClockTech,
  CoolerTech,
  DesignIssue,
  GpuDesign,
  MemoryTech,
  ProcessNode,
  TechCatalog,
} from './types';

export interface LinkGeo {
  a: number;
  b: number;
  lanes: number;
  optical: boolean;
  /** Manhattan length in cells. */
  length: number;
  /** Cell indices the L-route passes through. */
  cells: number[];
  /** Worst lanes-used / lanes-available along the route. */
  congestion: number;
  /** Multiplier on wire delay from congestion, >= 1. */
  delayPenalty: number;
}

export interface Route {
  /** Link indices in order from the executor outward. */
  links: number[];
  /** Block indices reached after each link. The last one is the destination. */
  nodes: number[];
}

export interface Layout {
  valid: boolean;
  issues: DesignIssue[];
  design: GpuDesign;
  node: ProcessNode;
  mem: MemoryTech;
  cooler: CoolerTech;
  blocks: Block[];
  index: Map<string, number>;
  cx: number[];
  cy: number[];
  area: number[];
  /** Per cell: index of the block covering it, or -1. */
  occupied: Int32Array;
  /** Per block: index of its clock / power block, or -1; and the distance to it in cells. */
  clockOf: number[];
  clockDist: number[];
  clockTech: (ClockTech | null)[];
  powerOf: number[];
  powerDist: number[];
  cacheCell: (CacheCellTech | null)[];
  links: LinkGeo[];
  /** Per cell lanes-used / lanes-available. */
  congestion: Float32Array;
  /** Per block: connected link indices. */
  adj: number[][];
  /** Memory channels provided by the memory controllers, total and per controller block. */
  channels: number;
  channelsOf: number[];
  /** Indices of compute and fixed blocks. */
  executors: number[];
  /** Per block (executors only): route to a memory controller and to a scheduler, or null. */
  memRoute: (Route | null)[];
  schedRoute: (Route | null)[];
}

const first = <T>(table: Record<string, T>): T => table[Object.keys(table)[0]];

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : Number.isFinite(v) ? v : lo;
}

/** Number of perimeter cells of the die covered by a block. */
export function edgeCells(b: Block, dieW: number, dieH: number): number {
  let n = 0;
  for (let y = b.y; y < b.y + b.h; y++) {
    for (let x = b.x; x < b.x + b.w; x++) {
      if (x === 0 || y === 0 || x === dieW - 1 || y === dieH - 1) n++;
    }
  }
  return n;
}

export function controllerChannels(b: Block, design: GpuDesign, mem: MemoryTech): number {
  if (b.kind !== 'memctl') return 0;
  if (mem.stacked) return Math.floor(b.w * b.h * mem.channelsPerCell);
  return Math.floor(edgeCells(b, design.dieW, design.dieH) / Math.max(1, mem.edgeCellsPerChannel));
}

export function analyzeLayout(design: GpuDesign, tech: TechCatalog): Layout {
  const issues: DesignIssue[] = [];
  const err = (code: string, message: string, blockId?: string) =>
    issues.push({ severity: 'error', code, message, blockId });
  const warn = (code: string, message: string, blockId?: string) =>
    issues.push({ severity: 'warning', code, message, blockId });

  const node = tech.nodes[design.pkg.node] ?? first(tech.nodes);
  const mem = tech.memories[design.pkg.memory] ?? first(tech.memories);
  const cooler = tech.coolers[design.pkg.cooler] ?? first(tech.coolers);
  if (!tech.nodes[design.pkg.node]) err('unknown-node', `Unknown process node "${design.pkg.node}".`);
  if (!tech.memories[design.pkg.memory]) err('unknown-memory', `Unknown memory "${design.pkg.memory}".`);
  if (!tech.coolers[design.pkg.cooler]) err('unknown-cooler', `Unknown cooler "${design.pkg.cooler}".`);

  const W = Math.max(1, Math.floor(design.dieW));
  const H = Math.max(1, Math.floor(design.dieH));
  if (W > 32 || H > 32) err('die-too-large', 'The die may be at most 32 by 32 cells.');
  const blocks = design.blocks;
  const n = blocks.length;
  const index = new Map<string, number>();
  const occupied = new Int32Array(W * H).fill(-1);
  const cx: number[] = [];
  const cy: number[] = [];
  const area: number[] = [];

  const whole = (v: number) => Number.isInteger(v);
  if (!whole(design.dieW) || !whole(design.dieH)) err('bad-geometry', 'The die size must be a whole number of cells.');
  const pk = design.pkg;
  const inRange = (v: number, lo: number, hi: number) => Number.isFinite(v) && v >= lo && v <= hi;
  if (!inRange(pk.guardband, 0, 0.3)) err('bad-package', 'Timing guardband must be between 0 and 30%.');
  if (!inRange(pk.cacheRedundancy, 0, 0.2)) err('bad-package', 'Cache redundancy must be between 0 and 20%.');
  if (!inRange(pk.vrmPhases, 2, 24) || !whole(pk.vrmPhases)) err('bad-package', 'The regulator needs 2 to 24 phases.');
  if (!inRange(pk.memoryGB, 0.001, 4096)) err('bad-package', 'Installed memory is out of range.');
  blocks.forEach((b, i) => {
    if (!whole(b.x) || !whole(b.y) || !whole(b.w) || !whole(b.h)) {
      err('bad-geometry', `${b.id} is not aligned to the cell grid.`, b.id);
    }
    if (index.has(b.id)) err('duplicate-id', `Two blocks share the id "${b.id}".`, b.id);
    index.set(b.id, i);
    cx.push(b.x + b.w / 2);
    cy.push(b.y + b.h / 2);
    area.push(b.w * b.h);
    if (b.w < 1 || b.h < 1 || b.x < 0 || b.y < 0 || b.x + b.w > W || b.y + b.h > H) {
      err('out-of-bounds', `${b.id} does not fit on the die.`, b.id);
      return;
    }
    for (let y = b.y; y < b.y + b.h; y++) {
      for (let x = b.x; x < b.x + b.w; x++) {
        const c = y * W + x;
        if (occupied[c] >= 0 && occupied[c] !== i) {
          err('overlap', `${b.id} overlaps ${blocks[occupied[c]].id}.`, b.id);
        }
        occupied[c] = i;
      }
    }
  });

  // Nearest clock and power block for every block.
  const nearest = (kind: 'clock' | 'power') => {
    const of: number[] = [];
    const dist: number[] = [];
    for (let i = 0; i < n; i++) {
      let best = -1;
      let bd = Infinity;
      for (let j = 0; j < n; j++) {
        if (blocks[j].kind !== kind) continue;
        const d = Math.abs(cx[i] - cx[j]) + Math.abs(cy[i] - cy[j]);
        if (d < bd) {
          bd = d;
          best = j;
        }
      }
      of.push(best);
      dist.push(best < 0 ? 0 : bd);
    }
    return { of, dist };
  };
  const clk = nearest('clock');
  const pwr = nearest('power');
  if (!blocks.some((b) => b.kind === 'clock')) err('no-clock', 'The design has no clock source.');
  if (!blocks.some((b) => b.kind === 'power')) err('no-power', 'The design has no power delivery block.');

  const clockTech = blocks.map((_, i) => {
    const c = clk.of[i] >= 0 ? blocks[clk.of[i]] : null;
    return c && c.kind === 'clock' ? tech.clocks[c.tech] ?? first(tech.clocks) : null;
  });
  const cacheCell = blocks.map((b) =>
    b.kind === 'cache' ? tech.cacheCells[b.cell] ?? first(tech.cacheCells) : null,
  );

  // Links: L-shaped routes, horizontal first.
  const links: LinkGeo[] = [];
  const lanesUsed = new Float32Array(W * H);
  const adj: number[][] = blocks.map(() => []);
  const seen = new Set<string>();
  for (const l of design.links) {
    const a = index.get(l.a);
    const b = index.get(l.b);
    if (a === undefined || b === undefined || a === b) {
      warn('bad-link', `Link ${l.a} - ${l.b} does not connect two blocks.`);
      continue;
    }
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (seen.has(key)) {
      warn('duplicate-link', `${l.a} and ${l.b} are linked more than once; extra links are ignored.`);
      continue;
    }
    seen.add(key);
    const lanes = clamp(Math.round(l.lanes), 1, 64);
    const optical = l.medium === 'optical';
    const x0 = clamp(Math.floor(cx[a]), 0, W - 1);
    const y0 = clamp(Math.floor(cy[a]), 0, H - 1);
    const x1 = clamp(Math.floor(cx[b]), 0, W - 1);
    const y1 = clamp(Math.floor(cy[b]), 0, H - 1);
    const cells: number[] = [];
    const sx = x1 >= x0 ? 1 : -1;
    for (let x = x0; x !== x1; x += sx) cells.push(y0 * W + x);
    const sy = y1 >= y0 ? 1 : -1;
    for (let y = y0; y !== y1; y += sy) cells.push(y * W + x1);
    cells.push(y1 * W + x1);
    const use = optical ? lanes * 0.15 : lanes;
    for (const c of cells) {
      // The link's own endpoints do not count against themselves.
      if (occupied[c] === a || occupied[c] === b) continue;
      lanesUsed[c] += use;
    }
    links.push({
      a,
      b,
      lanes,
      optical,
      length: Math.abs(cx[a] - cx[b]) + Math.abs(cy[a] - cy[b]),
      cells,
      congestion: 0,
      delayPenalty: 1,
    });
    adj[a].push(links.length - 1);
    adj[b].push(links.length - 1);
  }

  // Routing over a block only has the upper metal layers: half the capacity of open silicon.
  const congestion = new Float32Array(W * H);
  for (let c = 0; c < W * H; c++) {
    const cap = node.routingLanesPerCell * (occupied[c] >= 0 ? 0.5 : 1);
    congestion[c] = lanesUsed[c] / cap;
  }
  for (const l of links) {
    let worst = 0;
    for (const c of l.cells) {
      if (occupied[c] === l.a || occupied[c] === l.b) continue;
      if (congestion[c] > worst) worst = congestion[c];
    }
    l.congestion = worst;
    const over = Math.max(0, worst - 0.7);
    l.delayPenalty = l.optical ? 1 : 1 + 2 * over * over;
    if (worst > 1.5) {
      warn('congested', `The link ${blocks[l.a].id} - ${blocks[l.b].id} runs through badly congested routing.`);
    }
  }

  const channelsOf = blocks.map((b) => controllerChannels(b, design, mem));
  const channels = channelsOf.reduce((s, c) => s + c, 0);
  if (!blocks.some((b) => b.kind === 'memctl')) err('no-memctl', 'The design has no memory controller.');
  else if (channels < 1) {
    err(
      'no-channels',
      mem.stacked
        ? 'The memory controllers are too small to drive a single memory channel.'
        : 'No memory controller reaches enough of the die edge to drive a memory channel.',
    );
  }

  const executors: number[] = [];
  blocks.forEach((b, i) => {
    if (b.kind === 'compute' || b.kind === 'fixed') executors.push(i);
  });
  if (executors.length === 0) err('no-executor', 'The design has no compute or fixed-function block.');
  if (!blocks.some((b) => b.kind === 'scheduler')) err('no-scheduler', 'The design has no scheduler.');

  // Shortest routes through the link graph. Cost is a nominal delay in "cell lengths".
  const linkCost = (l: LinkGeo) => (l.optical ? 3 + l.length * 0.15 : 1 + l.length * l.delayPenalty) + 2;
  const route = (
    from: number,
    isGoal: (b: Block, i: number) => boolean,
    mayPass: (b: Block) => boolean,
  ): Route | null => {
    const dist = new Array<number>(n).fill(Infinity);
    const prevLink = new Array<number>(n).fill(-1);
    const done = new Array<boolean>(n).fill(false);
    dist[from] = 0;
    for (;;) {
      let u = -1;
      for (let i = 0; i < n; i++) if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) u = i;
      if (u < 0) return null;
      done[u] = true;
      if (u !== from && isGoal(blocks[u], u)) {
        const ls: number[] = [];
        const ns: number[] = [];
        for (let v = u; v !== from; ) {
          const l = links[prevLink[v]];
          ls.push(prevLink[v]);
          ns.push(v);
          v = l.a === v ? l.b : l.a;
        }
        return { links: ls.reverse(), nodes: ns.reverse() };
      }
      if (u !== from && !mayPass(blocks[u])) continue;
      for (const li of adj[u]) {
        const l = links[li];
        const v = l.a === u ? l.b : l.a;
        const d = dist[u] + linkCost(l);
        if (d < dist[v]) {
          dist[v] = d;
          prevLink[v] = li;
        }
      }
    }
  };

  const memRoute: (Route | null)[] = blocks.map(() => null);
  const schedRoute: (Route | null)[] = blocks.map(() => null);
  let reachable = 0;
  for (const e of executors) {
    memRoute[e] = route(
      e,
      (b, i) => b.kind === 'memctl' && channelsOf[i] > 0,
      (b) => b.kind === 'cache' || b.kind === 'router',
    );
    schedRoute[e] = route(
      e,
      (b) => b.kind === 'scheduler',
      (b) => b.kind === 'router',
    );
    if (!memRoute[e]) warn('no-memory-route', `${blocks[e].id} has no route to memory and will sit idle.`, blocks[e].id);
    if (!schedRoute[e]) warn('no-dispatch-route', `${blocks[e].id} is not linked to a scheduler and will sit idle.`, blocks[e].id);
    if (memRoute[e] && schedRoute[e]) reachable++;
  }
  if (executors.length > 0 && reachable === 0) {
    err('nothing-connected', 'No executor is linked to both a scheduler and memory.');
  }

  // Blocks no executor's route uses still cost area, power and money but do nothing.
  const onRoute = new Set<number>();
  for (const e of executors) for (const n of memRoute[e]?.nodes ?? []) onRoute.add(n);
  for (const e of executors) for (const n of schedRoute[e]?.nodes ?? []) onRoute.add(n);
  blocks.forEach((b, i) => {
    if (onRoute.has(i)) return;
    if (b.kind === 'cache') {
      warn('unused-cache', `${b.id} is not on any core's route to memory, so nothing uses it. Link it between the memory controller and a core, or remove a shorter direct link that bypasses it.`, b.id);
    } else if (b.kind === 'router') {
      warn('unused-router', `${b.id} is not on any core's route to memory or to a scheduler, so no traffic passes through it.`, b.id);
    } else if (b.kind === 'memctl' && executors.some((e) => memRoute[e])) {
      warn('unused-memctl', `No core's route to memory reaches ${b.id}. Its channels still cost area, power and board money but carry nothing.`, b.id);
    }
  });

  return {
    valid: !issues.some((i) => i.severity === 'error'),
    issues,
    design,
    node,
    mem,
    cooler,
    blocks,
    index,
    cx,
    cy,
    area,
    occupied,
    clockOf: clk.of,
    clockDist: clk.dist,
    clockTech,
    powerOf: pwr.of,
    powerDist: pwr.dist,
    cacheCell,
    links,
    congestion,
    adj,
    channels,
    channelsOf,
    executors,
    memRoute,
    schedRoute,
  };
}

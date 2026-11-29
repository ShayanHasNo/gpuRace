/**
 * Manufacturing model: dies per wafer, defect yield, speed yield and bins, unit cost.
 *
 * Pure and closed-form (no sampling), so it is deterministic and cheap enough for the
 * search tool to call thousands of times. `seed` in ManufacturingInput is accepted but
 * unused: every quantity here is an expectation over the wafer population.
 *
 * Tradeoffs encoded:
 *   - bigger die      -> fewer dies per wafer (with extra edge loss), lower defect yield,
 *                        wider within-die speed spread, higher packaging and mask cost
 *   - cache redundancy-> higher defect yield (diminishing), capacity cost lives in perf sim
 *   - guardband       -> higher speed yield, but a slower shipped clock (perf sim) and a
 *                        cheaper die here
 *   - edge memctl     -> more channels, more board cost per channel
 *   - optical links   -> expensive to package
 */
import { normalCdf } from './rng';
import type {
  Block,
  CacheCellTech,
  CoolerTech,
  GpuDesign,
  ManufacturingInput,
  ManufacturingResult,
  MemoryTech,
  ProcessNode,
  SpeedBin,
  TechCatalog,
} from './types';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Defect sensitivity of non-cache block kinds relative to dense logic. */
const SENSITIVITY: Record<Exclude<Block['kind'], 'cache'>, number> = {
  compute: 1.0,
  fixed: 1.0,
  router: 1.0,
  scheduler: 1.0,
  memctl: 1.0,
  clock: 0.6,
  power: 0.3,
};
/** Die area not covered by any block is just wiring. */
const EMPTY_SENSITIVITY = 0.05;
/** Cache critical area multiplier is exp(-REDUNDANCY_K * cacheRedundancy). */
const REDUNDANCY_K = 25;
const MAX_REDUNDANCY = 0.2;
const MAX_GUARDBAND = 0.3;
/**
 * Within-die variation: effective sigma = speedSigma * (1 + SIGMA_AREA_K * sqrt(dieArea)).
 * A 10x10 die widens sigma by 10%, a 20x20 die by 20%, a 30x30 die by 30%.
 */
const SIGMA_AREA_K = 0.01;
/** Speed bins as multiples of the shipped clock. */
const BIN_CLOCKS = [1.0, 1.04, 1.08, 1.12];
/** Board-level costs, dollars. */
const DOLLARS_PER_PHASE = 1.5;
const PACKAGE_BASE = 5;
const PACKAGE_PER_CELL = 0.05;
const OPTICAL_PER_LANE = 0.4;
/** Mask cost multiplier is 1 + TAPEOUT_AREA_K * dieArea (400-cell die: +20%). */
const TAPEOUT_AREA_K = 0.0005;
/** Cap for per-die cost when nothing yields, so costs stay finite. */
const MAX_DIE_COST = 1e9;

// Fallbacks used only if a catalog table is completely empty.
const DEFAULT_NODE: ProcessNode = {
  id: 'default', name: 'default', density: 1, gateDelayPs: 20, wireDelayPsPerCell: 10,
  switchNjPerUnit: 0.001, leakWPerUnit: 0.001, leakDoublingC: 20, vNominal: 1, vMin: 0.7,
  vMax: 1.3, vth: 0.35, defectsPerCell: 0.001, speedSigma: 0.05, routingLanesPerCell: 16,
  gridOhmsPerCell: 0.001, emLimitAPerCell: 1, lateralWPerK: 0.1, waferCost: 5000,
  maskCost: 1e6, waferCells: 70000,
};
const DEFAULT_MEMORY: MemoryTech = {
  id: 'default', name: 'default', gbpsPerChannel: 25, latencyNs: 80, wattsPerChannel: 2,
  edgeCellsPerChannel: 4, stacked: false, channelsPerCell: 0, stackHeatPerChannel: 0,
  dollarsPerGB: 5, dollarsPerChannel: 3,
};
const DEFAULT_COOLER: CoolerTech = {
  id: 'default', name: 'default', cellWPerK: 0.01, spreadWPerK: 0, maxWatts: 100,
  ambientC: 25, cost: 10,
};

function lookup<T>(table: Record<string, T> | undefined, id: string, fallback: T): T {
  if (table) {
    const hit = table[id];
    if (hit !== undefined) return hit;
    for (const k in table) return table[k];
  }
  return fallback;
}

export function resolveNode(tech: TechCatalog, id: string): ProcessNode {
  return lookup(tech.nodes, id, DEFAULT_NODE);
}
export function resolveMemory(tech: TechCatalog, id: string): MemoryTech {
  return lookup(tech.memories, id, DEFAULT_MEMORY);
}
export function resolveCooler(tech: TechCatalog, id: string): CoolerTech {
  return lookup(tech.coolers, id, DEFAULT_COOLER);
}
function cacheDefectFactor(tech: TechCatalog, id: string): number {
  const c: CacheCellTech | undefined = lookup<CacheCellTech | undefined>(tech.cacheCells, id, undefined);
  return c ? c.defectFactor : 1;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

// ---------------------------------------------------------------------------
// Memory channels (shared with the performance simulator)
// ---------------------------------------------------------------------------

/** Number of a block's cells (clipped to the die) that lie on the die perimeter. */
export function perimeterCells(b: { x: number; y: number; w: number; h: number }, dieW: number, dieH: number): number {
  const x0 = Math.max(0, b.x);
  const y0 = Math.max(0, b.y);
  const x1 = Math.min(dieW, b.x + b.w); // exclusive
  const y1 = Math.min(dieH, b.y + b.h);
  if (x1 <= x0 || y1 <= y0) return 0;
  const total = (x1 - x0) * (y1 - y0);
  // Interior region of the die: 1..dieW-2 by 1..dieH-2 (exclusive end dieW-1, dieH-1).
  const ix = Math.max(0, Math.min(x1, dieW - 1) - Math.max(x0, 1));
  const iy = Math.max(0, Math.min(y1, dieH - 1) - Math.max(y0, 1));
  return total - ix * iy;
}

/**
 * Memory channels the design gets. Non-stacked: memctl cells on the die perimeter
 * (each cell counted once, corners included) / edgeCellsPerChannel, floored.
 * Stacked: floor(total memctl area * channelsPerCell).
 */
export function memoryChannels(design: GpuDesign, tech: TechCatalog): number {
  const mem = resolveMemory(tech, design.pkg.memory);
  let edge = 0;
  let area = 0;
  for (const b of design.blocks) {
    if (b.kind !== 'memctl') continue;
    area += Math.max(0, b.w) * Math.max(0, b.h);
    edge += perimeterCells(b, design.dieW, design.dieH);
  }
  if (mem.stacked) return Math.max(0, Math.floor(area * mem.channelsPerCell + 1e-9));
  if (!(mem.edgeCellsPerChannel > 0)) return 0;
  return Math.floor(edge / mem.edgeCellsPerChannel + 1e-9);
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

/**
 * Classic dies-per-wafer: pi d^2 / (4A) - pi d / sqrt(2A), with the wafer diameter d
 * derived from the usable wafer area W (pi d^2/4 = W). This reduces to
 * W/A - sqrt(2 pi W / A): the edge term grows relative to W/A as A grows.
 */
export function diesPerWafer(waferCells: number, dieArea: number): number {
  if (!(dieArea > 0) || !(waferCells > 0)) return 0;
  const n = waferCells / dieArea - Math.sqrt((2 * Math.PI * waferCells) / dieArea);
  return Math.max(0, Math.floor(n));
}

/** Murphy's yield model: ((1 - e^-AD) / AD)^2. */
export function murphyYield(criticalArea: number, defectsPerCell: number): number {
  const ad = Math.max(0, criticalArea * defectsPerCell);
  if (ad < 1e-9) return 1;
  const f = (1 - Math.exp(-ad)) / ad;
  return f * f;
}

/** Defect-critical area of the design in cells, after cache redundancy repair. */
export function criticalArea(design: GpuDesign, tech: TechCatalog): number {
  const dieArea = Math.max(0, design.dieW * design.dieH);
  const r = clamp(design.pkg.cacheRedundancy || 0, 0, MAX_REDUNDANCY);
  const cacheRepair = Math.exp(-REDUNDANCY_K * r);
  let used = 0;
  let crit = 0;
  for (const b of design.blocks) {
    const a = Math.max(0, b.w) * Math.max(0, b.h);
    used += a;
    if (b.kind === 'cache') crit += a * cacheDefectFactor(tech, b.cell) * cacheRepair;
    else crit += a * (SENSITIVITY[b.kind] ?? 1);
  }
  crit += Math.max(0, dieArea - used) * EMPTY_SENSITIVITY;
  return crit;
}

/** Effective speed sigma including within-die variation for a die of this area. */
export function effectiveSigma(node: ProcessNode, dieArea: number): number {
  return Math.max(1e-6, node.speedSigma * (1 + SIGMA_AREA_K * Math.sqrt(Math.max(0, dieArea))));
}

function speedBins(shipped: number, sigma: number, speedYield: number): SpeedBin[] {
  // P(speed >= s) for speed ~ N(1, sigma)
  const tail = (s: number) => 1 - normalCdf((s - 1) / sigma);
  if (speedYield < 1e-12) {
    return BIN_CLOCKS.map((c, i) => ({ relativeClock: c, share: i === 0 ? 1 : 0 }));
  }
  const tails = BIN_CLOCKS.map((c) => tail(shipped * c));
  tails[0] = speedYield;
  const bins: SpeedBin[] = BIN_CLOCKS.map((c, i) => {
    const hi = i + 1 < tails.length ? tails[i + 1] : 0;
    return { relativeClock: c, share: Math.max(0, tails[i] - hi) / speedYield };
  });
  const sum = bins.reduce((s, b) => s + b.share, 0);
  for (const b of bins) b.share /= sum;
  return bins;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function manufacture(input: ManufacturingInput): ManufacturingResult {
  const { design, tech } = input;
  const pkg = design.pkg;
  const node = resolveNode(tech, pkg.node);
  const mem = resolveMemory(tech, pkg.memory);
  const cooler = resolveCooler(tech, pkg.cooler);
  const dieArea = Math.max(0, design.dieW) * Math.max(0, design.dieH);

  const dies = diesPerWafer(node.waferCells, dieArea);
  const defectYield = dieArea > 0 ? murphyYield(criticalArea(design, tech), node.defectsPerCell) : 0;

  const guardband = clamp(pkg.guardband || 0, 0, MAX_GUARDBAND);
  const shipped = 1 - guardband;
  const sigma = effectiveSigma(node, dieArea);
  const speedYield = normalCdf(guardband / sigma); // = P(speed >= 1 - guardband)
  const bins = speedBins(shipped, sigma, speedYield);

  const y = defectYield * speedYield;
  const goodPerWafer = dies * y;
  const dieCost = goodPerWafer > 0 ? Math.min(MAX_DIE_COST, node.waferCost / goodPerWafer) : MAX_DIE_COST;

  const channels = memoryChannels(design, tech);
  const memoryCost = Math.max(0, pkg.memoryGB) * mem.dollarsPerGB + channels * mem.dollarsPerChannel;
  let opticalLanes = 0;
  for (const l of design.links) if (l.medium === 'optical') opticalLanes += Math.max(0, l.lanes);
  const packaging = PACKAGE_BASE + PACKAGE_PER_CELL * dieArea + OPTICAL_PER_LANE * opticalLanes;
  const boardCost =
    memoryCost + cooler.cost + DOLLARS_PER_PHASE * Math.max(0, pkg.vrmPhases) + packaging;

  return {
    diesPerWafer: dies,
    defectYield,
    speedYield,
    yield: y,
    dieCost,
    boardCost,
    unitCost: dieCost + boardCost,
    tapeoutCost: node.maskCost * (1 + TAPEOUT_AREA_K * dieArea),
    bins,
  };
}

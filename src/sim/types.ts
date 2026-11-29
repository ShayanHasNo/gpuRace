/**
 * gpuRace simulation contracts.
 *
 * Everything in src/sim is pure and deterministic: no DOM, no Date, no Math.random.
 * The UI, the AI rivals and the headless search tool all go through these types.
 *
 * Units used throughout:
 *   length      grid cells; one cell is CELL_MM millimetres on a side
 *   time        picoseconds for circuit delays, nanoseconds for memory, ms for frames
 *   frequency   GHz
 *   power       watts          current  amperes        voltage  volts
 *   temperature degrees C      money    dollars
 */

export const CELL_MM = 1;

// ---------------------------------------------------------------------------
// Work
// ---------------------------------------------------------------------------

/** The kinds of work a workload is made of. */
export type OpClass =
  | 'alu' // integer / control / address arithmetic
  | 'fp' // scalar floating-point shading math
  | 'vec' // wide data-parallel math
  | 'tex' // filtered texture sampling (memory heavy)
  | 'rt' // ray / acceleration-structure traversal (branchy pointer chasing)
  | 'mat' // dense matrix multiply-accumulate
  | 'ras'; // rasterisation and primitive setup

export const OP_CLASSES: readonly OpClass[] = ['alu', 'fp', 'vec', 'tex', 'rt', 'mat', 'ras'];

/** Execution hardware a compute cluster's area can be spent on. */
export type UnitKind =
  | 'alu'
  | 'fp'
  | 'vec'
  | 'tex'
  | 'bp'; // branch prediction; does no work itself, lowers mispredict rate

export const UNIT_KINDS: readonly UnitKind[] = ['alu', 'fp', 'vec', 'tex', 'bp'];

/** Numeric formats data can be held and computed in. */
export type Precision = 'fp64' | 'fp32' | 'fp16' | 'bf16' | 'int8' | 'int4';

export const PRECISIONS: readonly Precision[] = ['fp64', 'fp32', 'fp16', 'bf16', 'int8', 'int4'];

/** Op classes a fixed-function block can be built for. */
export type FixedFn = 'tex' | 'rt' | 'mat' | 'ras';

// ---------------------------------------------------------------------------
// Design document
// ---------------------------------------------------------------------------

export type BlockKind =
  | 'compute'
  | 'fixed'
  | 'cache'
  | 'memctl'
  | 'router'
  | 'scheduler'
  | 'clock'
  | 'power';

export interface BlockBase {
  /** Unique within the design. */
  id: string;
  kind: BlockKind;
  /** Top-left cell and size in cells. Blocks may not overlap or leave the die. */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Programmable shader/compute cluster. Can run every op class, some of them badly. */
export interface ComputeBlock extends BlockBase {
  kind: 'compute';
  /** Pipeline stages, 3..24. Deeper = higher clock, larger flush penalty, more latch area. */
  pipelineDepth: number;
  /** Ops issued per cycle per lane, 1..8. Wider = more ILP extracted, superlinear area. */
  issueWidth: number;
  /** Relative share of execution area per unit kind. Normalised by the simulator. */
  units: Record<UnitKind, number>;
  /**
   * Numeric formats the vector datapath handles natively (default: fp32 only). Narrow formats
   * pack more elements per lane; every extra format costs datapath area. A format that is
   * not listed still runs, converted to the widest supported one, with no packing gain.
   */
  formats?: Precision[];
}

/** Hard-wired unit for a single op class. Very dense, useless for anything else. */
export interface FixedBlock extends BlockBase {
  kind: 'fixed';
  fn: FixedFn;
  /** Pipeline stages, 2..16. */
  pipelineDepth: number;
  /** For matrix units: formats built into the multiply-accumulate array (default fp32 only). */
  formats?: Precision[];
}

/**
 * Cache. Its level is not declared: the hierarchy is whatever chain of caches lies on
 * the route from an executor to a memory controller through the link graph.
 */
export interface CacheBlock extends BlockBase {
  kind: 'cache';
  /** Ways: 1, 2, 4, 8 or 16. More ways = fewer conflict misses, slower lookup. */
  assoc: number;
  /** Line size in bytes, 32..512. Larger lines help streaming, hurt random access. */
  lineBytes: number;
  /** Storage cell technology id (see CacheCellTech). */
  cell: string;
}

/**
 * Memory controller + PHY. Channel count comes from how many of its cells touch
 * the die edge (pads live on the perimeter) unless the package memory is stacked.
 */
export interface MemCtlBlock extends BlockBase {
  kind: 'memctl';
}

export type Arbitration = 'fifo' | 'roundrobin' | 'priority';

/** Interconnect switch. Topology is whatever graph the links form. */
export interface RouterBlock extends BlockBase {
  kind: 'router';
  arbitration: Arbitration;
  /** Buffer entries per port, 1..32. Deeper absorbs bursts, adds latency and area. */
  bufferDepth: number;
}

export type SchedPolicy =
  | 'static' // fixed assignment: no overhead, poor balance under bursts and mixed hardware
  | 'roundrobin' // even spread: cheap, ignores what each executor is good at
  | 'worksteal' // idle executors pull work: good balance, cost grows with distance
  | 'deadline' // priority by frame deadline: best tail latency, highest dispatch cost
  | 'tiled'; // bins work by screen region: better locality, extra memory traffic

/** Dispatch logic. Executors only receive work if linked (directly or via routers) to one. */
export interface SchedulerBlock extends BlockBase {
  kind: 'scheduler';
  policy: SchedPolicy;
  /** Queue entries, 4..256. */
  queueDepth: number;
}

/** Clock source. Each block belongs to the domain of its nearest clock source. */
export interface ClockBlock extends BlockBase {
  kind: 'clock';
  /** Clock generator technology id (see ClockTech). */
  tech: string;
  /** Requested domain frequency in GHz, or null to run at the fastest safe clock. */
  targetGHz: number | null;
}

/** Power delivery region (bumps, decap, regulators). Each block draws from its nearest one. */
export interface PowerBlock extends BlockBase {
  kind: 'power';
  /** Supply voltage of this domain, within the process node's vMin..vMax. */
  voltage: number;
}

export type Block =
  | ComputeBlock
  | FixedBlock
  | CacheBlock
  | MemCtlBlock
  | RouterBlock
  | SchedulerBlock
  | ClockBlock
  | PowerBlock;

export type LinkMedium = 'metal' | 'optical';

/** A bundle of wires between two blocks, routed as an L over the grid. */
export interface Link {
  a: string;
  b: string;
  /** Parallel lanes, 1..64. Capacity scales with lanes; so do routing congestion and power. */
  lanes: number;
  medium: LinkMedium;
}

export type SwOpt =
  | 'shader' // compiler: fewer primitive ops per shading op
  | 'batch' // driver: larger tasks, less dispatch load, more latency
  | 'hints' // driver: tells the scheduler what work suits which executor
  | 'locality'; // driver: reorders work to shrink the effective working set

export const SW_OPTS: readonly SwOpt[] = ['shader', 'batch', 'hints', 'locality'];

export interface SoftwareConfig {
  /** Share of the software budget per optimisation. Normalised by the simulator. */
  focus: Record<SwOpt, number>;
}

export interface PackageConfig {
  /** ProcessNode id. */
  node: string;
  /** MemoryTech id. */
  memory: string;
  /** Installed memory in GB. */
  memoryGB: number;
  /** CoolerTech id. */
  cooler: string;
  /** Board regulator phases, 2..24. More = less droop and loss at high current, more cost. */
  vrmPhases: number;
  /**
   * Fraction of fmax given up as timing margin, 0..0.3. Less margin = faster clock,
   * more dies fail speed test, shorter life.
   */
  guardband: number;
  /** Spare-row redundancy in caches, 0..0.2 of cache area. Buys yield with capacity. */
  cacheRedundancy: number;
}

export interface GpuDesign {
  name: string;
  /** Die size in cells. */
  dieW: number;
  dieH: number;
  blocks: Block[];
  links: Link[];
  pkg: PackageConfig;
  software: SoftwareConfig;
}

// ---------------------------------------------------------------------------
// Technology catalog (data; research decides which ids a player may use)
// ---------------------------------------------------------------------------

export interface ProcessNode {
  id: string;
  name: string;
  /** Logic capacity units per cell. All block capability scales from this. */
  density: number;
  /** Delay of one logic level at nominal voltage, ps. */
  gateDelayPs: number;
  /** Repeated-wire delay, ps per cell of length. */
  wireDelayPsPerCell: number;
  /** Switching energy per capacity unit per cycle at 1 V, in nanojoules. */
  switchNjPerUnit: number;
  /** Leakage per capacity unit at nominal voltage and 25 C, watts. */
  leakWPerUnit: number;
  /** Temperature rise that doubles leakage, C. */
  leakDoublingC: number;
  vNominal: number;
  vMin: number;
  vMax: number;
  /** Threshold voltage; delay grows sharply as supply approaches it. */
  vth: number;
  /** Killer defects per cell of logic. */
  defectsPerCell: number;
  /** One-sigma die-to-die speed variation as a fraction of fmax. */
  speedSigma: number;
  /** Link lanes that may cross one cell before routing congestion sets in. */
  routingLanesPerCell: number;
  /** Sheet resistance of the power grid, ohms per cell. */
  gridOhmsPerCell: number;
  /** Current density above which electromigration wear accelerates, A per cell. */
  emLimitAPerCell: number;
  /** Silicon lateral thermal conductance between adjacent cells, W/K. */
  lateralWPerK: number;
  /** Dollars per wafer and per mask set. */
  waferCost: number;
  maskCost: number;
  /** Usable wafer area in cells. */
  waferCells: number;
}

export interface MemoryTech {
  id: string;
  name: string;
  /** Sustained bandwidth per channel, GB/s. */
  gbpsPerChannel: number;
  /** Random-access latency, ns. */
  latencyNs: number;
  /** Interface power per channel at full load, W. */
  wattsPerChannel: number;
  /** Die-edge cells of memory controller needed per channel. Ignored when stacked. */
  edgeCellsPerChannel: number;
  /** Stacked memory connects through the die face: channels scale with controller area. */
  stacked: boolean;
  /** For stacked memory: channels per controller cell. */
  channelsPerCell: number;
  /** For stacked memory: heat added over the controller footprint per channel, W. */
  stackHeatPerChannel: number;
  dollarsPerGB: number;
  dollarsPerChannel: number;
}

export interface CoolerTech {
  id: string;
  name: string;
  /** Conductance from each die cell to ambient through the cooler, W/K per cell. */
  cellWPerK: number;
  /** Extra lateral spreading added by the heat spreader, W/K between adjacent cells. */
  spreadWPerK: number;
  /** Total heat the cooler can reject before its conductance collapses, W. */
  maxWatts: number;
  ambientC: number;
  cost: number;
}

export interface CacheCellTech {
  id: string;
  name: string;
  /** Kilobytes stored per capacity unit. */
  kbPerUnit: number;
  /** Multiplier on access delay relative to plain SRAM. */
  delayFactor: number;
  /** Multiplier on leakage relative to logic. */
  leakFactor: number;
  /** Multiplier on defect sensitivity relative to logic. */
  defectFactor: number;
}

export interface ClockTech {
  id: string;
  name: string;
  /** Skew added per cell of distance from the source, ps. */
  skewPsPerCell: number;
  /** Clock-tree power as a fraction of the dynamic power of the blocks it drives. */
  powerFraction: number;
  /** Fixed jitter, ps. */
  jitterPs: number;
  /** Extra logic levels added to every pipeline stage (handshake logic in clockless schemes). */
  stageOverheadLevels: number;
}

export interface TechCatalog {
  nodes: Record<string, ProcessNode>;
  memories: Record<string, MemoryTech>;
  coolers: Record<string, CoolerTech>;
  cacheCells: Record<string, CacheCellTech>;
  clocks: Record<string, ClockTech>;
}

// ---------------------------------------------------------------------------
// Workloads
// ---------------------------------------------------------------------------

export interface Workload {
  id: string;
  name: string;
  description: string;
  /** Share of work per op class; sums to 1. */
  mix: Record<OpClass, number>;
  /** How many independent tasks exist at once. Executors beyond this sit idle. */
  parallelWidth: number;
  /** Fraction of work that cannot be spread across executors (Amdahl). */
  serialFraction: number;
  /** Instruction-level parallelism available inside a task, 1..8. Caps useful issue width. */
  ilp: number;
  /** Probability an alu/rt op is a branch, and how unpredictable those branches are (0..1). */
  branchRate: number;
  branchEntropy: number;
  /** Memory touches per op, by op class. */
  memPerOp: Record<OpClass, number>;
  /** Bytes of data the workload cycles through. */
  workingSetBytes: number;
  /** Miss-curve exponent: miss rate ~ (cache / workingSet)^-alpha. Higher = cache-friendlier. */
  localityAlpha: number;
  /**
   * Measured miss curve from the workload's own access trace: fraction of random touches that
   * miss a cache of the given size, sizes ascending. Used instead of localityAlpha when present.
   */
  missCurve?: { bytes: number; miss: number }[];
  /** Numeric format of the vector and matrix work (default fp32). */
  precision?: Precision;
  /** Fraction of memory touches that are sequential streams (bandwidth-bound, prefetchable). */
  streamFraction: number;
  /** Ops per schedulable task. Small tasks stress dispatch. */
  taskOps: number;
  /** 0 = perfectly steady load, 1 = extremely bursty. */
  burstiness: number;
  /** Ops needed to produce one frame (or one unit of result). */
  opsPerFrame: number;
  /** Board power limit in watts, or null. Designs over the cap are throttled to it. */
  powerCapW: number | null;
  /** How the score mixes average rate and worst-case frame time, 0 = rate only, 1 = p99 only. */
  latencyWeight: number;
  /** Frames per second that scores 1000 points. */
  refFps: number;
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

export interface EvalContext {
  tech: TechCatalog;
  /** Size of the software budget, 0..1 (a function of team size and time in the game). */
  swBudget: number;
  /** Driver maturity for this architecture family, 0..1. Scales compatibility and sw gains. */
  maturity: number;
  /** Seed for manufacturing variation. */
  seed: number;
}

export interface DesignIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  blockId?: string;
}

export interface BlockReport {
  id: string;
  kind: BlockKind;
  /** Clock domain (id of its clock block) and power domain (id of its power block). */
  clockDomain: string | null;
  powerDomain: string | null;
  /** Fastest clock this block could run at, and the clock it actually runs at. */
  fmaxGHz: number;
  clockGHz: number;
  /** Supply voltage after IR drop. */
  voltage: number;
  tempC: number;
  dynamicW: number;
  leakageW: number;
  /** Fraction of time busy, 0..1. */
  utilisation: number;
  /** For executors: ops per second delivered. */
  opsPerSec: number;
  /** For executors: what limits this block, as fractions of its time. */
  timeShare?: {
    execute: number;
    branch: number;
    memory: number;
    dispatch: number;
    idle: number;
  };
  /** For caches: hit rate seen by traffic through it and effective capacity in KB. */
  hitRate?: number;
  capacityKB?: number;
}

export interface LinkReport {
  a: string;
  b: string;
  lengthCells: number;
  delayPs: number;
  /** Offered load over capacity. Above ~0.8 queueing delay dominates. */
  utilisation: number;
  /** Worst routing congestion along the route, lanes used over lanes available. */
  congestion: number;
}

export interface Bottleneck {
  /** Stable key, e.g. 'memory-bandwidth', 'dispatch', 'thermal', 'execute:vec'. */
  key: string;
  /** Human-readable sentence. */
  label: string;
  /** Share of lost performance attributed to this cause, 0..1. */
  share: number;
}

export interface GridOverlay {
  w: number;
  h: number;
  /** Row-major, one value per cell. */
  tempC: Float32Array;
  powerW: Float32Array;
  voltage: Float32Array;
  /** Lanes used over lanes available. */
  congestion: Float32Array;
}

export interface Report {
  workloadId: string;
  /** False if the design has errors (no scheduler, overlapping blocks, ...). Scores are 0. */
  valid: boolean;
  issues: DesignIssue[];

  score: number;
  fps: number;
  frameTimeMs: { p50: number; p99: number };
  opsPerSec: number;
  /** Seconds to complete one unit of the workload (one frame, one multiply, one image). */
  timeSec: number;
  /** Throughput the execution hardware could reach with no stalls, throttling or contention. */
  peakOpsPerSec: number;
  /** Energy to complete one unit of the workload, joules. */
  energyJ: number;

  powerW: number;
  /** Score per watt. */
  efficiency: number;
  peakTempC: number;
  /** Fraction of clock lost to thermal or power-cap throttling, 0..1. */
  throttle: number;
  /** Software compatibility, 0..1: fraction of real titles that run without issues. */
  compatibility: number;

  bottlenecks: Bottleneck[];
  blocks: BlockReport[];
  links: LinkReport[];
  overlay: GridOverlay;

  /** Peak current density on the power grid, A per cell (input to reliability). */
  peakCurrentDensity: number;
}

// ---------------------------------------------------------------------------
// Physical solvers (src/sim/thermal.ts, src/sim/pdn.ts)
// ---------------------------------------------------------------------------

export interface ThermalInput {
  w: number;
  h: number;
  /** Heat generated per cell, W. Row-major. */
  powerW: Float32Array;
  node: ProcessNode;
  cooler: CoolerTech;
}

export interface ThermalResult {
  /** Steady-state temperature per cell, C. */
  tempC: Float32Array;
  peakC: number;
  meanC: number;
  /** True if total heat exceeded the cooler's capacity. */
  saturated: boolean;
}

export interface PowerSource {
  x: number;
  y: number;
  w: number;
  h: number;
  voltage: number;
}

export interface PdnInput {
  w: number;
  h: number;
  /** Current drawn per cell, A. Row-major. */
  currentA: Float32Array;
  sources: PowerSource[];
  node: ProcessNode;
  vrmPhases: number;
}

export interface PdnResult {
  /** Supply voltage delivered at each cell after droop, V. */
  voltage: Float32Array;
  /** Worst droop as a fraction of the source voltage. */
  worstDroop: number;
  /** Peak current through any grid cell, A. */
  peakCurrentDensity: number;
  /** Power lost in the regulators and grid, W. */
  lossW: number;
}

// ---------------------------------------------------------------------------
// Manufacturing and reliability (src/sim/manufacturing.ts, src/sim/reliability.ts)
// ---------------------------------------------------------------------------

export interface ManufacturingInput {
  design: GpuDesign;
  tech: TechCatalog;
  /** Nominal fastest clock of the slowest domain before guardband, GHz. */
  fmaxGHz: number;
  seed: number;
}

export interface SpeedBin {
  /** Clock as a fraction of the nominal shipped clock. */
  relativeClock: number;
  /** Fraction of good dies landing in this bin. */
  share: number;
}

export interface ManufacturingResult {
  diesPerWafer: number;
  /** Fraction of dies free of killer defects (after redundancy repair). */
  defectYield: number;
  /** Fraction of defect-free dies that meet the shipped clock. */
  speedYield: number;
  /** defectYield * speedYield. */
  yield: number;
  /** Silicon cost per good die. */
  dieCost: number;
  /** Memory, cooler, regulators, packaging and test. */
  boardCost: number;
  /** dieCost + boardCost. */
  unitCost: number;
  /** One-off cost to tape out (masks). */
  tapeoutCost: number;
  bins: SpeedBin[];
}

export interface ReliabilityInput {
  node: ProcessNode;
  peakTempC: number;
  meanTempC: number;
  peakCurrentDensity: number;
  /** Highest supply voltage in the design. */
  maxVoltage: number;
  guardband: number;
  /** Fraction of time spent throttling (drives thermal cycling). */
  throttle: number;
}

export interface ReliabilityResult {
  /** Mean time to failure in years of typical use. */
  mttfYears: number;
  /** Expected fraction of units failing within a 3-year warranty. */
  warrantyFailureRate: number;
  /** Which mechanism dominates. */
  dominant: 'electromigration' | 'thermal-cycling' | 'oxide-wear' | 'none';
}

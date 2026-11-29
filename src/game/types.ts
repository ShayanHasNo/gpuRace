/**
 * Game-layer contracts: company, research, products, market, rivals.
 * State is plain JSON (no class instances, no typed arrays) so it can be saved as-is.
 */
import type { GpuDesign } from '../sim/types';

export const START_YEAR = 1998;
export const SAVE_VERSION = 1;

/** Research unlocks are flat feature strings, e.g. 'node:n180', 'block:router', 'die:16'. */
export type Feature = string;

export type ResearchCategory = 'process' | 'memory' | 'cooling' | 'architecture' | 'interconnect' | 'clocking' | 'software' | 'experimental';

export interface ResearchItem {
  id: string;
  name: string;
  /** What it opens up and what the catch is. Shown to the player. */
  description: string;
  category: ResearchCategory;
  /** Research points needed. */
  cost: number;
  prereqs: string[];
  unlocks: Feature[];
  /** Earliest month (0 = Jan START_YEAR) the idea exists at all. */
  availableMonth: number;
}

export interface Staff {
  /** Each costs salary; engineers shorten tape-out, researchers make points, driver devs build software. */
  engineers: number;
  researchers: number;
  driverDevs: number;
}

export interface SavedDesign {
  id: string;
  design: GpuDesign;
  createdMonth: number;
  updatedMonth: number;
}

export type ProductStatus = 'tapeout' | 'selling' | 'discontinued';

export interface ProductSpec {
  /** Score per benchmark id at launch. */
  scores: Record<string, number>;
  /** Board power under the classic game benchmark, W. */
  powerW: number;
  peakTempC: number;
  /** Fraction failing in warranty. */
  failureRate: number;
  /** 0..1 */
  compatibility: number;
  yield: number;
  unitCost: number;
  /** Architecture family key (see familyOf). */
  family: string;
}

export interface Product {
  id: string;
  /** 'player' or a rival id. */
  owner: string;
  name: string;
  design: GpuDesign;
  status: ProductStatus;
  /** Month the tape-out was ordered, and the month silicon comes back. */
  orderedMonth: number;
  readyMonth: number;
  launchMonth: number | null;
  price: number;
  /** Units the fab builds per month (player sets this; unsold units go to inventory). */
  monthlyBuild: number;
  inventory: number;
  spec: ProductSpec;
  unitsSold: number;
  revenue: number;
  /** Last month's sales by segment id. */
  lastSales: Record<string, number>;
}

export interface MarketSegment {
  id: string;
  name: string;
  description: string;
  /** Units bought per month at month 0, and yearly growth rate. */
  baseUnits: number;
  growth: number;
  /** Weight per benchmark id; how this segment judges performance. Sums to 1. */
  benchmarkWeights: Record<string, number>;
  /** Typical budget per card at month 0 and its yearly drift. */
  budget: number;
  budgetGrowth: number;
  /** 0..1 each: how much buyers punish price, power draw, failures and bad drivers. */
  priceSensitivity: number;
  powerSensitivity: number;
  reliabilitySensitivity: number;
  compatibilitySensitivity: number;
  /** Power draw (W) the segment tolerates at month 0, growing with powerGrowth per year. */
  powerComfortW: number;
  powerGrowth: number;
}

export interface Rival {
  id: string;
  name: string;
  /** Short flavour text on how they design. */
  philosophy: string;
  /** Archetype key used by the rival designer. */
  archetype: string;
  reputation: number;
  cash: number;
  /** Month of their next launch. */
  nextLaunchMonth: number;
  generation: number;
}

export interface RecordEntry {
  /** 'score:<benchmark>' or 'efficiency:<benchmark>'. */
  key: string;
  value: number;
  holder: string;
  productName: string;
  month: number;
}

export interface NewsItem {
  month: number;
  tone: 'good' | 'bad' | 'neutral';
  text: string;
}

export interface FinanceMonth {
  month: number;
  revenue: number;
  production: number;
  salaries: number;
  research: number;
  oneOff: number;
  cash: number;
}

export interface GameState {
  version: number;
  seed: number;
  /** 0 = January of START_YEAR. */
  month: number;
  companyName: string;
  cash: number;
  /** 0..100 */
  reputation: number;
  staff: Staff;
  research: {
    done: string[];
    active: string | null;
    /** Points accumulated towards the active item. */
    progress: number;
    queue: string[];
  };
  /** Features currently unlocked (starting set plus everything research has opened). */
  features: Feature[];
  designs: SavedDesign[];
  products: Product[];
  rivals: Rival[];
  /** Driver maturity per architecture family, 0..1. */
  maturity: Record<string, number>;
  records: Record<string, RecordEntry>;
  news: NewsItem[];
  finance: FinanceMonth[];
  nextId: number;
  gameOver: boolean;
}

export interface ActionResult {
  ok: boolean;
  /** Why not, when ok is false. */
  message?: string;
}

/** Sales produced by the market for one month. */
export interface MonthSales {
  /** productId -> segmentId -> units */
  units: Record<string, Record<string, number>>;
}

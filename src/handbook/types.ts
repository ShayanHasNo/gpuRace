/**
 * Engineering Handbook: the in-game encyclopedia.
 *
 * Content is data. Two chapters are meant to be read in order ("How a GPU works",
 * "Build your first GPU"); everything else is a reference entry in a fixed shape.
 *
 * Accuracy rule: every statement must describe what the simulator in src/sim actually does.
 * Numbers, ranges and option lists are read from the code (TECH, POLICY, FORMAT_PACK, LIBRARY,
 * type doc comments), never retyped from memory, and the handbook makes no claim about real
 * hardware that the model does not implement.
 */
import type { GpuDesign, Report } from '../sim/types';

/**
 * Link keys. Everything the handbook can explain has one, so any screen can deep-link to it:
 *   chapter:<id>            chapter:how-it-works
 *   page:<chapter>/<id>     page:first-gpu/add-cache
 *   block:<kind>            block:cache
 *   link                    wiring between blocks
 *   medium:<metal|optical>
 *   pkg:<field>             pkg:node, pkg:memory, pkg:cooler, pkg:vrm, pkg:guardband, pkg:redundancy
 *   node:<id> memory:<id> cooler:<id> cell:<id> clock:<id>      catalog technologies
 *   format:<precision>      format:fp16
 *   policy:<policy>         policy:worksteal
 *   arb:<arbitration>       arb:priority
 *   unit:<kind>             unit:vec   (execution unit kinds inside a compute block)
 *   op:<class>              op:mat
 *   concept:<id>            concept:clock-domain
 *   bottleneck:<key>        bottleneck:memory-latency  (keys as the simulator emits them)
 *   workload:<id>           workload:matmul
 *   sw:<opt>                sw:locality
 */
export type Key = string;

export type Group =
  | 'Blocks'
  | 'Wiring'
  | 'Package'
  | 'Technologies'
  | 'Formats'
  | 'Scheduling'
  | 'Software'
  | 'Concepts'
  | 'Bottlenecks'
  | 'Operations'
  | 'Workloads';

export const GROUP_ORDER: readonly Group[] = [
  'Blocks',
  'Wiring',
  'Package',
  'Technologies',
  'Formats',
  'Scheduling',
  'Software',
  'Concepts',
  'Bottlenecks',
  'Operations',
  'Workloads',
];

/** One tunable setting of a part. */
export interface Param {
  /** Label as the designer shows it. */
  name: string;
  /** Allowed values, e.g. "3 to 24" or "1, 2, 4, 8, 16 ways". */
  range: string;
  /** What raising it (or choosing the bigger option) buys. */
  gain: string;
  /** What that costs. */
  cost: string;
}

/** What the handbook knows about the reader's situation when it renders live text. */
export interface LiveContext {
  /** The player's most recently saved design, if any. */
  design: GpuDesign | null;
  /** That design evaluated on the reference benchmark, if it is valid. */
  report: Report | null;
  /** Name of the benchmark the report is for. */
  benchmark: string;
  /** Research features the company has unlocked. */
  features: string[];
}

export interface Entry {
  key: Key;
  title: string;
  group: Group;
  /** One sentence, shown in lists and search results. */
  summary: string;
  /** What it is, in plain words. */
  what: string;
  /** What it does for the chip. */
  does: string;
  /** What it costs: area, power, delay, money, yield. */
  costs: string;
  /** What stops it from helping, or what it is limited by. */
  limits: string;
  params?: Param[];
  /** A concrete experiment for the designer and test bench. */
  tryThis?: string;
  seeAlso?: Key[];
  /** Research features needed before the player can use it (e.g. 'block:router'). */
  needs?: string[];
  /** Sentences about the reader's own design, built from the report. Return [] when nothing applies. */
  live?(ctx: LiveContext): string[];
  /** For block entries: draw this block kind as the illustration. */
  illustrate?: { stage: string; highlight: string[] };
}

/** A piece of a chapter page. */
export type Body =
  | { kind: 'text'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'steps'; items: string[] }
  | { kind: 'note'; text: string }
  /** A floorplan drawn with the real block art; `highlight` are block ids to outline. */
  | { kind: 'diagram'; stage: string; highlight?: string[]; routes?: boolean; caption: string }
  /** A small table. */
  | { kind: 'table'; head: string[]; rows: string[][] };

export interface Page {
  id: string;
  title: string;
  body: Body[];
  /** Where to see this in the game ("Select a core in the designer and look at Time share"). */
  inGame?: string;
  /** For "Build your first GPU": the stage this page ends at; offers "Open this in the designer". */
  stage?: string;
  seeAlso?: Key[];
}

export interface Chapter {
  id: string;
  title: string;
  intro: string;
  pages: Page[];
}

/** A staged example design from the first-GPU chapter. */
export interface Stage {
  id: string;
  name: string;
  /** What this stage adds over the previous one. */
  adds: string;
  design: GpuDesign;
}

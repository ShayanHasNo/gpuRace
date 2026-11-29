/**
 * One entry per catalog item, generated from the catalog tables. Each is described by its own
 * figures and by what changed from the previous item in its list, so nothing here is typed by hand.
 */
import { COOLER_ORDER, MEMORY_ORDER, NODE_ORDER, TECH } from '../../sim/catalog';
import type { CacheCellTech, ClockTech, CoolerTech, MemoryTech, ProcessNode } from '../../sim/types';
import type { Entry, Key } from '../types';
import { needsOf, pct, sig } from './util';

interface Field<T> {
  label: string;
  /** Format a value of this field. */
  fmt(n: number): string;
  get(t: T): number;
  /** Is a higher number better for the player? */
  good: 'up' | 'down';
  /** Short phrases for a rise and for a fall (used in summaries). */
  inc: string;
  dec: string;
  /** Skip the comparison for this pair (the field does not apply). */
  skip?(a: T, b: T): boolean;
}

const usd = (n: number) => `$${sig(n)}`;

interface Delta {
  label: string;
  text: string;
  short: string;
  ratio: number;
}

function compare<T>(cur: T, prev: T, fields: Field<T>[]): { better: Delta[]; worse: Delta[] } {
  const better: Delta[] = [];
  const worse: Delta[] = [];
  for (const f of fields) {
    if (f.skip?.(cur, prev)) continue;
    const a = f.get(cur);
    const b = f.get(prev);
    if (!(Math.abs(a - b) > 1e-12 * Math.max(1, Math.abs(a), Math.abs(b)))) continue;
    const up = a > b;
    const ratio = a === 0 || b === 0 || Math.sign(a) !== Math.sign(b) ? 1e6 : Math.max(Math.abs(a / b), Math.abs(b / a));
    if (ratio < 1.005) continue;
    const d: Delta = { label: f.label, text: `${f.label} ${f.fmt(a)} (was ${f.fmt(b)})`, short: up ? f.inc : f.dec, ratio };
    ((up && f.good === 'up') || (!up && f.good === 'down') ? better : worse).push(d);
  }
  better.sort((x, y) => y.ratio - x.ratio);
  worse.sort((x, y) => y.ratio - x.ratio);
  return { better, worse };
}

/** A summary of at most 160 characters built from the biggest changes. */
function summarise(prevName: string, d: { better: Delta[]; worse: Delta[] }, fallback: string): string {
  for (let n = 3; n >= 0; n--) {
    for (let m = 3; m >= 0; m--) {
      const b = d.better.slice(0, n).map((x) => x.short);
      const w = d.worse.slice(0, m).map((x) => x.short);
      if (b.length === 0 && w.length === 0) continue;
      const s = `Against ${prevName}: ${b.length ? b.join(', ') : 'nothing better'}${w.length ? `; but ${w.join(', ')}` : ''}.`;
      if (s.length <= 160) return s;
    }
  }
  return fallback;
}

function deltaText(ds: Delta[], none: string): string {
  return ds.length ? ds.map((d) => d.text).join('; ') + '.' : none;
}

// ---------------------------------------------------------------------------------------------

const NODE_FIELDS: Field<ProcessNode>[] = [
  { label: 'logic per cell', fmt: (n) => `${sig(n)} units`, get: (t) => t.density, good: 'up', inc: 'denser logic', dec: 'less dense logic' },
  { label: 'usable wafer area', fmt: (n) => `${sig(n)} cells`, get: (t) => t.waferCells, good: 'up', inc: 'more dies per wafer', dec: 'fewer dies per wafer' },
  { label: 'gate delay', fmt: (n) => `${sig(n)} ps`, get: (t) => t.gateDelayPs, good: 'down', inc: 'slower gates', dec: 'faster gates' },
  { label: 'wire delay', fmt: (n) => `${sig(n)} ps per cell`, get: (t) => t.wireDelayPsPerCell, good: 'down', inc: 'slower wires', dec: 'faster wires' },
  { label: 'switching energy', fmt: (n) => `${sig(n)} nJ per unit per cycle at 1 V`, get: (t) => t.switchNjPerUnit, good: 'down', inc: 'costlier switching', dec: 'cheaper switching' },
  { label: 'leakage per cell', fmt: (n) => `${sig(n)} W`, get: (t) => t.leakWPerUnit * t.density, good: 'down', inc: 'more leakage per cell', dec: 'less leakage per cell' },
  { label: 'nominal voltage', fmt: (n) => `${sig(n)} V`, get: (t) => t.vNominal, good: 'down', inc: 'higher voltage', dec: 'lower voltage' },
  { label: 'killer defects per cell', fmt: (n) => sig(n), get: (t) => t.defectsPerCell, good: 'down', inc: 'more defects', dec: 'fewer defects' },
  { label: 'die-to-die speed variation', fmt: (n) => pct(n, 1), get: (t) => t.speedSigma, good: 'down', inc: 'more speed variation', dec: 'less speed variation' },
  { label: 'routing lanes per cell', fmt: (n) => sig(n), get: (t) => t.routingLanesPerCell, good: 'up', inc: 'more routing room', dec: 'less routing room' },
  { label: 'power-grid resistance', fmt: (n) => `${sig(n)} ohm per cell`, get: (t) => t.gridOhmsPerCell, good: 'down', inc: 'a more resistive grid', dec: 'a less resistive grid' },
  { label: 'electromigration limit', fmt: (n) => `${sig(n)} A per cell`, get: (t) => t.emLimitAPerCell, good: 'up', inc: 'a higher current limit', dec: 'a lower current limit' },
  { label: 'wafer cost', fmt: usd, get: (t) => t.waferCost, good: 'down', inc: 'dearer wafers', dec: 'cheaper wafers' },
  { label: 'mask set cost', fmt: usd, get: (t) => t.maskCost, good: 'down', inc: 'dearer masks', dec: 'cheaper masks' },
];

const MEM_FIELDS: Field<MemoryTech>[] = [
  { label: 'bandwidth per channel', fmt: (n) => `${sig(n)} GB/s`, get: (t) => t.gbpsPerChannel, good: 'up', inc: 'more bandwidth per channel', dec: 'less bandwidth per channel' },
  { label: 'latency', fmt: (n) => `${sig(n)} ns`, get: (t) => t.latencyNs, good: 'down', inc: 'higher latency', dec: 'lower latency' },
  { label: 'interface power', fmt: (n) => `${sig(n)} W per channel`, get: (t) => t.wattsPerChannel, good: 'down', inc: 'more interface power', dec: 'less interface power' },
  { label: 'die edge needed', fmt: (n) => `${sig(n)} cells per channel`, get: (t) => t.edgeCellsPerChannel, good: 'down', inc: 'more die edge per channel', dec: 'less die edge per channel', skip: (a, b) => a.stacked || b.stacked },
  { label: 'channels per controller cell', fmt: (n) => sig(n), get: (t) => t.channelsPerCell, good: 'up', inc: 'more channels per controller cell', dec: 'fewer channels per controller cell', skip: (a, b) => !a.stacked || !b.stacked },
  { label: 'stack heat', fmt: (n) => `${sig(n)} W per channel`, get: (t) => t.stackHeatPerChannel, good: 'down', inc: 'more stack heat', dec: 'less stack heat', skip: (a, b) => !a.stacked || !b.stacked },
  { label: 'price per gigabyte', fmt: usd, get: (t) => t.dollarsPerGB, good: 'down', inc: 'dearer gigabytes', dec: 'cheaper gigabytes' },
  { label: 'price per channel', fmt: usd, get: (t) => t.dollarsPerChannel, good: 'down', inc: 'dearer channels', dec: 'cheaper channels' },
];

const COOLER_FIELDS: Field<CoolerTech>[] = [
  { label: 'conduction per cell', fmt: (n) => `${sig(n)} W/K`, get: (t) => t.cellWPerK, good: 'up', inc: 'more cooling per cell', dec: 'less cooling per cell' },
  { label: 'heat spreading', fmt: (n) => `${sig(n)} W/K between neighbouring cells`, get: (t) => t.spreadWPerK, good: 'up', inc: 'better spreading', dec: 'worse spreading' },
  { label: 'heat limit', fmt: (n) => `${sig(n)} W`, get: (t) => t.maxWatts, good: 'up', inc: 'a higher heat limit', dec: 'a lower heat limit' },
  { label: 'ambient temperature', fmt: (n) => `${sig(n)} C`, get: (t) => t.ambientC, good: 'down', inc: 'a warmer start', dec: 'a colder start' },
  { label: 'cost', fmt: usd, get: (t) => t.cost, good: 'down', inc: 'a dearer cooler', dec: 'a cheaper cooler' },
];

const CELL_FIELDS: Field<CacheCellTech>[] = [
  { label: 'storage', fmt: (n) => `${sig(n)} KB per capacity unit`, get: (t) => t.kbPerUnit, good: 'up', inc: 'more storage per area', dec: 'less storage per area' },
  { label: 'access delay', fmt: (n) => `${sig(n)}x SRAM`, get: (t) => t.delayFactor, good: 'down', inc: 'slower access', dec: 'faster access' },
  { label: 'leakage', fmt: (n) => `${sig(n)}x logic`, get: (t) => t.leakFactor, good: 'down', inc: 'more leakage', dec: 'less leakage' },
  { label: 'defect sensitivity', fmt: (n) => `${sig(n)}x logic`, get: (t) => t.defectFactor, good: 'down', inc: 'more defect-prone', dec: 'less defect-prone' },
];

const CLOCK_FIELDS: Field<ClockTech>[] = [
  { label: 'skew', fmt: (n) => `${sig(n)} ps per cell of distance`, get: (t) => t.skewPsPerCell, good: 'down', inc: 'more skew', dec: 'less skew' },
  { label: 'jitter', fmt: (n) => `${sig(n)} ps`, get: (t) => t.jitterPs, good: 'down', inc: 'more jitter', dec: 'less jitter' },
  { label: 'clock-tree power', fmt: (n) => `${pct(n)} of the power of the blocks it drives`, get: (t) => t.powerFraction, good: 'down', inc: 'more clock power', dec: 'less clock power' },
  { label: 'stage overhead', fmt: (n) => `${sig(n)} extra logic levels per stage`, get: (t) => t.stageOverheadLevels, good: 'down', inc: 'slower stages', dec: 'faster stages' },
];

// ---------------------------------------------------------------------------------------------

interface Kind<T extends { id: string; name: string }> {
  prefix: 'node' | 'memory' | 'cooler' | 'cell' | 'clock';
  order: string[];
  table: Record<string, T>;
  fields: Field<T>[];
  noun: string;
  title(t: T): string;
  main: Key;
  baseline(t: T): string;
  /** A short phrase for the baseline entry's summary. */
  short(t: T): string;
  costs(t: T): string;
  limits(t: T): string;
  tryThis(t: T): string;
  see: Key[];
}

function build<T extends { id: string; name: string }>(k: Kind<T>): Entry[] {
  return k.order.map((id, i) => {
    const cur = k.table[id];
    const prev = i > 0 ? k.table[k.order[i - 1]] : null;
    const next = i + 1 < k.order.length ? k.table[k.order[i + 1]] : null;
    const d = prev ? compare(cur, prev, k.fields) : null;
    const feature = `${k.prefix}:${id}`;
    const see: Key[] = [k.main, ...k.see];
    if (prev) see.push(`${k.prefix}:${prev.id}`);
    if (next) see.push(`${k.prefix}:${next.id}`);
    return {
      key: feature,
      title: k.title(cur),
      group: 'Technologies',
      summary: d ? summarise(prev!.name, d, `A ${k.noun} that differs from ${prev!.name}.`) : `The ${k.noun} you start with: ${k.short(cur)}.`,
      what: d
        ? `${cur.name} is a ${k.noun}. ${k.baseline(cur)}`
        : `${cur.name} is the ${k.noun} the company starts with. ${k.baseline(cur)}`,
      does: d
        ? `Against ${prev!.name}, what gets better: ${deltaText(d.better, 'nothing measurable.')}`
        : `It is the baseline: every later ${k.noun} in this group says what it improves and what it gives up against the one before it.`,
      costs: d ? (d.worse.length ? `What gets worse: ${deltaText(d.worse, '')}` : `None of its figures is worse than ${prev!.name}'s. ${k.costs(cur)}`) : k.costs(cur),
      limits: k.limits(cur),
      tryThis: k.tryThis(cur),
      seeAlso: [...new Set(see)].slice(0, 5),
      needs: needsOf(feature),
    } satisfies Entry;
  });
}

const nodeEntries = build<ProcessNode>({
  prefix: 'node',
  order: NODE_ORDER,
  table: TECH.nodes,
  fields: NODE_FIELDS,
  noun: 'process node',
  title: (t) => `${t.name} process`,
  short: (t) => `${sig(t.density)} logic units per cell and ${sig(t.gateDelayPs)} ps gates`,
  main: 'pkg:node',
  baseline: (t) => `One cell holds ${sig(t.density)} logic capacity units, a gate delays a signal by ${sig(t.gateDelayPs)} ps, nominal supply is ${sig(t.vNominal)} V (allowed range ${sig(t.vMin)} to ${sig(t.vMax)} V), and a mask set costs ${usd(t.maskCost)}.`,
  costs: (t) => `A wafer of this node costs ${usd(t.waferCost)} and a mask set ${usd(t.maskCost)}; ${sig(t.defectsPerCell)} killer defects land per cell of logic and die-to-die speed varies by ${pct(t.speedSigma, 1)}.`,
  limits: (t) => `Chosen once for the whole die on the Package tab. Leakage doubles for every ${sig(t.leakDoublingC)} C of heating, so a dense node on a weak cooler runs into its heat limit quickly.`,
  tryThis: (t) => `Set Process node to ${t.name} on the Package tab, then run a benchmark and compare the clock, power and temperature with your previous node.`,
  see: ['concept:yield', 'concept:leakage'],
});

const memEntries = build<MemoryTech>({
  prefix: 'memory',
  order: MEMORY_ORDER,
  table: TECH.memories,
  fields: MEM_FIELDS,
  noun: 'memory type',
  title: (t) => `${t.name} memory`,
  short: (t) => `${sig(t.gbpsPerChannel)} GB/s per channel at ${sig(t.latencyNs)} ns`,
  main: 'pkg:memory',
  baseline: (t) =>
    `A channel moves ${sig(t.gbpsPerChannel)} GB/s at ${sig(t.latencyNs)} ns latency and draws ${sig(t.wattsPerChannel)} W. ${
      t.stacked
        ? `It is stacked: it connects through the die face, so channels come from controller area (${sig(t.channelsPerCell)} per cell of controller).`
        : `Each channel needs ${sig(t.edgeCellsPerChannel)} cells of memory controller on the die edge.`
    }`,
  costs: (t) => `It costs ${usd(t.dollarsPerGB)} per gigabyte and ${usd(t.dollarsPerChannel)} per channel on the board${t.stacked ? `, and each channel adds ${sig(t.stackHeatPerChannel)} W of heat over the controller` : ''}.`,
  limits: (t) =>
    t.stacked
      ? 'Its channels are limited by controller area, not die edge; the heat it adds sits on the controller\'s footprint, so cooling and placement matter. Only channels some executor routes to are used.'
      : 'Its channels are limited by the die edge: only cells of the memory controller on the perimeter count. Only channels some executor routes to are used.',
  tryThis: (t) => `Set Memory to ${t.name} on the Package tab and run Vector add: compare the memory-bandwidth share on the Why panel with your previous memory.`,
  see: ['block:memctl', 'bottleneck:saturated:memory-bandwidth'],
});

const coolerEntries = build<CoolerTech>({
  prefix: 'cooler',
  order: COOLER_ORDER,
  table: TECH.coolers,
  fields: COOLER_FIELDS,
  noun: 'cooler',
  title: (t) => t.name,
  short: (t) => `rejects ${sig(t.maxWatts)} W for ${usd(t.cost)}`,
  main: 'pkg:cooler',
  baseline: (t) => `Each cell of die conducts ${sig(t.cellWPerK)} W/K to ambient (${sig(t.ambientC)} C) and the spreader adds ${sig(t.spreadWPerK)} W/K between neighbours; it can reject ${sig(t.maxWatts)} W.`,
  costs: (t) => `It adds ${usd(t.cost)} to the cost of every unit.`,
  limits: (t) => `Past ${sig(t.maxWatts)} W of heat its cooling conduction falls with the square of the ratio, so the chip heats quickly. Cooling is per cell of die, so a small die gets less of it.`,
  tryThis: (t) => `Set Cooler to ${t.name} and run the same benchmark: compare Temp in the Live panel and the thermal share on the Why panel.`,
  see: ['concept:thermal-throttling', 'bottleneck:thermal'],
});

const cellEntries = build<CacheCellTech>({
  prefix: 'cell',
  order: Object.keys(TECH.cacheCells),
  table: TECH.cacheCells,
  fields: CELL_FIELDS,
  noun: 'cache cell',
  title: (t) => `${t.name} cells`,
  short: (t) => `${sig(t.kbPerUnit)} KB per capacity unit, ${sig(t.delayFactor)}x delay`,
  main: 'block:cache',
  baseline: (t) => `It stores ${sig(t.kbPerUnit)} KB per capacity unit, answers at ${sig(t.delayFactor)}x the SRAM delay, leaks ${sig(t.leakFactor)}x as much as logic per unit and is ${sig(t.defectFactor)}x as sensitive to defects as logic.`,
  costs: (t) => `Leakage is ${sig(t.leakFactor)}x logic and defect sensitivity ${sig(t.defectFactor)}x logic; cache redundancy can repair most of the defects.`,
  limits: () => 'Chosen per cache with the Cell setting; each cache can use a different cell. A slower cell makes every access through the cache take longer, so a bigger cache is not always a faster one.',
  tryThis: (t) => `Set a cache's Cell to ${t.name} and compare its Capacity and Hit rate in the Live panel, then the benchmark time.`,
  see: ['pkg:redundancy', 'concept:miss-curve', 'concept:leakage'],
});

const clockEntries = build<ClockTech>({
  prefix: 'clock',
  order: Object.keys(TECH.clocks),
  table: TECH.clocks,
  fields: CLOCK_FIELDS,
  noun: 'clock generator',
  title: (t) => `${t.name} clock`,
  short: (t) => `${sig(t.skewPsPerCell)} ps skew per cell, ${pct(t.powerFraction)} clock power`,
  main: 'block:clock',
  baseline: (t) => `It adds ${sig(t.skewPsPerCell)} ps of skew per cell of distance from the clock block and ${sig(t.jitterPs)} ps of jitter, burns ${pct(t.powerFraction)} of the power of the blocks it drives${t.stageOverheadLevels > 0 ? `, and adds ${sig(t.stageOverheadLevels)} logic levels to every stage` : ''}.`,
  costs: (t) => `Clock-tree power is ${pct(t.powerFraction)} on top of what the blocks it drives burn${t.stageOverheadLevels > 0 ? `; every pipeline stage pays ${sig(t.stageOverheadLevels)} extra logic levels` : ''}.`,
  limits: (t) => `Skew grows with distance from the clock block, so a large die or a far-off block pays more.${t.id === 'async' ? ' It counts as an exotic choice, which lowers compatibility while drivers are immature.' : ''}`,
  tryThis: (t) => `Set the clock block's Generator to ${t.name} and compare the domain clock and the power in the Live panel.`,
  see: ['concept:clock-domain', 'concept:compatibility'],
});

export const TECHNOLOGIES: Entry[] = [...nodeEntries, ...memEntries, ...coolerEntries, ...cellEntries, ...clockEntries];
/**
 * Balance report: evolve a design for each benchmark (and for efficiency) inside one era's
 * design space, then cross-score the winners. A healthy model shows structurally different
 * winners and no design close to the best on everything.
 *
 *   npm run balance -- --era mid --gens 120 --pop 20 --seed 1
 */
import { TECH } from '../src/sim/catalog';
import { evaluate } from '../src/sim/evaluate';
import { analyzeLayout } from '../src/sim/layout';
import { manufacture } from '../src/sim/manufacturing';
import { starterDesign } from '../src/sim/presets';
import { reliability } from '../src/sim/reliability';
import { makeRng } from '../src/sim/rng';
import { describe, evolve, type SearchSpace } from '../src/sim/search';
import type { EvalContext, GpuDesign, Workload } from '../src/sim/types';
import { WORKLOADS } from '../src/sim/workloads';

interface Era {
  node: string;
  memory: string;
  memoryGB: number;
  costCap: number;
  space: SearchSpace;
}

const ERAS: Record<string, Era> = {
  early: {
    node: 'n250',
    memory: 'sdr',
    memoryGB: 0.064,
    costCap: 400,
    space: {
      kinds: ['compute', 'cache', 'memctl', 'scheduler', 'clock', 'power'],
      fixedFns: [],
      policies: ['static', 'roundrobin'],
      arbitrations: ['fifo'],
      cells: ['sram'],
      clocks: ['htree'],
      memories: ['sdr'],
      coolers: ['passive', 'alu-fan'],
      optical: false,
      maxDie: 12,
      maxDepth: 8,
      maxIssue: 2,
      maxAssoc: 2,
      maxVrm: 6,
      maxLanes: 16,
      maxBlocks: 12,
      multiClock: false,
      multiPower: false,
    },
  },
  mid: {
    node: 'n90',
    memory: 'gddr3',
    memoryGB: 0.5,
    costCap: 600,
    space: {
      kinds: ['compute', 'fixed', 'cache', 'memctl', 'router', 'scheduler', 'clock', 'power'],
      fixedFns: ['tex', 'ras', 'mat', 'rt'],
      policies: ['static', 'roundrobin', 'worksteal', 'deadline', 'tiled'],
      arbitrations: ['fifo', 'roundrobin', 'priority'],
      cells: ['sram', 'edram', 'fast-sram'],
      clocks: ['htree', 'mesh'],
      memories: ['ddr', 'gddr3'],
      coolers: ['alu-fan', 'copper-tower', 'vapor-chamber'],
      optical: false,
      maxDie: 18,
      maxDepth: 16,
      maxIssue: 6,
      maxAssoc: 8,
      maxVrm: 12,
      maxLanes: 32,
      maxBlocks: 24,
      multiClock: true,
      multiPower: true,
    },
  },
  late: {
    node: 'n7',
    memory: 'gddr6',
    memoryGB: 16,
    costCap: 1500,
    space: {
      kinds: ['compute', 'fixed', 'cache', 'memctl', 'router', 'scheduler', 'clock', 'power'],
      fixedFns: ['tex', 'ras', 'mat', 'rt'],
      policies: ['static', 'roundrobin', 'worksteal', 'deadline', 'tiled'],
      arbitrations: ['fifo', 'roundrobin', 'priority'],
      cells: ['sram', 'edram', 'fast-sram', 'sttram'],
      clocks: ['htree', 'mesh', 'resonant', 'async'],
      memories: ['gddr6', 'gddr7', 'hbm'],
      coolers: ['copper-tower', 'vapor-chamber', 'aio-liquid', 'custom-loop'],
      optical: true,
      maxDie: 26,
      maxDepth: 24,
      maxIssue: 8,
      maxAssoc: 16,
      maxVrm: 24,
      maxLanes: 64,
      maxBlocks: 36,
      multiClock: true,
      multiPower: true,
    },
  },
};

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const eraName = arg('era', 'mid');
const era = ERAS[eraName];
if (!era) throw new Error(`Unknown era ${eraName}`);
const gens = Number(arg('gens', '80'));
const popSize = Number(arg('pop', '16'));
const seed = Number(arg('seed', '1'));
const only = arg('only', '');
const ctx: EvalContext = { tech: TECH, swBudget: 0.4, maturity: 0.6, seed: 1 };

function seedDesign(): GpuDesign {
  const d = starterDesign();
  d.pkg.node = era.node;
  d.pkg.memory = era.memory;
  d.pkg.memoryGB = era.memoryGB;
  d.pkg.cooler = era.space.coolers[0];
  for (const b of d.blocks) if (b.kind === 'power') b.voltage = TECH.nodes[era.node].vNominal;
  return d;
}

interface Measured {
  score: number;
  power: number;
  cost: number;
  fail: number;
  yield: number;
  top: string;
}

function measure(d: GpuDesign, w: Workload): Measured {
  const layout = analyzeLayout(d, TECH);
  const r = evaluate(d, w, ctx, layout);
  if (!r.valid) return { score: 0, power: 0, cost: Infinity, fail: 1, yield: 0, top: 'invalid' };
  const m = manufacture({ design: d, tech: TECH, fmaxGHz: 1, seed: 1 });
  let maxV = 0;
  let meanT = 0;
  for (const b of r.blocks) meanT += b.tempC / r.blocks.length;
  for (const b of d.blocks) if (b.kind === 'power') maxV = Math.max(maxV, b.voltage);
  const rel = reliability({
    node: TECH.nodes[d.pkg.node],
    peakTempC: r.peakTempC,
    meanTempC: meanT,
    peakCurrentDensity: r.peakCurrentDensity,
    maxVoltage: maxV,
    guardband: d.pkg.guardband,
    throttle: r.throttle,
  });
  return {
    score: r.score,
    power: r.powerW,
    cost: m.unitCost,
    fail: rel.warrantyFailureRate,
    yield: m.yield,
    top: r.bottlenecks[0]?.key ?? '-',
  };
}

/** Score, discounted for blowing the cost cap or failing in the field. */
function constrained(m: Measured, perWatt: boolean): number {
  if (m.score <= 0 || !Number.isFinite(m.cost)) return 0;
  const cost = Math.min(1, era.costCap / m.cost) ** 2;
  const life = (1 - Math.min(0.95, m.fail)) ** 2;
  return (perWatt ? m.score / Math.max(m.power, 0.1) : m.score) * cost * life;
}

interface Objective {
  key: string;
  workload: Workload;
  perWatt: boolean;
}
let objectives: Objective[] = [
  ...WORKLOADS.map((w) => ({ key: w.id, workload: w, perWatt: false })),
  { key: 'raster/W', workload: WORKLOADS.find((w) => w.id === 'raster')!, perWatt: true },
];
if (only) objectives = objectives.filter((o) => only.split(',').includes(o.key));

console.log(`era=${eraName} node=${era.node} gens=${gens} pop=${popSize} seed=${seed}`);
const winners: { obj: Objective; design: GpuDesign }[] = [];
const t0 = Date.now();
let evals = 0;
objectives.forEach((obj, index) => {
  const rng = makeRng(seed * 1000 + index);
  const pop = evolve(
    [seedDesign()],
    (d) => {
      evals++;
      return constrained(measure(d, obj.workload), obj.perWatt);
    },
    rng,
    era.space,
    TECH,
    { population: popSize, generations: gens, children: 2 },
  );
  winners.push({ obj, design: pop[0].design });
  const m = measure(pop[0].design, obj.workload);
  console.log(
    `\n[${obj.key}] fitness ${pop[0].fitness.toFixed(2)} score ${m.score.toFixed(1)} ${m.power.toFixed(0)}W ` +
      `$${m.cost.toFixed(0)} yield ${(m.yield * 100).toFixed(0)}% fail ${(m.fail * 100).toFixed(1)}% limit:${m.top}`,
  );
  console.log('  ' + describe(pop[0].design, TECH));
});
console.log(`\n${evals} evaluations in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

// Cross table: each winner on every objective, relative to that objective's own winner.
const table = winners.map((w) => winners.map((col) => constrained(measure(w.design, col.obj.workload), col.obj.perWatt)));
console.log('\nRelative fitness (row = design evolved for, column = judged on):');
console.log(''.padEnd(13) + winners.map((w) => w.obj.key.padStart(12)).join(''));
let bestGeneralist = 0;
table.forEach((row, i) => {
  const rel = row.map((v, j) => (table[j][j] > 0 ? v / table[j][j] : 0));
  bestGeneralist = Math.max(bestGeneralist, Math.min(...rel));
  console.log(winners[i].obj.key.padEnd(13) + rel.map((v) => v.toFixed(2).padStart(12)).join(''));
});
const beaten = table.some((row, i) => row.some((v, j) => i !== j && v > table[j][j] * 1.02));
console.log(`\nBest worst-case across objectives: ${bestGeneralist.toFixed(2)} (a dominant build would be >= 0.90)`);
if (beaten) console.log('Note: a design evolved for one objective beat the specialist on another: that search had not converged.');

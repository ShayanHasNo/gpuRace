/** Execution unit kinds inside a compute block, generated from the EFF table, plus pipeline depth and issue width. */
import { BRANCHY, EFF, MODEL, type Exec } from '../../sim/evaluate';
import { OP_CLASSES, type OpClass, type UnitKind } from '../../sim/types';
import type { Entry, Key } from '../types';
import { list, needsOf, pct, sig, startCap, unlockedBy } from './util';

const OP_NAME: Record<OpClass, string> = {
  alu: 'integer and control work',
  fp: 'scalar floating-point work',
  vec: 'vector arithmetic',
  tex: 'texture sampling',
  rt: 'ray traversal',
  mat: 'matrix multiply-accumulate',
  ras: 'rasterisation',
};

const UNIT_TITLE: Record<UnitKind, string> = {
  alu: 'ALU (integer unit)',
  fp: 'FP unit (scalar float)',
  vec: 'Vector unit',
  tex: 'Texture unit',
  bp: 'Branch predictor',
};

const SLIDER: Record<UnitKind, string> = { alu: 'ALU (integer)', fp: 'FP (scalar)', vec: 'Vector', tex: 'Texture', bp: 'Branch predict' };

function rates(u: Exec): string {
  const sorted = [...OP_CLASSES].sort((a, b) => EFF[u][b] - EFF[u][a]);
  return sorted.map((c) => `${OP_NAME[c]} ${sig(EFF[u][c])}`).join(', ');
}

const best = (u: Exec, n = 3) =>
  [...OP_CLASSES].sort((a, b) => EFF[u][b] - EFF[u][a]).slice(0, n).map((c) => `${OP_NAME[c]} (${sig(EFF[u][c])})`);

const UNIT_TEXT: Record<Exec, { does: string; limits: string; tryThis: string; see: Key[] }> = {
  alu: {
    does: 'The only unit that runs integer and control work at full rate, and the best of the four at ray traversal. It also takes on rasterisation at a useful rate, though the FP unit does a little better.',
    limits: 'Poor at matrix and vector work: every class other than integer, ray traversal and rasterisation runs at a tenth of full rate or less. The shader compiler optimisation also speeds up ALU work.',
    tryThis: 'Run Radix sort, which is almost all integer work, with the ALU share at its default and then at double: the time should fall. Then run Matrix multiply: the extra ALU area does not help it.',
    see: ['op:alu', 'op:rt', 'unit:bp'],
  },
  fp: {
    does: 'The unit for scalar floating-point (shading) maths at full rate, and a middling all-rounder: it does rasterisation, ray traversal and integer work at a quarter to a half of full rate.',
    limits: 'Not a match for the vector unit on wide arithmetic or matrix work. The shader compiler optimisation speeds up its work.',
    tryThis: 'Run the Triangle rasteriser with a large FP share and compare with a large Texture share. Watch which operation classes the Why panel says are limiting.',
    see: ['op:fp', 'op:ras', 'sw:shader'],
  },
  vec: {
    does: `The unit for wide data-parallel arithmetic at full rate and for matrix work (when there is no matrix block) at ${pct(EFF.vec.mat)} of it. It is also the only unit whose throughput depends on numeric formats: the datapath's formats pack extra elements per lane.`,
    limits: 'Weak at integer, texture, ray and raster work: a quarter of full rate or less.',
    tryThis: 'Run Vector add or N-body with the Vector share raised, then compare Matrix multiply with and without a fixed matrix block. Add FP16 to the vector formats and run at FP16.',
    see: ['op:vec', 'op:mat', 'concept:numeric-formats'],
  },
  tex: {
    does: 'Does filtered texture sampling at full rate and almost nothing else: every other class is a few percent of full rate at most.',
    limits: 'Useless unless the workload samples textures. Texture work is memory-heavy, so the unit also leans on the cache and memory path to keep fed.',
    tryThis: 'Run Bilinear resize or the Triangle rasteriser with the Texture share at zero, then raised. Compare with a fixed texture block if you have researched one.',
    see: ['op:tex', 'block:fixed', 'block:cache'],
  },
};

const unitEntry = (u: Exec): Entry => ({
  key: `unit:${u}`,
  title: UNIT_TITLE[u],
  group: 'Blocks',
  summary: `Compute-block hardware that runs ${OP_NAME[OP_CLASSES.reduce((a, b) => (EFF[u][b] > EFF[u][a] ? b : a))]} best; it handles every other kind of work, but at a fraction of the rate.`,
  what: `A unit kind is a share of a compute block's area. The block turns the share into lanes of this kind. Rate per lane per cycle, by operation class (1 is a full-rate lane): ${rates(u)}.`,
  does: `${UNIT_TEXT[u].does} Its best classes are ${list(best(u))}.`,
  costs: `Area. A lane costs ${MODEL.laneUnits} capacity units at issue width 1 (more with wider issue) whatever its kind, so a share spent here is not spent on the other kinds. It leaks and draws power like any logic, in proportion to how busy it is.`,
  limits: UNIT_TEXT[u].limits,
  params: [
    { name: SLIDER[u], range: '0 to 10, in steps of 0.5; shares are normalised across the five kinds', gain: `More lanes of this kind, so more of the work it is good at.`, cost: 'Every other kind gets a smaller share.' },
  ],
  tryThis: UNIT_TEXT[u].tryThis,
  seeAlso: ['block:compute', ...UNIT_TEXT[u].see],
});

const bp: Entry = {
  key: 'unit:bp',
  title: 'Branch predictor',
  group: 'Blocks',
  summary: 'Area that makes wrong branch guesses rarer. It builds no lanes and does no work itself.',
  what: 'The branch-predict share of a compute block\'s area is not spent on lanes. It is spent on guessing which way data-dependent branches go. The more of it each lane has, the fewer guesses are wrong.',
  does: `When the workload branches, each wrong guess flushes the pipeline and wastes about 0.7 cycles for each stage of its depth. The predictor scales the chance of a wrong guess down from the workload's branch unpredictability (its entropy) to about ${pct(0.08)} of it, with half the benefit at ${0.1 * MODEL.laneUnits} predictor capacity units per lane. Branches are most frequent in ray traversal (${BRANCHY.rt}x the workload's branch rate), then integer work (${BRANCHY.alu}x) and rasterisation (${BRANCHY.ras}x).`,
  costs: 'Area taken from lanes: the share counts in the area split but builds no lane, so a large predictor share lowers every kind of throughput.',
  limits: 'Only compute blocks branch-stall, and only for workloads that branch: a predictor adds nothing to vector, matrix or streaming work. Deeper pipelines pay more per wrong guess, so a deep pipeline needs a bigger predictor.',
  params: [
    { name: SLIDER.bp, range: '0 to 10, in steps of 0.5; shares are normalised across the five kinds', gain: 'Fewer pipeline flushes on branchy work.', cost: 'Area taken from lanes.' },
  ],
  tryThis: 'Run Luminance threshold on a noise image (a coin-flip branch per pixel) with Branch predict at zero and then raised; read the Branch flush bar in the core\'s Time share.',
  seeAlso: ['concept:pipeline-depth', 'bottleneck:branch', 'workload:threshold', 'workload:raytrace', 'block:compute'],
};

const depthRows = [3, 5, 8, 14, 24].map((d) => ({
  d,
  levels: MODEL.logicLevels / d + MODEL.latchLevels,
  area: Math.max(0.2, 1 - MODEL.latchAreaPerStage * d),
  flush: 0.7 * d,
}));
const base = MODEL.logicLevels / 3 + MODEL.latchLevels;

const softMin = (a: number, b: number) => Math.pow(Math.pow(a, -3) + Math.pow(b, -3), -1 / 3);
const widthRows = (ilp: number) => [1, 2, 4, 8].map((w) => ({ w, rel: softMin(w, ilp) / Math.pow(w, MODEL.issueAreaExp) }));

export const UNITS: Entry[] = [
  ...(['alu', 'fp', 'vec', 'tex'] as Exec[]).map(unitEntry),
  bp,
  {
    key: 'concept:pipeline-depth',
    title: 'Pipeline depth',
    group: 'Concepts',
    summary: 'More stages mean fewer logic levels each, so a higher clock; but every wrong branch guess wastes more cycles, and latches take area.',
    what: `A lane's work is cut into stages. A stage has ${MODEL.logicLevels} levels of logic divided by the stages, plus ${MODEL.latchLevels} levels of latch overhead, plus a few levels more for a wider issue. A stage's delay is its levels times the node's gate delay, plus wire and clock skew. A fixed-function block has ${MODEL.fixedLevels} levels to divide, over 2 to 16 stages.`,
    does: `Levels per stage at issue width 1 and stage counts ${depthRows.map((r) => r.d).join(', ')}: ${depthRows.map((r) => sig(r.levels)).join(', ')}; the logic alone would let the clock rise ${sig(base / depthRows[depthRows.length - 1].levels)}x from the shallowest to the deepest. Wires and skew do not shrink with depth, so the clock gain is less than that, and the domain still runs at its slowest block.`,
    costs: `Each stage takes ${pct(MODEL.latchAreaPerStage, 1)} of the block's area for latches, leaving ${depthRows.map((r) => `${pct(r.area)} at ${r.d}`).join(', ')} (never below 20%). A wrongly guessed branch wastes about ${depthRows.map((r) => `${sig(r.flush)} cycles at ${r.d}`).join(', ')}.`,
    limits: `Helps workloads with few unpredictable branches; hurts branchy ones unless the branch predictor is large. Memory stalls do not get shorter in time, and more cycles per nanosecond means more cycles lost to each one. You can use up to ${startCap('depth')} stages at the start.`,
    params: [
      { name: 'Pipeline depth', range: '3 to 24 stages for a compute block (2 to 16 for a fixed block)', gain: 'A higher clock.', cost: 'Costlier flushes and latch area.' },
    ],
    tryThis: 'Run Ray tracing at depth 5 and at a deeper setting with the same branch-predictor share. Compare the clock and the Branch flush bar.',
    seeAlso: ['unit:bp', 'concept:issue-width', 'bottleneck:branch', 'block:clock', 'block:compute'],
    needs: needsOf(...unlockedBy('depth:')),
  },
  {
    key: 'concept:issue-width',
    title: 'Issue width',
    group: 'Concepts',
    summary: 'How many operations a lane starts per cycle. It extracts parallelism inside a task and overlaps memory waits, but lane area grows faster than width.',
    what: `A lane of width w costs ${MODEL.laneUnits} times w to the power ${MODEL.issueAreaExp} capacity units. How much of that width a workload can use is capped by its ILP (the operations inside a task that can go at once, between 1 and 8): the useful width falls off smoothly as width passes the ILP.`,
    does: `A wide lane starts more operations per cycle and keeps more memory accesses in flight (the memory stall per operation is divided by 1 + 0.5 x (width - 1)). It also makes the single-lane speed higher, which is the speed of the serial part of a workload. Each doubling of width also adds some levels to the stage, which lowers the clock a little.`,
    costs: `Because area per lane grows faster than width, the throughput of a given area falls as it is spent on wider lanes. Relative operations per cycle per unit of area, for widths ${widthRows(4).map((r) => r.w).join(', ')}: ${widthRows(8).map((r) => sig(r.rel / widthRows(8)[0].rel)).join(', ')} if the workload has ILP 8, and ${widthRows(2).map((r) => sig(r.rel / widthRows(2)[0].rel)).join(', ')} if it has ILP 2.`,
    limits: `Wide issue pays on serial or latency-bound work (it helps the single lane and hides memory waits); a workload with plenty of parallel tasks usually gets more from several narrow lanes. You can use up to ${startCap('issue')} wide at the start.`,
    params: [
      { name: 'Issue width', range: '1 to 8 operations per cycle per lane', gain: 'A faster single lane and more overlapped memory accesses.', cost: 'Much more area per lane, so fewer lanes, and a slightly slower clock.' },
    ],
    tryThis: 'Run Pointer chase (serial) and Matrix multiply (parallel) on a core at width 1 and at 4, keeping the core area the same. See which one gains from the wide lane.',
    seeAlso: ['concept:serial-fraction', 'concept:pipeline-depth', 'concept:parallel-width', 'block:compute', 'bottleneck:serial'],
    needs: needsOf(...unlockedBy('issue:')),
  },
];

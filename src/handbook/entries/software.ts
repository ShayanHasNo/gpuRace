/** The driver and compiler software focus, driver maturity and compatibility. */
import { SW_OPTS, type SwOpt } from '../../sim/types';
import type { Entry } from '../types';
import { needsOf, pct } from './util';

/** Gain at a given share of the focus and budget, as softwareGains() computes it. */
const gain = (share: number, budget: number) => 1 - Math.exp(-3 * share * budget);
const compat = (maturity: number, exotic: number) => Math.min(1, Math.max(0, 0.6 + 0.4 * maturity - 0.08 * exotic * (1 - maturity)));

const COMMON_COSTS =
  'Software focus is a budget, not a free upgrade: the shares of the four options are normalised, so every share you give to one option is taken from the others. The size of the budget comes from your driver team and your driver maturity.';

const SW: Record<SwOpt, { title: string; label: string; summary: string; what: string; does: string; limits: string; tryThis: string; see: string[] }> = {
  shader: {
    title: 'Shader compiler',
    label: 'Shader compiler',
    summary: 'Compiler work that needs fewer primitive operations per shading operation: more throughput from integer, scalar-float and vector units.',
    what: 'The compiler turns shader programs into fewer, better operations. In the simulator it raises the rate of compute-block units on integer, scalar-float and vector work.',
    does: `At full effect those three classes run ${pct(1 / 0.75 - 1)} faster. It applies to compute blocks, in the peak as well as the achieved numbers. It is available from the start of the game.`,
    limits: 'It does not touch texture, ray, matrix or raster work, nor fixed-function blocks, and it cannot make a memory-bound design faster.',
    tryThis: 'Give the shader compiler all the focus and compare the Peak on the Why panel with focus at zero on a vector or shader-heavy workload.',
    see: ['unit:fp', 'unit:vec', 'unit:alu'],
  },
  batch: {
    title: 'Driver batching',
    label: 'Batching',
    summary: 'The driver groups work into larger tasks, so the scheduler is asked less often, at the price of a longer worst-case frame time.',
    what: 'Batching merges small tasks into bigger ones before they reach the scheduler.',
    does: 'At full effect each task has up to four times as many operations (one plus three times the gain), so the dispatch round trip is spread over four times the work and the scheduler has to dispatch a quarter as often.',
    limits: 'It adds latency: the 99th-percentile frame time grows with the gain. A workload that is not held back by dispatch gains nothing. It is a research unlock.',
    tryThis: 'Run a workload with small tasks (Colour conversion or Memory copy) with batching at zero and at full focus. Watch the dispatch share fall.',
    see: ['concept:task', 'concept:dispatch', 'bottleneck:dispatch', 'bottleneck:saturated:dispatch'],
  },
  hints: {
    title: 'Scheduler hints',
    label: 'Scheduler hints',
    summary: 'The driver tells the scheduler which work suits which executor, closing part of the gap between its policy and the best possible placement.',
    what: 'Hints improve the allocation score of every scheduler. The allocation score says how close a policy gets to putting each kind of work on the hardware best at it.',
    does: 'At full effect the gap to a perfect allocation is cut by 70%. A scheduler with a poor allocation (static, round robin) gains the most.',
    limits: 'It pays only on mixed hardware: with identical executors and no fixed blocks the allocation loss is small to begin with. It is a research unlock.',
    tryThis: 'Add a fixed block to a design with a Static scheduler. Compare the allocation share on the Why panel with no hints and with hints at full focus.',
    see: ['bottleneck:allocation', 'policy:worksteal', 'concept:dispatch'],
  },
  locality: {
    title: 'Locality reordering',
    label: 'Locality',
    summary: 'The driver reorders work so caches see a smaller working set: up to 40% smaller at full effect.',
    what: 'Locality reordering shrinks the working set the cache has to hold, by regrouping work that touches the same data.',
    does: 'At full effect the workload\'s working set is 40% smaller. On the miss curve a cache of the same size is then worth more, so it hits more often.',
    limits: 'It helps only when the cache is near the point where the miss curve drops; a workload that already fits, or that streams and never returns, gains little. It is a research unlock.',
    tryThis: 'Run Matrix multiply at a size just too big for your cache with locality at zero and at full focus. Compare the cache hit rate.',
    see: ['concept:miss-curve', 'block:cache', 'workload:matmul'],
  },
};

const swEntry = (o: SwOpt): Entry => {
  const t = SW[o];
  return {
    key: `sw:${o}`,
    title: t.title,
    group: 'Software',
    summary: t.summary,
    what: t.what,
    does: t.does,
    costs: `${COMMON_COSTS} For example, with a budget of 0.5, giving one option the whole focus earns ${pct(gain(1, 0.5))} of its maximum effect, and a quarter share ${pct(gain(0.25, 0.5))}.`,
    limits: t.limits,
    params: [
      { name: t.label, range: '0 to 10, in steps of 0.5; shares are normalised across the four options', gain: 'A bigger share of the software budget for this option.', cost: 'A smaller share for the others.' },
    ],
    tryThis: t.tryThis,
    seeAlso: ['concept:driver-maturity', ...t.see].slice(0, 5),
    needs: needsOf(`sw:${o}`),
  };
};

export const SOFTWARE: Entry[] = [
  ...SW_OPTS.map(swEntry),
  {
    key: 'concept:driver-maturity',
    title: 'Driver maturity',
    group: 'Software',
    summary: 'How well the drivers know your kind of architecture. It rises with the size of the driver team and scales both software gains and compatibility.',
    what: 'Maturity is a number from 0 to 1 kept for each architecture family. A family is the set of unusual choices in a design: scheduler policies, clock generators, fixed-function functions, optical links and several clock domains. Change the family and its maturity starts again low.',
    does: `Every month the driver team closes part of the gap to 1, faster with more driver developers. Maturity scales the software budget: the effective budget is the team's budget times one half plus half the maturity, so a mature driver earns the full gains of its focus. It also feeds compatibility. The effect of the four software options at a given share and budget is one minus e to the power of minus three times share times budget.`,
    costs: 'Driver developers cost salary every month.',
    limits: 'It builds only for architecture families you have on the market, and it never reaches 1. It does not make a chip faster by itself; it makes the software focus and compatibility count for more.',
    tryThis: 'Open the Software tab in the designer: it shows the software budget and driver maturity for the open design.',
    seeAlso: ['concept:compatibility', 'sw:shader', 'sw:batch', 'sw:hints', 'sw:locality'],
  },
  {
    key: 'concept:compatibility',
    title: 'Compatibility',
    group: 'Software',
    summary: 'The share of real titles that run without issues. It falls for exotic designs while drivers are immature, and buyers mark products down for it.',
    what: `Compatibility is a number from 0 to 1 reported with every result. It is 0.6 plus 0.4 times the driver maturity, minus 0.08 times how exotic the design is times the immaturity (one minus maturity). A plain design reaches ${pct(compat(0, 0))} at maturity 0 and ${pct(compat(1, 0))} at maturity 1; a design with exotic score 3 reaches ${pct(compat(0.15, 3))} at maturity 0.15 and ${pct(compat(0.8, 3))} at 0.8.`,
    does: 'The exotic score adds 1 for a tiled scheduler, 1 for a clockless clock generator, 0.5 for any optical link, 0.5 for more than two clock blocks and 0.5 if the design has any fixed-function block. It does not change how fast the chip runs. It matters to buyers: the market model marks a product down in proportion to how much its segment cares about compatibility.',
    costs: 'Lost sales in the segments that care about compatibility, until maturity catches up.',
    limits: 'It is the design\'s choices that count, not the benchmark; every benchmark reports the same compatibility for the same design. Maturity is the only way to raise it besides dropping the exotic choices.',
    tryThis: 'Switch a scheduler to Tiled or add an optical link and watch the Compatibility readout in the results.',
    seeAlso: ['concept:driver-maturity', 'policy:tiled', 'medium:optical', 'clock:async', 'block:fixed'],
  },
];

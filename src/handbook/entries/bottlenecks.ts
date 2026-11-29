/**
 * One entry per bottleneck key evaluate() can emit. Each says what the number means, what in a
 * design typically causes it, and a concrete fix to try. Consistent with src/ui/bench/explain.ts.
 */
import { MODEL, POLICY } from '../../sim/evaluate';
import { NODE_ORDER, TECH } from '../../sim/catalog';
import { WORKLOADS } from '../../sim/workloads';
import type { Entry, Key } from '../types';
import { live, needsOf, pct, reportOf, sig, validReport } from './util';

const n0 = TECH.nodes[NODE_ORDER[0]];

interface B {
  title: string;
  summary: string;
  number: string;
  causes: string;
  cost: string;
  limits: string;
  fix: string;
  see: Key[];
  needs?: string[];
}

const BASIS =
  'Bottleneck shares are measured on different bases (lane time, throughput lost, frame time), so they need not add up to the gap between peak and achieved, and only causes above 2% are listed.';

const make = (key: string, b: B): Entry => ({
  key: `bottleneck:${key}`,
  title: b.title,
  group: 'Bottlenecks',
  summary: b.summary,
  what: `${b.number} ${BASIS}`,
  does: b.causes,
  costs: b.cost,
  limits: b.limits,
  tryThis: b.fix,
  seeAlso: b.see.slice(0, 5),
  needs: b.needs,
});

const laneTimeLive = (field: 'memory' | 'branch' | 'dispatch', what: string) =>
  live((ctx) => {
    const r = validReport(ctx);
    if (!r || !ctx.design) return [];
    const out: string[] = [];
    for (const b of ctx.design.blocks.filter((x) => x.kind === 'compute' || x.kind === 'fixed').slice(0, 4)) {
      const br = reportOf(ctx, b.id);
      if (br?.timeShare && br.timeShare[field] >= 0.02) out.push(`On ${ctx.benchmark}, your ${b.id} spends ${pct(br.timeShare[field])} of its lane time ${what}.`);
    }
    return out;
  });

const ENTRIES: [string, B][] = [
  [
    'memory-latency',
    {
      title: 'Memory latency',
      summary: 'Execution lanes are stalled waiting on memory.',
      number: 'The share of the lanes\' time, weighted by lane count, that is spent stalled waiting for data. At 60% the lanes do useful work for only about 40% of the time (less, if other causes also apply).',
      causes: 'A trip to memory takes tens of nanoseconds, and every touch that is not served by a cache pays it. Typical causes: no cache on the executor\'s memory route (a direct link to the memory controller beats a longer route through a cache, so the cache may be bypassed); a cache too small for the working set, so data falls out before it is used again; a cache shared by many executors, so each gets only a share; long links between cores and cache; slow memory; narrow issue width, which keeps few loads in flight; a workload that follows pointers (every load depends on the last).',
      cost: 'The stall share is time the lanes could have spent computing. Fixing it costs cache area, leakage and yield.',
      limits: 'It is a share of lane time, not of the whole run. A streaming workload with a big cache will still show some: first touches and the lookups themselves have a delay. It also grows with the clock, because the same nanoseconds are more cycles.',
      fix: 'Put a cache on the route and make sure no direct link bypasses it. Grow it until its marker on the miss curve passes the knee; try denser cache cells, or software locality reordering; raise the issue width so each lane keeps more loads in flight; for mostly streaming work, try longer cache lines.',
      see: ['block:cache', 'concept:miss-curve', 'concept:cache-hierarchy', 'concept:routes', 'sw:locality'],
    },
  ],
  [
    'branch',
    {
      title: 'Branch mispredictions',
      summary: 'Mispredicted branches are flushing the pipelines.',
      number: 'The share of the compute lanes\' time spent refilling pipelines after a wrong branch guess.',
      causes: 'The workload has data-dependent branches that are hard to predict (high entropy: close to a coin flip), the pipelines are deep, and the block has little branch-predictor area. Ray traversal and integer work branch most; vector and matrix work almost never do.',
      cost: 'Wasted lane time. A flush wastes about 0.7 cycles per pipeline stage, so deeper pipelines lose more per guess.',
      limits: 'Only compute blocks pay this; fixed-function blocks do not. A workload with predictable branches (entropy near zero) shows none however deep the pipeline is.',
      fix: 'Raise the Branch predict share in the compute block\'s Execution area mix, or reduce its pipeline depth. Either makes each wrong guess cheaper or rarer, at the cost of lane area or clock.',
      see: ['unit:bp', 'concept:pipeline-depth', 'workload:threshold', 'workload:raytrace'],
    },
  ],
  [
    'dispatch',
    {
      title: 'Waiting for the scheduler',
      summary: 'Lanes wait for the scheduler to hand them work.',
      number: 'The share of the lanes\' time spent on the round trip to the scheduler for each task, plus any queueing at the scheduler.',
      causes: 'Tasks are small (few operations each, so the round trip is spread over little work), the scheduler is far from the cores or reached through routers, the scheduler is slow (a deep queue and a complex policy lower its clock) or the scheduler is loaded.',
      cost: 'Lane time lost on every task. It is cheap to fix by placement.',
      limits: 'A workload with big tasks shows almost none. If the scheduler is overloaded as well, the saturated dispatch bottleneck appears.',
      fix: 'Place the scheduler next to the cores with short links, use a cheaper policy, or put driver budget into batching, which makes tasks bigger so there are fewer round trips.',
      see: ['concept:dispatch', 'concept:task', 'sw:batch', 'block:scheduler', 'bottleneck:saturated:dispatch'],
    },
  ],
  [
    'parallel-width',
    {
      title: 'Too few independent tasks',
      summary: 'There are more lanes than the workload has independent tasks.',
      number: 'One minus the factor that compares your total number of lanes with the workload\'s parallel width. It is small when lanes are far fewer than tasks, and reaches 16% when the lanes just equal the tasks.',
      causes: 'The workload is small or has a coarse split (a small matrix, a small image, a single chain of dependent work), and the chip has many lanes, or many wide, fast lanes whose speed the workload cannot use.',
      cost: 'Area, power and heat spent on lanes that have nothing to do.',
      limits: 'It is a property of the workload and its size, not a fault of the hardware. Pointer chase has one task, so it shows this on any chip with more than one lane.',
      fix: 'Run a bigger problem or a larger batch to create more tasks. Or spend the area on fewer, faster lanes: wider issue and a higher clock.',
      see: ['concept:parallel-width', 'concept:task', 'concept:issue-width', 'workload:pointerChase'],
    },
  ],
  [
    'burst-balance',
    {
      title: 'Uneven load balance',
      summary: 'Bursty load is not being spread evenly across executors.',
      number: 'The throughput lost to a bursty workload meeting a scheduler that does not balance it: the workload\'s burstiness times the shortfall of the policy\'s balance score from perfect, scaled by a constant.',
      causes: 'A bursty workload on a static or round-robin scheduler, a shallow queue, or a work-stealing scheduler that is far from its executors.',
      cost: 'Some executors idle while others queue.',
      limits: 'A steady workload shows next to nothing whatever the policy. A small amount (a few percent) is normal for any policy except a perfect one.',
      fix: 'Try a work-stealing scheduler, or deepen the queue. Keep a work-stealing scheduler close to its executors.',
      see: ['block:scheduler', 'policy:worksteal', 'policy:static', 'concept:dispatch'],
    },
  ],
  [
    'allocation',
    {
      title: 'Work on the wrong hardware',
      summary: 'Work is landing on hardware that is poor at it.',
      number: 'The throughput lost because the scheduler does not place each kind of work on the hardware best at it: one minus the achieved rate over the best possible split.',
      causes: 'Mixed hardware (fixed-function blocks next to compute blocks, or compute blocks with different mixes) under a scheduler policy with a poor allocation score. Each compute block then balances its own mix without knowing a fixed block exists.',
      cost: 'Better-suited units sit partly idle while poorer ones do the work.',
      limits: 'With identical executors and no fixed blocks the best split is the same everywhere and there is little to lose, whatever the policy.',
      fix: 'Use work stealing or deadline (the best allocation scores), or put driver budget into scheduler hints. For a matrix block, make sure the workload\'s format is in its Matrix formats.',
      see: ['policy:worksteal', 'policy:deadline', 'sw:hints', 'block:fixed', 'concept:dispatch'],
    },
  ],
  [
    'memory-capacity',
    {
      title: 'Too little installed memory',
      summary: 'The working set does not fit in installed memory.',
      number: 'One minus the factor sqrt(installed memory / working set), applied when the working set is larger than the memory.',
      causes: 'A large problem size on a small memory configuration.',
      cost: 'Throughput, and the single-lane serial rate, are scaled down by the same factor.',
      limits: 'Shows only when the working set is larger than the installed memory.',
      fix: 'Install more memory in the Package tab, or run a smaller problem size.',
      see: ['pkg:memory-size', 'pkg:memory', 'concept:workload'],
    },
  ],
  [
    'thermal',
    {
      title: 'Thermal throttling',
      summary: 'The chip is throttling to stay under its temperature limit.',
      number: `The fraction of the clock given up because the hottest spot would have gone above ${MODEL.tjMax} C.`,
      causes: 'More power than the cooler can reject, hot blocks packed next to each other, a high supply voltage, a leaky node or cache cells, or a small die with little cooling surface.',
      cost: 'You paid for speed that you cannot use, and the chip wears out sooner.',
      limits: 'If the workload has a board power limit and the chip sits at it, the cause is reported as the power cap instead.',
      fix: 'Fit a better cooler, lower the supply voltage of the hottest power domain, or spread the hot cores apart so that heat can spread sideways.',
      see: ['concept:thermal-throttling', 'pkg:cooler', 'concept:voltage', 'concept:leakage', 'bottleneck:power-cap'],
    },
  ],
  [
    'power-cap',
    {
      title: 'Board power limit',
      summary: 'The board power limit is holding the clock down.',
      number: 'The fraction of the clock given up because the board power would have exceeded the limit of the workload.',
      causes: `A workload that runs under a power limit (${WORKLOADS.filter((w) => w.powerCapW !== null).map((w) => `${w.name} runs under ${w.powerCapW} W`).join(', ')}), on a chip whose power is higher.`,
      cost: 'The clock is held down however well the chip is cooled.',
      limits: 'Only workloads with a limit have it. When the chip is at 97% of the limit or more, the cause is reported as the power cap rather than thermal.',
      fix: 'Lower the supply voltage (power falls with its square), use a more efficient node, or spend area on fixed-function units that do the same work for less energy.',
      see: ['concept:voltage', 'pkg:node', 'block:fixed', 'concept:score'],
    },
  ],
  [
    'serial',
    {
      title: 'Serial work',
      summary: 'The serial part of each frame runs on a single lane.',
      number: 'The share of the whole run\'s time spent on the part that has to go in order on one lane.',
      causes: 'The workload has a serial fraction, and the best single lane in the design is slow: a low clock, narrow issue, stalls on its own route.',
      cost: 'The rest of the chip waits for one lane.',
      limits: 'More cores and more lanes do nothing for it.',
      fix: 'Raise the clock or issue width of a single core, or shorten its memory route; more cores will not help this part.',
      see: ['concept:serial-fraction', 'concept:issue-width', 'workload:pointerChase', 'block:compute'],
    },
  ],
  [
    'saturated:link',
    {
      title: 'A saturated link',
      summary: 'A link is saturated.',
      number: `The throughput lost because the most overloaded resource on the executors\' routes, here a link, carries less than the traffic offered to it. A metal link carries its lanes times the slower end clock, in GB/s; an optical one carries ${MODEL.opticalGbpsPerLane} GB/s per lane.`,
      causes: 'A link with too few lanes for the traffic, several executors sharing one wire, a slow clock domain on one end, or a long wire that congestion has slowed.',
      cost: 'Every executor whose route uses the link is held to what it can carry.',
      limits: 'Queueing delay already grows well before the link is full (above about 80% load).',
      fix: 'Find the link with the highest load in the editor and give it more lanes, or shorten the path so traffic does not share one wire. A cache next to the executors removes traffic from the long links.',
      see: ['link', 'concept:congestion', 'concept:routes', 'block:cache'],
    },
  ],
  [
    'saturated:cache',
    {
      title: 'Cache port limits',
      summary: 'A cache cannot serve lookups fast enough.',
      number: `The throughput lost because a cache's lookups are the most overloaded resource. A cache can serve its capacity units times its clock in GHz, divided by ${MODEL.cacheUnitsPerGbps}, in GB/s; one cell of cache on ${n0.name} at 1 GHz serves ${sig(n0.density / MODEL.cacheUnitsPerGbps)} GB/s.`,
      causes: 'A small cache serving many executors, or a very fast workload with high memory use per operation on one shared cache.',
      cost: 'All the executors behind that cache are held down together.',
      limits: 'A bigger cache is also a slower one; the port limit and the hit rate pull in different directions.',
      fix: 'Give the cache more area, or split it into two caches each serving fewer executors.',
      see: ['block:cache', 'concept:cache-hierarchy', 'concept:routes'],
    },
  ],
  [
    'saturated:router',
    {
      title: 'A saturated router',
      summary: 'A router is saturated.',
      number: `The throughput lost because a router's switching is the most overloaded resource. A router can switch its capacity units times its clock in GHz, divided by ${MODEL.routerUnitsPerGbps}, in GB/s; one cell of router on ${n0.name} at 1 GHz switches ${sig(n0.density / MODEL.routerUnitsPerGbps)} GB/s.`,
      causes: 'Too many executors sharing one router, or a router too small for the traffic that funnels through it.',
      cost: 'Everything routed through it is held down.',
      limits: 'Buffers do not raise a router\'s capacity; they only smooth bursts.',
      fix: 'Make the router larger, split traffic over two routers, or link busy executors directly to their cache.',
      see: ['block:router', 'concept:routes', 'link'],
      needs: needsOf('block:router'),
    },
  ],
  [
    'saturated:memory-bandwidth',
    {
      title: 'Memory bandwidth',
      summary: 'Memory bandwidth is exhausted.',
      number: 'The throughput lost because the memory channels behind a controller are the most overloaded resource. Their capacity is the controller\'s channels times the memory\'s GB/s per channel.',
      causes: 'Too few channels (too little of the controller on the die edge), memory with low bandwidth per channel, streaming workloads that no cache can help, or no cache so every touch reaches memory.',
      cost: 'Every executor routed to the controller is held down.',
      limits: 'Only channels that an executor\'s route reaches are used. More channels cost interface power and board money.',
      fix: 'Place more of the memory controller along the die edge, move to a faster memory type, or add cache so fewer touches reach memory. Longer cache lines help streams.',
      see: ['block:memctl', 'pkg:memory', 'block:cache', 'workload:vecAdd'],
    },
  ],
  [
    'saturated:memctl',
    {
      title: 'An undersized memory controller',
      summary: 'A memory controller is too small for its traffic.',
      number: `The throughput lost because the controller's own logic, not the memory chips, is the most overloaded resource. Its logic can handle its capacity units times its clock in GHz, divided by ${MODEL.memctlUnitsPerGbps}, in GB/s; one cell of controller on ${n0.name} at 1 GHz handles ${sig(n0.density / MODEL.memctlUnitsPerGbps)} GB/s.`,
      causes: 'A long thin controller with many edge cells but little area, so it has the channels but not the logic.',
      cost: 'The memory chips\' bandwidth cannot be used.',
      limits: 'Distinct from memory bandwidth: here the channels have capacity to spare.',
      fix: 'Make the memory controller block larger (a second row of cells), or add a second controller.',
      see: ['block:memctl', 'bottleneck:saturated:memory-bandwidth', 'concept:routes'],
    },
  ],
  [
    'saturated:dispatch',
    {
      title: 'Scheduler throughput',
      summary: 'A scheduler cannot dispatch tasks fast enough.',
      number: `The throughput lost because a scheduler's dispatch capacity is the most overloaded resource. A scheduler can dispatch its capacity units times its clock, divided by the logic one task needs: ${sig(POLICY.static.unitsPerTask)} units for static up to ${sig(POLICY.deadline.unitsPerTask)} for deadline.`,
      causes: 'Tasks are small and so many per second that one scheduler is not enough, the policy is expensive, the scheduler is small, or the clock of the domain is low.',
      cost: 'Every executor it serves is held down.',
      limits: 'Work stealing and tiled scheduling add load of their own, so they saturate sooner for the same task rate.',
      fix: 'Make the scheduler larger, pick a cheaper policy (static and round robin dispatch fastest), add a second scheduler, or put driver budget into batching so tasks are bigger.',
      see: ['block:scheduler', 'concept:dispatch', 'sw:batch', 'policy:static'],
    },
  ],
];

export const BOTTLENECKS: Entry[] = ENTRIES.map(([k, b]) => {
  const e = make(k, b);
  if (k === 'memory-latency') e.live = laneTimeLive('memory', 'stalled on memory');
  if (k === 'branch') e.live = laneTimeLive('branch', 'refilling pipelines after wrong branch guesses');
  if (k === 'dispatch') e.live = laneTimeLive('dispatch', 'waiting on the scheduler');
  return e;
});

/** Scheduler policies, router arbitration, tasks and dispatch. */
import { POLICY } from '../../sim/evaluate';
import { NODE_ORDER, TECH } from '../../sim/catalog';
import type { Arbitration, SchedPolicy } from '../../sim/types';
import type { Entry, Key } from '../types';
import { needsOf, pct, sig } from './util';

const TITLE: Record<SchedPolicy, string> = {
  static: 'Static scheduling',
  roundrobin: 'Round-robin scheduling',
  worksteal: 'Work-stealing scheduling',
  deadline: 'Deadline scheduling',
  tiled: 'Tiled scheduling',
};

const n0 = TECH.nodes[NODE_ORDER[0]];
const ratio = (a: SchedPolicy, b: SchedPolicy, f: 'unitsPerTask' | 'levels') => sig(POLICY[a][f] / POLICY[b][f]);
/** Tasks per second one cell of scheduler on the first node can dispatch at 1 GHz. */
const tasksPerCell = (p: SchedPolicy) => (n0.density * 1e9) / POLICY[p].unitsPerTask;
const traits = (p: SchedPolicy) => {
  const t = POLICY[p];
  return `Dispatch loop: ${t.levels} logic levels. Logic to dispatch one task per cycle: ${sig(t.unitsPerTask)} capacity units, so one cell of scheduler on ${n0.name} at 1 GHz dispatches about ${sig(tasksPerCell(p) / 1e6)} million tasks a second. Allocation ${t.allocation}, balance ${t.balance}, tail protection ${t.tail}, each out of 1.`;
};

const POLICY_TEXT: Record<SchedPolicy, { what: string; does: string; costs: string; limits: string; tryThis: string; see: Key[] }> = {
  static: {
    what: 'Every task goes to a fixed executor, decided in advance, with no decisions made while the work runs.',
    does: `It is the cheapest and fastest policy to build: the smallest dispatch loop and the least logic per task. Its allocation score (${POLICY.static.allocation}) is higher than round robin's (${POLICY.roundrobin.allocation}). It suits steady loads on identical executors.`,
    costs: `Nothing extra: the lowest logic levels (${POLICY.static.levels}) and the least area per dispatched task of any policy.`,
    limits: `Its balance score is the lowest (${POLICY.static.balance}), so bursty workloads leave some executors idle while others queue, and its tail protection is only ${POLICY.static.tail}. With mixed hardware (fixed blocks next to compute blocks) it misplaces work.`,
    tryThis: 'Run a steady workload such as Vector add and a bursty one such as Ray tracing on the same design with Static, and compare the burst-balance share on the Why panel.',
    see: ['policy:roundrobin', 'bottleneck:burst-balance', 'concept:dispatch'],
  },
  roundrobin: {
    what: 'Tasks are dealt out to the executors in turn, evenly, without regard for what each is good at.',
    does: `Spreads load more evenly than static (balance ${POLICY.roundrobin.balance} against ${POLICY.static.balance}) for slightly more logic. It is a good choice for identical executors and a mixed-length stream of tasks.`,
    costs: `${POLICY.roundrobin.levels} logic levels and ${ratio('roundrobin', 'static', 'unitsPerTask')}x the dispatch logic of static per task.`,
    limits: `Its allocation score is only ${POLICY.roundrobin.allocation}: it ignores which executor is good at which operation, so on mixed hardware it scores lower than static. Its worst-case protection is ${POLICY.roundrobin.tail}.`,
    tryThis: 'Compare Static and Round robin on a bursty workload with identical cores, then add a fixed block and compare again.',
    see: ['policy:static', 'policy:worksteal', 'bottleneck:burst-balance'],
  },
  worksteal: {
    what: 'Idle executors take queued tasks from busy ones, so load evens itself out as it runs.',
    does: `The best allocation (${POLICY.worksteal.allocation}) and balance (${POLICY.worksteal.balance}) of any policy, and a tail protection of ${POLICY.worksteal.tail}. It matters most when the load is bursty or the executors are different.`,
    costs: `${ratio('worksteal', 'static', 'unitsPerTask')}x the dispatch logic of static per task and ${POLICY.worksteal.levels} logic levels. Stealing also adds dispatch traffic: its scheduler load is multiplied by one plus the workload's burstiness.`,
    limits: 'Its balance falls when executors are far from the scheduler: the benefit is divided by one plus the dispatch round trip, in cycles, over 40. Keep the scheduler close to the cores. A small scheduler can saturate.',
    tryThis: 'Run a bursty workload (Ray tracing) with Round robin, then with Work stealing, once with the scheduler next to the cores and once at the far end of the die.',
    see: ['policy:deadline', 'bottleneck:allocation', 'bottleneck:burst-balance', 'sw:hints'],
  },
  deadline: {
    what: 'Tasks are ordered by the frame deadline they belong to, so late work is served first.',
    does: `The best protection of worst-case frame time of any policy (tail ${POLICY.deadline.tail}), with good allocation (${POLICY.deadline.allocation}) and balance (${POLICY.deadline.balance}). The worst-case frame time feeds into the score of workloads that are judged on it (a latency weight above zero).`,
    costs: `The most expensive dispatch logic: ${ratio('deadline', 'static', 'unitsPerTask')}x static's per task, and ${POLICY.deadline.levels} logic levels, so it gives the slowest scheduler clock.`,
    limits: 'It does nothing for a workload judged on throughput alone, and its allocation and balance are below work stealing\'s. A scheduler that is too small for its dispatch cost saturates.',
    tryThis: 'Run Twitch Arena (the esports benchmark), which is scored mostly on worst-case frame time, with Work stealing and with Deadline, and compare the frame-time numbers.',
    see: ['policy:worksteal', 'concept:score', 'bottleneck:saturated:dispatch'],
  },
  tiled: {
    what: 'Work is binned by screen region, so each executor handles nearby data.',
    does: `Each executor sees a working set only 60% as large as it otherwise would, which raises cache hit rates, in exchange for extra memory traffic: ${pct(0.25)} more bytes over its memory route. Its dispatch cost is also scaled up by 30%. Its allocation is ${POLICY.tiled.allocation}, balance ${POLICY.tiled.balance} and tail ${POLICY.tiled.tail}.`,
    costs: `${ratio('tiled', 'static', 'unitsPerTask')}x static's dispatch logic per task and ${POLICY.tiled.levels} logic levels. The extra traffic loads links, caches and memory. It counts as an exotic design for driver purposes, which lowers compatibility while driver maturity is low.`,
    limits: 'It only helps workloads whose misses a smaller working set removes; one that fits in cache already, or streams, gains nothing and still pays the traffic. Its balance and tail scores are middling.',
    tryThis: 'Run the Triangle rasteriser with Static and then Tiled and compare the cache hit rate and the memory-latency share.',
    see: ['concept:miss-curve', 'block:cache', 'concept:compatibility'],
  },
};

const policyEntry = (p: SchedPolicy): Entry => {
  const t = POLICY_TEXT[p];
  return {
    key: `policy:${p}`,
    title: TITLE[p],
    group: 'Scheduling',
    summary: ({
      static: 'Fixed assignment of tasks to executors: the cheapest and fastest dispatch, and the weakest at balancing bursts or mixed hardware.',
      roundrobin: 'Tasks dealt out evenly in turn: cheap, balances a steady stream, ignores what each executor is good at.',
      worksteal: 'Idle executors pull work from busy ones: the best balance and allocation, with a costly dispatch loop that suffers when far from the cores.',
      deadline: 'Orders work by frame deadline: the best worst-case frame time and the most expensive dispatch logic.',
      tiled: 'Bins work by screen region: a smaller working set per executor, extra memory traffic and an exotic-design penalty.',
    } as Record<SchedPolicy, string>)[p],
    what: t.what,
    does: `${t.does} ${traits(p)}`,
    costs: t.costs,
    limits: t.limits,
    tryThis: t.tryThis,
    seeAlso: ['block:scheduler', ...t.see].slice(0, 5),
    needs: needsOf(`policy:${p}`),
  };
};

const ARB: Record<Arbitration, { title: string; summary: string; what: string; does: string; costs: string; limits: string; see: Key[] }> = {
  fifo: {
    title: 'FIFO arbitration',
    summary: 'First come, first served: no extra logic, but a stalled packet holds up the ones behind it.',
    what: 'The router serves its inputs strictly in the order traffic arrived.',
    does: 'It adds no logic levels to the router, so a router with FIFO can clock fastest.',
    costs: 'Head-of-line blocking: the delay a packet sees through the router is multiplied by one plus half the workload\'s burstiness, which is nothing for a steady load and large for a bursty one.',
    limits: 'Only matters on bursty workloads, and only on routers that carry traffic. It is available from the start of the game.',
    see: ['arb:roundrobin', 'block:router', 'bottleneck:saturated:router'],
  },
  roundrobin: {
    title: 'Round-robin arbitration',
    summary: 'Each input gets a turn in order. No head-of-line blocking, for a little more logic delay.',
    what: 'The router gives each of its inputs a turn in rotation.',
    does: 'Removes the head-of-line penalty that FIFO adds on bursty workloads.',
    costs: 'Adds a little logic delay to the router, which can lower its clock limit.',
    limits: 'In this simulator it behaves the same as priority arbitration for traffic: both avoid the FIFO penalty, and nothing else about them is modelled. The extra logic only lowers the router clock.',
    see: ['arb:fifo', 'arb:priority', 'block:router'],
  },
  priority: {
    title: 'Priority arbitration',
    summary: 'Task hand-offs from the scheduler go first through the router instead of queueing behind data. Adds the most logic delay.',
    what: 'The router serves the scheduler\'s dispatch messages ahead of data traffic.',
    does: 'When an executor\'s route to its scheduler passes through this router, its task hand-offs do not wait in the router\'s queue, however busy the router is with memory traffic. For data it behaves like round robin: no head-of-line penalty on bursty workloads.',
    costs: 'The most logic delay of the three arbitrations, which can lower the clock of the domain the router sits in.',
    limits: 'It only matters when dispatch routes cross a router that is busy with data, and when tasks are small enough for hand-off time to count. On a lightly loaded router, or when executors link straight to their scheduler, it gives nothing over round robin and costs more delay.',
    see: ['arb:roundrobin', 'arb:fifo', 'block:router'],
  },
};

const arbEntry = (a: Arbitration): Entry => {
  const t = ARB[a];
  return {
    key: `arb:${a}`,
    title: t.title,
    group: 'Scheduling',
    summary: t.summary,
    what: t.what,
    does: t.does,
    costs: t.costs,
    limits: t.limits,
    tryThis: 'Put a router in the memory path, run a bursty workload (Ray tracing), and change its Arbitration setting. Compare the memory-latency share.',
    seeAlso: t.see,
    needs: needsOf(`arb:${a}`),
  };
};

export const SCHEDULING: Entry[] = [
  ...(['static', 'roundrobin', 'worksteal', 'deadline', 'tiled'] as SchedPolicy[]).map(policyEntry),
  ...(['fifo', 'roundrobin', 'priority'] as Arbitration[]).map(arbEntry),
  {
    key: 'concept:task',
    title: 'Tasks',
    group: 'Scheduling',
    summary: 'A workload is cut into tasks. How many are independent and how big each one is decide whether the scheduler or the lanes limit you.',
    what: 'A task is a piece of the workload that one executor can do without waiting for another: a tile of an image, a block of a matrix, a batch of rays. The workload reports how many independent tasks exist at once (its parallel width) and how many operations each task has.',
    does: 'Each task makes one round trip to the scheduler before an executor can start it, so the dispatch cost per operation is the round trip divided by the operations in a task. Small tasks make that cost large; big tasks make it vanish. Software batching raises the operations per task.',
    costs: 'There is no cost of having tasks. The cost is in dispatching them: scheduler logic and the time of the round trip.',
    limits: 'Many small tasks stress the scheduler; a few big ones starve extra lanes (see parallel width). Some work cannot be split into tasks at all (see serial fraction).',
    tryThis: 'Compare a workload with tiny tasks (Memory copy or Colour conversion) with one with large tasks (N-body) on the same design and read the dispatch share on the Why panel.',
    seeAlso: ['concept:dispatch', 'concept:parallel-width', 'concept:serial-fraction', 'sw:batch', 'bottleneck:dispatch'],
  },
  {
    key: 'concept:dispatch',
    title: 'Dispatch',
    group: 'Scheduling',
    summary: 'The round trip from an executor to its scheduler and back for every task, plus how the policy matches work to hardware and balances bursts.',
    what: 'Dispatch is the scheduler\'s side of the job. An executor asks its scheduler for a task over its dispatch route; the request travels the route\'s links and routers and the answer comes back. The scheduler is a block with its own capacity: its area times its clock, divided by the logic one task needs.',
    does: 'Three things come from it. The round trip becomes a stall, in cycles per operation, shared by all operations of the task. The scheduler\'s capacity can be exceeded, which holds back every executor it serves. And its policy decides how close the work lands to the best possible split between hardware, how evenly bursts spread, and how good the worst-case frame time is. The scheduler hints of the software team close part of the gap in how well work lands.',
    costs: 'Scheduler area, power and clock limit, and the delay of the route. A far scheduler, a long route or a router in the way lengthen the round trip.',
    limits: 'With identical executors and no fixed blocks, the best split is the same everywhere, so the policy\'s allocation score changes little. It is mixed hardware that makes policy matter.',
    tryThis: 'Select a core and read its dispatch route in teal. Move the scheduler to the far side of the die and run a workload with small tasks to see the dispatch share grow.',
    seeAlso: ['block:scheduler', 'concept:task', 'policy:worksteal', 'bottleneck:dispatch', 'sw:batch'],
  },
];

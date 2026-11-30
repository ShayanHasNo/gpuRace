/** The eight kinds of block you can place on the die. */
import { EFF, MODEL } from '../../sim/evaluate';
import { TECH } from '../../sim/catalog';
import { memoryChannels } from '../../sim/manufacturing';
import type { Entry, Param } from '../types';
import { kb, list, live, needsOf, num, pct, reportOf, sig, startCap, validReport } from './util';

const first = <T>(o: Record<string, T>): T => Object.values(o)[0];
const nodes = Object.values(TECH.nodes);
const n0 = nodes[0];
const sram = TECH.cacheCells.sram;
const range = (lo: number, hi: number, unit: string) => `${lo} to ${hi} ${unit}`;
const SIZE: Param = {
  name: 'W and H',
  range: '1 to 32 cells each; the block must fit on the die and not overlap another block',
  gain: 'More area is more capacity: lanes for compute and fixed blocks, storage and ports for a cache, switching or dispatch capacity for a router, scheduler or memory controller.',
  cost: 'The same area is power, leakage and defect exposure, and it pushes other blocks further apart on a die of fixed size.',
};
const queueHelp = (q: number) => 1 - 0.3 * Math.exp(-q / 48);
const cellNames = Object.values(TECH.cacheCells).map((c) => c.name);

function timeShareLines(ctx: Parameters<NonNullable<Entry['live']>>[0], kind: 'compute' | 'fixed'): string[] {
  const r = validReport(ctx);
  if (!r || !ctx.design) return [];
  const out: string[] = [];
  for (const b of ctx.design.blocks.filter((x) => x.kind === kind).slice(0, 4)) {
    const br = r.blocks.find((x) => x.id === b.id);
    if (!br || !br.timeShare) continue;
    const t = br.timeShare;
    out.push(
      `On ${ctx.benchmark}, your ${b.id} runs at ${num(Number(br.clockGHz.toFixed(2)))} GHz (its logic could reach ${num(Number(br.fmaxGHz.toFixed(2)))} GHz before the guardband). Its lane time splits ${pct(t.execute)} executing, ${pct(t.memory)} stalled on memory, ${pct(t.branch)} flushed by branches, ${pct(t.dispatch)} waiting on the scheduler and ${pct(t.idle)} idle.`,
    );
  }
  return out;
}

export const BLOCKS: Entry[] = [
  {
    key: 'block:compute',
    title: 'Compute block',
    group: 'Blocks',
    summary: 'Programmable lanes that run every kind of operation; its area is shared out between ALU, FP, vector, texture and branch-prediction hardware.',
    what: `A compute block is a rectangle of die turned into execution lanes. Its area in cells, times the process node's density, is its capacity. A small tax for pipeline latches comes off the top, and what is left is shared between the five unit kinds in proportion to the Execution area mix sliders. One lane costs ${MODEL.laneUnits} capacity units at issue width 1, and more as the issue width grows.`,
    does: `Each unit kind in the block is a pool of lanes. Every pool can attempt every operation class, at the rates listed in the unit entries (an ALU does integer work at full rate and matrix work at ${pct(EFF.alu.mat)} of it). The simulator splits each pool\'s time between classes so that the whole mix the workload asks for finishes together. A compute block is also the only place the serial part of a workload can run, on one lane of the best block.`,
    costs: 'Area, which is its capacity. It draws power in proportion to how busy it is and to the square of its supply voltage, and it leaks in proportion to its size and its temperature. For defects it counts as ordinary logic, so yield falls as the total compute area grows. Deeper pipelines and wider issue cost extra latch and lane area.',
    limits: 'It does nothing until it has a route to a scheduler and a route to a memory controller; without either it sits idle. Its clock is capped by its own logic depth, its size and its distance from its clock block. Every operation pays stalls on top: waiting for memory, branch flushes and the round trip to the scheduler. Issue width above the workload\'s ILP buys nothing.',
    params: [
      { name: 'Pipeline depth', range: `${range(3, 24, 'stages')}; you start able to use up to ${startCap('depth')}, research opens the rest`, gain: 'Fewer logic levels per stage, so a higher clock.', cost: 'Every mispredicted branch throws away more cycles, and each stage takes a share of the block\'s area for latches.' },
      { name: 'Issue width', range: `${range(1, 8, 'operations per cycle per lane')}; you start able to use up to ${startCap('issue')}`, gain: 'Each lane starts several operations per cycle when the workload has the ILP, and keeps more memory accesses in flight.', cost: `Lane area grows as width to the power ${MODEL.issueAreaExp}, so fewer lanes fit; the clock gets slightly slower too.` },
      { name: 'Execution area mix', range: '0 to 10 per unit kind, in steps of 0.5; shares are normalised', gain: 'Moves area toward the unit kinds the workload\'s operations run best on (see the unit entries).', cost: 'Area given to one kind is taken from the others. Branch predict share builds no lanes: it only makes branch guesses better.' },
      { name: 'Vector formats', range: `any of ${list(['fp64', 'fp32', 'fp16', 'bf16', 'int8', 'int4'])}; fp32 is always the floor`, gain: 'Narrow formats pack more elements into each vector lane when the workload uses them.', cost: `Each format beyond the first costs ${pct(MODEL.formatAreaTax)} more area per unit of vector and matrix throughput.` },
      SIZE,
    ],
    tryThis: 'Select a core, shift its Execution area mix toward Vector, and run Matrix multiply on the test bench. Then shift it toward Texture and run the Triangle rasteriser. Watch the Time share bars and the clock in the Live panel.',
    seeAlso: ['unit:vec', 'concept:pipeline-depth', 'concept:issue-width', 'concept:peak-vs-achieved', 'block:scheduler'],
    illustrate: { stage: 'two-cores', highlight: ['core0', 'core1'] },
    live: live((ctx) => timeShareLines(ctx, 'compute')),
  },
  {
    key: 'block:fixed',
    title: 'Fixed-function block',
    group: 'Blocks',
    summary: 'Hard-wired lanes for a single operation class: very dense, and no use for anything else.',
    what: `A fixed-function block is built for one operation class: texture sampling, ray traversal, matrix multiply-accumulate or rasterisation. One of its lanes costs ${MODEL.fixedLaneUnits} capacity units, against ${MODEL.laneUnits} for a one-wide general lane, so the same area holds four times as many lanes.`,
    does: 'Each lane does one operation of its own class per cycle at full rate and nothing of any other class. It has no branch flushes, is not limited by the workload\'s ILP, and keeps four memory accesses in flight where a one-wide compute lane keeps one. A matrix block also takes part in numeric-format packing.',
    costs: 'Area and power like any logic, and it counts as ordinary logic for defects. Any fixed block in the design also makes the design more exotic for driver purposes, which lowers compatibility while driver maturity is low.',
    limits: 'Idle for every other operation class. It still needs a route to a scheduler and to memory. The serial part of a workload runs only on a compute block, so a design with no compute block at all reports a time of zero and scores nothing. The shader compiler optimisation does not speed it up. How work is shared between it and the compute blocks depends on the scheduler policy.',
    params: [
      { name: 'Function', range: 'Texture sampling, Ray traversal, Matrix MAC or Rasteriser; each is unlocked by its own research', gain: 'Picks the one operation class the block runs at full rate.', cost: 'Every other class is lost on this block.' },
      { name: 'Pipeline depth', range: `${range(2, 16, 'stages')}`, gain: 'Fewer logic levels per stage, so a higher clock for this block.', cost: 'More latency for the block; its clock still has to match the rest of its clock domain.' },
      { name: 'Matrix formats', range: 'Shown for matrix blocks only: any of fp64, fp32, fp16, bf16, int8, int4; fp32 is always the floor', gain: 'Narrow formats pack more elements into the multiply-accumulate array.', cost: `Each format beyond the first costs ${pct(MODEL.formatAreaTax)} more area per unit of the array's throughput.` },
      SIZE,
    ],
    tryThis: 'Add a Matrix MAC fixed block, link it to the scheduler and the cache, and run Matrix multiply with and without it. Then add fp16 to its Matrix formats and run the same multiply at half precision.',
    seeAlso: ['op:mat', 'op:ras', 'policy:worksteal', 'bottleneck:allocation', 'format:fp16'],
    needs: needsOf('block:fixed', 'fixed:ras', 'fixed:tex', 'fixed:mat', 'fixed:rt'),
    illustrate: { stage: 'two-cores', highlight: [] },
    live: live((ctx) => {
      if (!ctx.design) return [];
      const fixed = ctx.design.blocks.filter((b) => b.kind === 'fixed');
      if (fixed.length === 0) return ['Your latest design has no fixed-function block.'];
      const out = timeShareLines(ctx, 'fixed');
      if (out.length === 0) out.push(`Your latest design has ${fixed.length} fixed-function block${fixed.length > 1 ? 's' : ''}, but there is no valid bench result for it yet.`);
      return out;
    }),
  },
  {
    key: 'block:cache',
    title: 'Cache',
    group: 'Blocks',
    summary: 'A store of recently used data on the die. Every cache on an executor\'s route to memory is tried before memory is.',
    what: `A cache holds data close to the lanes. Its storage is its area, times the node's density, times the cell's kilobytes per capacity unit (${sram.name} holds ${sram.kbPerUnit} KB per unit: a cell of die on ${n0.name} stores ${sig(n0.density * sram.kbPerUnit)} KB), less any cache redundancy and a small loss for each doubling of the ways. It has no level setting: its level is its position on the route from an executor to memory.`,
    does: 'On a lookup, every touch that reaches the cache pays the trip to it and the lookup, hit or miss. Touches that hit stop there; the rest go on to the next cache or to memory. How many hit comes from the workload\'s measured miss curve at the cache\'s effective capacity. Long lines also cut the number of fetches a stream needs.',
    costs: 'Area, leakage (set by the cell type) and yield: cache cells are more defect-prone than logic, though redundancy repairs most of that. A larger or more associative cache answers more slowly. A busy cache also has limited ports; its traffic limit is its area times its clock.',
    limits: 'It only helps executors whose memory route passes through it, and only up to the point where the working set fits. Several executors sharing a cache each see only part of it. Streaming work that never returns to its data gains little. A cache that is not on any route does nothing but leak. In the designer, judge a cache by its hit rate: its port load is the share of its read bandwidth in use, and it is normally a few percent at most; only near 100% has the cache itself become the bottleneck.',
    params: [
      { name: 'Associativity', range: `1, 2, 4, 8 or 16 ways; you start able to use up to ${startCap('assoc')}`, gain: 'Fewer conflict misses: a direct-mapped cache wastes about 30% of its array, a 2-way about 15%, a 16-way about 2%.', cost: 'Slower lookup, and a small loss of stored capacity for each doubling of the ways.' },
      { name: 'Line size', range: '32, 64, 128, 256 or 512 B', gain: 'Streaming work fetches one line per line\'s worth of touches, so longer lines mean far fewer fetches.', cost: 'Beyond 64 B the effective capacity shrinks, and every random miss moves a whole line over the links behind the cache.' },
      { name: 'Cell', range: `${list(cellNames)}; each beyond ${sram.name} needs research`, gain: 'Denser cells store more per area; faster cells answer sooner; some almost never leak.', cost: 'Every cell trades storage, delay, leakage and defect rate against the others (see the cell entries).' },
      SIZE,
    ],
    tryThis: 'Run Matrix multiply on Stage 1 and Stage 2 of the first-GPU chapter, then open the Memory panel on the bench and see where the cache\'s marker sits on the miss curve. Halve the cache and watch the marker slide.',
    seeAlso: ['concept:cache-hierarchy', 'concept:miss-curve', 'pkg:redundancy', 'bottleneck:memory-latency', 'bottleneck:saturated:cache'],
    illustrate: { stage: 'two-cores', highlight: ['cache0'] },
    live: live((ctx) => {
      const r = validReport(ctx);
      if (!ctx.design) return [];
      const out: string[] = [];
      for (const b of ctx.design.blocks.filter((x) => x.kind === 'cache').slice(0, 4)) {
        const br = r?.blocks.find((x) => x.id === b.id);
        const cfg = `${b.assoc}-way, ${b.lineBytes} B lines, ${TECH.cacheCells[b.cell]?.name ?? b.cell} cells`;
        if (br && br.capacityKB !== undefined) {
          out.push(`Your ${b.id} (${cfg}) holds ${kb(br.capacityKB)} and hits ${pct(br.hitRate ?? 0)} of the time on ${ctx.benchmark}.`);
        } else out.push(`Your ${b.id} is ${cfg}.`);
      }
      if (out.length === 0) out.push('Your latest design has no cache: every access travels to memory.');
      return out;
    }),
  },
  {
    key: 'block:memctl',
    title: 'Memory controller',
    group: 'Blocks',
    summary: 'The door to the memory chips on the board. Its channels set the bandwidth; it must reach the die edge unless the memory is stacked.',
    what: 'The memory controller and its PHY connect the die to the installed memory. Its channel count comes from the memory type: for ordinary memory it is the number of the controller\'s cells that touch the die edge, divided by the edge cells one channel needs; for stacked memory it is the controller\'s area times a channels-per-cell figure.',
    does: 'It is where every executor\'s memory route ends. A touch that reaches it pays the memory\'s random-access latency, stretched by how busy the controller is. Its bandwidth is channels times the memory\'s GB/s per channel, shared by every executor routed to it. It also draws interface power per channel, more when it is busy.',
    costs: 'Area, and the interface power and board cost of every channel it drives. With stacked memory each channel also adds heat over the controller\'s footprint.',
    limits: 'A controller with no pads (no edge cells) drives no channels, and a design whose controllers drive none is invalid. Each executor routes to one controller only, so channels on a controller nobody routes to are paid for and never used. Its logic, which scales with its area and clock, can saturate before the memory does.',
    params: [
      { ...SIZE, gain: 'Edge cells give channels (ordinary memory), area gives channels (stacked memory), and more area gives the controller logic more traffic capacity.', cost: 'Area, power per channel, and a share of the die edge that other blocks cannot use.' },
    ],
    tryThis: 'Move the controller so it covers more of the die edge and read the Mem channels count on the empty-selection view. Then run Vector add and watch the memory-bandwidth share on the Why panel.',
    seeAlso: ['pkg:memory', 'bottleneck:saturated:memory-bandwidth', 'bottleneck:saturated:memctl', 'concept:routes', 'memory:sdr'],
    illustrate: { stage: 'two-cores', highlight: ['mem0'] },
    live: live((ctx) => {
      if (!ctx.design) return [];
      const d = ctx.design;
      const mem = TECH.memories[d.pkg.memory] ?? first(TECH.memories);
      const ch = memoryChannels(d, TECH);
      const out = [`Your design has ${ch} memory channel${ch === 1 ? '' : 's'} of ${mem.name}, which is ${sig(ch * mem.gbpsPerChannel)} GB/s in total.`];
      for (const b of d.blocks.filter((x) => x.kind === 'memctl').slice(0, 3)) {
        const br = reportOf(ctx, b.id);
        if (br) out.push(`Your ${b.id} is ${pct(br.utilisation)} loaded on ${ctx.benchmark}${br.utilisation >= 0.999 ? ': it is the limit' : ''}.`);
      }
      return out;
    }),
  },
  {
    key: 'block:router',
    title: 'Router',
    group: 'Blocks',
    summary: 'A switch that lets several blocks share links. Each hop through it adds delay, and it has a traffic limit of its own.',
    what: 'A router joins any number of links. It does no work of its own: it passes memory traffic and dispatch traffic between the blocks linked to it, so a route may run executor, router, cache, memory controller. Its clock limit depends on how many links meet at it, its buffer depth and its arbitration.',
    does: 'It lets many blocks share one link to a distant resource instead of each running its own wire. Every touch that crosses it pays a clock period plus a queueing delay that grows with how loaded the router is, and buffers absorb bursts. Its traffic capacity is its area times its clock.',
    costs: 'Area and power, one clock period of delay per hop plus queueing, and a lower clock if it has many links, deep buffers or priority arbitration.',
    limits: 'Past its traffic capacity it throttles everything routed through it. FIFO arbitration lets a stalled packet hold up the ones behind it, which hurts bursty workloads. The simulator treats round-robin and priority arbitration the same for traffic; priority only adds logic delay.',
    params: [
      { name: 'Arbitration', range: 'FIFO, Round robin or Priority; the last two need research', gain: 'Round robin and priority remove FIFO\'s head-of-line blocking.', cost: 'Round robin adds a little logic delay and priority adds more, which can lower the router\'s clock.' },
      { name: 'Buffer depth', range: `${range(1, 32, 'entries per port')}`, gain: 'Deeper buffers absorb bursts of traffic, so a bursty workload sees less queueing.', cost: 'Each entry adds delay and area; the benefit fades once the buffers are deeper than the bursts.' },
      SIZE,
    ],
    tryThis: 'Put one router between a cluster of cores and the cache, link the cores to the router and the router to the cache, then compare a bursty workload such as the Ray tracing benchmark with FIFO and with Round robin.',
    seeAlso: ['arb:fifo', 'arb:roundrobin', 'arb:priority', 'link', 'bottleneck:saturated:router'],
    needs: needsOf('block:router'),
    illustrate: { stage: 'two-cores', highlight: [] },
    live: live((ctx) => {
      if (!ctx.design) return [];
      const rs = ctx.design.blocks.filter((b) => b.kind === 'router');
      if (rs.length === 0) return ['Your latest design has no routers: every link is a direct wire between two blocks.'];
      return rs.slice(0, 4).map((b) => {
        const br = reportOf(ctx, b.id);
        const base = `Your ${b.id} uses ${b.arbitration} arbitration with ${b.bufferDepth} buffer entries`;
        return br ? `${base} and is ${pct(br.utilisation)} loaded on ${ctx.benchmark}.` : `${base}.`;
      });
    }),
  },
  {
    key: 'block:scheduler',
    title: 'Scheduler',
    group: 'Blocks',
    summary: 'Hands tasks to the executors. Every executor must be linked to one; smarter policies balance better and cost more logic.',
    what: 'The scheduler is dispatch logic. A workload arrives as tasks, and the scheduler assigns each task to an executor linked to it, directly or through routers. Its policy sets how well it matches work to hardware and balances bursts; its queue depth sets how well it smooths bursts.',
    does: 'Each task makes a round trip between an executor and the scheduler, and every executor waits for it. The policy decides how well work lands on the hardware that suits it, how evenly bursts spread, and how good the worst-case frame time is. A deeper queue smooths bursts further.',
    costs: 'Area. A smarter policy needs more capacity units to dispatch one task per cycle and has a slower clock limit (see the policy entries). A deeper queue slows the dispatch loop slightly.',
    limits: 'Its dispatch rate is its area times its clock, divided by the units one task needs; tasks that are small and many can exceed it. An executor with no route to a scheduler never receives work. With one executor and no fixed hardware, a smarter policy has little to improve.',
    params: [
      { name: 'Policy', range: `${list(['Static', 'Round robin', 'Work stealing', 'Deadline', 'Tiled'], 'or')}; the policies beyond the first two need research`, gain: 'Better matching of work to hardware, better balance under bursts, better worst-case latency, depending on the policy.', cost: 'More logic area per task dispatched and a slower dispatch loop; see each policy entry.' },
      { name: 'Queue depth', range: `${range(4, 256, 'entries')}, in steps of 4`, gain: `Smooths bursts: a queue of 4 gives a policy ${pct(queueHelp(4))} of its balance and a queue of 256 ${pct(queueHelp(256))}.`, cost: 'A slightly slower dispatch loop.' },
      SIZE,
    ],
    tryThis: 'Run the Ray tracing benchmark (bursty, small tasks) on the reference design with the Static policy, then Round robin, then Work stealing if you have it. Compare the burst-balance and dispatch shares.',
    seeAlso: ['policy:static', 'policy:worksteal', 'concept:dispatch', 'concept:task', 'bottleneck:dispatch'],
    illustrate: { stage: 'two-cores', highlight: ['sched0'] },
    live: live((ctx) => {
      if (!ctx.design) return [];
      return ctx.design.blocks.filter((b) => b.kind === 'scheduler').slice(0, 3).map((b) => {
        const br = reportOf(ctx, b.id);
        const base = `Your ${b.id} uses the ${b.policy} policy with a queue of ${b.queueDepth}`;
        return br ? `${base}; it is ${pct(br.utilisation)} loaded on ${ctx.benchmark} and its logic could clock up to ${num(Number(br.fmaxGHz.toFixed(2)))} GHz.` : `${base}.`;
      });
    }),
  },
  {
    key: 'block:clock',
    title: 'Clock block',
    group: 'Blocks',
    summary: 'A clock source. Every block belongs to the domain of its nearest clock block, and a domain runs at the pace of its slowest block.',
    what: 'The clock block sets the pace for the blocks nearest to it. Its generator technology sets how much skew the clock picks up per cell of distance, how much jitter it has, how much power the clock tree burns and, for clockless logic, how many extra logic levels every stage pays.',
    does: 'Each block belongs to its nearest clock block, measured centre to centre. Compute, fixed, router, scheduler and memory-controller blocks each have a fastest clock; the domain runs at the lowest of them, reduced by the guardband and by any throttling. A target clock can hold it lower still. Links that cross between domains pay a synchronisation delay.',
    costs: 'A small amount of area and power (the clock block itself switches constantly, and every block pays the generator\'s clock-tree power fraction on its own power). Extra clock blocks need research and add crossings between domains.',
    limits: 'A slow block drags its whole domain down with it, and the designer flags it as clock-limited. Distance from the clock block adds skew, so far-off blocks run slower. A target clock can only lower the domain clock, never raise it above what the slowest block allows.',
    params: [
      { name: 'Generator', range: `${list(Object.values(TECH.clocks).map((c) => c.name))}; each beyond ${first(TECH.clocks).name} needs research`, gain: 'Less skew, less clock power or no clock at all, depending on the generator.', cost: 'More clock power, more jitter or slower stages; see the clock entries.' },
      { name: 'Run at fastest safe clock', range: 'On or off', gain: 'When on, the domain runs as fast as its slowest block and the guardband allow.', cost: 'The highest clock is also the hottest and the shortest-lived.' },
      { name: 'Target clock', range: '0.05 to 6 GHz', gain: 'Holds the domain below its fastest safe clock, for lower power and heat.', cost: 'It can only lower the clock; asking for more than the blocks can reach has no effect.' },
      SIZE,
    ],
    tryThis: 'Select the clock block and read which block limits its domain in the Issues list. Drop that block\'s pipeline depth or move the clock closer and watch the domain clock rise.',
    seeAlso: ['concept:clock-domain', 'pkg:guardband', 'clock:htree', 'concept:thermal-throttling', 'block:power'],
    illustrate: { stage: 'two-cores', highlight: ['clk0'] },
    live: live((ctx) => {
      const r = validReport(ctx);
      if (!r || !ctx.design) return [];
      const out: string[] = [];
      for (const c of ctx.design.blocks.filter((b) => b.kind === 'clock').slice(0, 3)) {
        const members = r.blocks.filter((b) => b.clockDomain === c.id && b.fmaxGHz > 0);
        if (members.length === 0) continue;
        const slow = members.reduce((a, b) => (b.fmaxGHz < a.fmaxGHz ? b : a));
        out.push(`Your clock domain ${c.id} runs at ${num(Number(r.blocks.find((b) => b.id === c.id)?.clockGHz.toFixed(2) ?? 0))} GHz; its slowest block is ${slow.id}, whose logic could reach ${num(Number(slow.fmaxGHz.toFixed(2)))} GHz before the guardband.`);
      }
      return out;
    }),
  },
  {
    key: 'block:power',
    title: 'Power block',
    group: 'Blocks',
    summary: 'Bumps and regulators for the blocks nearest to it. Its voltage trades speed for heat and wear; distance from it costs voltage.',
    what: 'A power block is where current enters the die. Each block draws from its nearest power block, which sets the supply voltage it aims for. Blocks with the same voltage share one supply grid; current crossing the grid loses voltage to its resistance, and the board regulator\'s phases set how stiff the source is.',
    does: 'A higher voltage speeds up logic, which raises the clocks of the blocks it feeds, but switching power rises with the square of the voltage and leakage with it too. The voltage each block really gets is the set voltage minus the droop from current flowing across the grid.',
    costs: `Area (the power block itself leaks at a fraction of ordinary logic), and a higher voltage costs heat, power and block life. Extra power blocks at different voltages need research and use area.`,
    limits: `The voltage is limited to the process node's range. Current density in the grid is a wear mechanism. Blocks far from a power block see a lower voltage than the one you set, so a block can be slower than its settings suggest.`,
    params: [
      { name: 'Supply voltage', range: `from the node's minimum to its maximum, in steps of 0.01 V: ${nodes.length ? `${n0.name} allows ${n0.vMin} to ${n0.vMax} V (nominal ${n0.vNominal})` : ''}, ${nodes[nodes.length - 1].name} allows ${nodes[nodes.length - 1].vMin} to ${nodes[nodes.length - 1].vMax} V (nominal ${nodes[nodes.length - 1].vNominal})`, gain: 'Faster gates, so a higher clock.', cost: 'Power grows with the square of the voltage, leakage rises, the chip heats and wears faster, and throttling takes the speed back.' },
      SIZE,
    ],
    tryThis: 'Raise the supply voltage a little at a time and run the same benchmark after each step. Note where the clock stops rising because the chip is throttling.',
    seeAlso: ['concept:voltage', 'concept:power-rail', 'concept:leakage', 'pkg:vrm', 'concept:thermal-throttling'],
    needs: needsOf('multi:power'),
    illustrate: { stage: 'two-cores', highlight: ['pwr0'] },
    live: live((ctx) => {
      const r = validReport(ctx);
      if (!r || !ctx.design) return [];
      const out: string[] = [];
      for (const p of ctx.design.blocks.filter((b) => b.kind === 'power').slice(0, 3)) {
        const fed = r.blocks.filter((b) => b.powerDomain === p.id && b.kind !== 'power');
        if (fed.length === 0) continue;
        const low = Math.min(...fed.map((b) => b.voltage));
        const watts = fed.reduce((s, b) => s + b.dynamicW + b.leakageW, 0);
        out.push(`Your ${p.id} is set to ${p.voltage.toFixed(2)} V; the blocks it feeds see ${low.toFixed(2)} V at the worst point and draw ${sig(watts)} W between them.`);
      }
      return out;
    }),
  },
];

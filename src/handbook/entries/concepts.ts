/** Concepts: the ideas behind the numbers. */
import { describeFeature } from '../../game/allowed';
import { RESEARCH, STARTING_FEATURES } from '../../game/research';
import { NODE_ORDER, TECH } from '../../sim/catalog';
import { MODEL } from '../../sim/evaluate';
import { manufacture } from '../../sim/manufacturing';
import { starterDesign } from '../../sim/presets';
import { reliability } from '../../sim/reliability';
import { WORKLOADS } from '../../sim/workloads';
import { PRECISIONS } from '../../sim/types';
import { LIBRARY } from '../../workloads';
import { relativeTolerance } from '../../workloads/precision';
import type { Entry } from '../types';
import { layoutOf, list, live, num, pct, rate, sig, startCap, validReport } from './util';

const nFirst = TECH.nodes[NODE_ORDER[0]];
const nLast = TECH.nodes[NODE_ORDER[NODE_ORDER.length - 1]];
const families = [...new Set(LIBRARY.map((w) => w.family))];

/** Relative gate delay at supply v against nominal, as the timing model computes it. */
const gateSlow = (n: typeof nFirst, v: number) => v / Math.pow(v - n.vth, 1.3) / (n.vNominal / Math.pow(n.vNominal - n.vth, 1.3));

const STARTER = starterDesign();
const STARTER_NODE = TECH.nodes[STARTER.pkg.node];
const sm = manufacture({ design: STARTER, tech: TECH, fmaxGHz: 1, seed: 1 });

const rel = (peak: number, mean: number, jRatio: number, vRatio: number, gb: number, throttle: number) =>
  reliability({ node: STARTER_NODE, peakTempC: peak, meanTempC: mean, peakCurrentDensity: jRatio * STARTER_NODE.emLimitAPerCell, maxVoltage: vRatio * STARTER_NODE.vNominal, guardband: gb, throttle });
const relSane = rel(80, 65, 0.5, 1, 0.1, 0);
const relHot = rel(105, 90, 1, 1.15, 0.1, 0);

const widthFactor = (r: number) => Math.pow(1 + Math.pow(r, 4), -0.25);

export const CONCEPTS: Entry[] = [
  {
    key: 'concept:workload',
    title: 'Workload',
    group: 'Concepts',
    summary: 'A real computation the bench runs and checks. What it did while running, not how long your computer took, tells the simulator how your chip would do.',
    what: `The library has ${LIBRARY.length} workloads in ${families.length} families (${list(families)}). Each really computes its result on typed arrays, in the numeric format you pick, and the result is checked against a double-precision reference. While it runs it reports what it did: how many operations of each class, which memory it touched and in what order, how many branches and how unpredictable, how many independent tasks, how many operations had to run in order, and how much parallelism lies inside a task.`,
    does: `Those reports become the descriptor the simulator uses: the operation mix, memory touches per operation, working set size and a measured miss curve, the share of streamed accesses, operations per task, the parallel width, the serial fraction, ILP, branch rate and entropy. The time your own computer took is never used. The seven market benchmarks are fixed configurations of library workloads with a scoring scale added.`,
    costs: 'Nothing on your chip; but large problem sizes are checked and traced at a reduced size, and counted exactly for the full size (the bench notes say when).',
    limits: 'A chip that is fast on one workload may be slow on another, because the descriptors differ: a matrix multiply and a ray tracer ask for different operations and treat memory in opposite ways. The correctness check decides whether a run counts; it never decides speed.',
    tryThis: 'Run Matrix multiply and then Pointer chase on the same design and compare the operation mix, working set and tasks shown for each on the bench.',
    seeAlso: ['concept:score', 'concept:correctness', 'concept:miss-curve', 'workload:matmul', 'op:vec'],
  },
  {
    key: 'concept:clock-domain',
    title: 'Clock domain',
    group: 'Concepts',
    summary: 'Each block belongs to its nearest clock block. A domain runs at the pace of its slowest timed block, less the guardband and any throttling.',
    what: 'The blocks nearest one clock block, measured centre to centre, form that clock block\'s domain. Each compute, fixed, router, scheduler and memory-controller block has a fastest clock that comes from its logic depth, its size and its distance from the clock block. Caches and the clock and power blocks themselves are not timed: they run at the domain clock.',
    does: 'The domain clock is the lowest fastest-clock of its timed blocks, times one minus the guardband, times the throttle scale, capped by the clock block\'s target if it has one. A domain with no timed block runs at the slowest real clock in the design. Links that join two blocks in different domains add a crossing delay of one and a half periods of the slower side.',
    costs: 'More than one clock block needs research, and every domain boundary costs a crossing delay on the links that cross it.',
    limits: 'One slow block holds its whole domain back; the designer names it in a clock-limited warning. Splitting the die into domains lets a slow block stop dragging a fast cluster, at the price of the crossings.',
    tryThis: 'Select a clock block, read its limiting block in the Issues list, and shorten that block\'s pipeline depth or move it nearer. Watch the domain clock rise.',
    seeAlso: ['block:clock', 'pkg:guardband', 'concept:pipeline-depth', 'concept:thermal-throttling', 'link'],
  },
  {
    key: 'concept:power-rail',
    title: 'Power rail',
    group: 'Concepts',
    summary: 'Each block draws from its nearest power block. Power blocks with the same voltage share one supply grid, and current crossing the grid loses voltage.',
    what: 'A rail is a group of power blocks set to the same voltage. Every block draws from its nearest power block, and so belongs to that block\'s rail. The die\'s grid of resistive links carries current from the power blocks to the blocks that use it; each rail has its own grid solution and its own share of the board regulator\'s phases.',
    does: 'The voltage a block sees is the lowest on any of its cells after droop. Droop grows with the current drawn, the distance from the power block and the resistance of the node\'s grid, and falls with more regulator phases. A lower voltage than the one you set makes the block slower and cooler.',
    costs: 'Extra rails at different voltages need research and extra power blocks, which take area. The power lost in the grid and regulators is counted in board power.',
    limits: 'Current density in the grid is also a wear mechanism: the largest current through any edge, compared with the node\'s limit, drives electromigration.',
    tryThis: 'Switch the overlay to Voltage and move the power block to the far side of the die. See which blocks lose the most.',
    seeAlso: ['block:power', 'pkg:vrm', 'concept:voltage', 'concept:reliability'],
  },
  {
    key: 'concept:cache-hierarchy',
    title: 'Cache hierarchy',
    group: 'Concepts',
    summary: 'Whatever caches lie on an executor\'s route to memory, in that order, are its hierarchy. A touch tries each in turn.',
    what: 'There are no cache levels to declare. An executor\'s memory route runs through the link graph to a memory controller; the caches on the route, counted from the executor, are its L1, L2 and so on. Two executors may have different hierarchies, and a cache may be on several routes.',
    does: 'A touch pays the trip to each cache it reaches and the cache\'s lookup time, hit or miss, then goes on if it missed. How many miss at each level comes from the workload\'s miss curve at that level\'s effective capacity; each deeper level adds part of its capacity to what the levels before it hold. What gets past the last cache pays the memory\'s latency. Streams fetch one line per line\'s worth of touches, and prefetching hides most of their latency.',
    costs: 'Every level adds area, leakage, and a hop on every touch that reaches it, including the ones that miss.',
    limits: 'A level that is too small to matter only adds delay. Caches that are not on a route are never used. A shared cache gives each executor only a share of its capacity.',
    tryThis: 'Add a second, bigger cache behind the first on the memory route and run Matrix multiply at a size that overflows the first. Watch the hit rate of each cache.',
    seeAlso: ['block:cache', 'concept:miss-curve', 'concept:routes', 'bottleneck:memory-latency', 'pkg:redundancy'],
    live: live((ctx) => {
      const L = layoutOf(ctx);
      if (!L || !ctx.design) return [];
      const r = validReport(ctx);
      const out: string[] = [];
      for (const e of L.executors.slice(0, 4)) {
        const route = L.memRoute[e];
        if (!route) {
          out.push(`Your ${L.blocks[e].id} has no route to memory, so it sits idle.`);
          continue;
        }
        let lv = 0;
        const parts = route.nodes.map((n) => {
          const b = L.blocks[n];
          if (b.kind === 'cache') {
            lv++;
            const br = r?.blocks.find((x) => x.id === b.id);
            return `${b.id} (L${lv}${br && br.hitRate !== undefined ? `, hits ${pct(br.hitRate)}` : ''})`;
          }
          return b.id;
        });
        out.push(`Your ${L.blocks[e].id} reaches memory through ${lv === 0 ? 'no cache at all' : `${lv} cache level${lv > 1 ? 's' : ''}`}: ${[L.blocks[e].id, ...parts].join(' to ')}.`);
      }
      return out;
    }),
  },
  {
    key: 'concept:miss-curve',
    title: 'Miss curve',
    group: 'Concepts',
    summary: 'For each workload, how often a random touch would miss in a cache of each size, measured from its own access trace.',
    what: 'While a workload runs on the bench, the order in which it touches memory is recorded. From that trace the bench works out, for a cache of every power-of-two size, the share of touches that would miss it if it always kept the most recently used lines. That table is the workload\'s miss curve.',
    does: 'The simulator reads the curve at the effective capacity of a cache for the executor in question, interpolating in log size. Below the smallest measured size the miss rate heads to certain miss; above the largest it stays at the last value. A cache whose marker is far up the drop in the curve helps a lot; one beyond the last step adds nothing more.',
    costs: 'Reading it costs nothing; the cost is in the cache you build to move along it.',
    limits: 'The effective capacity is less than the stored capacity: it shrinks with shared use, with few ways, and with lines longer than 64 bytes. The working set can shrink too, with locality reordering and tiled scheduling. Streams do not follow the curve; they are amortised by line size.',
    tryThis: 'On the bench, open the Memory panel for Matrix multiply and change the tile size: the curve moves, and so does where your cache\'s marker sits on it.',
    seeAlso: ['block:cache', 'concept:cache-hierarchy', 'sw:locality', 'policy:tiled', 'workload:matmul'],
  },
  {
    key: 'concept:peak-vs-achieved',
    title: 'Peak against achieved',
    group: 'Concepts',
    summary: 'Peak is what the execution hardware could do at its clock with every stall removed. Achieved is what it does. The gap is where design work is.',
    what: 'Every bench result carries two throughputs, in operations per second. The theoretical peak keeps the same lanes and clocks (before any throttling), removes every stall and contention, and assumes the work is split between unit kinds in the best possible way. Achieved is the throughput the chip actually delivers after stalls, imperfect allocation, bursts, contention, throttling and the serial part.',
    does: 'The bottleneck list says where the gap went. Its shares are measured on different bases (lane time, throughput lost, frame time), so they do not add up to the gap and may overlap. Only causes above 2% are listed.',
    costs: 'Raising the peak costs area, power and heat. It pays only if the chip is already achieving most of the peak.',
    limits: 'Peak ignores memory and dispatch entirely, so on a workload that is mostly stalls it is a poor guide to speed. A chip at 90% of a low peak is still slow.',
    tryThis: 'Run Matrix multiply on Stage 1 and Stage 2 of the first-GPU chapter. The peak stays the same; the achieved number moves.',
    seeAlso: ['bottleneck:memory-latency', 'bottleneck:allocation', 'concept:serial-fraction', 'concept:parallel-width', 'concept:thermal-throttling'],
    live: live((ctx) => {
      const r = validReport(ctx);
      if (!r || r.peakOpsPerSec <= 0 || r.opsPerSec <= 0) return [];
      const top = r.bottlenecks[0];
      const share = Math.min(1, r.opsPerSec / r.peakOpsPerSec);
      return [
        `On ${ctx.benchmark} your design delivers ${rate(r.opsPerSec)}ops/s of a theoretical ${rate(r.peakOpsPerSec)}ops/s: ${pct(share)} of its peak.`,
        top ? `The biggest cause the simulator names is: ${top.label.replace(/\.$/, '')} (${pct(top.share)}).` : 'The simulator names no cause above 2%.',
      ];
    }),
  },
  {
    key: 'concept:serial-fraction',
    title: 'Serial fraction',
    group: 'Concepts',
    summary: 'The share of a workload that has to run in order on one lane. No number of extra lanes speeds it up.',
    what: 'Some operations depend on the one before: a running total, a pointer that has to be loaded before the next can be found, the last step of a reduction. The workload reports how many operations of the total have to go in order. That share is its serial fraction.',
    does: 'The time per run is the serial operations divided by the best single lane\'s rate, plus the parallel operations divided by the whole chip\'s rate. The single-lane rate comes from the fastest compute block: its clock, its lane\'s issue width and the unit kinds it has (only those holding at least 5% of its area count), reduced by the same memory and branch stalls as anything else.',
    costs: 'A fast single lane means a high clock and a wide, deep lane in one block, which costs area and power that parallel hardware could have used.',
    limits: 'Only compute blocks can run it; fixed-function blocks cannot, and a design with no compute block at all reports a time of zero. More lanes and more cores do not touch it. Pointer chase is almost entirely serial.',
    tryThis: 'Run Pointer chase on a design with one core and on one with two: the second core gains nothing. Then raise one core\'s issue width and see the time move.',
    seeAlso: ['bottleneck:serial', 'concept:issue-width', 'concept:parallel-width', 'workload:pointerChase', 'block:compute'],
  },
  {
    key: 'concept:parallel-width',
    title: 'Parallel width',
    group: 'Concepts',
    summary: 'How many independent tasks a workload offers at once. Lanes beyond that number have nothing to do.',
    what: 'The workload reports how many tasks exist that do not depend on each other. That is its parallel width. The simulator compares it with the total number of lanes on the chip.',
    does: `Throughput is scaled by one over the fourth root of one plus the fourth power of lanes over width. With lanes at ${[0.25, 0.5, 1, 2, 4].map((r) => `${r}x`).join(', ')} the width, the factor is ${[0.25, 0.5, 1, 2, 4].map((r) => sig(widthFactor(r))).join(', ')}. The loss share on the bench is one minus that factor.`,
    costs: 'There is no cost to having too many lanes except the area, power and heat they use for nothing.',
    limits: 'It is a property of the workload and the problem size: a bigger problem or batch often has more tasks (the bench has sweeps for this). A workload with a width of one, such as Pointer chase, cannot use more than one lane.',
    tryThis: 'Run Matrix multiply at size 64 and at size 256 on the same design. Compare the parallel-width share on the Why panel.',
    seeAlso: ['bottleneck:parallel-width', 'concept:task', 'concept:serial-fraction', 'concept:issue-width', 'workload:matmul'],
  },
  {
    key: 'concept:thermal-throttling',
    title: 'Thermal throttling',
    group: 'Concepts',
    summary: `At ${MODEL.tjMax} C the chip slows its clock until it is safe. A design that throttles has paid for speed it cannot use.`,
    what: `The thermal model solves the heat in every cell of the die against the cooler. If the hottest spot is above ${MODEL.tjMax} C, the simulator lowers every domain clock, and repeats until the temperature, the power and the clock settle together. A workload with a board power limit throttles in the same way when power exceeds it.`,
    does: 'Lowering the clock lowers dynamic power and therefore heat. Leakage depends on temperature, so a cooler chip also leaks less. What the loop cannot throttle away is paid as a further penalty at the end. Throttling also makes worst-case frame times longer and shortens the life of the chip.',
    costs: 'Lost speed: the throttle share is the fraction of clock given up. A hot chip also wears out sooner.',
    limits: 'A better cooler, a lower supply voltage, spreading hot blocks apart or a more efficient node reduce it. If leakage heats the chip faster than the cooler can remove it (above 200 C), the design is rejected as thermal runaway.',
    tryThis: 'Raise the supply voltage in steps and run the same benchmark each time, noting the Temp and Throttle readouts: past a point more voltage buys less clock.',
    seeAlso: ['pkg:cooler', 'concept:leakage', 'concept:voltage', 'bottleneck:thermal', 'bottleneck:power-cap'],
    live: live((ctx) => {
      const r = validReport(ctx);
      if (!r) return [];
      const hot = r.blocks.length ? r.blocks.reduce((a, b) => (b.tempC > a.tempC ? b : a)) : null;
      const out = [`Your hottest spot is ${num(Number(r.peakTempC.toFixed(0)))} C${hot ? `, in ${hot.id}` : ''}; throttling starts at ${MODEL.tjMax} C.`];
      out.push(r.throttle > 0.005 ? `Your design is giving up ${pct(r.throttle, 1)} of its clock to throttling on ${ctx.benchmark}.` : `Your design is not throttling on ${ctx.benchmark}.`);
      return out;
    }),
  },
  {
    key: 'concept:leakage',
    title: 'Leakage',
    group: 'Concepts',
    summary: 'The power a transistor wastes just by being on. It grows with area, voltage and, steeply, with temperature, so heat feeds itself.',
    what: `Every block leaks power in proportion to its capacity (area times node density), to the square of its supply voltage relative to nominal, and to a factor that doubles for every ${sig(nFirst.leakDoublingC)} C of heating. The factor is set by the node, by the cell type for caches, and is low for power blocks.`,
    does: 'Leakage is added to dynamic power as heat in the block\'s cells. More heat makes the chip hotter and leak more, and the simulator solves that loop with the rest. Idle chips still burn it. Leakage per cell varies a lot between nodes: it rises to a peak in the middle of the node list, falls with the 16 nm step, then creeps back up.',
    costs: 'Power and heat that do no work, and a hotter chip that wears faster.',
    limits: 'Cooling, lower voltage and cells that leak little (the magnetic and embedded-DRAM cache cells) reduce it. It can run away: if the heat from leakage is more than the cooler can remove, the design is rejected.',
    tryThis: 'Compare the leakage of the same design on two nodes, and then with a stronger cooler: the Live panel of a block shows its power at the current temperature.',
    seeAlso: ['pkg:node', 'pkg:cooler', 'concept:voltage', 'cell:sttram', 'concept:thermal-throttling'],
  },
  {
    key: 'concept:voltage',
    title: 'Voltage',
    group: 'Concepts',
    summary: 'Higher voltage makes gates faster, but switching power rises with its square, leakage rises, and the chip wears out sooner.',
    what: `Each power block sets a supply voltage within the node's range (${nFirst.name}: ${nFirst.vMin} to ${nFirst.vMax} V; ${nLast.name}: ${nLast.vMin} to ${nLast.vMax} V). The delay of a gate depends on how far the supply is above the node's threshold voltage: it falls as voltage rises and grows sharply near the threshold.`,
    does: `On ${nFirst.name}, raising the supply from nominal (${nFirst.vNominal} V) to its maximum (${nFirst.vMax} V) makes gates ${sig(gateSlow(nFirst, nFirst.vNominal) / gateSlow(nFirst, nFirst.vMax))}x faster, and lowering it to the minimum (${nFirst.vMin} V) makes them ${sig(gateSlow(nFirst, nFirst.vMin))}x slower. At the same clock, switching power follows the voltage squared, so the same two moves change it by ${sig((nFirst.vMax / nFirst.vNominal) ** 2)}x and ${sig((nFirst.vMin / nFirst.vNominal) ** 2)}x.`,
    costs: 'Power, heat, leakage and wear: the oxide wear rate grows exponentially with the overdrive above nominal.',
    limits: 'The speed gain is limited by what throttling takes back and by droop in the grid. Memory latency is fixed in nanoseconds and does not improve with voltage.',
    tryThis: 'Raise one power block\'s voltage in small steps on the reference design and watch clock, power and temperature on every run.',
    seeAlso: ['block:power', 'concept:power-rail', 'concept:leakage', 'concept:thermal-throttling', 'concept:reliability'],
  },
  {
    key: 'concept:yield',
    title: 'Yield',
    group: 'Concepts',
    summary: 'The share of dies on a wafer that work and meet speed. It sets what a good die costs and falls fast with die area.',
    what: 'A wafer holds a number of dies set by its usable area and the die area, less a loss at the edge. Some dies catch a killer defect: the chance depends on defects per cell, and on the defect-critical area of the design, where logic counts fully, clock and power blocks less, empty die lightly and cache cells by their cell type, less any repair from redundancy. Of the defect-free dies, some are too slow for the speed you ship at: that is speed yield.',
    does: `Cost per good die is the wafer cost over the good dies per wafer. For the reference chip on ${STARTER_NODE.name}: ${sm.diesPerWafer} dies per wafer, ${pct(sm.defectYield, 1)} free of killer defects, ${pct(sm.speedYield, 1)} of those meeting speed, so ${pct(sm.yield, 1)} overall, and a silicon cost of ${sig(sm.dieCost)} dollars per good die.`,
    costs: 'Each lost die makes the good ones dearer. A tape-out whose yield is under 0.1% is refused.',
    limits: 'Defects scale with area, so a big die loses most. Speed variation widens with die area. A guardband, cache redundancy and a smaller die buy yield back.',
    tryThis: 'Grow the die and watch the yield and unit cost readouts, then raise the guardband and watch speed yield recover.',
    seeAlso: ['pkg:die-size', 'pkg:guardband', 'pkg:redundancy', 'concept:tape-out', 'pkg:node'],
  },
  {
    key: 'concept:reliability',
    title: 'Reliability',
    group: 'Concepts',
    summary: 'Three wear-out mechanisms compete to kill a chip: electromigration, thermal cycling and oxide wear. Together they set life and warranty returns.',
    what: 'Electromigration is wear from current density in the power grid compared with the node\'s limit, much worse when hot. Thermal cycling is wear from the swing between an idle chip at 40 C and its peak temperature, worse when the chip throttles. Oxide wear comes from supply voltage above nominal and from a high mean temperature, and is lower when the guardband is higher.',
    does: `The three rates add up to a mean time to failure, capped at 100 years, and a Weibull life distribution gives the share failing within a three-year warranty. For a sane chip on ${STARTER_NODE.name} (80 C peak, 65 C mean, half the current limit, nominal voltage, 10% guardband): ${num(Number(relSane.mttfYears.toFixed(0)))} years and ${pct(relSane.warrantyFailureRate, 1)} warranty failures. For a hot one (105 C, 90 C mean, the full current limit, 15% over voltage): ${num(Number(relHot.mttfYears.toFixed(1)))} years and ${pct(relHot.warrantyFailureRate)}.`,
    costs: 'Warranty returns count against a product with buyers, in proportion to how much their segment cares about reliability.',
    limits: 'The mechanism that dominates tells what to fix: cooling for thermal cycling and heat, more power blocks or phases for current density, lower voltage or more guardband for oxide wear.',
    tryThis: 'Lower the guardband to zero and raise the voltage on a sound design: the warranty readout rises sharply.',
    seeAlso: ['pkg:guardband', 'concept:voltage', 'concept:thermal-throttling', 'pkg:vrm', 'concept:yield'],
  },
  {
    key: 'concept:correctness',
    title: 'Correctness',
    group: 'Concepts',
    summary: 'A result only counts if the computation was right. The bench checks every output against a double-precision reference.',
    what: `Every library workload really computes its answer, in the format you pick, with values rounded or quantised to that format. The answer is then compared with a plain double-precision implementation of the same task, element by element, with a tolerance that depends on the format: for one term, ${PRECISIONS.map((p) => `${p} ${relativeTolerance(p).toExponential(1)}`).join(', ')}, relative to the largest value in the reference; the tolerance loosens with the number of rounded terms in each result.`,
    does: 'A run that is within tolerance is valid. One that is outside it, or has values that are not finite, is marked as failing and is not a result, however fast the simulator says it would be. Large problems are verified at a reduced size and the bench says so.',
    costs: 'Nothing on your chip; the cost is that a narrow format can be fast and wrong.',
    limits: 'The check is on the computation, not on the hardware design: it is the same for every design. The speed comes only from the simulator.',
    tryThis: 'Run Matrix multiply in INT4 and see whether it passes; then try INT8 and FP16.',
    seeAlso: ['concept:numeric-formats', 'concept:workload', 'format:fp16', 'format:int8', 'format:int4'],
  },
  {
    key: 'concept:research',
    title: 'Research',
    group: 'Concepts',
    summary: 'Research never makes a chip faster by itself. It unlocks options, each with its own cost.',
    what: `The research tree has ${RESEARCH.length} items. Each costs research points, has prerequisites and an earliest month, and unlocks features: process nodes, memory types, coolers, cache cells, clock generators, block kinds, fixed-function functions, scheduler policies, router arbitration, link media, software options and higher limits on die size, pipeline depth, issue width, cache ways, regulator phases, link lanes and block count.`,
    does: `At the start you can use: ${STARTING_FEATURES.map((f) => describeFeature(f)).join('; ')}. The designer marks locked choices, and a design that uses something you have not researched cannot be taped out.`,
    costs: 'Researchers cost salary every month, and research points take time.',
    limits: `Every unlock carries a real downside (the research descriptions say which). Starting limits are die ${startCap('die')}, depth ${startCap('depth')}, issue ${startCap('issue')}, ${startCap('assoc')}-way caches, ${startCap('vrm')} phases, ${startCap('lanes')} lanes and ${startCap('blocks')} blocks.`,
    tryThis: 'Open the research terminal in the research nook and read what the first available items unlock and what they cost you.',
    seeAlso: ['concept:tape-out', 'block:router', 'block:fixed', 'pkg:node', 'concept:driver-maturity'],
  },
  {
    key: 'concept:tape-out',
    title: 'Tape-out',
    group: 'Concepts',
    summary: 'Ordering the masks for a saved design. It costs money, takes months, and fixes the design\'s scores.',
    what: 'To tape out, a saved design must use only researched features, be a valid layout, and have a yield above 0.1%. You pay the mask set, which is the node\'s mask cost grown with the die area, and the company must be able to afford it. Silicon comes back after a number of months that falls as you hire more engineers.',
    does: 'The design\'s scores on every market benchmark, its power, temperature, warranty failure rate, compatibility, yield and unit cost are worked out at tape-out, with the software budget and driver maturity of that day, and stay with the product. After the silicon returns you launch it with a price and a monthly build, and it goes on sale.',
    costs: 'The mask set, which is a one-off cost, plus salaries while you wait for silicon.',
    limits: 'You cannot change a design after tape-out; a new design is a new tape-out. Price and production can be changed later.',
    tryThis: 'Read the Tape-out readout in the designer\'s stats while you change the die size and the node.',
    seeAlso: ['concept:yield', 'concept:score', 'concept:research', 'pkg:die-size', 'concept:driver-maturity'],
  },
  {
    key: 'concept:score',
    title: 'Score',
    group: 'Concepts',
    summary: 'A market benchmark score is 1000 times the rate at which a chip completes a run, over a reference rate, blended with its worst-case frame time.',
    what: `The unit of a benchmark is one run (a frame, a multiply, an image). The chip's rate is runs per second, the reciprocal of its time per run. Its worst-case frame time is the median time scaled up by a jitter that grows with burstiness, with a weak scheduler's tail protection, with load, with throttling and with batching. A benchmark's latency weight, from 0 to 1, says how much the worst-case frame time counts: the effective rate is the reciprocal of the blend of the time per run and the worst-case time, weighted by it.`,
    does: `Score is 1000 times the effective rate over the benchmark's reference rate: running at the reference rate scores 1000. ${WORKLOADS.map((w) => `${w.name} (${w.id}) has reference ${sig(w.refFps)} runs a second and latency weight ${w.latencyWeight}${w.powerCapW !== null ? ` under a ${w.powerCapW} W board limit` : ''}`).join('; ')}. Efficiency is the score per watt of board power.`,
    costs: 'Nothing: the score is what the chip delivers. A chip that throttles or has bursts that its scheduler cannot smooth loses on benchmarks with a high latency weight.',
    limits: 'A benchmark with latency weight 0 is pure throughput; one near 1 is almost all about the worst case. The scores of the seven market benchmarks are what buyers compare.',
    tryThis: 'Compare Static and Deadline schedulers on Twitch Arena (latency weight 0.9) and on Tensor Grind (latency weight 0).',
    seeAlso: ['concept:workload', 'policy:deadline', 'concept:peak-vs-achieved', 'concept:tape-out', 'bottleneck:burst-balance'],
  },
];

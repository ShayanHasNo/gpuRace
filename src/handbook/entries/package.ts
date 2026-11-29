/** Package and board settings: node, memory, cooler, regulator, margin, redundancy, die size. */
import { COOLER_ORDER, MEMORY_ORDER, NODE_ORDER, TECH } from '../../sim/catalog';
import { MODEL } from '../../sim/evaluate';
import { manufacture } from '../../sim/manufacturing';
import { starterDesign } from '../../sim/presets';
import type { GpuDesign, PackageConfig } from '../../sim/types';
import type { Entry } from '../types';
import { live, needsOf, num, pct, sig, startCap, unlockedBy, validReport } from './util';

const nodes = NODE_ORDER.map((id) => TECH.nodes[id]);
const n0 = nodes[0];
const nLast = nodes[nodes.length - 1];

/** The starter chip with one package setting changed, for generated "for example" numbers. */
function sample(patch: Partial<PackageConfig>, die?: number): GpuDesign {
  const d = starterDesign();
  d.pkg = { ...d.pkg, ...patch };
  if (die) {
    d.dieW = die;
    d.dieH = die;
  }
  return d;
}
const mfg = (d: GpuDesign) => manufacture({ design: d, tech: TECH, fmaxGHz: 1, seed: 1 });

const guardSamples = [0, 0.05, 0.1, 0.2].map((g) => ({ g, y: mfg(sample({ guardband: g })).speedYield }));
const redSamples = [0, 0.05, 0.1, 0.2].map((r) => ({ r, y: mfg(sample({ cacheRedundancy: r })).defectYield }));
const dieSamples = [10, 14, 20, 32].map((s) => {
  const m = mfg(sample({}, s));
  return { s, dies: m.diesPerWafer, y: m.defectYield };
});

export const PACKAGE: Entry[] = [
  {
    key: 'pkg:node',
    title: 'Process node',
    group: 'Package',
    summary: 'The manufacturing process. A newer node packs more logic per cell and switches faster and cheaper, but costs more and has different defect and leakage behaviour.',
    what: `The node sets what a cell of die is worth. From ${n0.name} to ${nLast.name}, the logic capacity of a cell rises from ${n0.density} to ${nLast.density} units, the delay of one logic gate falls from ${n0.gateDelayPs} to ${nLast.gateDelayPs} ps, and the switching energy per capacity unit falls from ${n0.switchNjPerUnit} to ${nLast.switchNjPerUnit} nJ. It also sets the supply voltage range, wire delay, routing capacity, defect and speed-variation figures, and wafer and mask prices.`,
    does: 'Everything on the die gets more capable at a given area: more lanes, more cache, a faster clock for the same logic. A change of node in the designer rescales the voltage of every power block to the new node\'s nominal voltage.',
    costs: `Mask sets and wafers cost more with each step (a mask set is ${sig(n0.maskCost)} dollars on ${n0.name} and ${sig(nLast.maskCost)} on ${nLast.name}). Killer defects per cell rise from ${n0.defectsPerCell} to ${nLast.defectsPerCell}, die-to-die speed variation grows from ${pct(n0.speedSigma)} to ${pct(nLast.speedSigma)}, and wires stop getting faster and then slow down. Leakage per cell climbs to a peak in the middle of the range, drops with the 16 nm step, then creeps back up.`,
    limits: 'A node is available only once researched, and each one unlocks only itself. A denser node also packs more heat into each cell and draws more current through the same grid, so cooling and power delivery can become the limit.',
    params: [
      { name: 'Process node', range: `${nodes.map((n) => n.name).join(', ')}; you start with ${n0.name}`, gain: 'More logic per cell, faster gates, less energy per switch.', cost: 'Higher wafer and mask cost, more defects per cell, more speed variation, and leakage and wire delay that do not improve in step.' },
    ],
    tryThis: 'Switch the node on the Package tab and look at the die area your design now needs: the same blocks can be placed in a much smaller die. Check the Voltage range readout when you do.',
    seeAlso: ['concept:yield', 'concept:leakage', 'concept:voltage', 'node:n250', 'concept:tape-out'],
    needs: needsOf(...NODE_ORDER.map((id) => `node:${id}`)),
  },
  {
    key: 'pkg:memory',
    title: 'Memory type',
    group: 'Package',
    summary: 'The memory technology on the board sets bandwidth per channel, latency, interface power, how many die-edge cells a channel needs, and price.',
    what: `The memory type fixes the figures of every channel: sustained GB/s, random-access latency, interface watts, the die-edge cells of controller needed per channel, and dollars per channel and per gigabyte. From ${TECH.memories[MEMORY_ORDER[0]].name} to ${TECH.memories[MEMORY_ORDER[MEMORY_ORDER.length - 1]].name}, bandwidth per channel rises from ${TECH.memories[MEMORY_ORDER[0]].gbpsPerChannel} to ${TECH.memories[MEMORY_ORDER[MEMORY_ORDER.length - 1]].gbpsPerChannel} GB/s and latency falls from ${TECH.memories[MEMORY_ORDER[0]].latencyNs} to ${TECH.memories[MEMORY_ORDER[MEMORY_ORDER.length - 1]].latencyNs} ns.`,
    does: 'Every executor\'s memory route ends at a controller, and the controller\'s latency and bandwidth are the memory\'s. Higher bandwidth per channel means fewer channels are needed to feed the lanes. Stacked memory connects through the die face, so its channels come from controller area instead of die edge.',
    costs: 'Each channel draws interface power (more when busy) and costs board money; stacked memory also adds heat over the controller. Faster memory costs more per channel, and is often a larger bill per gigabyte too.',
    limits: 'Only channels that some executor routes to are used, and only as many as the die edge or controller area allows. Latency matters for touches that miss every cache; bandwidth matters for streams. A cache in front of memory cuts the demand on both.',
    params: [
      { name: 'Memory', range: `${MEMORY_ORDER.map((id) => TECH.memories[id].name).join(', ')}; you start with ${TECH.memories[MEMORY_ORDER[0]].name}`, gain: 'More GB/s per channel and lower latency.', cost: 'Higher interface power and channel cost; some types need more die edge per channel or add stack heat.' },
    ],
    tryThis: 'Run Vector add on the reference design, then switch to a faster memory type and run it again. Watch the memory-bandwidth share on the Why panel fall.',
    seeAlso: ['block:memctl', 'pkg:memory-size', 'bottleneck:saturated:memory-bandwidth', 'memory:sdr', 'concept:miss-curve'],
    needs: needsOf(...MEMORY_ORDER.map((id) => `memory:${id}`)),
  },
  {
    key: 'pkg:memory-size',
    title: 'Installed memory',
    group: 'Package',
    summary: 'How much memory is on the board. Too little for a workload\'s working set slows everything; more costs money per gigabyte.',
    what: 'The capacity of the memory chips on the board, in the designer\'s Capacity list. It does not change bandwidth or latency; it only decides whether the workload\'s data fits.',
    does: 'If the workload\'s working set is larger than the installed memory, throughput is scaled down by the square root of installed bytes over working-set bytes, and the memory-capacity bottleneck appears. If it fits, extra memory does nothing for speed.',
    costs: 'Dollars per gigabyte, set by the memory type, in the board cost of every unit sold.',
    limits: 'The slowdown applies only when the working set is larger than the memory; the designer\'s Capacity list runs from 4 MB to 128 GB. Library workloads at their default sizes are small, so this mostly shows with large sizes.',
    params: [
      { name: 'Capacity', range: '4 MB up to 128 GB, in the designer\'s list', gain: 'Lets bigger working sets fit.', cost: 'Board cost per gigabyte, which depends on the memory type.' },
    ],
    tryThis: 'Run Memory copy at a footprint larger than your installed memory and read the memory-capacity share on the Why panel, then add memory and run again.',
    seeAlso: ['pkg:memory', 'bottleneck:memory-capacity', 'workload:memcpy', 'concept:workload'],
  },
  {
    key: 'pkg:cooler',
    title: 'Cooler',
    group: 'Package',
    summary: 'The cooler takes heat from every cell of the die to the air. A bigger die gets more cooling; a cooler past its limit loses effect quickly.',
    what: 'The cooler gives each cell of the die a path to ambient temperature, and the heat spreader helps heat move sideways between cells. Its figures are conduction per cell, extra spreading, the heat in watts it can reject before its conduction collapses, the ambient temperature at the cooler, and its price.',
    does: `Sets how hot the chip runs for the power it burns. Heat in each cell leaves through the cooler and spreads to neighbouring cells, so hot spots are flattened by spreading. Past ${MODEL.tjMax} C the clock is throttled until the chip is safe.`,
    costs: 'Money per unit, and better coolers need research. Higher heat limits mean a pricier cooler.',
    limits: 'If the chip burns more than the cooler\'s rated watts, its cooling conduction is cut by the square of the ratio, so the temperature climbs steeply. Cooling is per cell of die, so a small die is harder to cool at the same power. Leakage grows as the chip heats, so a hot chip burns more power.',
    params: [
      { name: 'Cooler', range: `${COOLER_ORDER.map((id) => TECH.coolers[id].name).join(', ')}; you start with ${TECH.coolers[COOLER_ORDER[0]].name} and ${TECH.coolers[COOLER_ORDER[1]].name}`, gain: 'More conduction per cell, more spreading and a higher watt limit.', cost: 'Higher cost per unit, and research.' },
    ],
    tryThis: 'Switch to the next cooler and run the same benchmark: compare Temp in the Live panel and the thermal share on the Why panel.',
    seeAlso: ['concept:thermal-throttling', 'concept:leakage', 'cooler:passive', 'cooler:alu-fan', 'bottleneck:thermal'],
    needs: needsOf(...COOLER_ORDER.map((id) => `cooler:${id}`)),
    live: live((ctx) => {
      if (!ctx.design) return [];
      const c = TECH.coolers[ctx.design.pkg.cooler];
      if (!c) return [];
      const out = [`Your design uses the ${c.name}, rated to reject ${c.maxWatts} W with an ambient of ${c.ambientC} C.`];
      const r = validReport(ctx);
      if (r) {
        out.push(`On ${ctx.benchmark} it burns ${sig(r.powerW)} W and your hottest spot is ${num(Number(r.peakTempC.toFixed(0)))} C; throttling starts at ${MODEL.tjMax} C.`);
      }
      return out;
    }),
  },
  {
    key: 'pkg:vrm',
    title: 'Regulator phases (VRM)',
    group: 'Package',
    summary: 'The board regulator\'s phases set how stiff the supply is. More phases mean less droop and less loss at high current, and more cost.',
    what: 'The regulator on the board feeds current to the power blocks. Each phase is a parallel path, so more phases lower the resistance of the source and the loss in conversion. With several voltage rails, the phases are shared out among them by how many power blocks each rail has.',
    does: 'The voltage each block actually sees is its power block\'s voltage minus the droop from current flowing across the grid and through the source. Less droop means a higher voltage at the same setting, so faster logic and less lost to the regulator. The power lost in the regulator and grid counts in the chip\'s board power.',
    costs: 'Board cost per phase, so cheap products want few of them.',
    limits: `Only matters when the chip draws a lot of current; a small cool chip sees little gain. The grid inside the die has its own resistance that phases cannot fix; placing power blocks closer helps that. You start with up to ${startCap('vrm')} phases; research opens ${unlockedBy('vrm:').map((f) => f.slice(4)).join(', ')}.`,
    params: [
      { name: 'VRM phases', range: `2 to 24 phases; you start able to use up to ${startCap('vrm')}`, gain: 'Less droop and less regulator loss at high current.', cost: 'Board cost per phase.' },
    ],
    tryThis: 'On a hungry design, switch the overlay to Voltage and raise the phases; compare the lowest voltage on the die.',
    seeAlso: ['block:power', 'concept:power-rail', 'concept:voltage', 'concept:reliability'],
    needs: needsOf(...unlockedBy('vrm:')),
  },
  {
    key: 'pkg:guardband',
    title: 'Timing guardband',
    group: 'Package',
    summary: 'The fraction of speed given up as safety margin. Less margin clocks faster but fails more dies at speed test and shortens life.',
    what: 'The guardband is the share of the fastest safe clock that you do not use. Every clock domain runs at its fastest safe clock times one minus the guardband. In manufacturing, the same margin decides how many working dies are fast enough to ship.',
    does: `Lowering it raises every clock by the same fraction. Raising it makes more dies pass the speed test and slows the oxide wear that ages the chip. On the reference chip, the share of defect-free dies that pass speed test is ${guardSamples.map((s) => `${pct(s.y)} at ${pct(s.g)}`).join(', ')}.`,
    costs: 'A low guardband loses dies at speed test (higher cost per good die), and wears the chip out sooner: the oxide wear rate scales with the inverse of the margin. A high guardband throws away clock speed.',
    limits: 'It cannot go outside 0 to 30%. Speed variation between dies grows with die area and process node, so a big die on a new node needs more guardband for the same yield.',
    params: [
      { name: 'Guardband', range: '0 to 30%, in steps of 1%', gain: 'Lower: a faster clock. Higher: more dies pass speed test and a longer life.', cost: 'Lower: fewer dies pass and wear is faster. Higher: a slower chip.' },
    ],
    tryThis: 'Lower the guardband from 10% to 0% and run the benchmark: the clock rises, and the Package readouts show the yield and warranty failure rate moving the other way.',
    seeAlso: ['concept:yield', 'concept:reliability', 'block:clock', 'concept:tape-out', 'concept:thermal-throttling'],
    live: live((ctx) => {
      if (!ctx.design) return [];
      const g = ctx.design.pkg.guardband;
      const m = mfg(ctx.design);
      return [
        `Your guardband is ${pct(g)}: every clock runs at ${pct(1 - g)} of its fastest safe speed, and ${pct(m.speedYield)} of the defect-free dies would pass speed test.`,
      ];
    }),
  },
  {
    key: 'pkg:redundancy',
    title: 'Cache redundancy',
    group: 'Package',
    summary: 'Spare rows in the caches. They repair defects, which raises yield, and cost a share of every cache\'s capacity.',
    what: 'A fraction of each cache\'s area (0 to 20%) is held as spares. A defect in a cache cell can be repaired by switching to a spare, so cache area stops counting fully as exposed to defects.',
    does: `Cuts the defect-critical area of every cache sharply: the exposed area is multiplied by a factor that falls exponentially with the redundancy. On the reference chip, the share of dies free of killer defects is ${redSamples.map((s) => `${pct(s.y, 1)} at ${pct(s.r)}`).join(', ')}.`,
    costs: 'Every cache loses that fraction of its storage, in every benchmark, whether or not a defect would have happened.',
    limits: 'It only helps cache area, so a chip with little cache gains little. The returns shrink: the first few percent repair most of what can be repaired.',
    params: [
      { name: 'Cache redundancy', range: '0 to 20%, in steps of 1%', gain: 'Higher defect yield, so a lower cost per good die.', cost: 'A smaller effective cache.' },
    ],
    tryThis: 'Set redundancy to 0% and then 10% on a design with a large cache. Compare the cache\'s Capacity in the Live panel with the yield readout.',
    seeAlso: ['block:cache', 'concept:yield', 'cell:sram', 'pkg:die-size'],
  },
  {
    key: 'pkg:die-size',
    title: 'Die size',
    group: 'Package',
    summary: 'The size of the die in cells. A bigger die holds more blocks and has fewer dies per wafer, lower yield and longer wires.',
    what: `The die is a grid of whole cells, up to 32 by 32. You can use up to ${startCap('die')} by ${startCap('die')} at the start; research opens ${unlockedBy('die:').map((f) => f.slice(4)).join(', ')}. Every cell counts for area cost, whether or not a block covers it.`,
    does: `A bigger die holds more blocks and gives the cooler more cells to work through, and leaves room to spread hot blocks. On ${n0.name}, a ${dieSamples.map((s) => `${s.s} by ${s.s} die gives ${s.dies} dies per wafer and ${pct(s.y)} free of killer defects`).join('; a ')}.`,
    costs: 'Fewer dies per wafer, lower defect yield (defects scale with area), wider die-to-die speed variation, more packaging and mask cost, and longer wires and clock distances.',
    limits: 'Defects hit empty die lightly, but they do count, so oversizing the die has a cost. Shrinking the die never deletes blocks; any left outside are flagged invalid.',
    params: [
      { name: 'Die width', range: `4 to 32 cells; you start able to use up to ${startCap('die')}`, gain: 'More room for blocks and more cooling surface.', cost: 'Yield, cost per die, longer wires.' },
      { name: 'Die height', range: `4 to 32 cells; you start able to use up to ${startCap('die')}`, gain: 'More room for blocks and more cooling surface.', cost: 'Yield, cost per die, longer wires.' },
    ],
    tryThis: 'Shrink the die until the last blocks fit snugly and watch the yield readout and the wire delays on the links change.',
    seeAlso: ['concept:yield', 'concept:tape-out', 'pkg:node', 'concept:congestion'],
    needs: needsOf(...unlockedBy('die:')),
  },
];

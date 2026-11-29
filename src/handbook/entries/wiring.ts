/** Links, link media, routing congestion and how routes are chosen. */
import { MODEL } from '../../sim/evaluate';
import { NODE_ORDER, TECH } from '../../sim/catalog';
import type { Entry } from '../types';
import { list, needsOf, sig, startCap, unlockedBy } from './util';

const firstNode = TECH.nodes[NODE_ORDER[0]];
const lastNode = TECH.nodes[NODE_ORDER[NODE_ORDER.length - 1]];

export const WIRING: Entry[] = [
  {
    key: 'link',
    title: 'Link',
    group: 'Wiring',
    summary: 'A bundle of parallel wires between two blocks, routed as an L over the grid. Capacity, congestion and power all scale with its lanes.',
    what: 'A link joins exactly two blocks. It is drawn from the centre of one to the centre of the other as an L-shaped route, horizontal first. Its length is the distance between the two centres in cells. Two blocks can have only one link; a second one between the same pair is ignored.',
    does: 'Links carry everything: the data an executor reads from a cache or memory, and the round trips between an executor and its scheduler. A link\'s delay comes from its length and from how congested the cells it crosses are; its capacity comes from its lanes and the clock of the blocks at its ends. Load on a link adds queueing delay, and a link carrying more than it can hold slows every executor whose route uses it.',
    costs: 'Switching power in proportion to lanes times length (more when it is busy), and routing space: every lane uses up routing tracks in every cell it crosses. A link between two clock domains pays a synchronisation delay on every crossing.',
    limits: 'Capacity of a metal link is its lanes times the slower of its two end clocks, in GB/s. Wires are not free to add: past the routing capacity of the process node the link slows down. Links are not directional, and they cannot carry traffic that no route uses: only the links on some executor\'s memory or dispatch route carry any load.',
    params: [
      { name: 'Lanes', range: `1 to 64; you start able to use up to ${startCap('lanes')}, research opens ${list(unlockedBy('lanes:').map((f) => f.slice(6)))}`, gain: 'More capacity, so fewer queueing delays and less chance of being the saturated link.', cost: 'More power, and more routing congestion along the whole route.' },
      { name: 'Medium', range: 'Metal or Optical; optical needs research', gain: 'See the medium entries: optical is fast over distance and barely congests routing.', cost: 'Optical has a fixed conversion delay, and costs extra at the board.' },
    ],
    tryThis: 'Select a link, read its Load and Congestion in the Live panel, then halve its lanes and run the same benchmark. A link under about 50% load is not the limit; one over 80% is.',
    seeAlso: ['medium:metal', 'medium:optical', 'concept:congestion', 'concept:routes', 'bottleneck:saturated:link'],
    needs: needsOf(...unlockedBy('lanes:')),
  },
  {
    key: 'medium:metal',
    title: 'Metal link',
    group: 'Wiring',
    summary: 'Ordinary on-chip wire. Delay grows with length and with congestion; each lane moves about one GB/s per GHz of clock.',
    what: 'A metal link is a bundle of copper wires, repeated along the way. Its delay is its length times the node\'s wire delay per cell, stretched by routing congestion. Its capacity is its lanes times the slower of the clocks at its two ends.',
    does: `Moves data at no conversion cost: a short link adds almost no delay. Over long distances the delay adds up (from ${sig(firstNode.wireDelayPsPerCell)} ps per cell on ${firstNode.name} to ${sig(lastNode.wireDelayPsPerCell)} ps per cell on ${lastNode.name}), and a wire that crosses a crowded part of the die slows further.`,
    costs: 'Switching power in proportion to lanes times length times how busy it is, plus routing tracks in every cell it crosses.',
    limits: 'Capacity is tied to the clock, so a slow clock domain on either end slows the link. Congestion over the limit makes it slower, and a congested route triggers a designer warning. Metal is the only medium at the start of the game.',
    tryThis: 'Place two blocks far apart and link them with metal, then move one closer. Compare the Delay in the Live panel.',
    seeAlso: ['link', 'medium:optical', 'concept:congestion'],
  },
  {
    key: 'medium:optical',
    title: 'Optical link',
    group: 'Wiring',
    summary: 'A light-based link: a fixed conversion delay, then very little delay per cell, a fixed power cost, and almost no routing congestion.',
    what: `An optical link converts signals to light and back. Its delay is a fixed cost of eight gate delays plus ${MODEL.opticalPsPerCell} ps per cell of length, with no congestion penalty. Each lane carries ${MODEL.opticalGbpsPerLane} GB/s whatever the clock.`,
    does: `Beats metal over long routes, because the fixed cost is paid once and the per-cell cost is small. Its power is ${MODEL.opticalWattsPerLane} W per lane, independent of length and load. Each lane uses only a small part of the routing tracks metal needs (15% of a metal lane), so it can cross crowded cells.`,
    costs: 'A fixed delay even on a short link, a fixed power cost, extra packaging cost per lane at the board, and it makes the design more exotic for driver purposes, which lowers compatibility while driver maturity is low.',
    limits: 'On short routes metal is faster and cheaper. Capacity does not rise with the clock, so a very fast cluster on a short link is better served by metal lanes.',
    tryThis: 'Put the scheduler or the memory controller across the die from the cores, once with a metal link and once with an optical one, and compare the Delay in the Live panel.',
    seeAlso: ['link', 'medium:metal', 'concept:congestion', 'concept:compatibility'],
    needs: needsOf('medium:optical'),
  },
  {
    key: 'concept:congestion',
    title: 'Routing congestion',
    group: 'Wiring',
    summary: 'Every link uses routing tracks in each cell it crosses. Crowded cells slow the wires through them.',
    what: `Each cell of the die can carry only so many link lanes: ${firstNode.routingLanesPerCell} per cell on ${firstNode.name}, ${lastNode.routingLanesPerCell} on ${lastNode.name}. A cell under a block has only half of that, because the block uses the lower metal layers. Congestion is the lanes routed through a cell divided by what it can carry. An optical lane counts as 15% of a metal one.`,
    does: 'A link takes the worst congestion along its route. Up to 70% there is no effect. Beyond that a metal link\'s delay grows with the square of the excess, and the route looks longer to the route finder. The cells a link starts and ends in do not count against it.',
    costs: 'Slower links on crowded routes, and from 150% onward a designer warning that the link runs through badly congested routing.',
    limits: 'It only affects metal wire delay (optical links ignore it) and only slows signals; it never blocks a link outright. Lowering lanes, moving blocks so links do not stack, or using optical lanes relieves it.',
    tryThis: 'Switch the designer overlay to Congestion, then link several blocks across the same part of the die with wide links and watch the colour change.',
    seeAlso: ['link', 'medium:metal', 'medium:optical', 'concept:routes'],
  },
  {
    key: 'concept:routes',
    title: 'Routes: how work and data find their way',
    group: 'Wiring',
    summary: 'Each executor gets one memory route and one dispatch route, the cheapest paths through the link graph. Caches on the memory route are its cache hierarchy.',
    what: 'The links form a graph. For every executor (compute or fixed block) the simulator finds two routes: a memory route, to a memory controller that drives at least one channel, and a dispatch route, to a scheduler. It uses the cheapest path, where a link costs 3 plus its length (stretched by congestion) for metal and 5 plus 0.15 of its length for optical.',
    does: 'A memory route may pass through caches and routers, in whatever order the links give; the caches along it, in order from the executor, are that executor\'s L1, L2 and so on. A dispatch route may pass through routers only. Because paths are chosen by cost, a direct link to memory beats a longer path through a cache; to put a cache in the way, remove the shortcut.',
    costs: 'Nothing directly; the cost is in what the route contains. Every link and block on it adds delay, and every executor sharing a block shares its traffic limit.',
    limits: 'An executor with no memory route, or no dispatch route, sits idle and the designer warns. If no executor has both, the design is invalid. A block that is not a cache or router cannot be passed through, so a scheduler or another executor does not connect two blocks.',
    tryThis: 'Select an executor: its memory route is drawn gold, with cache levels numbered, and its dispatch route teal. Add a direct link from the core to the memory controller and watch the gold route skip the cache.',
    seeAlso: ['concept:cache-hierarchy', 'block:router', 'block:scheduler', 'link', 'concept:dispatch'],
  },
];

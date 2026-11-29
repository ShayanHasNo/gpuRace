/**
 * The research tree. Research never grants percentage bonuses: every item opens new options in
 * the design space, and every option carries a real downside the player is told about.
 */
import type { Feature, GameState, ResearchCategory, ResearchItem } from './types';

export const STARTING_FEATURES: Feature[] = [
  'node:n250',
  'memory:sdr',
  'cooler:passive', 'cooler:alu-fan',
  'cell:sram',
  'clock:htree',
  'block:compute', 'block:cache', 'block:memctl', 'block:scheduler', 'block:clock', 'block:power',
  'policy:static', 'policy:roundrobin',
  'medium:metal',
  'arb:fifo',
  'sw:shader',
  'die:12', 'depth:8', 'issue:2', 'assoc:2', 'vrm:6', 'lanes:16', 'blocks:12',
];

function it(
  id: string, name: string, category: ResearchCategory, availableMonth: number, cost: number,
  prereqs: string[], unlocks: Feature[], description: string,
): ResearchItem {
  // Ideas dated to the first sixteen months are on the table from day one, so a new
  // company always has something to research.
  return { id, name, description, category, cost, prereqs, unlocks, availableMonth: availableMonth <= 16 ? 0 : availableMonth };
}

export const RESEARCH: ResearchItem[] = [
  // ---------------------------------------------------------------- process nodes
  it('n180', '180 nm Process', 'process', 18, 60, [], ['node:n180'],
    'Smaller transistors: about 1.7x the logic per cell, faster gates and a lower supply voltage. Mask sets cost nearly twice as much and killer defects per cell creep up, so big dies yield worse.'),
  it('n130', '130 nm Process', 'process', 50, 110, ['n180'], ['node:n130'],
    'Another step of density and gate speed. Wires barely get faster, and leakage current doubles, so an idle chip already burns real power.'),
  it('n90', '90 nm Process', 'process', 84, 190, ['n130'], ['node:n90'],
    'Dense enough for wide shader clusters and big caches. Leakage doubles again and die-to-die speed variation grows: more chips fail the speed test at an aggressive guardband.'),
  it('n65', '65 nm Process', 'process', 118, 320, ['n90'], ['node:n65'],
    'Faster still, with a lower voltage floor. Wafers and masks keep getting dearer, and hot silicon now leaks enough that cooling decides how fast you can really clock.'),
  it('n45', '45 nm Process', 'process', 152, 520, ['n65'], ['node:n45'],
    'The densest planar node yet. Long wires now eat a visible share of every cycle, so sprawling floorplans pay for their distances.'),
  it('n28', '28 nm Process', 'process', 186, 820, ['n45'], ['node:n28'],
    'Huge capacity per cell, but wires stop improving and leakage doubles one last time. Power density can outrun a cheap cooler in seconds.'),
  it('n16', '16 nm Process', 'process', 220, 1300, ['n28'], ['node:n16'],
    'Fin-shaped transistors halve leakage and allow lower voltages. Mask sets cost a fortune and any defect on a large die is now expensive.'),
  it('n7', '7 nm Process', 'process', 258, 2100, ['n16'], ['node:n7'],
    'Enormous density and very fast gates. Leakage climbs again, wires get slower, and current density pushes the power grid toward electromigration.'),
  it('n3', '3 nm Process', 'process', 300, 3600, ['n7'], ['node:n3'],
    'The practical limit: the densest, fastest logic available. Masks cost a small fortune, defects are plentiful and speed variation is large, so only careful designs ship in volume.'),

  // ---------------------------------------------------------------- die size
  it('die14', 'Die 14x14', 'process', 16, 45, [], ['die:14'],
    'Lets the floorplan grow to 14 cells a side. Fewer dies fit on each wafer and each one is likelier to catch a defect.'),
  it('die18', 'Die 18x18', 'process', 60, 120, ['die14'], ['die:18'],
    'Room for 18 cells a side. Yield falls quickly with area, and signals must cross longer distances.'),
  it('die24', 'Die 24x24', 'process', 130, 400, ['die18', 'n90'], ['die:24'],
    'A large die for ambitious designs. Defects, wire delay and routing congestion all grow with size, and a wafer yields far fewer chips.'),
  it('die32', 'Die 32x32', 'process', 220, 1100, ['die24', 'n45'], ['die:32'],
    'Near-reticle-sized chips. A single killer defect scraps the whole die, wafers hold few of them, and hot spots are hard to cool.'),

  // ---------------------------------------------------------------- memory
  it('ddr', 'DDR Memory', 'memory', 14, 40, [], ['memory:ddr'],
    'Doubles the bandwidth of each memory channel and trims latency. Each channel draws more interface power.'),
  it('gddr3', 'GDDR3 Memory', 'memory', 60, 90, ['ddr', 'n180'], ['memory:gddr3'],
    'Graphics-tuned memory with three times the bandwidth per channel. It burns about twice the interface power, and channels still need die edge for their pads.'),
  it('gddr5', 'GDDR5 Memory', 'memory', 120, 200, ['gddr3', 'n90'], ['memory:gddr5'],
    'Fast enough to feed wide shader arrays. Channels are costly and hot, and the pad ring around the die sets how many you can fit.'),
  it('gddr6', 'GDDR6 Memory', 'memory', 200, 520, ['gddr5', 'n45'], ['memory:gddr6'],
    'Very high bandwidth per channel with lower latency. A single channel draws nearly 3 W and needs more careful board routing, which raises its price.'),
  it('gddr7', 'GDDR7 Memory', 'memory', 290, 1900, ['gddr6', 'n7'], ['memory:gddr7'],
    'The fastest conventional memory. Each channel needs extra die edge and about 4 W, so the pad ring and the power bill both get tight.'),
  it('hbm', 'Stacked Memory', 'memory', 170, 700, ['gddr5', 'n45'], ['memory:hbm'],
    'Memory stacked beside the die connects through its face, so channels scale with controller area instead of perimeter. The stack dumps heat onto the controller, and every channel and gigabyte is expensive.'),
  it('hbm3', 'Stacked Memory 3', 'memory', 262, 2600, ['hbm', 'gddr6', 'n16'], ['memory:hbm3'],
    'Over twice the per-channel bandwidth of first-generation stacks, with the lowest latency of any memory. Channel cost is steep and the stack adds even more heat to the controller footprint.'),
  it('edram', 'eDRAM Cache', 'memory', 70, 120, ['n130'], ['cell:edram'],
    'Cache cells that hold about 2.5 times as much per unit of area and leak half as much. They are almost twice as slow and more prone to defects than SRAM.'),
  it('fast-sram', 'Fast SRAM Cache', 'memory', 100, 180, ['n130'], ['cell:fast-sram'],
    'Cache cells with about a third less access delay. They store roughly 40% less per unit of area and leak over twice as much.'),

  // ---------------------------------------------------------------- cooling and power delivery
  it('copper-tower', 'Heatpipe Tower', 'cooling', 20, 55, [], ['cooler:copper-tower'],
    'Copper heatpipes carry about 150 W away, enough for a hot, fast chip. Costs three times as much as a simple fan heatsink.'),
  it('vapor-chamber', 'Vapor Chamber', 'cooling', 100, 180, ['copper-tower'], ['cooler:vapor-chamber'],
    'Spreads heat sideways very well, flattening hot spots up to about 250 W. Expensive, and the extra spreading does little for an already cool chip.'),
  it('aio-liquid', 'Liquid Cooling', 'cooling', 150, 330, ['vapor-chamber'], ['cooler:aio-liquid'],
    'A sealed liquid loop rejects up to 400 W. It adds a pump and tubing that can fail, and costs far more than air.'),
  it('custom-loop', 'Custom Water Loop', 'cooling', 190, 650, ['aio-liquid'], ['cooler:custom-loop'],
    'Hand-built plumbing handles up to 600 W with excellent per-cell cooling. Very costly, and only enthusiasts will pay for the board that needs it.'),
  it('vrm8', 'VRM 8 Phases', 'cooling', 10, 40, [], ['vrm:8'],
    'Allows eight regulator phases on the board for less droop under load. Each phase adds board cost.'),
  it('vrm12', 'VRM 12 Phases', 'cooling', 60, 100, ['vrm8'], ['vrm:12'],
    'Twelve phases keep voltage steady for hungrier chips. Every extra phase is added board cost, even for chips that do not need it.'),
  it('vrm16', 'VRM 16 Phases', 'cooling', 130, 300, ['vrm12'], ['vrm:16'],
    'Sixteen phases tame the current spikes of big dies. The regulator bill climbs steeply, which hurts cheap products.'),
  it('vrm24', 'VRM 24 Phases', 'cooling', 220, 800, ['vrm16', 'n45'], ['vrm:24'],
    'The largest regulator array, for chips drawing hundreds of amps. It makes the board expensive and large, so it only suits flagship products.'),
  it('multi-power', 'Multiple Power Domains', 'cooling', 70, 150, ['vrm8', 'n130'], ['multi:power'],
    'Lets the design carry more than one power region, each at its own voltage, so a cool unit need not follow a hot one. Every extra domain consumes die area and makes the floorplan harder.'),

  // ---------------------------------------------------------------- architecture
  it('fixed-ras', 'Fixed Rasteriser', 'architecture', 6, 45, [], ['block:fixed', 'fixed:ras'],
    'Unlocks hard-wired blocks, starting with a rasteriser: extremely dense and fast at its one job. A fixed block is useless for any other kind of work.'),
  it('fixed-tex', 'Fixed Texturing', 'architecture', 20, 70, ['fixed-ras'], ['fixed:tex'],
    'Hard-wired texture sampling blocks, far denser than shader math. They idle in workloads with little texturing and fetch heavily from memory.'),
  it('fixed-mat', 'Matrix Engine', 'architecture', 200, 1500, ['fixed-tex', 'n28'], ['fixed:mat'],
    'A hard-wired matrix multiply-accumulate block with huge throughput on dense math. Games and general shaders cannot use it at all.'),
  it('fixed-rt', 'Ray Traversal Unit', 'architecture', 235, 2200, ['fixed-tex', 'worksteal', 'n16'], ['fixed:rt'],
    'A hard-wired unit for walking acceleration structures, far faster than shaders at ray work. It does nothing for rasterised frames and thrashes the cache with pointer chasing.'),
  it('worksteal', 'Work Stealing', 'architecture', 40, 90, ['router-basic'], ['policy:worksteal'],
    'Idle executors pull work from busy ones, which balances bursty loads very well. The cost of stealing grows with the distance between blocks.'),
  it('tiled', 'Tiled Scheduling', 'architecture', 80, 150, ['fixed-ras'], ['policy:tiled'],
    'Bins work by screen region so each executor reuses nearby data. The binning adds memory traffic and delays the first pixels.'),
  it('deadline', 'Deadline Scheduler', 'architecture', 140, 380, ['worksteal'], ['policy:deadline'],
    'Prioritises work by frame deadline for the best worst-case frame times. Its dispatch logic is the most expensive of all policies.'),
  it('depth10', 'Pipeline Depth 10', 'architecture', 14, 45, [], ['depth:10'],
    'Compute clusters may use 10 pipeline stages for higher clocks. Branch mispredictions flush more stages, and the extra latches cost area.'),
  it('depth14', 'Pipeline Depth 14', 'architecture', 50, 120, ['depth10'], ['depth:14'],
    'Fourteen stages allow much faster clocks. Every mispredicted branch now wastes more cycles, so branchy workloads suffer.'),
  it('depth18', 'Pipeline Depth 18', 'architecture', 110, 330, ['depth14'], ['depth:18'],
    'Deep pipelines chase high clock rates. Latch area and clock power grow, and a flush costs dearly unless branch predictors are strong.'),
  it('depth24', 'Pipeline Depth 24', 'architecture', 200, 800, ['depth18', 'n45'], ['depth:24'],
    'The deepest pipelines, for extreme clock rates. Mispredictions are brutal, latches swallow area and the clock tree burns power.'),
  it('issue3', 'Issue Width 3', 'architecture', 24, 55, [], ['issue:3'],
    'Clusters can issue three operations per cycle, extracting more parallelism from each task. Area grows faster than the gain, and workloads with little ILP gain nothing.'),
  it('issue4', 'Issue Width 4', 'architecture', 64, 140, ['issue3'], ['issue:4'],
    'Four-wide issue helps ILP-rich shaders. It is superlinear in area, and most real workloads cannot keep four lanes busy.'),
  it('issue6', 'Issue Width 6', 'architecture', 130, 420, ['issue4'], ['issue:6'],
    'Six-wide clusters for very rich instruction streams. They are large and power hungry, and wasted on code that is mostly dependent chains.'),
  it('issue8', 'Issue Width 8', 'architecture', 220, 1100, ['issue6', 'n28'], ['issue:8'],
    'The widest issue possible. Area explodes, and only workloads with exceptional ILP can use it.'),
  it('assoc4', 'Cache 4-Way', 'architecture', 10, 40, [], ['assoc:4'],
    'Caches may use four ways, cutting conflict misses. Lookups get slightly slower.'),
  it('assoc8', 'Cache 8-Way', 'architecture', 70, 120, ['assoc4'], ['assoc:8'],
    'Eight ways remove most conflict misses. Lookup time and power grow with associativity.'),
  it('assoc16', 'Cache 16-Way', 'architecture', 140, 360, ['assoc8'], ['assoc:16'],
    'Sixteen ways nearly eliminate conflicts. The slowest lookups and most tag logic, so hit rate gains are small and latency worse.'),

  // ---------------------------------------------------------------- interconnect and floorplan complexity
  it('router-basic', 'On-Chip Routers', 'interconnect', 28, 70, [], ['block:router'],
    'Routers let blocks reach each other over shared links instead of direct wires. Each hop adds latency, and routers cost area and buffer power.'),
  it('arb-rr', 'Round-Robin Arb.', 'interconnect', 36, 60, ['router-basic'], ['arb:roundrobin'],
    'Routers share each port fairly between senders. Fair is not smart: urgent traffic waits its turn like everything else.'),
  it('arb-priority', 'Priority Arb.', 'interconnect', 100, 220, ['arb-rr'], ['arb:priority'],
    'Task hand-offs from the scheduler jump the queue in a router, so dispatch does not wait behind data when the router is busy. The arbiter is more logic per stage, which can slow the clock domain it sits in.'),
  it('lanes24', 'Links 24 Lanes', 'interconnect', 30, 65, [], ['lanes:24'],
    'Links may carry up to 24 parallel lanes for more bandwidth. More wires means more routing congestion and more power.'),
  it('lanes40', 'Links 40 Lanes', 'interconnect', 100, 260, ['lanes24'], ['lanes:40'],
    'Up to 40 lanes per link. Wire congestion becomes a real constraint on crowded floorplans.'),
  it('lanes64', 'Links 64 Lanes', 'interconnect', 190, 850, ['lanes40', 'n45'], ['lanes:64'],
    'Up to 64 lanes, enough to feed enormous clusters. The routing tracks and drivers use a large share of area and power.'),
  it('blocks16', 'Blocks up to 16', 'interconnect', 20, 55, [], ['blocks:16'],
    'Designs may contain 16 blocks. More blocks mean more links to route and more to go wrong.'),
  it('blocks24', 'Blocks up to 24', 'interconnect', 70, 170, ['blocks16'], ['blocks:24'],
    'Up to 24 blocks, for chips with several specialised units. Tape-outs of complex floorplans need more verification and routing.'),
  it('blocks32', 'Blocks up to 32', 'interconnect', 130, 420, ['blocks24'], ['blocks:32'],
    'Up to 32 blocks. Links and routers multiply, and every extra interconnect hop costs time.'),
  it('blocks48', 'Blocks up to 48', 'interconnect', 210, 1200, ['blocks32'], ['blocks:48'],
    'Up to 48 blocks for sprawling heterogeneous chips. Complexity is not free: congestion, power and verification burden all grow.'),

  // ---------------------------------------------------------------- clocking
  it('clock-mesh', 'Clock Mesh', 'clocking', 90, 200, ['n130'], ['clock:mesh'],
    'A shorted grid of clock wires with far less skew than a tree. It burns about two and a half times the clock-tree power.'),
  it('multi-clock', 'Multiple Clock Domains', 'clocking', 100, 260, ['clock-mesh'], ['multi:clock'],
    'More than one clock source, so slow blocks need not hold back fast ones. Each domain needs its own clock block and area, and crossing domains is awkward.'),
  it('clock-resonant', 'Resonant Clocking', 'clocking', 200, 900, ['clock-mesh', 'n45'], ['clock:resonant'],
    'Recycles clock energy for about half the clock power of a tree. Jitter is higher than other schemes, and skew is worse than a mesh.'),

  // ---------------------------------------------------------------- software
  it('sw-batch', 'Driver Batching', 'software', 36, 70, [], ['sw:batch'],
    'Drivers can group work into larger tasks, lowering dispatch load. Larger batches add latency to every frame.'),
  it('sw-hints', 'Scheduler Hints', 'software', 110, 260, ['worksteal'], ['sw:hints'],
    'Drivers can tell the scheduler which work suits which executor. It pays only on mixed hardware and eats part of the software budget.'),
  it('sw-locality', 'Locality Reordering', 'software', 150, 420, ['assoc8'], ['sw:locality'],
    'Drivers reorder work to shrink the working set seen by caches. Reordering costs software effort and helps little for streaming loads.'),

  // ---------------------------------------------------------------- experimental
  it('phase-change', 'Phase-Change Chiller', 'experimental', 240, 1800, ['custom-loop', 'n28'], ['cooler:phase-change'],
    'A refrigerant chiller holds the die below freezing, the best cooling there is. Its capacity is no higher than a good loop, it is very expensive, and it is bulky.'),
  it('sttram', 'Magnetic Cache Cells', 'experimental', 240, 1700, ['edram', 'n28'], ['cell:sttram'],
    'Cache cells that hold about four times the data per unit of area and almost never leak. They are over twice as slow as SRAM and the most defect-prone cells.'),
  it('clock-async', 'Clockless Logic', 'experimental', 270, 2800, ['clock-resonant', 'n16'], ['clock:async'],
    'Removes the global clock: no skew or jitter and almost no clock power. Every pipeline stage pays about six extra logic levels of handshaking, so peak speed drops.'),
  it('optical', 'Optical Links', 'experimental', 285, 3800, ['lanes64', 'n7'], ['medium:optical'],
    'Light-based links cross the die with little delay and little power for their length. They are costly in area and only pay off on long routes.'),
];

export const RESEARCH_BY_ID: Record<string, ResearchItem> = Object.fromEntries(RESEARCH.map((r) => [r.id, r]));

/** Research that can be started or queued right now: not done, prerequisites done, era reached. */
export function availableResearch(state: GameState): ResearchItem[] {
  const done = new Set(state.research.done);
  return RESEARCH.filter(
    (r) => !done.has(r.id) && r.availableMonth <= state.month && r.prereqs.every((p) => done.has(p)),
  );
}

export type ResearchStatus = 'done' | 'active' | 'queued' | 'available' | 'locked-prereq' | 'locked-era';

export function researchStatus(state: GameState, id: string): ResearchStatus {
  const item = RESEARCH_BY_ID[id];
  if (state.research.done.includes(id)) return 'done';
  if (state.research.active === id) return 'active';
  if (state.research.queue.includes(id)) return 'queued';
  if (!item) return 'locked-era';
  if (item.availableMonth > state.month) return 'locked-era';
  if (!item.prereqs.every((p) => state.research.done.includes(p))) return 'locked-prereq';
  return 'available';
}

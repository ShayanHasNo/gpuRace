import type {
  CacheCellTech,
  ClockTech,
  CoolerTech,
  MemoryTech,
  ProcessNode,
  TechCatalog,
} from './types';

/** Leakage per cell at nominal voltage and 25 C, by node (n250 .. n3), in watts. */
const LEAK_W_PER_CELL = [0.0001, 0.0003, 0.001, 0.004, 0.01, 0.02, 0.03, 0.012, 0.016, 0.022];

/** Build the process node table from the anchor values and per-step rules. */
function buildNodes(): Record<string, ProcessNode> {
  const ids = ['n250', 'n180', 'n130', 'n90', 'n65', 'n45', 'n28', 'n16', 'n7', 'n3'];
  const names = ['250 nm', '180 nm', '130 nm', '90 nm', '65 nm', '45 nm', '28 nm', '16 nm', '7 nm', '3 nm'];
  const vNominal = [2.5, 1.8, 1.3, 1.1, 1.0, 0.95, 0.9, 0.8, 0.75, 0.7];
  const last = ids.length - 1;
  const lerp = (a: number, b: number, i: number) => a + ((b - a) * i) / last;
  const geo = (a: number, b: number, i: number) => a * Math.pow(b / a, i / last);
  const round = (v: number, digits: number) => Number(v.toPrecision(digits));

  // Wire delay: x0.95 per step until n45 (index 5), flat at n28, then +5% per step.
  const wire: number[] = [];
  for (let i = 0; i <= last; i++) {
    if (i === 0) {
      wire.push(45);
    } else {
      wire.push(i <= 5 ? wire[i - 1] * 0.95 : i === 6 ? wire[i - 1] : wire[i - 1] * 1.05);
    }
  }

  const out: Record<string, ProcessNode> = {};
  for (let i = 0; i <= last; i++) {
    const vth = round(lerp(0.5, 0.3, i), 4);
    const vNom = vNominal[i];
    out[ids[i]] = {
      id: ids[i],
      name: names[i],
      density: Math.round(100 * Math.pow(1.7, i)),
      gateDelayPs: round(60 * Math.pow(0.78, i), 4),
      wireDelayPsPerCell: round(wire[i], 4),
      switchNjPerUnit: round(0.0027 * Math.pow(0.55, i), 4),
      // Leakage is set per cell and divided by density: it climbs to a crisis around
      // 45-28 nm, drops with the new transistor structure at 16 nm, then creeps up again.
      leakWPerUnit: round(LEAK_W_PER_CELL[i] / Math.round(100 * Math.pow(1.7, i)), 4),
      leakDoublingC: 25,
      vNominal: vNom,
      vMin: round(Math.max(vth + 0.15, 0.6 * vNom), 4),
      vMax: round(1.3 * vNom, 4),
      vth,
      defectsPerCell: round(geo(0.004, 0.012, i), 3),
      speedSigma: round(lerp(0.04, 0.09, i), 3),
      routingLanesPerCell: Math.round(geo(24, 80, i)),
      gridOhmsPerCell: round(geo(0.0005, 0.0015, i), 3),
      emLimitAPerCell: round(lerp(6, 12, i), 3),
      lateralWPerK: 0.08,
      waferCost: Math.round(2000 * Math.pow(1.3, i)),
      maskCost: Math.round(100000 * Math.pow(1.9, i)),
      waferCells: i < 2 ? 28000 : 64000,
    };
  }
  return out;
}

const memories: MemoryTech[] = [
  { id: 'sdr', name: 'SDR SDRAM', gbpsPerChannel: 1, latencyNs: 60, wattsPerChannel: 0.3, edgeCellsPerChannel: 2, stacked: false, channelsPerCell: 0, stackHeatPerChannel: 0, dollarsPerGB: 1500, dollarsPerChannel: 2 },
  { id: 'ddr', name: 'DDR', gbpsPerChannel: 2, latencyNs: 50, wattsPerChannel: 0.5, edgeCellsPerChannel: 2, stacked: false, channelsPerCell: 0, stackHeatPerChannel: 0, dollarsPerGB: 400, dollarsPerChannel: 3 },
  { id: 'gddr3', name: 'GDDR3', gbpsPerChannel: 6, latencyNs: 40, wattsPerChannel: 1.0, edgeCellsPerChannel: 2, stacked: false, channelsPerCell: 0, stackHeatPerChannel: 0, dollarsPerGB: 80, dollarsPerChannel: 5 },
  { id: 'gddr5', name: 'GDDR5', gbpsPerChannel: 16, latencyNs: 32, wattsPerChannel: 1.8, edgeCellsPerChannel: 2, stacked: false, channelsPerCell: 0, stackHeatPerChannel: 0, dollarsPerGB: 20, dollarsPerChannel: 8 },
  { id: 'gddr6', name: 'GDDR6', gbpsPerChannel: 40, latencyNs: 26, wattsPerChannel: 2.8, edgeCellsPerChannel: 2, stacked: false, channelsPerCell: 0, stackHeatPerChannel: 0, dollarsPerGB: 8, dollarsPerChannel: 14 },
  { id: 'gddr7', name: 'GDDR7', gbpsPerChannel: 80, latencyNs: 22, wattsPerChannel: 4.0, edgeCellsPerChannel: 3, stacked: false, channelsPerCell: 0, stackHeatPerChannel: 0, dollarsPerGB: 4, dollarsPerChannel: 25 },
  { id: 'hbm', name: 'HBM', gbpsPerChannel: 60, latencyNs: 18, wattsPerChannel: 2.0, edgeCellsPerChannel: 0, stacked: true, channelsPerCell: 0.5, stackHeatPerChannel: 1.5, dollarsPerGB: 30, dollarsPerChannel: 60 },
  { id: 'hbm3', name: 'HBM3', gbpsPerChannel: 140, latencyNs: 16, wattsPerChannel: 3.5, edgeCellsPerChannel: 0, stacked: true, channelsPerCell: 0.75, stackHeatPerChannel: 2.5, dollarsPerGB: 18, dollarsPerChannel: 90 },
];

const coolers: CoolerTech[] = [
  { id: 'passive', name: 'Passive heatsink', cellWPerK: 0.0015, spreadWPerK: 0.01, maxWatts: 15, ambientC: 35, cost: 2 },
  { id: 'alu-fan', name: 'Aluminium + fan', cellWPerK: 0.004, spreadWPerK: 0.025, maxWatts: 60, ambientC: 35, cost: 6 },
  { id: 'copper-tower', name: 'Copper heatpipe tower', cellWPerK: 0.008, spreadWPerK: 0.05, maxWatts: 150, ambientC: 35, cost: 18 },
  { id: 'vapor-chamber', name: 'Vapor chamber', cellWPerK: 0.013, spreadWPerK: 0.15, maxWatts: 250, ambientC: 35, cost: 40 },
  { id: 'aio-liquid', name: 'All-in-one liquid', cellWPerK: 0.02, spreadWPerK: 0.08, maxWatts: 400, ambientC: 35, cost: 90 },
  { id: 'custom-loop', name: 'Custom water loop', cellWPerK: 0.028, spreadWPerK: 0.09, maxWatts: 600, ambientC: 35, cost: 220 },
  { id: 'phase-change', name: 'Phase-change chiller', cellWPerK: 0.035, spreadWPerK: 0.12, maxWatts: 500, ambientC: -10, cost: 600 },
];

const cacheCells: CacheCellTech[] = [
  { id: 'sram', name: 'SRAM', kbPerUnit: 0.12, delayFactor: 1, leakFactor: 1.2, defectFactor: 1.5 },
  { id: 'edram', name: 'Embedded DRAM', kbPerUnit: 0.3, delayFactor: 1.8, leakFactor: 0.5, defectFactor: 2.2 },
  { id: 'sttram', name: 'STT-MRAM', kbPerUnit: 0.45, delayFactor: 2.6, leakFactor: 0.05, defectFactor: 3.0 },
  { id: 'fast-sram', name: 'High-speed SRAM', kbPerUnit: 0.07, delayFactor: 0.65, leakFactor: 2.5, defectFactor: 1.3 },
];

const clocks: ClockTech[] = [
  { id: 'htree', name: 'H-tree', skewPsPerCell: 4, powerFraction: 0.12, jitterPs: 15, stageOverheadLevels: 0 },
  { id: 'mesh', name: 'Clock mesh', skewPsPerCell: 1.5, powerFraction: 0.3, jitterPs: 10, stageOverheadLevels: 0 },
  { id: 'resonant', name: 'Resonant clocking', skewPsPerCell: 2.5, powerFraction: 0.06, jitterPs: 25, stageOverheadLevels: 0 },
  { id: 'async', name: 'Clockless (async)', skewPsPerCell: 0, powerFraction: 0.02, jitterPs: 0, stageOverheadLevels: 6 },
];

const byId = <T extends { id: string }>(list: T[]): Record<string, T> =>
  Object.fromEntries(list.map((t) => [t.id, t]));

const nodes = buildNodes();

export const TECH: TechCatalog = {
  nodes,
  memories: byId(memories),
  coolers: byId(coolers),
  cacheCells: byId(cacheCells),
  clocks: byId(clocks),
};

export const NODE_ORDER: string[] = Object.keys(nodes);
export const MEMORY_ORDER: string[] = memories.map((m) => m.id);
export const COOLER_ORDER: string[] = coolers.map((c) => c.id);

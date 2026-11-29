import type { GpuDesign } from './types';

/** A small, sane first chip on the starting node. Used for new games, tests and as a search seed. */
export function starterDesign(): GpuDesign {
  return {
    name: 'Mk I',
    dieW: 10,
    dieH: 10,
    blocks: [
      { id: 'mem0', kind: 'memctl', x: 0, y: 3, w: 1, h: 4 },
      { id: 'cache0', kind: 'cache', x: 1, y: 3, w: 2, h: 4, assoc: 2, lineBytes: 64, cell: 'sram' },
      { id: 'core0', kind: 'compute', x: 3, y: 1, w: 4, h: 3, pipelineDepth: 5, issueWidth: 1, units: { alu: 2, fp: 3, vec: 1, tex: 3, bp: 0.5 } },
      { id: 'core1', kind: 'compute', x: 3, y: 6, w: 4, h: 3, pipelineDepth: 5, issueWidth: 1, units: { alu: 2, fp: 3, vec: 1, tex: 3, bp: 0.5 } },
      { id: 'sched0', kind: 'scheduler', x: 3, y: 4, w: 1, h: 2, policy: 'static', queueDepth: 16 },
      { id: 'clk0', kind: 'clock', x: 5, y: 4, w: 1, h: 1, tech: 'htree', targetGHz: null },
      { id: 'pwr0', kind: 'power', x: 7, y: 4, w: 2, h: 2, voltage: 2.5 },
    ],
    links: [
      { a: 'mem0', b: 'cache0', lanes: 8, medium: 'metal' },
      { a: 'cache0', b: 'core0', lanes: 8, medium: 'metal' },
      { a: 'cache0', b: 'core1', lanes: 8, medium: 'metal' },
      { a: 'sched0', b: 'core0', lanes: 2, medium: 'metal' },
      { a: 'sched0', b: 'core1', lanes: 2, medium: 'metal' },
    ],
    pkg: { node: 'n250', memory: 'sdr', memoryGB: 0.064, cooler: 'alu-fan', vrmPhases: 4, guardband: 0.1, cacheRedundancy: 0.05 },
    software: { focus: { shader: 1, batch: 0, hints: 0, locality: 0 } },
  };
}

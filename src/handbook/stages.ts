/**
 * The staged designs of "Build your first GPU". Each is a complete, valid design; the last
 * one is the company's reference design. Tests assert that each step does what the chapter
 * says it does.
 */
import { starterDesign } from '../sim/presets';
import type { GpuDesign } from '../sim/types';
import type { Stage } from './types';

const pkg = (): GpuDesign['pkg'] => ({ ...starterDesign().pkg });
const software = (): GpuDesign['software'] => ({ focus: { shader: 1, batch: 0, hints: 0, locality: 0 } });

const units = { alu: 2, fp: 3, vec: 1, tex: 3, bp: 0.5 };

/** Stage 1: the least that runs. One core wired straight to memory. */
function minimal(): GpuDesign {
  return {
    name: 'Handbook 1 - Minimal',
    dieW: 10,
    dieH: 10,
    blocks: [
      { id: 'mem0', kind: 'memctl', x: 0, y: 3, w: 1, h: 4 },
      { id: 'core0', kind: 'compute', x: 3, y: 1, w: 4, h: 3, pipelineDepth: 5, issueWidth: 1, units: { ...units } },
      { id: 'sched0', kind: 'scheduler', x: 3, y: 4, w: 1, h: 2, policy: 'static', queueDepth: 16 },
      { id: 'clk0', kind: 'clock', x: 5, y: 4, w: 1, h: 1, tech: 'htree', targetGHz: null },
      { id: 'pwr0', kind: 'power', x: 7, y: 4, w: 2, h: 2, voltage: 2.5 },
    ],
    links: [
      { a: 'mem0', b: 'core0', lanes: 8, medium: 'metal' },
      { a: 'sched0', b: 'core0', lanes: 2, medium: 'metal' },
    ],
    pkg: pkg(),
    software: software(),
  };
}

/** Stage 2: a cache on the route between the core and memory. */
function withCache(): GpuDesign {
  const d = minimal();
  d.name = 'Handbook 2 - With cache';
  d.blocks.splice(1, 0, { id: 'cache0', kind: 'cache', x: 1, y: 3, w: 2, h: 4, assoc: 2, lineBytes: 64, cell: 'sram' });
  d.links = [
    { a: 'mem0', b: 'cache0', lanes: 8, medium: 'metal' },
    { a: 'cache0', b: 'core0', lanes: 8, medium: 'metal' },
    { a: 'sched0', b: 'core0', lanes: 2, medium: 'metal' },
  ];
  return d;
}

/** Stage 3: a second core sharing the cache and the scheduler. This is the reference design. */
function twoCores(): GpuDesign {
  const d = starterDesign();
  d.name = 'Handbook 3 - Two cores';
  return d;
}

export const STAGES: Stage[] = [
  { id: 'minimal', name: 'Minimal', adds: 'One compute cluster, a scheduler, a memory controller, a clock and a power block, wired together.', design: minimal() },
  { id: 'cache', name: 'With a cache', adds: 'A cache on the route from the core to memory.', design: withCache() },
  { id: 'two-cores', name: 'Two cores', adds: 'A second compute cluster sharing the cache and the scheduler.', design: twoCores() },
];

export const STAGE_BY_ID: Record<string, Stage> = Object.fromEntries(STAGES.map((s) => [s.id, s]));

/**
 * The seven market benchmarks. Each is a fixed configuration of a real computation from
 * src/workloads, traced and profiled by tools/derive-workloads.ts. The numbers below only
 * set the scale of the score (frames per second that earn 1000 points).
 */
import type { Workload } from './types';
import { DERIVED } from './workloads.generated';

/** Completed runs per second that score 1000 points (the 1998 reference design scores about 10). */
const REFERENCE_RATE: Record<string, number> = {
  raster: 160,
  raytrace: 65,
  compute: 1.4,
  matrix: 0.028,
  esports: 900,
  mobile: 110,
  workstation: 1.2,
};

export const WORKLOADS: Workload[] = DERIVED.map((w) => ({ ...w, refFps: REFERENCE_RATE[w.id] ?? 1 }));

export const WORKLOAD_BY_ID: Record<string, Workload> = Object.fromEntries(WORKLOADS.map((w) => [w.id, w]));

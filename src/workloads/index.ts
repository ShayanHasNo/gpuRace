/** The workload library. Add a workload by importing it here. */
import { raytrace } from './library/bvh';
import { IMAGE_WORKLOADS } from './library/image';
import { matmul } from './library/matmul';
import { MEMORY_WORKLOADS } from './library/memory';
import { nbody } from './library/nbody';
import { rasterize } from './library/raster';
import { SORT_WORKLOADS } from './library/sort';
import { VECTOR_WORKLOADS } from './library/vector';
import type { RealWorkload } from './types';

export const LIBRARY: RealWorkload[] = [
  matmul as unknown as RealWorkload,
  ...IMAGE_WORKLOADS,
  ...VECTOR_WORKLOADS,
  rasterize as unknown as RealWorkload,
  raytrace as unknown as RealWorkload,
  nbody as unknown as RealWorkload,
  ...(SORT_WORKLOADS as unknown as RealWorkload[]),
  ...(MEMORY_WORKLOADS as unknown as RealWorkload[]),
];

export const LIBRARY_BY_ID: Record<string, RealWorkload> = Object.fromEntries(LIBRARY.map((w) => [w.id, w]));

export * from './types';
export { prepare, simulate, defaultConfig, type Prepared, type BenchResult } from './bench';

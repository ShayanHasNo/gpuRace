/** The workload library. Add a workload by importing it here. */
import { IMAGE_WORKLOADS } from './library/image';
import { matmul } from './library/matmul';
import { VECTOR_WORKLOADS } from './library/vector';
import type { RealWorkload } from './types';

export const LIBRARY: RealWorkload[] = [matmul as unknown as RealWorkload, ...IMAGE_WORKLOADS, ...VECTOR_WORKLOADS];

export const LIBRARY_BY_ID: Record<string, RealWorkload> = Object.fromEntries(LIBRARY.map((w) => [w.id, w]));

export * from './types';
export { prepare, simulate, defaultConfig, type Prepared, type BenchResult } from './bench';

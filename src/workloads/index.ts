/** The workload library. Add a workload by importing it here. */
import { matmul } from './library/matmul';
import type { RealWorkload } from './types';

export const LIBRARY: RealWorkload[] = [matmul as unknown as RealWorkload];

export const LIBRARY_BY_ID: Record<string, RealWorkload> = Object.fromEntries(LIBRARY.map((w) => [w.id, w]));

export * from './types';
export { prepare, simulate, defaultConfig, type Prepared, type BenchResult } from './bench';

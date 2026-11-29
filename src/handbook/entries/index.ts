/** Reference entries. Each file in this folder exports an Entry[]; they are gathered here. */
import type { Entry } from '../types';
import { BLOCKS } from './blocks';
import { BOTTLENECKS } from './bottlenecks';
import { CONCEPTS } from './concepts';
import { FORMATS } from './formats';
import { OPERATIONS } from './operations';
import { PACKAGE } from './package';
import { SCHEDULING } from './scheduling';
import { SOFTWARE } from './software';
import { TECHNOLOGIES } from './tech';
import { UNITS } from './units';
import { WIRING } from './wiring';
import { WORKLOAD_ENTRIES } from './workloads';

export const ENTRIES: Entry[] = [
  ...BLOCKS,
  ...UNITS,
  ...WIRING,
  ...PACKAGE,
  ...TECHNOLOGIES,
  ...FORMATS,
  ...SCHEDULING,
  ...SOFTWARE,
  ...CONCEPTS,
  ...BOTTLENECKS,
  ...OPERATIONS,
  ...WORKLOAD_ENTRIES,
];

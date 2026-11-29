/** Run history: every benchmark run, in memory and in localStorage. */
import type { BenchResult } from '../../workloads/bench';
import type { Config } from '../../workloads/types';
import type { GpuDesign, Precision } from '../../sim/types';
import { hashString } from './format';

export const STORAGE_KEY = 'silicon-dominion:bench';
export const HISTORY_CAP = 200;

export interface BenchRecord {
  id: string;
  /** Game month the run happened in. */
  time: number;
  designId: string;
  designName: string;
  /** Hash of the design JSON: two records with the same hash ran on identical hardware. */
  designHash: string;
  workloadId: string;
  workloadVersion: number;
  config: Config;
  precision: Precision;
  seed: number;
  results: {
    timeSec: number;
    opsPerSec: number;
    peakOpsPerSec: number;
    utilisation: number;
    flops: number;
    bytesPerSec: number;
    powerW: number;
    energyJ: number;
    energyPerOp: number;
    peakTempC: number;
    /** Largest bottleneck key, or ''. */
    topBottleneck: string;
  };
  /** Computation verified against the reference. */
  pass: boolean;
  /** Counts: verified and on a valid design. */
  valid: boolean;
  /** 'run' for a normal run, 'sweep' for a point of a parameter sweep. */
  source: 'run' | 'sweep';
}

interface Stored { v: 1; records: BenchRecord[]; designs: Record<string, GpuDesign> }

let records: BenchRecord[] | null = null;
let designs: Record<string, GpuDesign> = {};
let counter = 0;

function storage(): Storage | null {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}

function load() {
  if (records) return;
  records = [];
  designs = {};
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    if (!raw) return;
    const s = JSON.parse(raw) as Partial<Stored>;
    if (Array.isArray(s.records)) records = s.records.filter((r) => r && typeof r.id === 'string' && r.results);
    if (s.designs && typeof s.designs === 'object') designs = s.designs;
  } catch { records = []; designs = {}; }
}

function persist() {
  if (!records) return;
  // Keep only designs some record still points at.
  const used = new Set(records.map((r) => r.designHash));
  for (const k of Object.keys(designs)) if (!used.has(k)) delete designs[k];
  try { storage()?.setItem(STORAGE_KEY, JSON.stringify({ v: 1, records, designs } satisfies Stored)); } catch { /* quota or privacy mode: keep in memory */ }
}

export function designHash(d: GpuDesign): string { return hashString(JSON.stringify(d)); }

/** All records, oldest first. */
export function benchHistory(): BenchRecord[] { load(); return records!.slice(); }

/** The design a record ran on, if it is still known. */
export function recordDesign(r: BenchRecord): GpuDesign | null { load(); return designs[r.designHash] ? structuredClone(designs[r.designHash]) : null; }

export function addRecord(res: BenchResult, design: GpuDesign, designId: string, month: number, source: 'run' | 'sweep' = 'run'): BenchRecord {
  load();
  const hash = designHash(design);
  const p = res.prepared;
  const rec: BenchRecord = {
    id: `b${Date.now().toString(36)}${(counter++).toString(36)}`,
    time: month,
    designId,
    designName: design.name,
    designHash: hash,
    workloadId: p.workloadId,
    workloadVersion: p.workloadVersion,
    config: { ...p.config },
    precision: p.precision,
    seed: p.seed,
    results: {
      timeSec: res.timeSec, opsPerSec: res.opsPerSec, peakOpsPerSec: res.peakOpsPerSec, utilisation: res.utilisation,
      flops: res.flops, bytesPerSec: res.bytesPerSec, powerW: res.powerW, energyJ: res.energyJ, energyPerOp: res.energyPerOp,
      peakTempC: res.peakTempC, topBottleneck: res.report.bottlenecks[0]?.key ?? '',
    },
    pass: p.validation.pass,
    valid: res.valid,
    source,
  };
  designs[hash] = structuredClone(design);
  records!.push(rec);
  if (records!.length > HISTORY_CAP) records!.splice(0, records!.length - HISTORY_CAP);
  persist();
  return rec;
}

export function clearHistory() { load(); records = []; designs = {}; persist(); }

/** For tests: forget the in-memory copy so the next call reloads from storage. */
export function _resetHistoryCache() { records = null; designs = {}; }

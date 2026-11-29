/**
 * Numbers the handbook computes from the simulator: the reader's own design for entries'
 * "In your design" lines, and the staged designs of "Build your first GPU". Everything is
 * evaluated lazily, once per handbook session, and cached.
 */
import { featureAllowed } from '../../game/allowed';
import { RESEARCH } from '../../game/research';
import type { LiveContext } from '../../handbook';
import { STAGE_BY_ID, STAGES } from '../../handbook';
import { evaluate } from '../../sim/evaluate';
import type { GpuDesign, Report, Workload } from '../../sim/types';
import { LIBRARY_BY_ID, prepare } from '../../workloads';
import { WORKLOADS } from '../../sim/workloads';
import type { App } from '../app';

/** The benchmark every number in the handbook is quoted on. */
export const REFERENCE = WORKLOADS[0]!;

/** The exact workload the first-GPU chapter tells the reader to run: a 128x128 tiled multiply. */
export const STAGE_WORKLOAD_LABEL = 'Matrix multiply, size 128, tile 32, FP32';
let stagePrepared: Workload | null = null;
function stageWorkload(): Workload {
  if (!stagePrepared) {
    stagePrepared = prepare(LIBRARY_BY_ID.matmul, { size: 128, tile: 32, batch: 1 }, 'fp32', 1).descriptor;
  }
  return stagePrepared;
}

export interface StageNumbers {
  valid: boolean;
  timeSec: number;
  powerW: number;
  top: { key: string; label: string; share: number } | null;
}

const NUMERIC = new Set(['die', 'depth', 'issue', 'assoc', 'vrm', 'lanes', 'blocks']);
const keyOf = (f: string) => f.slice(0, f.indexOf(':'));
const argOf = (f: string) => f.slice(f.indexOf(':') + 1);

/** The cheapest research item (by cost) whose unlocks cover `feature`, or null. */
export function cheapestResearchFor(feature: string): { id: string; name: string; cost: number } | null {
  const numeric = NUMERIC.has(keyOf(feature));
  let best: { id: string; name: string; cost: number } | null = null;
  for (const r of RESEARCH) {
    const covers = r.unlocks.some((u) => (numeric ? keyOf(u) === keyOf(feature) && Number(argOf(u)) >= Number(argOf(feature)) : u === feature));
    if (covers && (!best || r.cost < best.cost)) best = { id: r.id, name: r.name, cost: r.cost };
  }
  return best;
}

export class LiveData {
  private ctx: LiveContext | null = null;
  private stages = new Map<string, StageNumbers>();

  constructor(private app: App) {}

  features(): string[] {
    try {
      return this.app.store.get().features ?? [];
    } catch {
      return [];
    }
  }

  allowed(feature: string): boolean {
    return featureAllowed(this.features(), feature);
  }

  /** The reader's most recently updated saved design, evaluated on the reference benchmark. */
  context(): LiveContext {
    if (this.ctx) return this.ctx;
    let design: GpuDesign | null = null;
    let report: Report | null = null;
    try {
      const designs = this.app.store.get().designs ?? [];
      let best = -1;
      designs.forEach((d, i) => {
        if (best < 0 || d.updatedMonth >= designs[best]!.updatedMonth) best = i;
      });
      design = best >= 0 ? designs[best]!.design : null;
      if (design) {
        const r = evaluate(design, REFERENCE, this.app.evalContext(design));
        report = r.valid ? r : null;
        if (!report) design = null;
      }
    } catch {
      design = null;
      report = null;
    }
    this.ctx = { design, report, benchmark: REFERENCE.name, features: this.features() };
    return this.ctx;
  }

  stage(id: string): StageNumbers | null {
    const hit = this.stages.get(id);
    if (hit) return hit;
    const st = STAGE_BY_ID[id];
    if (!st) return null;
    let out: StageNumbers;
    try {
      const r = evaluate(st.design, stageWorkload(), this.app.evalContext(st.design));
      const top = r.bottlenecks.slice().sort((a, b) => b.share - a.share)[0];
      out = { valid: r.valid, timeSec: r.timeSec, powerW: r.powerW, top: top ? { key: top.key, label: top.label, share: top.share } : null };
    } catch {
      out = { valid: false, timeSec: NaN, powerW: NaN, top: null };
    }
    this.stages.set(id, out);
    return out;
  }

  previousStage(id: string): string | null {
    const i = STAGES.findIndex((s) => s.id === id);
    return i > 0 ? STAGES[i - 1]!.id : null;
  }
}

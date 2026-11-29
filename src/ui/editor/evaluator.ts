/**
 * Debounced, chunked live evaluation. After a change settles (~120 ms) the design is
 * evaluated one workload per macrotask (the same work as evaluateSuite: one shared layout,
 * then evaluate() per workload) so long suites never block a frame for more than one workload.
 */
import { evaluate } from '../../sim/evaluate';
import { analyzeLayout } from '../../sim/layout';
import { manufacture } from '../../sim/manufacturing';
import { reliability } from '../../sim/reliability';
import { WORKLOADS } from '../../sim/workloads';
import type { GpuDesign, Report } from '../../sim/types';
import type { App } from '../app';
import { clone, type EvalResult } from './model';

export const DEBOUNCE_MS = 120;

export class Evaluator {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private gen = 0;
  private seq = 0;
  private disposed = false;
  busy = false;

  constructor(private app: App, private onResult: (r: EvalResult) => void, private onBusy: (busy: boolean) => void = () => {}) {}

  schedule(design: GpuDesign, delay = DEBOUNCE_MS) {
    if (this.disposed) return;
    const snapshot = clone(design);
    const gen = ++this.gen;
    if (this.timer) clearTimeout(this.timer);
    this.setBusy(true);
    this.timer = setTimeout(() => this.run(snapshot, gen), delay);
  }

  private setBusy(b: boolean) {
    if (this.busy !== b) { this.busy = b; this.onBusy(b); }
  }

  private run(design: GpuDesign, gen: number) {
    this.timer = null;
    if (gen !== this.gen || this.disposed) return;
    const t0 = performance.now();
    let ctx;
    try { ctx = this.app.evalContext(design); } catch (e) { console.warn('evalContext failed', e); this.setBusy(false); return; }
    const layout = analyzeLayout(design, ctx.tech);
    const reports: Report[] = [];
    let i = 0;
    const next = () => {
      this.timer = null;
      if (gen !== this.gen || this.disposed) return;
      reports.push(evaluate(design, WORKLOADS[i]!, ctx, layout));
      i++;
      if (i < WORKLOADS.length) { this.timer = setTimeout(next, 0); return; }
      this.finish(design, reports, t0);
    };
    next();
  }

  private finish(design: GpuDesign, reports: Report[], t0: number) {
    const byId: Record<string, Report> = {};
    for (const r of reports) byId[r.workloadId] = r;
    const ref = byId['raster'] ?? reports[0]!;
    const tech = this.app.tech;
    let fmax = Infinity;
    for (const b of ref.blocks) if (b.fmaxGHz > 0 && b.fmaxGHz < fmax) fmax = b.fmaxGHz;
    if (!Number.isFinite(fmax)) fmax = 0;
    const t = ref.overlay.tempC;
    let sum = 0;
    for (let k = 0; k < t.length; k++) sum += t[k]!;
    const meanTempC = t.length ? sum / t.length : ref.peakTempC;
    const node = tech.nodes[design.pkg.node] ?? Object.values(tech.nodes)[0]!;
    let maxV = 0;
    for (const b of design.blocks) if (b.kind === 'power') maxV = Math.max(maxV, Math.min(node.vMax, Math.max(node.vMin, b.voltage)));
    if (maxV <= 0) maxV = node.vNominal;
    const mfg = manufacture({ design, tech, fmaxGHz: fmax, seed: this.app.evalContext(design).seed });
    const rel = reliability({
      node, peakTempC: ref.peakTempC, meanTempC, peakCurrentDensity: ref.peakCurrentDensity,
      maxVoltage: maxV, guardband: design.pkg.guardband, throttle: ref.throttle,
    });
    this.setBusy(false);
    this.onResult({ seq: ++this.seq, design, reports, byId, mfg, rel, meanTempC, maxVoltage: maxV, fmaxGHz: fmax, ms: performance.now() - t0 });
  }

  dispose() {
    this.disposed = true;
    this.gen++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

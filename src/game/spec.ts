/**
 * Turning a design into the numbers the market sees: scores, power, reliability, cost.
 * Pure and deterministic.
 */
import { evaluateSuite } from '../sim/evaluate';
import { manufacture, resolveNode } from '../sim/manufacturing';
import { reliability } from '../sim/reliability';
import type { GpuDesign, Report, TechCatalog } from '../sim/types';
import { WORKLOADS } from '../sim/workloads';
import type { ProductSpec } from './types';

/**
 * Architecture-family key: the sorted set of structural traits of a design. Sizes,
 * positions and numeric parameters do not matter; two designs share a family when they
 * use the same kinds of blocks, scheduler policies, clock techs and fixed functions,
 * the same link media, and the same single/multi clock-domain arrangement.
 */
export function familyOf(design: GpuDesign): string {
  const traits = new Set<string>();
  let clocks = 0;
  for (const b of design.blocks) {
    traits.add(`kind:${b.kind}`);
    if (b.kind === 'scheduler') traits.add(`sched:${b.policy}`);
    if (b.kind === 'clock') {
      traits.add(`clock:${b.tech}`);
      clocks++;
    }
    if (b.kind === 'fixed') {
      traits.add('fixed');
      traits.add(`fn:${b.fn}`);
    }
  }
  if (design.links.some((l) => l.medium === 'optical')) traits.add('optical');
  if (clocks > 1) traits.add('multiclock');
  return [...traits].sort().join('|');
}

export interface SpecContext {
  swBudget: number;
  maturity: number;
  seed: number;
}

/** Evaluate a design on every workload and fill in its product sheet. */
export function computeSpec(design: GpuDesign, tech: TechCatalog, ctx: SpecContext): ProductSpec {
  const reports = evaluateSuite(design, WORKLOADS, {
    tech,
    swBudget: ctx.swBudget,
    maturity: ctx.maturity,
    seed: ctx.seed,
  });
  const scores: Record<string, number> = {};
  for (const r of reports) scores[r.workloadId] = r.score;
  const raster = reports.find((r) => r.workloadId === 'raster') ?? reports[0];
  // Nominal fmax of the slowest clocked block, before guardband.
  let fmax = Infinity;
  for (const b of raster.blocks) if (b.fmaxGHz > 0 && b.fmaxGHz < fmax) fmax = b.fmaxGHz;
  if (!Number.isFinite(fmax)) fmax = 0;

  const mfg = manufacture({ design, tech, fmaxGHz: fmax, seed: ctx.seed });
  const rel = warrantyFailureRate(design, raster, tech);

  return {
    scores,
    powerW: raster.powerW,
    peakTempC: raster.peakTempC,
    failureRate: rel,
    compatibility: raster.compatibility,
    yield: mfg.yield,
    unitCost: mfg.unitCost,
    family: familyOf(design),
  };
}

/**
 * Warranty failure rate of a design from one evaluation report (normally 'raster'):
 * peak temperature, current density and throttle from the report, mean temperature as
 * the average of block temperatures, and the highest supply voltage of any power block.
 * An invalid design counts as failing outright.
 */
export function warrantyFailureRate(design: GpuDesign, report: Report, tech: TechCatalog): number {
  if (!report.valid) return 1;
  const node = resolveNode(tech, design.pkg.node);
  let tempSum = 0;
  for (const b of report.blocks) tempSum += b.tempC;
  const meanTempC = report.blocks.length > 0 ? tempSum / report.blocks.length : report.peakTempC;
  let maxVoltage = 0;
  for (const b of design.blocks) {
    if (b.kind === 'power') maxVoltage = Math.max(maxVoltage, Math.min(node.vMax, Math.max(node.vMin, b.voltage)));
  }
  if (maxVoltage <= 0) maxVoltage = node.vNominal;
  return reliability({
    node,
    peakTempC: report.peakTempC,
    meanTempC,
    peakCurrentDensity: report.peakCurrentDensity,
    maxVoltage,
    guardband: design.pkg.guardband,
    throttle: report.throttle,
  }).warrantyFailureRate;
}

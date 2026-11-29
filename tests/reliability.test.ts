import { describe, expect, it } from 'vitest';
import { reliability, wearRates } from '../src/sim/reliability';
import type { ProcessNode, ReliabilityInput } from '../src/sim/types';

const node: ProcessNode = {
  id: 'n7', name: 'N7', density: 10, gateDelayPs: 15, wireDelayPsPerCell: 8, switchNjPerUnit: 0.001,
  leakWPerUnit: 0.001, leakDoublingC: 20, vNominal: 0.9, vMin: 0.6, vMax: 1.1, vth: 0.3,
  defectsPerCell: 0.002, speedSigma: 0.05, routingLanesPerCell: 16, gridOhmsPerCell: 0.001,
  emLimitAPerCell: 2, lateralWPerK: 0.1, waferCost: 9000, maskCost: 2e7, waferCells: 70000,
};
const sane: ReliabilityInput = {
  node, peakTempC: 80, meanTempC: 65, peakCurrentDensity: 1, maxVoltage: 0.9, guardband: 0.1, throttle: 0,
};
const hot: ReliabilityInput = { ...sane, peakTempC: 105, meanTempC: 90, peakCurrentDensity: 2, maxVoltage: 0.9 * 1.15 };
const abuse: ReliabilityInput = {
  ...sane, peakTempC: 130, meanTempC: 115, peakCurrentDensity: 4, maxVoltage: 0.9 * 1.3, guardband: 0, throttle: 0.8,
};
const mttf = (i: ReliabilityInput) => reliability(i).mttfYears;

describe('calibration', () => {
  it('sane design: 15-25 years, 1-3% warranty', () => {
    const r = reliability(sane);
    expect(r.mttfYears).toBeGreaterThan(15);
    expect(r.mttfYears).toBeLessThan(25);
    expect(r.warrantyFailureRate).toBeGreaterThan(0.01);
    expect(r.warrantyFailureRate).toBeLessThan(0.03);
  });
  it('hot, at-limit, +15% V: 2-4 years', () => {
    const r = reliability(hot);
    expect(r.mttfYears).toBeGreaterThan(2);
    expect(r.mttfYears).toBeLessThan(4);
    expect(r.dominant).toBe('electromigration');
  });
  it('extreme abuse: under 1 year', () => {
    expect(mttf(abuse)).toBeLessThan(1);
    expect(reliability(abuse).warrantyFailureRate).toBeGreaterThan(0.99);
  });
});

describe('monotonicity', () => {
  it('hotter -> shorter life', () => {
    let prev = Infinity;
    for (const t of [60, 75, 90, 105, 120]) {
      const m = mttf({ ...sane, peakTempC: t, meanTempC: t - 15 });
      expect(m).toBeLessThan(prev);
      prev = m;
    }
  });
  it('higher current density -> shorter life', () => {
    let prev = Infinity;
    for (const j of [0.2, 1, 2, 3]) {
      const m = mttf({ ...sane, peakCurrentDensity: j });
      expect(m).toBeLessThan(prev);
      prev = m;
    }
  });
  it('higher voltage -> shorter life', () => {
    let prev = Infinity;
    for (const v of [0.85, 0.9, 0.95, 1.0, 1.05]) {
      const m = mttf({ ...sane, maxVoltage: v });
      expect(m).toBeLessThan(prev);
      prev = m;
    }
  });
  it('less guardband -> shorter life', () => {
    let prev = 0;
    for (const g of [0, 0.05, 0.1, 0.2, 0.3]) {
      const m = mttf({ ...sane, guardband: g });
      expect(m).toBeGreaterThan(prev);
      prev = m;
    }
  });
  it('more throttling -> more thermal cycling', () => {
    const a = wearRates(sane).thermalCycling;
    const b = wearRates({ ...sane, throttle: 0.5 }).thermalCycling;
    expect(b).toBeGreaterThan(a);
    expect(mttf({ ...sane, throttle: 0.5 })).toBeLessThan(mttf(sane));
  });
  it('EM is negligible when J is low and die is cool', () => {
    expect(wearRates({ ...sane, peakCurrentDensity: 0.2, peakTempC: 60 }).electromigration).toBeLessThan(0.001);
  });
});

describe('outputs', () => {
  it('warranty consistent with mttf ordering and within 0..1', () => {
    for (const i of [sane, hot, abuse]) {
      const r = reliability(i);
      expect(r.warrantyFailureRate).toBeGreaterThanOrEqual(0);
      expect(r.warrantyFailureRate).toBeLessThanOrEqual(1);
    }
    expect(reliability(hot).warrantyFailureRate).toBeGreaterThan(reliability(sane).warrantyFailureRate);
  });
  it('caps at 100 years with dominant none', () => {
    const r = reliability({ ...sane, peakTempC: 30, meanTempC: 30, peakCurrentDensity: 0, maxVoltage: 0.5, guardband: 0.3 });
    expect(r.mttfYears).toBe(100);
    expect(r.dominant).toBe('none');
  });
  it('dominant picks the largest mechanism', () => {
    expect(reliability({ ...sane, maxVoltage: 1.1 }).dominant).toBe('oxide-wear');
    expect(reliability({ ...sane, peakTempC: 110, throttle: 1 }).dominant).toBe('thermal-cycling');
    expect(reliability({ ...sane, peakCurrentDensity: 6 }).dominant).toBe('electromigration');
  });
  it('survives bad inputs', () => {
    const r = reliability({ ...sane, peakTempC: NaN, maxVoltage: NaN, node: { ...node, emLimitAPerCell: 0, vNominal: 0 } });
    expect(Number.isFinite(r.mttfYears)).toBe(true);
  });
});

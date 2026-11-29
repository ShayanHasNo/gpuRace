/**
 * Reliability model: three competing wear-out mechanisms, each a failure rate per year.
 *
 *   electromigration  A_EM * (J / Jlimit)^2 * exp(Ea/k * (1/T_ref - 1/T_peak))     (Black)
 *   thermal cycling   A_TC * (max(0, peak - 40) / 40)^2.5 * (1 + 4 * throttle)    (Coffin-Manson)
 *   oxide / aging     A_OX * exp(6 * (V/Vnom - 1)) * 2^((mean - 65) / 15)
 *                          * (0.12 / (0.02 + guardband))                          (g = 0.1 neutral)
 *
 * total = sum, mttfYears = min(100, 1 / total).
 *
 * Warranty: wear-out failures are not memoryless, so the 3-year failure fraction uses a
 * Weibull life distribution with shape WEIBULL_SHAPE = 2 and the same mean life:
 *   eta = mttf / Gamma(1 + 1/2),  warranty = 1 - exp(-(3 / eta)^2).
 * (A constant-rate 1 - exp(-3/mttf) cannot give both a ~20 year MTTF and ~1-3% warranty
 * returns: at MTTF 20 it would be 14%.)
 *
 * Calibration (asserted in tests/reliability.test.ts):
 *   case     peak  mean  J/Jlim  V/Vnom  gb    throttle | mttf     warranty
 *   sane      80    65    0.5    1.00   0.10   0       | ~20 y    ~1.7%
 *   hot      105    90    1.0    1.15   0.10   0       | ~2.4 y   ~70%
 *   abuse    130   115    2.0    1.30   0.00   0.8     | <0.5 y   ~100%
 * In the sane case the split is EM 0.01, TC 0.02, oxide 0.02 per year.
 */
import type { ReliabilityInput, ReliabilityResult } from './types';

const BOLTZMANN_EV = 8.617e-5;
/** Electromigration activation energy, eV. */
const EM_EA = 0.7;
const EM_REF_C = 80;
/** EM rate per year at J = Jlimit and 80 C peak. */
const A_EM = 0.04;
const EM_EXPONENT = 2;

const IDLE_C = 40;
const TC_REF_SWING = 40;
const TC_EXPONENT = 2.5;
/** Extra cycling per unit of throttle fraction. */
const TC_THROTTLE_K = 4;
/** TC rate per year at a 40 C swing with no throttling. */
const A_TC = 0.02;

/** Oxide wear e-folds every 1/6 of nominal voltage overdrive. */
const OX_VOLT_K = 6;
const OX_REF_MEAN_C = 65;
const OX_DOUBLING_C = 15;
const OX_GB_FLOOR = 0.02;
const OX_GB_NEUTRAL = 0.1;
/** Oxide rate per year at nominal voltage, 65 C mean, 0.1 guardband. */
const A_OX = 0.02;

const MAX_MTTF = 100;
const WARRANTY_YEARS = 3;
const WEIBULL_SHAPE = 2;
/** Gamma(1 + 1/shape) for shape 2 = sqrt(pi)/2. */
const WEIBULL_GAMMA = Math.sqrt(Math.PI) / 2;

const finite = (v: number, d: number) => (Number.isFinite(v) ? v : d);

export interface WearRates {
  electromigration: number;
  thermalCycling: number;
  oxideWear: number;
}

/** Per-mechanism failure rates per year (exported for UI breakdowns and tests). */
export function wearRates(input: ReliabilityInput): WearRates {
  const node = input.node;
  const peak = finite(input.peakTempC, EM_REF_C);
  const mean = finite(input.meanTempC, peak);
  const jLimit = node.emLimitAPerCell > 0 ? node.emLimitAPerCell : 1;
  const jRatio = Math.max(0, finite(input.peakCurrentDensity, 0)) / jLimit;
  const tPeakK = Math.max(200, peak + 273.15);
  const tRefK = EM_REF_C + 273.15;
  const arrhenius = Math.exp((EM_EA / BOLTZMANN_EV) * (1 / tRefK - 1 / tPeakK));
  const electromigration = A_EM * Math.pow(jRatio, EM_EXPONENT) * arrhenius;

  const swing = Math.max(0, peak - IDLE_C) / TC_REF_SWING;
  const throttle = Math.min(1, Math.max(0, finite(input.throttle, 0)));
  const thermalCycling = A_TC * Math.pow(swing, TC_EXPONENT) * (1 + TC_THROTTLE_K * throttle);

  const vNom = node.vNominal > 0 ? node.vNominal : 1;
  const overdrive = finite(input.maxVoltage, vNom) / vNom - 1;
  const gb = Math.max(0, finite(input.guardband, OX_GB_NEUTRAL));
  const oxideWear =
    A_OX *
    Math.exp(OX_VOLT_K * overdrive) *
    Math.pow(2, (mean - OX_REF_MEAN_C) / OX_DOUBLING_C) *
    ((OX_GB_FLOOR + OX_GB_NEUTRAL) / (OX_GB_FLOOR + gb));

  return { electromigration, thermalCycling, oxideWear };
}

export function reliability(input: ReliabilityInput): ReliabilityResult {
  const r = wearRates(input);
  const total = r.electromigration + r.thermalCycling + r.oxideWear;
  const mttfYears = total > 1 / MAX_MTTF ? 1 / total : MAX_MTTF;
  const eta = mttfYears / WEIBULL_GAMMA;
  const warrantyFailureRate = 1 - Math.exp(-Math.pow(WARRANTY_YEARS / eta, WEIBULL_SHAPE));

  let dominant: ReliabilityResult['dominant'] = 'none';
  if (mttfYears < MAX_MTTF) {
    dominant = 'electromigration';
    let best = r.electromigration;
    if (r.thermalCycling > best) {
      best = r.thermalCycling;
      dominant = 'thermal-cycling';
    }
    if (r.oxideWear > best) dominant = 'oxide-wear';
  }
  return { mttfYears, warrantyFailureRate, dominant };
}

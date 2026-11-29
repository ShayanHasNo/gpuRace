/**
 * Numeric formats, emulated honestly: values are really rounded or quantised, so the error a
 * narrow format introduces is measured from the computed output rather than assumed.
 */
import type { Precision } from '../sim/types';

export const BYTES: Record<Precision, number> = { fp64: 8, fp32: 4, fp16: 2, bf16: 2, int8: 1, int4: 0.5 };

export const isInteger = (p: Precision): boolean => p === 'int8' || p === 'int4';

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/** Round to IEEE half precision (round-to-nearest; overflow saturates to the largest half). */
export function toHalf(x: number): number {
  if (x === 0 || !Number.isFinite(x)) return x;
  const a = Math.abs(x);
  if (a >= 65520) return Math.sign(x) * 65504;
  // Exponent clamps at -14: below that halves are subnormal with a fixed step of 2^-24.
  const e = Math.max(-14, Math.floor(Math.log2(a)));
  const step = Math.pow(2, e - 10);
  return Math.round(x / step) * step;
}

/** Round to bfloat16: a float32 keeping only the top 8 bits of mantissa. */
export function toBf16(x: number): number {
  f32[0] = x;
  if (!Number.isFinite(f32[0])) return f32[0];
  u32[0] = (u32[0] + 0x8000) & 0xffff0000;
  return f32[0];
}

/** Round one value to a floating-point format. Integer formats go through quantize(). */
export function roundTo(x: number, p: Precision): number {
  switch (p) {
    case 'fp64':
      return x;
    case 'fp32':
      return Math.fround(x);
    case 'fp16':
      return toHalf(x);
    case 'bf16':
      return toBf16(x);
    default:
      return x;
  }
}

/** Round a whole array to a floating-point format, in a Float32Array (Float64Array for fp64). */
export function roundArray(data: ArrayLike<number>, p: Precision): Float32Array | Float64Array {
  if (p === 'fp64') return Float64Array.from(data);
  const out = new Float32Array(data.length);
  if (p === 'fp32') {
    for (let i = 0; i < out.length; i++) out[i] = data[i];
  } else {
    for (let i = 0; i < out.length; i++) out[i] = roundTo(data[i], p);
  }
  return out;
}

export interface Quantized {
  /** Signed integer codes. */
  q: Int8Array;
  /** Real value = q * scale. */
  scale: number;
}

/** Symmetric linear quantisation to int8 (-127..127) or int4 (-7..7). */
export function quantize(data: ArrayLike<number>, p: Precision): Quantized {
  const qmax = p === 'int4' ? 7 : 127;
  let peak = 0;
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i]);
    if (a > peak) peak = a;
  }
  const scale = peak > 0 ? peak / qmax : 1;
  const q = new Int8Array(data.length);
  for (let i = 0; i < q.length; i++) {
    const v = Math.round(data[i] / scale);
    q[i] = v > qmax ? qmax : v < -qmax ? -qmax : v;
  }
  return { q, scale };
}

/**
 * Relative error a correct implementation in this format can be expected to stay within,
 * for results built from roughly `terms` rounded products or sums.
 */
export function relativeTolerance(p: Precision, terms = 1): number {
  const eps: Record<Precision, number> = { fp64: 1e-13, fp32: 1.2e-7, fp16: 1e-4, bf16: 8e-4, int8: 2.5e-3, int4: 4e-2 };
  return eps[p] * Math.max(1, Math.sqrt(terms));
}

/** Compare two arrays; error is judged against the reference's own magnitude. */
export function compare(
  output: ArrayLike<number>,
  reference: ArrayLike<number>,
  relTol: number,
): { pass: boolean; maxError: number; meanError: number; tolerance: number; detail: string } {
  if (output.length !== reference.length) {
    return { pass: false, maxError: Infinity, meanError: Infinity, tolerance: 0, detail: 'Output has the wrong size.' };
  }
  let peak = 0;
  for (let i = 0; i < reference.length; i++) peak = Math.max(peak, Math.abs(reference[i]));
  const tolerance = relTol * Math.max(peak, 1e-30);
  let maxError = 0;
  let sum = 0;
  let bad = false;
  for (let i = 0; i < reference.length; i++) {
    const o = output[i];
    if (!Number.isFinite(o)) bad = true;
    const e = Math.abs(o - reference[i]);
    if (e > maxError) maxError = e;
    sum += e;
  }
  const meanError = reference.length ? sum / reference.length : 0;
  const pass = !bad && maxError <= tolerance;
  const fmt = (v: number) => (v === 0 ? '0' : v.toExponential(2));
  return {
    pass,
    maxError,
    meanError,
    tolerance,
    detail: bad
      ? 'The output contains values that are not finite.'
      : `max error ${fmt(maxError)} ${pass ? 'within' : 'exceeds'} ${fmt(tolerance)}`,
  };
}

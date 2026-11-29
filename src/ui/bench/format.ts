/** Pure unit formatting and keys for the testing lab. No DOM. */
import type { Config } from '../../workloads/types';

/** Three significant figures, trailing zeros trimmed. */
export function sig3(n: number, digits = 3): string {
  if (!Number.isFinite(n)) return '-';
  if (n === 0) return '0';
  const a = Math.abs(n);
  const mag = Math.floor(Math.log10(a)) + 1;
  const dec = Math.max(0, Math.min(6, digits - mag));
  const s = n.toFixed(dec);
  return dec > 0 ? s.replace(/\.?0+$/, '') : s;
}

const BIG: Array<[number, string]> = [[1e15, 'P'], [1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k']];
const SMALL: Array<[number, string]> = [[1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f']];

/** Value with an SI prefix: fmtSI(2.1e9, 'FLOPS') -> "2.1 GFLOPS", fmtSI(3e-12, 'J') -> "3 pJ". */
export function fmtSI(v: number, unit: string, digits = 3): string {
  if (!Number.isFinite(v)) return '-';
  if (v === 0) return `0 ${unit}`;
  const a = Math.abs(v);
  if (a >= 1) {
    for (const [f, p] of BIG) if (a >= f) return `${sig3(v / f, digits)} ${p}${unit}`;
    return `${sig3(v, digits)} ${unit}`;
  }
  for (const [f, p] of SMALL) if (a >= f) return `${sig3(v / f, digits)} ${p}${unit}`;
  return `${sig3(v / 1e-15, digits)} f${unit}`;
}

/** Time per run: ns, µs, ms, s, min, h. */
export function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '-';
  if (sec < 1e-6) return `${sig3(sec * 1e9)} ns`;
  if (sec < 1e-3) return `${sig3(sec * 1e6)} µs`;
  if (sec < 1) return `${sig3(sec * 1e3)} ms`;
  if (sec < 120) return `${sig3(sec)} s`;
  if (sec < 7200) return `${sig3(sec / 60)} min`;
  return `${sig3(sec / 3600)} h`;
}

/** Capacities (binary): B, KB, MB, GB. */
export function fmtBytes(b: number): string {
  if (!Number.isFinite(b)) return '-';
  const a = Math.abs(b);
  if (a < 1024) return `${Math.round(b)} B`;
  if (a < 1024 ** 2) return `${sig3(b / 1024)} KB`;
  if (a < 1024 ** 3) return `${sig3(b / 1024 ** 2)} MB`;
  return `${sig3(b / 1024 ** 3)} GB`;
}

/** Data rates (decimal, as memory vendors quote them): KB/s, MB/s, GB/s, TB/s. */
export function fmtRate(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '-';
  if (bytesPerSec < 1e6) return `${sig3(bytesPerSec / 1e3)} KB/s`;
  if (bytesPerSec < 1e9) return `${sig3(bytesPerSec / 1e6)} MB/s`;
  if (bytesPerSec < 1e12) return `${sig3(bytesPerSec / 1e9)} GB/s`;
  return `${sig3(bytesPerSec / 1e12)} TB/s`;
}

/** Operations per second: "148 M ops/s". */
export function fmtOps(opsPerSec: number): string {
  if (!Number.isFinite(opsPerSec) || opsPerSec <= 0) return '-';
  return fmtSI(opsPerSec, 'ops/s').replace(/ ([kMGTP])ops/, ' $1 ops');
}

/** Floating-point rate: MFLOPS, GFLOPS, TFLOPS. */
export function fmtFlops(flops: number): string {
  if (!Number.isFinite(flops) || flops <= 0) return '-';
  return fmtSI(flops, 'FLOPS');
}

export function fmtPct(f: number, digits = 0): string {
  if (!Number.isFinite(f)) return '-';
  return `${(f * 100).toFixed(digits)}%`;
}

export function fmtTemp(c: number): string {
  return Number.isFinite(c) ? `${c.toFixed(c >= 100 ? 0 : 1)} °C` : '-';
}

export function fmtGHz(g: number): string {
  if (!Number.isFinite(g) || g <= 0) return '-';
  return g < 1 ? `${sig3(g * 1000)} MHz` : `${sig3(g)} GHz`;
}

/** Errors are tiny: use exponent notation below 0.01. */
export function fmtErr(e: number): string {
  if (!Number.isFinite(e)) return '-';
  if (e === 0) return '0';
  return Math.abs(e) < 0.01 || Math.abs(e) >= 1e4 ? e.toExponential(2) : sig3(e);
}

/** "2.3×" for ratios. */
export function fmtRatio(r: number): string {
  if (!Number.isFinite(r) || r <= 0) return '-';
  return r >= 10 ? `${Math.round(r)}×` : `${sig3(r, 2)}×`;
}

/** Signed relative change of b against a: "+12%". */
export function fmtRel(a: number, b: number): string {
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === 0) return '-';
  const d = (b - a) / Math.abs(a);
  const s = Math.abs(d) >= 10 ? Math.round(d * 100).toString() : (d * 100).toFixed(Math.abs(d) < 0.1 ? 1 : 0);
  return `${d >= 0 ? '+' : ''}${s}%`;
}

/** Stable JSON with sorted keys. */
export function stableConfig(c: Config): string {
  return JSON.stringify(Object.keys(c).sort().map((k) => [k, c[k]]));
}

/** Cache key for a Prepared: identical inputs give identical keys. */
export function preparedKey(id: string, version: number, config: Config, precision: string, seed: number): string {
  return `${id}@${version}|${stableConfig(config)}|${precision}|${seed}`;
}

/** FNV-1a 32-bit hash of a string, as 8 hex digits. */
export function hashString(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** "size 128, tile 32" */
export function describeConfig(c: Config): string {
  return Object.entries(c).map(([k, v]) => `${k} ${v}`).join(', ');
}

/** Tick positions for a log axis over [lo, hi]: powers of `base`, thinned to at most `max`. */
export function logTicks(lo: number, hi: number, base = 4, max = 8): number[] {
  if (!(lo > 0) || !(hi > lo)) return [];
  const k0 = Math.ceil(Math.log(lo) / Math.log(base) - 1e-9), k1 = Math.floor(Math.log(hi) / Math.log(base) + 1e-9);
  const out: number[] = [];
  const step = Math.max(1, Math.ceil((k1 - k0 + 1) / max));
  for (let k = k0; k <= k1; k += step) out.push(Math.pow(base, k));
  return out;
}

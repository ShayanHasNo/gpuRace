/** Number, money and date formatting shared by the management screens. */
import { START_YEAR } from '../../game/types';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "$1.2M", "$450K", "$12.50", "-$3.4M". */
export function formatMoney(v: number): string {
  if (!Number.isFinite(v)) return '$-';
  const sign = v < 0 ? '-' : '';
  const a = Math.abs(v);
  let body: string;
  if (a >= 1e9) body = `${trim(a / 1e9)}B`;
  else if (a >= 1e6) body = `${trim(a / 1e6)}M`;
  else if (a >= 1e3) body = `${trim(a / 1e3, a >= 1e5 ? 0 : 1)}K`;
  else body = a >= 100 || Number.isInteger(a) ? String(Math.round(a)) : a.toFixed(2);
  return `${sign}$${body}`;
}

function trim(n: number, digits = n >= 100 ? 0 : n >= 10 ? 1 : 2): string {
  return n.toFixed(digits).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
}

/** "Mar 1999" for a game month (0 = January of START_YEAR). */
export function formatMonth(month: number): string {
  const m = Math.max(0, Math.floor(month));
  return `${MONTHS[m % 12]} ${START_YEAR + Math.floor(m / 12)}`;
}

/** "Q2 1999". */
export function formatQuarter(month: number): string {
  const m = Math.max(0, Math.floor(month));
  return `Q${Math.floor((m % 12) / 3) + 1} ${START_YEAR + Math.floor(m / 12)}`;
}

/** Number with SI suffix: 1.2k, 3.4M, 5.6G, 7.8T. Keeps about three significant digits. */
export function formatNum(v: number, digits = 3): string {
  if (!Number.isFinite(v)) return '-';
  const a = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  const units: Array<[number, string]> = [[1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k']];
  for (const [f, s] of units) if (a >= f) return `${sign}${sig(a / f, digits)}${s}`;
  return `${sign}${a < 1 && a > 0 ? sig(a, digits) : sig(a, digits)}`;
}

function sig(n: number, digits: number): string {
  if (n === 0) return '0';
  const mag = Math.floor(Math.log10(n)) + 1;
  const dec = Math.max(0, digits - mag);
  return n.toFixed(dec).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
}

/** 1,234,567 */
export function formatInt(v: number): string {
  if (!Number.isFinite(v)) return '-';
  return Math.round(v).toLocaleString('en-US');
}

/** Fraction -> "42%" (digits decimals). */
export function formatPct(f: number, digits = 0): string {
  if (!Number.isFinite(f)) return '-';
  return `${(f * 100).toFixed(digits)}%`;
}

/** Signed percentage change: "+12.5%". */
export function formatDelta(f: number, digits = 1): string {
  if (!Number.isFinite(f)) return '-';
  return `${f >= 0 ? '+' : ''}${(f * 100).toFixed(digits)}%`;
}

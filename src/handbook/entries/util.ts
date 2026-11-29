/** Shared helpers for the reference entries: number formatting, research gating, live-text plumbing. */
import { featureAllowed } from '../../game/allowed';
import { RESEARCH, STARTING_FEATURES } from '../../game/research';
import { TECH } from '../../sim/catalog';
import { analyzeLayout, type Layout } from '../../sim/layout';
import type { BlockReport, Report } from '../../sim/types';
import type { Entry, LiveContext } from '../types';

/** Features in `features` the company does not have at the start of the game (and so need research). */
export function needsOf(...features: string[]): string[] | undefined {
  const out = features.filter((f) => !featureAllowed(STARTING_FEATURES, f));
  return out.length ? out : undefined;
}

/** Every feature some research item unlocks whose key starts with `prefix` (e.g. 'depth:'). */
export function unlockedBy(prefix: string): string[] {
  const set = new Set<string>();
  for (const r of RESEARCH) for (const u of r.unlocks) if (u.startsWith(prefix)) set.add(u);
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** Highest value the company can use at the start for a numeric feature key ('depth', 'issue', ...). */
export function startCap(key: string): number {
  let best = 0;
  for (const f of STARTING_FEATURES) {
    if (!f.startsWith(`${key}:`)) continue;
    const n = Number(f.slice(key.length + 1));
    if (Number.isFinite(n) && n > best) best = n;
  }
  return best;
}

/** Name of the cheapest research item that unlocks a feature, for prose ("needs Heatpipe Tower"). */
export function researchName(feature: string): string {
  const hit = RESEARCH.find((r) => r.unlocks.includes(feature));
  return hit ? hit.name : feature;
}

/** Significant-digit formatting: 3 digits, no trailing noise. */
export function sig(n: number, digits = 3): string {
  if (!Number.isFinite(n)) return String(n);
  if (n === 0) return '0';
  const a = Math.abs(n);
  if (a >= 10 ** digits) return Math.round(n).toLocaleString('en-US');
  return String(Number(n.toPrecision(digits)));
}

export const pct = (x: number, digits = 0) => `${(x * 100).toFixed(digits)}%`;

/** "1.5", "2", "0.25": number as written in prose. */
export const num = (n: number) => String(Number(n.toPrecision(4)));

/** Format ops/s style rates: 1.2 G, 340 M. */
export function rate(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e12) return `${sig(n / 1e12)} T`;
  if (a >= 1e9) return `${sig(n / 1e9)} G`;
  if (a >= 1e6) return `${sig(n / 1e6)} M`;
  if (a >= 1e3) return `${sig(n / 1e3)} K`;
  return sig(n);
}

export function kb(n: number): string {
  if (n >= 1024) return `${sig(n / 1024)} MB`;
  return n >= 10 ? `${Math.round(n)} KB` : `${sig(n)} KB`;
}

export const list = (items: string[], and = 'and'): string =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} ${and} ${items[items.length - 1]}`;

/** Wrap a live function so it can never throw, and returns [] without a design. */
export function live(fn: (ctx: LiveContext) => string[]): NonNullable<Entry['live']> {
  return (ctx) => {
    try {
      const out = fn(ctx);
      return Array.isArray(out) ? out.filter((s) => typeof s === 'string' && s.length > 0) : [];
    } catch {
      return [];
    }
  };
}

/** The report, only if it is a valid one. */
export function validReport(ctx: LiveContext): Report | null {
  return ctx.report && ctx.report.valid ? ctx.report : null;
}

export function reportOf(ctx: LiveContext, id: string): BlockReport | undefined {
  return validReport(ctx)?.blocks.find((b) => b.id === id);
}

let layoutCache: { design: unknown; layout: Layout } | null = null;
/** Structure of the reader's design (routes, channels), cached for repeated live() calls. */
export function layoutOf(ctx: LiveContext): Layout | null {
  if (!ctx.design) return null;
  if (layoutCache && layoutCache.design === ctx.design) return layoutCache.layout;
  const layout = analyzeLayout(ctx.design, TECH);
  layoutCache = { design: ctx.design, layout };
  return layout;
}

/** The first n items, then "and N more". */
export function firstN<T>(items: T[], n: number): T[] {
  return items.slice(0, n);
}

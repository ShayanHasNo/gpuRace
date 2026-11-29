/** Helpers shared by the management screens: segments, naming, toasts, render scopes. */
import type { ActionResult, GameState, MarketSegment, Product } from '../../game/types';
import { h, toast, type Child } from '../kit/kit';
import './screens.css';

// ---- market segments (market.ts may not exist yet; load lazily) --------------------------------
let segmentsOverride: MarketSegment[] | null = null;
let loaded: MarketSegment[] | null = null;
let loading: Promise<MarketSegment[]> | null = null;

/** Supply segments explicitly (demos, tests). Pass null to go back to src/game/market.ts. */
export function setSegments(list: MarketSegment[] | null) { segmentsOverride = list; }

const marketModules = import.meta.glob('../../game/market.ts');

/** Resolve the segment list: override, else SEGMENTS from src/game/market.ts, else empty. */
export function loadSegments(): Promise<MarketSegment[]> {
  if (segmentsOverride) return Promise.resolve(segmentsOverride);
  if (loaded) return Promise.resolve(loaded);
  if (!loading) {
    const loader = Object.values(marketModules)[0];
    loading = (loader ? loader() : Promise.resolve({})).then((m) => {
      const s = (m as { SEGMENTS?: MarketSegment[] }).SEGMENTS;
      loaded = Array.isArray(s) ? s : [];
      return loaded;
    }, () => (loaded = []));
  }
  return loading;
}

/** Synchronous view of whatever segments are known right now. */
export function currentSegments(): MarketSegment[] { return segmentsOverride ?? loaded ?? []; }

// ---- naming -------------------------------------------------------------------------------------
export const PLAYER = 'player';
export function ownerName(s: GameState, owner: string): string {
  if (owner === PLAYER) return s.companyName;
  return s.rivals.find((r) => r.id === owner)?.name ?? owner;
}
export function isPlayerHolder(s: GameState, holder: string): boolean {
  return holder === PLAYER || holder === s.companyName;
}
export function unitsLastMonth(p: Product): number {
  let t = 0;
  for (const v of Object.values(p.lastSales)) t += v;
  return t;
}

/** Short column labels for the seven benchmarks (fallback: first word of the name). */
const SHORT: Record<string, string> = { raster: 'Raster', raytrace: 'Rays', compute: 'Compute', matrix: 'Tensor', esports: 'Esports', mobile: 'Mobile', workstation: 'Studio' };
export function shortBench(id: string, name?: string): string { return SHORT[id] ?? (name ? name.split(' ')[0]! : id); }

// ---- feedback -----------------------------------------------------------------------------------
/** Toast a failed ActionResult (and optionally a success message). Returns result.ok. */
export function report(res: ActionResult, okMessage?: string): boolean {
  if (!res.ok) toast(res.message ?? 'That did not work.', 'bad');
  else if (okMessage) toast(okMessage, 'good');
  return res.ok;
}

export type ChipTone = 'good' | 'warn' | 'bad' | 'info' | 'gold' | 'neutral';
export function chip(label: Child, tone: ChipTone = 'neutral'): HTMLElement {
  return h('span', { class: `sc-chip${tone === 'neutral' ? '' : ` sc-${tone}`}` }, label);
}

// ---- lifecycle ----------------------------------------------------------------------------------
/** Collects disposers; reset() runs and clears them (per render), dispose() is the final cleanup. */
export class Scope {
  private fns: Array<() => void> = [];
  add<T extends { destroy(): void } | (() => void)>(x: T): T { this.fns.push(typeof x === 'function' ? x : () => x.destroy()); return x; }
  reset() { const f = this.fns; this.fns = []; for (const fn of f) { try { fn(); } catch { /* ignore */ } } }
}

/** Standard screen shell: marks root, returns helper to swap content in one go. */
export function prepareRoot(root: HTMLElement): { setContent(...nodes: Array<Node | null>): void; release(): void } {
  root.classList.add('px-root', 'sc-screen');
  return {
    setContent: (...nodes) => root.replaceChildren(...nodes.filter((n): n is Node => !!n)),
    release: () => { root.classList.remove('sc-screen'); root.replaceChildren(); },
  };
}

/** A numeric text input with the shared look. */
export function numberInput(value: number, o: { min?: number; max?: number; step?: number; onInput?: (v: number) => void } = {}): HTMLInputElement {
  const i = h('input', { class: 'sc-input', type: 'number', value: String(value), min: o.min !== undefined ? String(o.min) : undefined, max: o.max !== undefined ? String(o.max) : undefined, step: String(o.step ?? 1) });
  i.addEventListener('input', () => o.onInput?.(Number(i.value)));
  return i;
}

export function empty(text: string): HTMLElement { return h('div', { class: 'sc-empty' }, text); }

/**
 * Research gating for the editor. Uses src/game/allowed.ts when it exists; otherwise
 * everything is allowed. Loaded through import.meta.glob so a missing file is not an error
 * (the glob simply matches nothing) in dev, build and tsc alike.
 */
import type { DesignIssue, GpuDesign } from '../../sim/types';

export interface AllowedModule {
  designIssuesForFeatures(design: GpuDesign, features: string[]): DesignIssue[];
  featureAllowed(features: string[], feature: string): boolean;
}

const candidates = import.meta.glob('../../game/allowed.ts');

export async function loadAllowed(): Promise<AllowedModule | null> {
  const loader = Object.values(candidates)[0];
  if (!loader) return null;
  try {
    const m = (await loader()) as Partial<AllowedModule>;
    if (typeof m.featureAllowed === 'function' && typeof m.designIssuesForFeatures === 'function') return m as AllowedModule;
  } catch {
    /* fall through: everything allowed */
  }
  return null;
}

export const NEEDS_RESEARCH = 'Needs research';

export class Gating {
  features: string[] = [];
  mod: AllowedModule | null = null;

  setFeatures(f: readonly string[]) { this.features = [...f]; }

  allowed(feature: string): boolean {
    if (!this.mod) return true;
    try { return this.mod.featureAllowed(this.features, feature); } catch { return true; }
  }

  /** Highest unlocked number for a numeric cap like 'die' or 'depth' (0 if none); absMax when not gated. */
  cap(prefix: string, absMax: number): number {
    if (!this.mod) return absMax;
    let best = -1;
    for (const f of this.features) {
      if (!f.startsWith(prefix + ':')) continue;
      const n = Number(f.slice(prefix.length + 1));
      if (Number.isFinite(n) && n > best) best = n;
    }
    return best < 0 ? 0 : Math.min(absMax, best);
  }

  issues(design: GpuDesign): DesignIssue[] {
    if (!this.mod) return [];
    try { return this.mod.designIssuesForFeatures(design, this.features); } catch { return []; }
  }
}

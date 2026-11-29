/** Plain-language comparison of two runs, generated from their numbers. Pure; no DOM. */
import type { BenchResult } from '../../workloads/bench';
import type { GpuDesign } from '../../sim/types';
import { explain, explainCtx } from './explain';
import { describeConfig, fmtBytes, fmtGHz, fmtOps, fmtPct, fmtRatio, fmtSI, fmtTime, preparedKey } from './format';

export interface Side { label: string; r: BenchResult; design: GpuDesign | null }

const keyOf = (r: BenchResult) => { const p = r.prepared; return preparedKey(p.workloadId, p.workloadVersion, p.config, p.precision, p.seed); };

/** True when both results were produced from exactly the same prepared inputs. */
export function sameInputs(a: BenchResult, b: BenchResult): boolean { return keyOf(a) === keyOf(b); }

function meanExecClock(r: BenchResult): number {
  let s = 0, n = 0;
  for (const b of r.report.blocks) if ((b.kind === 'compute' || b.kind === 'fixed') && b.clockGHz > 0) { s += b.clockGHz; n++; }
  return n ? s / n : 0;
}

function shareMap(r: BenchResult): Map<string, { share: number; label: string }> {
  const m = new Map<string, { share: number; label: string }>();
  for (const b of r.report.bottlenecks) m.set(b.key, { share: b.share, label: b.label });
  return m;
}

/** Two to four sentences: validity, speed, then the biggest measured differences. */
export function compareSummary(A: Side, B: Side): string[] {
  const out: string[] = [];
  const a = A.r, b = B.r;
  const unit = a.prepared.unit || 'run';

  for (const s of [A, B]) {
    if (!s.r.report.valid) out.push(`${s.label}'s design has errors, so its result does not count.`);
    else if (!s.r.prepared.validation.pass) out.push(`${s.label}'s computation failed verification (${s.r.prepared.validation.detail}), so its result does not count.`);
  }
  if (!sameInputs(a, b)) {
    out.push(`The inputs differ (${A.label}: ${a.prepared.precision}, ${describeConfig(a.prepared.config)}; ${B.label}: ${b.prepared.precision}, ${describeConfig(b.prepared.config)}), so part of the gap is the problem, not the hardware.`);
  }

  // Speed.
  if (a.timeSec > 0 && b.timeSec > 0) {
    const fast = a.timeSec <= b.timeSec ? A : B, slow = fast === A ? B : A;
    const ratio = slow.r.timeSec / fast.r.timeSec;
    if (ratio < 1.03) out.push(`Both finish one ${unit} in about the same time (${fmtTime(a.timeSec)} against ${fmtTime(b.timeSec)}).`);
    else out.push(`${fast.label} finishes ${ratio < 1.5 ? `${Math.round((1 - 1 / ratio) * 100)}% sooner` : `${fmtRatio(ratio)} sooner`}: ${fmtTime(fast.r.timeSec)} per ${unit} against ${fmtTime(slow.r.timeSec)}.`);
  }

  const cands: { w: number; text: string }[] = [];

  // Biggest bottleneck difference.
  const ma = shareMap(a), mb = shareMap(b);
  let best: { key: string; da: number; db: number; label: string } | null = null;
  for (const key of new Set([...ma.keys(), ...mb.keys()])) {
    const da = ma.get(key)?.share ?? 0, db = mb.get(key)?.share ?? 0;
    if (!best || Math.abs(da - db) > Math.abs(best.da - best.db)) best = { key, da, db, label: ma.get(key)?.label ?? mb.get(key)?.label ?? key };
  }
  if (best && Math.abs(best.da - best.db) > 0.05) {
    const e = explain(best.key, best.label);
    const hi = best.da >= best.db ? A : B, lo = hi === A ? B : A;
    const sh = Math.max(best.da, best.db), sl = Math.min(best.da, best.db);
    const what = e.laneTime ? "of its lanes' time" : 'of its throughput';
    const rest = sl > 0.02 ? `${lo.label} loses ${fmtPct(sl)}.` : `${lo.label} is hardly limited by it.`;
    cands.push({ w: Math.abs(best.da - best.db) * 3, text: `${hi.label} loses ${fmtPct(sh)} ${what} to ${e.noun}; ${rest}` });
  }

  // Cache against working set.
  const ca = explainCtx(a, A.design), cb = explainCtx(b, B.design);
  const ws = Math.max(ca.workingSet, cb.workingSet);
  const holds = (c: typeof ca) => c.largestKB > 0 && c.largestKB * 1024 >= c.workingSet;
  const cacheName = (s: Side, c: typeof ca) => (c.largestKB > 0 ? `${s.label}'s ${fmtBytes(c.largestKB * 1024)} cache` : `${s.label}, with no cache,`);
  const hitOf = (c: typeof ca) => c.caches.reduce((m, x) => (x.kb === c.largestKB ? x.hit : m), 0);
  if (holds(ca) !== holds(cb)) {
    const H = holds(ca) ? A : B, N = H === A ? B : A;
    const ch = H === A ? ca : cb, cn = H === A ? cb : ca;
    const gap = Math.abs(hitOf(ch) - hitOf(cn));
    const tail = cn.largestKB > 0 ? (gap < 0.03 ? `, though reuse is good enough that it still hits ${fmtPct(hitOf(cn))} of its traffic (against ${fmtPct(hitOf(ch))})` : ` and hits only ${fmtPct(hitOf(cn))} of its traffic against ${fmtPct(hitOf(ch))}`) : '';
    cands.push({ w: 0.5 + gap * 6 + (cn.largestKB > 0 ? 0 : 1), text: `${cacheName(H, ch)} holds the ${fmtBytes(ch.workingSet)} working set; ${cacheName(N, cn)} does not${tail}.` });
  } else if (ca.largestKB > 0 && cb.largestKB > 0) {
    const ha = hitOf(ca), hb = hitOf(cb);
    if (Math.abs(ha - hb) > 0.03) {
      const H = ha > hb ? A : B, N = H === A ? B : A;
      const ch = H === A ? ca : cb, cn = H === A ? cb : ca;
      const lead = holds(ca) ? `Both caches hold the ${fmtBytes(ws)} working set, but` : `Neither cache holds the ${fmtBytes(ws)} working set;`;
      cands.push({ w: Math.abs(ha - hb) * 4, text: `${lead} ${cacheName(H, ch)} hits ${fmtPct(Math.max(ha, hb))} of its traffic against ${fmtPct(Math.min(ha, hb))} for ${cacheName(N, cn).replace(/,$/, '')}.` });
    }
  }

  // Raw execution peak.
  if (a.peakOpsPerSec > 0 && b.peakOpsPerSec > 0) {
    const P = a.peakOpsPerSec >= b.peakOpsPerSec ? A : B, Q = P === A ? B : A;
    const ratio = P.r.peakOpsPerSec / Q.r.peakOpsPerSec;
    if (ratio > 1.5) {
      cands.push({ w: Math.log2(ratio) * 0.45, text: `${P.label}'s execution hardware peaks at ${fmtOps(P.r.peakOpsPerSec)} against ${fmtOps(Q.r.peakOpsPerSec)} (${fmtRatio(ratio)}), and achieves ${fmtPct(P.r.utilisation)} of it against ${fmtPct(Q.r.utilisation)}.` });
    }
  }

  // Clock.
  const ka = meanExecClock(a), kb = meanExecClock(b);
  if (ka > 0 && kb > 0) {
    const ratio = Math.max(ka, kb) / Math.min(ka, kb);
    if (ratio > 1.15) {
      const F = ka > kb ? A : B, S = F === A ? B : A;
      cands.push({ w: Math.log2(ratio) * 0.5, text: `${F.label}'s executors clock at ${fmtGHz(Math.max(ka, kb))} against ${fmtGHz(Math.min(ka, kb))} for ${S.label}.` });
    }
  }

  // Energy.
  if (a.energyJ > 0 && b.energyJ > 0) {
    const E = a.energyJ <= b.energyJ ? A : B, F = E === A ? B : A;
    const ratio = F.r.energyJ / E.r.energyJ;
    if (ratio > 1.3) {
      cands.push({ w: Math.log2(ratio) * 0.35, text: `${E.label} draws ${fmtSI(E.r.powerW, 'W')} against ${fmtSI(F.r.powerW, 'W')}, and each ${unit} costs ${fmtRatio(ratio)} less energy (${fmtSI(E.r.energyJ, 'J')} against ${fmtSI(F.r.energyJ, 'J')}).` });
    }
  }

  cands.sort((x, y) => y.w - x.w);
  for (const c of cands.slice(0, 2)) out.push(c.text);
  return out;
}

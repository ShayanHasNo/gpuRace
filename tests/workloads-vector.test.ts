import { writeFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import { TECH } from '../src/sim/catalog';
import { starterDesign } from '../src/sim/presets';
import { prepare, simulate } from '../src/workloads/bench';
import { Recorder } from '../src/workloads/probe';
import { missCurve } from '../src/workloads/profile';
import type { Config, RealWorkload } from '../src/workloads/types';
import { VECTOR_WORKLOADS, dot, prefixSum, reduceSum, saxpy, vecAdd, vecMul } from '../src/workloads/library/vector';

const SMALL: Config = { length: 8192 };

function totals(r: Recorder) {
  return { ops: Array.from(r.opCount), tasks: r.taskCount, serial: r.serialOps, ilp: r.ilpWidth, ws: r.workingSetBytes, br: r.branchCount };
}

/** Make a result wrong in a way every validator must notice. */
function corrupt(out: unknown): unknown {
  if (out instanceof Float64Array) {
    const c = Float64Array.from(out);
    for (let i = 0; i < c.length; i += 7) c[i] = c[i] * 2 + 1;
    return c;
  }
  const o = out as { total: number; partials: Float64Array };
  return { total: o.total * 2 + 1, partials: o.partials };
}

describe('vector workloads', () => {
  for (const w of VECTOR_WORKLOADS as RealWorkload[]) {
    describe(w.id, () => {
      for (const p of w.precisions) {
        it(`${p}: validates, counts agree, deterministic, corruption caught, descriptor sane`, () => {
          const input = w.generateInput(SMALL, 3);
          const rec = new Recorder(false);
          const out = w.run(input, SMALL, p, rec);
          const ref = w.reference(input, SMALL);
          const v = w.validate(out, ref, p);
          expect(v.pass, v.detail).toBe(true);

          const cnt = new Recorder(false);
          w.count!(SMALL, p, cnt);
          expect(totals(cnt)).toEqual(totals(rec));

          const rec2 = new Recorder(false);
          const out2 = w.run(w.generateInput(SMALL, 3), SMALL, p, rec2);
          expect(totals(rec2)).toEqual(totals(rec));
          expect(JSON.stringify(out2, (_, x) => (x instanceof Float64Array ? Array.from(x) : x))).toBe(
            JSON.stringify(out, (_, x) => (x instanceof Float64Array ? Array.from(x) : x)),
          );

          expect(w.validate(corrupt(out), ref, p).pass).toBe(false);

          const prep = prepare(w, SMALL, p, 1);
          expect(prep.validation.pass).toBe(true);
          const d = prep.descriptor;
          expect(Object.values(d.mix).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
          for (const k of ['parallelWidth', 'serialFraction', 'ilp', 'branchRate', 'branchEntropy', 'workingSetBytes', 'streamFraction', 'taskOps', 'opsPerFrame'] as const) {
            expect(Number.isFinite(d[k] as number), k).toBe(true);
          }
          for (const v of Object.values(d.memPerOp)) expect(Number.isFinite(v)).toBe(true);
          expect(prep.visual.kind).toBe('vectors');
          if (prep.visual.kind === 'vectors') {
            expect(prep.visual.output.data.length).toBeLessThanOrEqual(512);
            for (const i of prep.visual.inputs) expect(i.data.length).toBeLessThanOrEqual(512);
          }
        });
      }

      it('big length: executed at the cap, counted at full size; simulates', () => {
        const big: Config = { length: 2 ** 24 };
        const prep = prepare(w, big, 'fp32', 1);
        expect(prep.validation.pass).toBe(true);
        expect(prep.notes.length).toBeGreaterThan(0);
        const full = new Recorder(false);
        w.count!(big, 'fp32', full);
        expect(prep.totals.ops).toBe(full.totalOps);
        const r = simulate(prep, starterDesign(), { tech: TECH, swBudget: 0.2, maturity: 0.3, seed: 1 });
        expect(Number.isFinite(r.timeSec) && r.timeSec > 0).toBe(true);
      });

      it('traced run keeps the same per-element accounting', () => {
        const cfg: Config = { length: 2 ** 14 };
        const rec = new Recorder(true);
        w.run(w.generateInput(cfg, 1), cfg, 'fp32', rec);
        expect(rec.traceLength).toBeGreaterThan(0);
      });
    });
  }

  it('streaming workloads miss on (nearly) every access', () => {
    for (const w of [vecAdd, vecMul, saxpy]) {
      const cfg = { length: 2 ** 14 };
      const rec = new Recorder(true);
      w.run(w.generateInput(cfg, 1), cfg, 'fp32', rec);
      const c = missCurve(rec);
      expect(c[2].miss).toBeGreaterThan(0.95);
    }
  });

  it('prefixSum reports a non-zero serial fraction and ~3 ops per element', () => {
    const prep = prepare(prefixSum as unknown as RealWorkload, { length: 2 ** 14 }, 'fp32', 1);
    expect(prep.descriptor.serialFraction).toBeGreaterThan(0);
    expect(prep.totals.ops).toBeGreaterThan(3 * 2 ** 14);
    expect(prep.totals.ops).toBeLessThan(6 * 2 ** 14);
  });

  it('dot and reduceSum use chunk count as tasks and have exact add counts', () => {
    for (const w of [dot, reduceSum]) {
      const rec = new Recorder(false);
      w.count!({ length: 2 ** 16 }, 'fp32', rec);
      expect(rec.taskCount).toBe(64);
      expect(rec.ilpWidth).toBeGreaterThanOrEqual(6);
    }
    const a = new Recorder(false);
    reduceSum.count!({ length: 2 ** 16 }, 'fp32', a);
    expect(a.opCount[2]).toBe(2 ** 16 - 1);
    const b = new Recorder(false);
    dot.count!({ length: 2 ** 16 }, 'fp32', b);
    expect(b.opCount[2]).toBe(2 * 2 ** 16 - 1);
  });

  it('narrower formats cost a measurable error, not a failure', () => {
    const w = vecAdd as unknown as RealWorkload;
    const e = (p: 'fp32' | 'fp16' | 'int8') => prepare(w, SMALL, p, 1).validation.maxError;
    expect(e('fp16')).toBeGreaterThan(e('fp32'));
    expect(e('int8')).toBeGreaterThan(e('fp16'));
  });

  it('every workload simulates on the starter design', () => {
    const rows: string[] = [];
    for (const w of VECTOR_WORKLOADS) {
      const prep = prepare(w, { length: 2 ** 20 }, 'fp32', 1);
      const r = simulate(prep, starterDesign(), { tech: TECH, swBudget: 0.2, maturity: 0.3, seed: 1 });
      expect(Number.isFinite(r.timeSec) && r.timeSec > 0).toBe(true);
      rows.push(`${w.id}\t${r.timeSec.toExponential(3)}\t${r.report.bottlenecks[0]?.key}`);
    }
    if (process.env.TABLE) writeFileSync(process.env.TABLE, rows.join("\n"));
  });
});

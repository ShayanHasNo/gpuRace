import { describe, expect, it } from 'vitest';
import { TECH } from '../src/sim/catalog';
import { starterDesign } from '../src/sim/presets';
import { OP_CLASSES, type Precision } from '../src/sim/types';
import { prepare, simulate } from '../src/workloads/bench';
import { nbody } from '../src/workloads/library/nbody';
import { Recorder } from '../src/workloads/probe';

const CTX = { tech: TECH, swBudget: 0.2, maturity: 0.3, seed: 1 };
const CFG = { particles: 256, steps: 2 };

describe('nbody', () => {
  for (const precision of nbody.precisions as Precision[]) {
    describe(precision, () => {
      it('passes validation and yields a sane descriptor', () => {
        const p = prepare(nbody as never, CFG, precision, 7);
        expect(p.validation.pass, p.validation.detail).toBe(true);
        expect(p.validation.detail).toContain('energy drift');
        const d = p.descriptor;
        expect(OP_CLASSES.reduce((s, c) => s + d.mix[c], 0)).toBeCloseTo(1, 9);
        expect(d.mix.vec).toBeGreaterThan(0.99);
        expect(d.parallelWidth).toBe(256);
        expect(d.ilp).toBe(8);
        for (const v of [d.serialFraction, d.branchRate, d.branchEntropy, d.workingSetBytes, d.streamFraction, d.taskOps])
          expect(Number.isFinite(v)).toBe(true);
        const r = simulate(p, starterDesign(), CTX);
        expect(Number.isFinite(r.timeSec)).toBe(true);
        expect(r.timeSec).toBeGreaterThan(0);
      });

      it('count() matches run()', () => {
        const ran = new Recorder(false);
        nbody.run(nbody.generateInput(CFG, 3), CFG, precision, ran);
        const counted = new Recorder(false);
        nbody.count!(CFG, precision, counted);
        expect(Array.from(ran.opCount)).toEqual(Array.from(counted.opCount));
        expect(ran.regions.map((r) => r.bytes)).toEqual(counted.regions.map((r) => r.bytes));
        expect(ran.taskCount).toBe(counted.taskCount);
        expect(ran.ilpWidth).toBe(counted.ilpWidth);
      });

      it('is deterministic', () => {
        const a = prepare(nbody as never, CFG, precision, 5);
        const b = prepare(nbody as never, CFG, precision, 5);
        expect(JSON.stringify(a.descriptor)).toBe(JSON.stringify(b.descriptor));
        expect(a.validation).toEqual(b.validation);
      });

      it('fails validation when the output is corrupted', () => {
        const input = nbody.generateInput(CFG, 3);
        const out = nbody.run(input, CFG, precision, new Recorder(false));
        const ref = nbody.reference(input, CFG);
        expect(nbody.validate(out, ref, precision).pass).toBe(true);
        const bad = { ...out, pos: out.pos.slice() };
        bad.pos[10] += 0.05;
        expect(nbody.validate(bad, ref, precision).pass).toBe(false);
      });
    });
  }

  it('conserves energy to a small fraction in fp64', () => {
    const p = prepare(nbody as never, { particles: 512, steps: 4 }, 'fp64', 1);
    const m = /energy drift (\S+)% \(reference (\S+)%\)/.exec(p.validation.detail);
    expect(m).not.toBeNull();
    expect(Math.abs(Number(m![1]))).toBeLessThan(0.5);
  });

  it('verifies at a reduced particle count when asked for more, with exact counts for the full size', () => {
    const cfg = { particles: 8192, steps: 1 };
    expect(nbody.execConfig!(cfg).particles).toBe(4096);
    const p = prepare(nbody as never, cfg, 'fp32', 1);
    expect(p.validation.pass).toBe(true);
    expect(p.notes.length).toBeGreaterThan(0);
    expect(p.totals.tasks).toBe(8192);
    // 20 ops per pair, two force evaluations, plus integration.
    expect(p.totals.ops).toBe(20 * 8192 * 8192 * 2 + 18 * 8192);
  });

  it('the largest scene can be counted', () => {
    const rec = new Recorder(false);
    nbody.count!({ particles: 262144, steps: 8 }, 'fp32', rec);
    expect(Number.isFinite(rec.totalOps)).toBe(true);
    expect(rec.taskCount).toBe(262144);
  });

  it('visual returns the final positions as points', () => {
    const input = nbody.generateInput(CFG, 3);
    const out = nbody.run(input, CFG, 'fp32', new Recorder(false));
    const v = nbody.visual(input, out, CFG);
    expect(v.kind).toBe('points');
    if (v.kind === 'points') expect(v.x.length).toBe(256);
  });
});

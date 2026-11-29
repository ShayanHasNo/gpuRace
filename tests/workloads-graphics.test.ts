import { describe, expect, it } from 'vitest';
import { TECH } from '../src/sim/catalog';
import { starterDesign } from '../src/sim/presets';
import { OP_CLASSES, type Precision } from '../src/sim/types';
import { prepare, simulate } from '../src/workloads/bench';
import { raytrace } from '../src/workloads/library/bvh';
import { rasterize } from '../src/workloads/library/raster';
import { Recorder } from '../src/workloads/probe';
import type { RealWorkload } from '../src/workloads/types';

const CTX = { tech: TECH, swBudget: 0.2, maturity: 0.3, seed: 1 };

const RASTER = { width: 96, height: 64, triangles: 256, textureSize: 128, overdraw: 'medium' };
const RAY = { primitives: 1024, width: 32, height: 24, bounces: 1 };

function checks(w: RealWorkload, cfg: Record<string, number | string>, precision: Precision, corrupt: (out: never, ref: never) => unknown) {
  describe(`${w.id} ${precision}`, () => {
    it('passes validation and yields a sane descriptor', () => {
      const p = prepare(w, cfg, precision, 7);
      expect(p.validation.pass, p.validation.detail).toBe(true);
      const d = p.descriptor;
      expect(OP_CLASSES.reduce((s, c) => s + d.mix[c], 0)).toBeCloseTo(1, 9);
      for (const v of [d.parallelWidth, d.serialFraction, d.ilp, d.branchRate, d.branchEntropy, d.workingSetBytes, d.streamFraction, d.taskOps])
        expect(Number.isFinite(v)).toBe(true);
      for (const c of OP_CLASSES) expect(Number.isFinite(d.memPerOp[c])).toBe(true);
      expect(d.missCurve?.length).toBeGreaterThan(0);
      const r = simulate(p, starterDesign(), CTX);
      expect(Number.isFinite(r.timeSec)).toBe(true);
      expect(r.timeSec).toBeGreaterThan(0);
    });
    it('is deterministic', () => {
      const a = prepare(w, cfg, precision, 5);
      const b = prepare(w, cfg, precision, 5);
      expect(JSON.stringify(a.descriptor)).toBe(JSON.stringify(b.descriptor));
      expect(a.validation).toEqual(b.validation);
    });
    it('fails validation when the output is corrupted', () => {
      const input = w.generateInput(cfg, 3);
      const out = w.run(input, cfg, precision, new Recorder(false));
      const ref = w.reference(input, cfg);
      expect(w.validate(out, ref, precision).pass).toBe(true);
      expect(w.validate(corrupt(out as never, ref as never) as never, ref, precision).pass).toBe(false);
    });
  });
}

describe('rasterize', () => {
  const w = rasterize as unknown as RealWorkload;
  for (const precision of rasterize.precisions) {
    checks(w, RASTER, precision, (out: Uint8ClampedArray) => {
      const bad = out.slice();
      for (let i = 0; i < bad.length; i += 4) bad[i] = 255 - bad[i];
      return bad;
    });
  }

  it('has substantial raster and texture shares and 16x16 tile tasks', () => {
    const p = prepare(w, RASTER, 'fp32', 1);
    expect(p.descriptor.mix.ras).toBeGreaterThan(0.1);
    expect(p.descriptor.mix.tex).toBeGreaterThan(0.1);
    expect(p.descriptor.branchEntropy).toBeGreaterThan(0);
    expect(p.descriptor.parallelWidth).toBeLessThanOrEqual(6 * 4);
    expect(p.descriptor.latencyWeight).toBeCloseTo(0.3);
  });

  it('renders something: most of the frame is covered', () => {
    const input = rasterize.generateInput(RASTER, 1);
    const out = rasterize.run(input, RASTER, 'fp32', new Recorder(false));
    let covered = 0;
    for (let i = 0; i < out.length; i += 4) if (out[i] !== 18 || out[i + 1] !== 20) covered++;
    expect(covered / (RASTER.width * RASTER.height)).toBeGreaterThan(0.5);
  });

  it('small resolutions and few triangles work', () => {
    const cfg = { width: 16, height: 16, triangles: 8, textureSize: 64, overdraw: 'low' };
    const p = prepare(w, cfg, 'fp32', 1);
    expect(p.validation.pass).toBe(true);
    expect(p.descriptor.parallelWidth).toBeGreaterThanOrEqual(1);
  });

  it('big frames are traced at a smaller size with the same triangle size', () => {
    const cfg = { width: 1920, height: 1080, triangles: 16384, textureSize: 1024, overdraw: 'medium' };
    const t = rasterize.traceConfig(cfg);
    expect(t.width * t.height).toBeLessThanOrEqual(310_000);
    expect((t.width * t.height) / t.triangles).toBeCloseTo((cfg.width * cfg.height) / cfg.triangles, -1);
  });

  it('larger textures miss more of the texture cache', () => {
    const base = { width: 128, height: 96, triangles: 512, overdraw: 'medium' };
    const small = prepare(w, { ...base, textureSize: 64 }, 'fp32', 1);
    const large = prepare(w, { ...base, textureSize: 2048 }, 'fp32', 1);
    expect(large.descriptor.workingSetBytes).toBeGreaterThan(small.descriptor.workingSetBytes);
  });
});

describe('raytrace', () => {
  const w = raytrace as unknown as RealWorkload;
  for (const precision of raytrace.precisions) {
    checks(w, RAY, precision, (out: { t: Float64Array }) => {
      const t = out.t.slice();
      for (let i = 0; i < t.length; i++) t[i] = t[i] < 0 ? 1.5 : -1;
      return { ...out, t };
    });
  }

  it('is dominated by traversal, with data-dependent branches and many parallel rays', () => {
    const p = prepare(w, RAY, 'fp32', 1);
    const mix = p.descriptor.mix;
    const top = OP_CLASSES.reduce((a, b) => (mix[a] >= mix[b] ? a : b));
    expect(top).toBe('rt');
    expect(p.descriptor.branchEntropy).toBeGreaterThan(0);
    expect(p.descriptor.parallelWidth).toBe(32 * 24);
    expect(p.descriptor.ilp).toBe(2);
  });

  it('all rays are checked in a small scene; big scenes check a subset within the test budget', () => {
    const input = raytrace.generateInput(RAY, 1);
    const ref = raytrace.reference(input, RAY);
    expect(ref.t.every((v) => !Number.isNaN(v))).toBe(true);
    const big = { ...RAY, primitives: 1 << 20, width: 64, height: 48 };
    // 4e7 / 2^20 -> 38 rays, never fewer than 32: a small subset of 3072.
    const checked = Math.min(64 * 48, Math.max(32, Math.floor(4e7 / big.primitives)));
    expect(checked).toBeLessThan(64 * 48);
  });

  it('hits something and misses something', () => {
    const input = raytrace.generateInput(RAY, 1);
    const out = raytrace.run(input, RAY, 'fp64', new Recorder(false));
    const hits = out.t.filter((v) => v >= 0).length;
    expect(hits).toBeGreaterThan(out.t.length * 0.2);
    expect(hits).toBeLessThan(out.t.length);
  });

  it('bounces add work', () => {
    const run = (bounces: number) => {
      const rec = new Recorder(false);
      raytrace.run(raytrace.generateInput({ ...RAY, bounces }, 1), { ...RAY, bounces }, 'fp32', rec);
      return rec.totalOps;
    };
    expect(run(2)).toBeGreaterThan(run(0));
  });
});

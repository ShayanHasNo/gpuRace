import { writeFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import { TECH } from '../src/sim/catalog';
import { starterDesign } from '../src/sim/presets';
import { prepare, simulate } from '../src/workloads/bench';
import { Recorder } from '../src/workloads/probe';
import { missCurve } from '../src/workloads/profile';
import type { Config, RealWorkload } from '../src/workloads/types';
import { IMAGE_WORKLOADS, alphaBlend, colorConvert, convolve, histogramEqualize, resize, testImage, threshold } from '../src/workloads/library/image';

const base = { width: 96, height: 80, pattern: 'scene' };
const CONFIGS: Record<string, Config[]> = {
  convolve: ['box3', 'box5', 'box7', 'gauss5', 'gauss9', 'sharpen', 'sobel', 'emboss'].flatMap((kernel) => [
    { ...base, kernel, mode: 'full' },
    { ...base, kernel, mode: 'separable' },
  ]),
  resize: ['0.25', '0.5', '2', '4'].map((scale) => ({ ...base, scale })),
  colorConvert: [{ ...base, gamma: 'off' }, { ...base, gamma: 'on' }],
  threshold: [{ ...base, threshold: 128 }, { ...base, pattern: 'noise', threshold: 96 }],
  alphaBlend: ['ramp', 'radial', 'noise'].map((mask) => ({ ...base, other: 'checker', mask })),
  histogramEqualize: [base, { ...base, pattern: 'text-like' }, { ...base, pattern: 'checker' }],
};

function totals(r: Recorder) {
  return { ops: Array.from(r.opCount), tasks: r.taskCount, serial: r.serialOps, ilp: r.ilpWidth, ws: r.workingSetBytes, br: r.branchCount };
}

function corrupt(out: unknown): unknown {
  if (out instanceof Uint8ClampedArray) {
    const c = new Uint8ClampedArray(out);
    for (let i = 0; i < c.length; i += 4) c[i] = c[i] > 100 ? 0 : 255;
    return c;
  }
  const o = out as { mask: Uint8ClampedArray; luma: unknown; threshold: number; taken: number };
  const mask = new Uint8ClampedArray(o.mask);
  for (let i = 0; i < mask.length; i += 40) mask[i] = mask[i] === 255 ? 0 : 255;
  return { ...o, mask };
}

const sameOut = (a: unknown, b: unknown) =>
  JSON.stringify(a, (_, x) => (ArrayBuffer.isView(x) ? Array.from(x as unknown as ArrayLike<number>) : x)) ===
  JSON.stringify(b, (_, x) => (ArrayBuffer.isView(x) ? Array.from(x as unknown as ArrayLike<number>) : x));

describe('test image generator', () => {
  it('is deterministic, distinct per pattern, and opaque', () => {
    const seen = new Set<string>();
    for (const p of ['scene', 'noise', 'checker', 'text-like']) {
      const a = testImage(64, 48, 5, p);
      const b = testImage(64, 48, 5, p);
      expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
      expect(Buffer.from(a).equals(Buffer.from(testImage(64, 48, 6, p)))).toBe(p === 'checker' ? false : false);
      for (let i = 3; i < a.length; i += 4) expect(a[i]).toBe(255);
      seen.add(Buffer.from(a).toString('base64'));
    }
    expect(seen.size).toBe(4);
  });
});

describe('image workloads', () => {
  for (const w of IMAGE_WORKLOADS) {
    describe(w.id, () => {
      for (const cfg of CONFIGS[w.id]) {
        for (const p of w.precisions) {
          const label = `${p} ${JSON.stringify(cfg)}`;
          it(label, () => {
            const input = w.generateInput(cfg, 3);
            const rec = new Recorder(false);
            const out = w.run(input, cfg, p, rec);
            const ref = w.reference(input, cfg);
            const v = w.validate(out, ref, p);
            expect(v.pass, v.detail).toBe(true);

            const cnt = new Recorder(false);
            w.count!(cfg, p, cnt);
            const a = totals(cnt);
            const b = totals(rec);
            if (w.id === 'threshold') {
              expect(cnt.branchCount).toBe(rec.branchCount);
              a.br = b.br;
            }
            expect(a).toEqual(b);

            const rec2 = new Recorder(false);
            const out2 = w.run(w.generateInput(cfg, 3), cfg, p, rec2);
            expect(totals(rec2)).toEqual(b);
            expect(rec2.branchTaken).toBe(rec.branchTaken);
            expect(sameOut(out, out2)).toBe(true);

            expect(w.validate(corrupt(out), ref, p).pass).toBe(false);

            const prep = prepare(w, cfg, p, 1);
            expect(prep.validation.pass).toBe(true);
            const d = prep.descriptor;
            expect(Object.values(d.mix).reduce((x, y) => x + y, 0)).toBeCloseTo(1, 9);
            for (const k of ['parallelWidth', 'serialFraction', 'ilp', 'branchRate', 'branchEntropy', 'workingSetBytes', 'streamFraction', 'taskOps', 'opsPerFrame'] as const) {
              expect(Number.isFinite(d[k] as number), k).toBe(true);
            }
            for (const m of Object.values(d.memPerOp)) expect(Number.isFinite(m)).toBe(true);
            expect(prep.visual.kind).toBe('images');
          });
        }
      }

      it('a large request is executed at the cap, counted at full size, and simulates', () => {
        const big = { ...CONFIGS[w.id][0], width: 2048, height: 1024 };
        const prep = prepare(w, big, 'fp32', 1);
        expect(prep.validation.pass, prep.validation.detail).toBe(true);
        expect(prep.notes.length).toBeGreaterThan(0);
        const r = simulate(prep, starterDesign(), { tech: TECH, swBudget: 0.2, maturity: 0.3, seed: 1 });
        expect(Number.isFinite(r.timeSec) && r.timeSec > 0).toBe(true);
      });
    });
  }

  it('separable Gaussian reports fewer ops than full, and an extra pass', () => {
    for (const kernel of ['gauss5', 'gauss9', 'box7']) {
      const full = new Recorder(false);
      const sep = new Recorder(false);
      convolve.count!({ ...base, kernel, mode: 'full' }, 'fp32', full);
      convolve.count!({ ...base, kernel, mode: 'separable' }, 'fp32', sep);
      expect(sep.totalOps).toBeLessThan(full.totalOps);
      expect(sep.regions.length).toBe(full.regions.length + 1);
    }
    // Kernels that are not separable ignore the option.
    const a = new Recorder(false);
    const b = new Recorder(false);
    convolve.count!({ ...base, kernel: 'sobel', mode: 'full' }, 'fp32', a);
    convolve.count!({ ...base, kernel: 'sobel', mode: 'separable' }, 'fp32', b);
    expect(a.totalOps).toBe(b.totalOps);
  });

  it('threshold reports the true number of pixels above the threshold', () => {
    for (const precision of ['fp32', 'int8'] as const) {
      for (const pattern of ['scene', 'noise', 'text-like']) {
        const cfg = { ...base, pattern, threshold: 128 };
        const input = threshold.generateInput(cfg, 9);
        const rec = new Recorder(false);
        const out = threshold.run(input, cfg, precision, rec);
        let above = 0;
        for (let i = 0; i < cfg.width * cfg.height; i++) if (out.mask[i * 4] === 255) above++;
        expect(rec.branchCount).toBe(cfg.width * cfg.height);
        expect(rec.branchTaken).toBe(above);
        expect(out.taken).toBe(above);
        if (precision === 'int8') {
          let exact = 0;
          for (let i = 0; i < cfg.width * cfg.height; i++) if ((77 * input[i * 4] + 150 * input[i * 4 + 1] + 29 * input[i * 4 + 2] + 128) >> 8 > 128) exact++;
          expect(above).toBe(exact);
        }
      }
    }
    // Branch behaviour reaches the descriptor: noise at mid threshold is less predictable than a low cutoff.
    const mid = prepare(threshold as unknown as RealWorkload, { ...base, pattern: 'noise', threshold: 128 }, 'fp32', 1).descriptor;
    const low = prepare(threshold as unknown as RealWorkload, { ...base, pattern: 'noise', threshold: 32 }, 'fp32', 1).descriptor;
    expect(mid.branchEntropy).toBeGreaterThan(low.branchEntropy);
  });

  it('colour conversion streams (miss ~1) while convolution reuses rows (miss falls)', () => {
    const cfg = { width: 128, height: 128, pattern: 'scene' };
    const cc = new Recorder(true);
    colorConvert.run(colorConvert.generateInput({ ...cfg, gamma: 'off' }, 1), { ...cfg, gamma: 'off' }, 'fp32', cc);
    const cv = new Recorder(true);
    const ccfg = { ...cfg, kernel: 'gauss5', mode: 'full' };
    convolve.run(convolve.generateInput(ccfg, 1), ccfg, 'fp32', cv);
    const at = (rec: Recorder, bytes: number) => missCurve(rec).find((p) => p.bytes >= bytes)!.miss;
    const imageBytes = 128 * 128 * 4 * 4;
    for (const kb of [1, 4, 16, 64]) expect(at(cc, kb * 1024)).toBeGreaterThan(0.95);
    expect(imageBytes).toBeGreaterThan(64 * 1024);
    expect(at(cv, 64 * 1024)).toBeLessThan(0.5);
    expect(at(cv, 16 * 1024)).toBeLessThan(at(cv, 512));
  });

  it('histogram equalisation has a serial part and data-dependent table touches', () => {
    const cfg = { ...base, pattern: 'scene' };
    const prep = prepare(histogramEqualize as unknown as RealWorkload, cfg, 'fp32', 1);
    expect(prep.descriptor.serialFraction).toBeGreaterThan(0);
    const rec = new Recorder(true);
    histogramEqualize.run(histogramEqualize.generateInput(cfg, 1), cfg, 'fp32', rec);
    expect(rec.randomTouches.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    expect(prep.descriptor.streamFraction).toBeLessThan(0.9);
  });

  it('resize touches scattered texels when shrinking and streams runs when enlarging', () => {
    const touches = (scale: string) => {
      const rec = new Recorder(true);
      const cfg = { ...base, scale };
      resize.run(resize.generateInput(cfg, 1), cfg, 'fp32', rec);
      return { random: rec.randomTouches.reduce((a, b) => a + b, 0), stream: rec.streamTouches.reduce((a, b) => a + b, 0) };
    };
    expect(touches('0.5').random).toBeGreaterThan(0);
    expect(touches('2').random).toBe(0);
    expect(alphaBlend.precisions).toContain('int8');
  });

  it('every workload simulates on the starter design', () => {
    const rows: string[] = [];
    for (const w of IMAGE_WORKLOADS) {
      const cfg = { ...CONFIGS[w.id][0], width: 1024, height: 1024 };
      const prep = prepare(w, cfg, 'fp32', 1);
      const r = simulate(prep, starterDesign(), { tech: TECH, swBudget: 0.2, maturity: 0.3, seed: 1 });
      expect(Number.isFinite(r.timeSec) && r.timeSec > 0).toBe(true);
      rows.push(`${w.id}\t${r.timeSec.toExponential(3)}\t${r.report.bottlenecks[0]?.key}`);
    }
    if (process.env.TABLE) writeFileSync(process.env.TABLE, rows.join("\n"));
  });
});

import { describe, expect, it } from 'vitest';
import { evaluate, evaluateSuite, MODEL } from '../src/sim/evaluate';
import { WORKLOADS } from '../src/sim/workloads';
import type { Block, ComputeBlock, FixedFn, GpuDesign, Report, UnitKind, Workload } from '../src/sim/types';
import {
  TECH, WORKLOAD_BY_ID, block, blockReport, clone, ctx, errorCodes, mapKind, rng, run, runW, setFocus, setVoltage,
  starterDesign, synthetic, withBlock, withPkg, withoutBlock,
} from './helpers';

// ---------------------------------------------------------------------------
// Fixtures. Everything a property depends on is set explicitly here instead of being inherited
// from starterDesign(), so the tests keep meaning the same thing if the preset is retuned.
// ---------------------------------------------------------------------------

const ALL_FOCUS = { shader: 1, batch: 1, hints: 1, locality: 1 };

/** The starter chip with an explicit, even software focus. */
function base(): GpuDesign {
  return setFocus(starterDesign(), ALL_FOCUS);
}

/** Same chip but core0 leans to vector math and core1 to texturing. */
function hetero(): GpuDesign {
  const d = base();
  block<ComputeBlock>(d, 'core0').units = { alu: 1, fp: 1, vec: 6, tex: 0.5, bp: 0.5 };
  block<ComputeBlock>(d, 'core1').units = { alu: 1, fp: 1, vec: 0.5, tex: 6, bp: 0.5 };
  return d;
}

/** Adds a 2x2 fixed-function block in the free top-right corner, linked to scheduler and cache. */
function addFixed(d: GpuDesign, fn: FixedFn, id = 'fx0', at = { x: 7, y: 0 }): GpuDesign {
  const out = clone(d);
  out.blocks.push({ id, kind: 'fixed', fn, ...at, w: 2, h: 2, pipelineDepth: 6 } as Block);
  out.links.push({ a: 'sched0', b: id, lanes: 2, medium: 'metal' }, { a: 'cache0', b: id, lanes: 4, medium: 'metal' });
  return out;
}

/** Adds a 2x2 compute block in the same corner, linked the same way. */
function addCompute(d: GpuDesign, id = 'cx0', at = { x: 7, y: 0 }): GpuDesign {
  const out = clone(d);
  out.blocks.push({
    id, kind: 'compute', ...at, w: 2, h: 2, pipelineDepth: 5, issueWidth: 1,
    units: { alu: 2, fp: 3, vec: 1, tex: 3, bp: 0.5 },
  } as Block);
  out.links.push({ a: 'sched0', b: id, lanes: 2, medium: 'metal' }, { a: 'cache0', b: id, lanes: 4, medium: 'metal' });
  return out;
}

const score = (d: GpuDesign, wl: string, c = ctx()) => run(d, wl, c).score;
const scoreW = (d: GpuDesign, w: Workload, c = ctx()) => runW(d, w, c).score;

/** Texture-bound shading: half the ops are texture fetches, the rest fp and a little raster/alu. */
const TEX_HEAVY = synthetic({
  mix: { alu: 0.1, fp: 0.3, tex: 0.5, ras: 0.1 },
  memPerOp: { tex: 0.5, ras: 0.05 },
  burstiness: 0.3,
});
/** The raster scene with a bursty frame load (the derived raster is only mildly bursty). */
const BURSTY_RASTER = synthetic({
  mix: { alu: 0.13, fp: 0.47, tex: 0.1, ras: 0.3 },
  memPerOp: { tex: 0.5, ras: 0.056 },
  burstiness: 0.7,
});
const share = (r: Report, key: string) => r.bottlenecks.find((b) => b.key === key)?.share ?? 0;
const increasing = (xs: number[]) => xs.every((x, i) => i === 0 || x > xs[i - 1]);
const decreasing = (xs: number[]) => xs.every((x, i) => i === 0 || x < xs[i - 1]);

/** Every number in a report, with a path for error messages. */
function numbersIn(r: Report): [string, number][] {
  const out: [string, number][] = [];
  const add = (k: string, v: number) => out.push([k, v]);
  for (const k of ['score', 'fps', 'opsPerSec', 'powerW', 'efficiency', 'peakTempC', 'throttle', 'compatibility', 'peakCurrentDensity'] as const) {
    add(k, r[k]);
  }
  add('p50', r.frameTimeMs.p50);
  add('p99', r.frameTimeMs.p99);
  r.bottlenecks.forEach((b, i) => add(`bottleneck[${i}:${b.key}]`, b.share));
  r.blocks.forEach((b) => {
    for (const k of ['fmaxGHz', 'clockGHz', 'voltage', 'tempC', 'dynamicW', 'leakageW', 'utilisation', 'opsPerSec'] as const) {
      add(`${b.id}.${k}`, b[k]);
    }
    if (b.timeShare) for (const [k, v] of Object.entries(b.timeShare)) add(`${b.id}.timeShare.${k}`, v);
    if (b.hitRate !== undefined) add(`${b.id}.hitRate`, b.hitRate);
    if (b.capacityKB !== undefined) add(`${b.id}.capacityKB`, b.capacityKB);
  });
  r.links.forEach((l, i) => {
    add(`link[${i}].length`, l.lengthCells);
    add(`link[${i}].delayPs`, l.delayPs);
    add(`link[${i}].utilisation`, l.utilisation);
    add(`link[${i}].congestion`, l.congestion);
  });
  for (const k of ['tempC', 'powerW', 'voltage', 'congestion'] as const) {
    const a = r.overlay[k];
    for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) add(`overlay.${k}[${i}]`, a[i]);
  }
  return out;
}

const fingerprint = (r: Report) =>
  JSON.stringify({
    ...r,
    overlay: {
      w: r.overlay.w, h: r.overlay.h,
      tempC: Array.from(r.overlay.tempC), powerW: Array.from(r.overlay.powerW),
      voltage: Array.from(r.overlay.voltage), congestion: Array.from(r.overlay.congestion),
    },
  });

// ---------------------------------------------------------------------------
// Determinism and numeric robustness
// ---------------------------------------------------------------------------

describe('determinism', () => {
  it('the same inputs give an identical report, overlay included', () => {
    for (const w of WORKLOADS) {
      const d = hetero();
      expect(fingerprint(run(d, w.id))).toBe(fingerprint(run(clone(d), w.id)));
    }
  });

  it('does not depend on what was evaluated before it', () => {
    const d = base();
    const first = fingerprint(run(d, 'raster'));
    run(hetero(), 'workstation');
    run(withPkg(setVoltage(d, 3.2), { cooler: 'passive' }), 'mobile');
    run(addFixed(hetero(), 'mat'), 'matrix');
    expect(fingerprint(run(d, 'raster'))).toBe(first);
  });

  it('does not mutate the design it is given', () => {
    const d = hetero();
    const before = JSON.stringify(d);
    run(d, 'workstation');
    expect(JSON.stringify(d)).toBe(before);
  });

  it('evaluateSuite equals evaluating each workload on its own', () => {
    const d = hetero();
    const suite = evaluateSuite(d, WORKLOADS, ctx());
    expect(suite).toHaveLength(WORKLOADS.length);
    suite.forEach((r, i) => expect(fingerprint(r)).toBe(fingerprint(run(d, WORKLOADS[i].id))));
  });

  it('the evaluation seed does not change the performance numbers', () => {
    // seed is documented as manufacturing variation only
    const a = run(base(), 'raster', ctx({ seed: 1 }));
    const b = run(base(), 'raster', ctx({ seed: 99 }));
    expect(b.score).toBe(a.score);
  });
});

describe('report sanity on the starter design', () => {
  for (const w of WORKLOADS) {
    it(`${w.id}: finite, in range and self-consistent`, () => {
      const r = run(base(), w.id);
      expect(r.valid).toBe(true);
      for (const [k, v] of numbersIn(r)) expect(Number.isFinite(v), k).toBe(true);
      expect(r.score).toBeGreaterThan(0);
      expect(r.fps).toBeGreaterThan(0);
      expect(r.frameTimeMs.p99).toBeGreaterThanOrEqual(r.frameTimeMs.p50);
      expect(r.frameTimeMs.p50).toBeCloseTo(1000 / r.fps, 6);
      expect(r.efficiency).toBeCloseTo(r.score / r.powerW, 9);
      expect(r.throttle).toBeGreaterThanOrEqual(0);
      expect(r.throttle).toBeLessThanOrEqual(1);
      expect(r.compatibility).toBeGreaterThan(0);
      expect(r.compatibility).toBeLessThanOrEqual(1);
      expect(r.peakTempC).toBeGreaterThan(TECH.coolers['alu-fan'].ambientC);
      expect(r.blocks).toHaveLength(base().blocks.length);
      expect(r.overlay.tempC).toHaveLength(r.overlay.w * r.overlay.h);
      for (const b of r.bottlenecks) {
        expect(b.share).toBeGreaterThan(0);
        expect(b.share).toBeLessThanOrEqual(1 + 1e-9);
      }
      for (let i = 1; i < r.bottlenecks.length; i++) expect(r.bottlenecks[i].share).toBeLessThanOrEqual(r.bottlenecks[i - 1].share);
      for (const b of r.blocks) {
        if (!b.timeShare) continue;
        const t = b.timeShare;
        expect(t.execute + t.branch + t.memory + t.dispatch + t.idle, `${b.id} time shares`).toBeCloseTo(1, 6);
        for (const v of Object.values(t)) expect(v).toBeGreaterThanOrEqual(-1e-12);
      }
    });
  }
});

/** A random but structurally valid perturbation of the starter design, within documented ranges. */
function randomDesign(seed: number): GpuDesign {
  const r = rng(seed);
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
  const between = (lo: number, hi: number) => lo + (hi - lo) * r();
  const int = (lo: number, hi: number) => Math.floor(between(lo, hi + 1 - 1e-9));
  const d = starterDesign();
  const nodeId = r() < 0.5 ? 'n250' : pick(Object.keys(TECH.nodes));
  const node = TECH.nodes[nodeId];
  d.pkg = {
    node: nodeId,
    memory: pick(Object.keys(TECH.memories)),
    memoryGB: Math.pow(10, between(-2.5, 1.7)),
    cooler: pick(Object.keys(TECH.coolers)),
    vrmPhases: int(2, 24),
    guardband: between(0, 0.3),
    cacheRedundancy: between(0, 0.2),
  };
  d.software.focus = { shader: r(), batch: r(), hints: r(), locality: r() };
  for (const b of d.blocks) {
    switch (b.kind) {
      case 'compute':
        b.pipelineDepth = int(3, 24);
        b.issueWidth = int(1, 8);
        b.units = { alu: between(0, 6), fp: between(0, 6), vec: between(0, 6), tex: between(0, 6), bp: between(0, 3) };
        b.units[pick(['alu', 'fp', 'vec', 'tex'] as UnitKind[])] += 0.5;
        break;
      case 'cache':
        b.assoc = pick([1, 2, 4, 8, 16]);
        b.lineBytes = pick([32, 64, 128, 256, 512]);
        b.cell = pick(Object.keys(TECH.cacheCells));
        break;
      case 'scheduler':
        b.policy = pick(['static', 'roundrobin', 'worksteal', 'deadline', 'tiled'] as const);
        b.queueDepth = int(4, 256);
        break;
      case 'clock':
        b.tech = pick(Object.keys(TECH.clocks));
        b.targetGHz = r() < 0.3 ? between(0.05, 6) : null;
        break;
      case 'power':
        b.voltage = between(node.vMin, node.vMax);
        break;
      default:
    }
  }
  for (const l of d.links) {
    l.lanes = int(1, 64);
    l.medium = r() < 0.25 ? 'optical' : 'metal';
  }
  // Optionally add a router between the cache and the cores and a fixed block.
  if (r() < 0.4) {
    d.blocks.push({ id: 'r0', kind: 'router', x: 5, y: 5, w: 1, h: 1, arbitration: pick(['fifo', 'roundrobin', 'priority'] as const), bufferDepth: int(1, 32) });
    d.links.push({ a: 'cache0', b: 'r0', lanes: int(1, 64), medium: 'metal' }, { a: 'r0', b: 'core1', lanes: int(1, 64), medium: 'metal' });
  }
  if (r() < 0.4) {
    d.blocks.push({ id: 'fx0', kind: 'fixed', fn: pick(['tex', 'rt', 'mat', 'ras'] as const), x: 7, y: 0, w: 2, h: 2, pipelineDepth: int(2, 16) });
    d.links.push({ a: 'sched0', b: 'fx0', lanes: int(1, 64), medium: 'metal' }, { a: 'cache0', b: 'fx0', lanes: int(1, 64), medium: 'metal' });
  }
  return d;
}

describe('numeric robustness under random perturbation', () => {
  const N = 200;
  it(`${N} seeded random designs: no NaN or Infinity anywhere, scores never negative`, () => {
    let valid = 0;
    const problems: string[] = [];
    for (let i = 0; i < N; i++) {
      const d = randomDesign(1000 + i);
      const w = WORKLOADS[i % WORKLOADS.length];
      const r = evaluate(d, w, ctx({ swBudget: (i % 5) / 4, maturity: (i % 3) / 2, seed: i }));
      if (r.valid) valid++;
      for (const [k, v] of numbersIn(r)) if (!Number.isFinite(v)) problems.push(`#${i} ${w.id} ${k}=${v}`);
      if (r.score < 0) problems.push(`#${i} ${w.id} negative score ${r.score}`);
      if (r.fps < 0 || r.powerW < 0 || r.efficiency < 0) problems.push(`#${i} ${w.id} negative fps/power/efficiency`);
      if (r.throttle < 0 || r.throttle > 1) problems.push(`#${i} throttle ${r.throttle}`);
      if (!r.valid && r.score !== 0) problems.push(`#${i} invalid but score ${r.score}`);
    }
    expect(problems.slice(0, 10)).toEqual([]);
    expect(valid).toBeGreaterThan(N * 0.8); // the generator really exercises the evaluator
  });

  it('extreme-but-legal corner designs stay finite', () => {
    const corners: GpuDesign[] = [];
    for (const [depth, iw] of [[3, 1], [24, 8], [3, 8], [24, 1]]) corners.push(mapKind(mapKind(base(), 'compute', { pipelineDepth: depth }), 'compute', { issueWidth: iw }));
    for (const lanes of [1, 64]) corners.push({ ...clone(base()), links: base().links.map((l) => ({ ...l, lanes })) });
    for (const v of [TECH.nodes.n250.vMin, TECH.nodes.n250.vMax]) corners.push(setVoltage(base(), v));
    corners.push(withPkg(base(), { memoryGB: 0.0001 }), withPkg(base(), { guardband: 0.3, cacheRedundancy: 0.2, vrmPhases: 2 }));
    corners.push(withPkg(base(), { cooler: 'phase-change', memory: 'hbm3', node: 'n3' }));
    for (const d of corners) {
      for (const w of WORKLOADS) {
        const r = evaluate(d, w, ctx({ swBudget: 1, maturity: 1 }));
        for (const [k, v] of numbersIn(r)) expect(Number.isFinite(v), `${d.name} ${w.id} ${k}`).toBe(true);
        expect(r.score).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Continuity: tiny changes must not make scores jump.
// ---------------------------------------------------------------------------

describe('continuity', () => {
  const designs: [string, () => GpuDesign][] = [
    ['starter', base],
    ['hetero', hetero],
    ['hot (near thermal limit)', () => withPkg(setVoltage(base(), 2.9), { cooler: 'passive' })],
    ['fixed-function', () => addFixed(hetero(), 'ras')],
  ];
  const nudges: [string, (d: GpuDesign, s: 1 | -1) => GpuDesign][] = [
    ['guardband +-0.001', (d, s) => withPkg(d, { guardband: d.pkg.guardband + 0.001 * s })],
    ['voltage +-0.005 V', (d, s) => mapKind(d, 'power', { voltage: (d.blocks.find((b) => b.kind === 'power') as { voltage: number }).voltage + 0.005 * s })],
    ['software focus +-1%', (d, s) => setFocus(d, { ...d.software.focus, shader: d.software.focus.shader * (1 + 0.01 * s), locality: d.software.focus.locality * (1 - 0.01 * s) })],
  ];
  for (const [dn, mk] of designs) {
    for (const [nn, nudge] of nudges) {
      it(`${dn}: ${nn} changes every score by < 2%`, () => {
        const c = ctx({ swBudget: 0.5 });
        const worst: string[] = [];
        for (const w of WORKLOADS) {
          const b = score(mk(), w.id, c);
          for (const s of [1, -1] as const) {
            const v = score(nudge(mk(), s), w.id, c);
            const rel = Math.abs(v - b) / b;
            if (!(rel < 0.02)) worst.push(`${w.id} ${s > 0 ? '+' : '-'}: ${b.toFixed(4)} -> ${v.toFixed(4)} (${(rel * 100).toFixed(2)}%)`);
          }
        }
        expect(worst).toEqual([]);
      });
    }
  }

  it('score is monotone-ish and gap-free along a fine voltage sweep (no jumps above 3% per 20 mV step)', () => {
    const d = base();
    const vs = Array.from({ length: 25 }, (_, i) => 1.8 + 0.02 * i);
    for (const wl of ['raster', 'mobile']) {
      const s = vs.map((v) => score(setVoltage(d, v), wl));
      for (let i = 1; i < s.length; i++) expect(Math.abs(s[i] / s[i - 1] - 1), `${wl} @${vs[i].toFixed(2)}V`).toBeLessThan(0.03);
    }
  });
});

// ---------------------------------------------------------------------------
// Invalid designs
// ---------------------------------------------------------------------------

describe('invalid designs', () => {
  const broken: [string, GpuDesign, string][] = [
    ['no clock', withoutBlock(base(), 'clk0'), 'no-clock'],
    ['no power', withoutBlock(base(), 'pwr0'), 'no-power'],
    ['no scheduler', withoutBlock(base(), 'sched0'), 'no-scheduler'],
    ['no memctl', withoutBlock(base(), 'mem0'), 'no-memctl'],
    ['overlap', withBlock(base(), 'core1', { y: 2 }), 'overlap'],
    ['out of bounds', withBlock(base(), 'core0', { x: 9 }), 'out-of-bounds'],
    ['interior memctl', withBlock(base(), 'mem0', { x: 7, y: 7, w: 2, h: 2 }), 'no-channels'],
    ['unknown node', withPkg(base(), { node: 'n1' }), 'unknown-node'],
  ];
  for (const [name, d, code] of broken) {
    for (const w of ['raster', 'mobile']) {
      it(`${name} (${w}): score 0, valid false, error ${code}`, () => {
        const r = run(d, w);
        expect(r.valid).toBe(false);
        expect(r.score).toBe(0);
        expect(r.fps).toBe(0);
        expect(r.efficiency).toBe(0);
        expect(errorCodes(r)).toContain(code);
        expect(r.workloadId).toBe(w);
        for (const [k, v] of numbersIn(r)) expect(Number.isFinite(v), k).toBe(true);
      });
    }
  }
  it('warnings alone do not invalidate a design', () => {
    const d = base();
    d.links.push({ a: 'core0', b: 'cache0', lanes: 1, medium: 'metal' }); // duplicate
    const r = run(d, 'raster');
    expect(r.valid).toBe(true);
    expect(r.issues.some((i) => i.code === 'duplicate-link')).toBe(true);
    expect(r.score).toBeGreaterThan(0);
  });
  it('a design with one disconnected executor is still valid and scores', () => {
    const d = addCompute(base());
    d.links = d.links.filter((l) => l.b !== 'cx0');
    const r = run(d, 'raster');
    expect(r.valid).toBe(true);
    expect(r.issues.map((i) => i.code)).toContain('no-memory-route');
    expect(r.score).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Pipeline depth and issue width
// ---------------------------------------------------------------------------

describe('pipeline depth', () => {
  const depths = [3, 4, 5, 6, 8, 12, 16, 24];
  const at = (dep: number, wl: string) => run(mapKind(base(), 'compute', { pipelineDepth: dep }), wl);

  it('deeper pipelines have a higher fmax', () => {
    const f = depths.map((dep) => blockReport(at(dep, 'raster'), 'core0').fmaxGHz);
    expect(increasing(f)).toBe(true);
  });

  it('the shipped clock follows fmax until another block limits the domain', () => {
    const c3 = blockReport(at(3, 'raster'), 'core0').clockGHz;
    const c6 = blockReport(at(6, 'raster'), 'core0').clockGHz;
    expect(c6).toBeGreaterThan(c3);
    for (const dep of depths) {
      const r = at(dep, 'raster');
      const b = blockReport(r, 'core0');
      expect(b.clockGHz).toBeLessThanOrEqual(b.fmaxGHz + 1e-12);
    }
  });

  it('branch-heavy raytrace: very deep pipelines lose to moderate ones', () => {
    const s = depths.map((dep) => at(dep, 'raytrace').score);
    const best = Math.max(...s);
    expect(s[s.length - 1]).toBeLessThan(best * 0.9);
    expect(s[s.length - 1]).toBeLessThan(s[depths.indexOf(6)]);
  });

  it('the branch share of core time grows with depth', () => {
    const br = depths.map((dep) => blockReport(at(dep, 'raytrace'), 'core0').timeShare!.branch);
    for (let i = 1; i < br.length; i++) expect(br[i]).toBeGreaterThanOrEqual(br[i - 1] - 1e-12);
    expect(br[br.length - 1]).toBeGreaterThan(2 * br[0]);
  });

  it('a steadier, less branchy workload tolerates depth better than raytrace', () => {
    const rel = (wl: string) => at(16, wl).score / at(6, wl).score;
    expect(rel('compute')).toBeGreaterThan(rel('raytrace'));
  });

  it('branch prediction hardware lowers the branch share', () => {
    const noBp = mapKind(base(), 'compute', {});
    for (const b of noBp.blocks) if (b.kind === 'compute') b.units = { ...b.units, bp: 0 };
    const bp = clone(noBp);
    for (const b of bp.blocks) if (b.kind === 'compute') b.units = { ...b.units, bp: 1.5 };
    const a = blockReport(run(noBp, 'raytrace'), 'core0').timeShare!.branch;
    const c = blockReport(run(bp, 'raytrace'), 'core0').timeShare!.branch;
    expect(c).toBeLessThan(a);
  });
});

describe('issue width', () => {
  const widths = [1, 2, 4, 8];
  const at = (iw: number, wl: string) => run(mapKind(base(), 'compute', { issueWidth: iw }), wl);
  /** Lane count of core0, replicating the evaluator's area split. */
  const lanes = (iw: number) => {
    const b = block<ComputeBlock>(mapKind(base(), 'compute', { issueWidth: iw }), 'core0');
    const node = TECH.nodes[base().pkg.node];
    const u = b.w * b.h * node.density * Math.max(0.2, 1 - MODEL.latchAreaPerStage * b.pipelineDepth);
    const total = Object.values(b.units).reduce((s, x) => s + x, 0);
    return (u * (total - b.units.bp)) / total / (MODEL.laneUnits * Math.pow(iw, MODEL.issueAreaExp));
  };
  const perLane = (iw: number, wl: string) => blockReport(at(iw, wl), 'core0').opsPerSec / lanes(iw);

  it('on high-ILP matrix work a wider lane delivers more per lane', () => {
    expect(increasing(widths.map((w) => perLane(w, 'matrix')))).toBe(true);
  });

  it('wider issue pays off more per lane on high-ILP work than on low-ILP raytrace', () => {
    const gain = (wl: string) => perLane(4, wl) / perLane(1, wl);
    expect(gain('matrix')).toBeGreaterThan(gain('raytrace'));
  });

  it('on low-ILP raytrace wider issue wastes area: score falls at equal block size', () => {
    const s = widths.map((w) => at(w, 'raytrace').score);
    expect(decreasing(s)).toBe(true);
  });

  it('wider issue costs more area per lane (fewer lanes in the same block)', () => {
    expect(decreasing(widths.map(lanes))).toBe(true);
    expect(lanes(2) / lanes(1)).toBeCloseTo(Math.pow(2, -MODEL.issueAreaExp), 9);
  });

  // FINDING: MODEL.issueAreaExp (1.35) > 1 while useful issue width is capped at the ILP and
  // grows at most linearly, so at equal block area a wider core never wins on aggregate
  // throughput, even on matrix (ILP 6). Observed matrix score: iw 1 = 0.339, iw 2 = 0.21, iw 4 = 0.14.
  it.fails('on high-ILP matrix work, issue width 2 beats width 1 at equal block size', () => {
    expect(at(2, 'matrix').score).toBeGreaterThan(at(1, 'matrix').score);
  });
});

// ---------------------------------------------------------------------------
// Memory hierarchy
// ---------------------------------------------------------------------------

describe('caches', () => {
  const sizes: [number, number, number][] = [[2, 2, 4], [2, 4, 3], [2, 6, 2], [2, 8, 1]]; // w, h, y
  const withCache = (w: number, h: number, y: number, extra: Record<string, unknown> = {}) =>
    withBlock(base(), 'cache0', { w, h, y, ...extra });

  it('a bigger cache block has more capacity and a higher hit rate', () => {
    const rs = sizes.map(([w, h, y]) => blockReport(run(withCache(w, h, y), 'raster'), 'cache0'));
    expect(increasing(rs.map((r) => r.capacityKB!))).toBe(true);
    expect(increasing(rs.map((r) => r.hitRate!))).toBe(true);
  });

  it('capacity is proportional to area (before the redundancy and associativity terms)', () => {
    const a = blockReport(run(withCache(2, 2, 4), 'raster'), 'cache0').capacityKB!;
    const b = blockReport(run(withCache(2, 4, 3), 'raster'), 'cache0').capacityKB!;
    expect(b / a).toBeCloseTo(2, 6);
  });

  it('a bigger cache raises the score', () => {
    const s = sizes.map(([w, h, y]) => score(withCache(w, h, y), 'raster'));
    expect(increasing(s)).toBe(true);
  });

  it('cache redundancy trades capacity for yield: capacity falls as it rises', () => {
    const cap = (red: number) => blockReport(run(withPkg(base(), { cacheRedundancy: red }), 'raster'), 'cache0').capacityKB!;
    expect(cap(0)).toBeGreaterThan(cap(0.1));
    expect(cap(0.1)).toBeGreaterThan(cap(0.2));
  });

  it('denser cell technology stores more in the same area', () => {
    const cap = (cell: string) => blockReport(run(withBlock(base(), 'cache0', { cell }), 'raster'), 'cache0').capacityKB!;
    expect(cap('edram')).toBeGreaterThan(cap('sram'));
    expect(cap('sttram')).toBeGreaterThan(cap('edram'));
    expect(cap('sram')).toBeGreaterThan(cap('fast-sram'));
  });

  it('higher associativity raises the hit rate (small working set, cache above the half-miss size)', () => {
    // mobile: 16 MB working set, so the 88 KB cache is well past the half-miss point.
    const hit = (assoc: number) => blockReport(run(withBlock(base(), 'cache0', { assoc }), 'mobile'), 'cache0').hitRate!;
    expect(hit(2)).toBeGreaterThan(hit(1));
    expect(hit(4)).toBeGreaterThan(hit(2));
  });

  it('associativity has diminishing returns: 16 ways is not better than 4 (capacity cost)', () => {
    const hit = (assoc: number) => blockReport(run(withBlock(base(), 'cache0', { assoc }), 'mobile'), 'cache0').hitRate!;
    expect(hit(16)).toBeLessThanOrEqual(hit(4));
  });

  // FINDING: with a cache below the half-miss size (0.2% of the working set) the associativity
  // term (alpha * (1 - 0.25/assoc)) makes the hit rate FALL as ways increase. Raster has a 96 MB
  // working set and the 88 KB starter cache: hit 0.357 (1 way), 0.330 (2), 0.313 (4), 0.293 (16).
  it('higher associativity raises the hit rate on raster (large working set)', () => {
    const hit = (assoc: number) => blockReport(run(withBlock(base(), 'cache0', { assoc }), 'raster'), 'cache0').hitRate!;
    expect(hit(2)).toBeGreaterThan(hit(1));
  });

  it('hit rates stay in [0, 1] for every size, line and associativity', () => {
    for (const assoc of [1, 2, 4, 8, 16]) {
      for (const lineBytes of [32, 128, 512]) {
        for (const wl of ['raster', 'mobile', 'matrix']) {
          const c = blockReport(run(withBlock(base(), 'cache0', { assoc, lineBytes }), wl), 'cache0');
          expect(c.hitRate!).toBeGreaterThanOrEqual(0);
          expect(c.hitRate!).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it('removing the cache from the route (cores linked straight to the controller) raises the memory-latency share', () => {
    const direct = clone(base());
    direct.blocks = direct.blocks.filter((b) => b.id !== 'cache0');
    direct.links = [
      { a: 'mem0', b: 'core0', lanes: 8, medium: 'metal' },
      { a: 'mem0', b: 'core1', lanes: 8, medium: 'metal' },
      { a: 'sched0', b: 'core0', lanes: 2, medium: 'metal' },
      { a: 'sched0', b: 'core1', lanes: 2, medium: 'metal' },
    ];
    for (const wl of ['raster', 'raytrace', 'compute', 'mobile']) {
      const withC = run(base(), wl);
      const without = run(direct, wl);
      expect(without.valid).toBe(true);
      expect(share(without, 'memory-latency'), wl).toBeGreaterThan(share(withC, 'memory-latency'));
      expect(without.score, wl).toBeLessThan(withC.score);
    }
  });

  it('smaller line sizes help the random-access-heavy raster scene, large lines hurt', () => {
    const s = [32, 64, 128, 512].map((lineBytes) => score(withBlock(base(), 'cache0', { lineBytes }), 'raster'));
    expect(decreasing(s)).toBe(true);
  });
});

describe('memory system', () => {
  /** SDR with `h` controller edge cells (2 per channel). */
  const withEdge = (h: number, memory = 'sdr') =>
    withPkg(withBlock(base(), 'mem0', { h, y: Math.max(0, Math.min(3, 10 - h)) }), { memory, memoryGB: 2 });

  it('more controller edge cells give more channels, hence more bandwidth', () => {
    const ch = (h: number) => {
      const d = withEdge(h);
      return d.blocks.find((b) => b.id === 'mem0') && Math.floor(h / TECH.memories.sdr.edgeCellsPerChannel);
    };
    expect([2, 4, 6, 8].map(ch)).toEqual([1, 2, 3, 4]);
  });

  // 'compute' (0.6 MB working set, streams from cache) is no longer bandwidth-bound, so the
  // bandwidth-bound derived benchmarks are matrix (96 MB) and workstation (128 MB).
  for (const wl of ['workstation', 'matrix']) {
    it(`more edge cells never lower the ${wl} score and raise it overall on SDR`, () => {
      const s = [2, 4, 6, 8].map((h) => score(withEdge(h), wl));
      for (let i = 1; i < s.length; i++) expect(s[i]).toBeGreaterThanOrEqual(s[i - 1]);
      expect(s[3]).toBeGreaterThan(s[0] * 1.05);
    });
  }

  it('more edge cells never lower the cache-resident compute score', () => {
    const s = [2, 4, 6, 8].map((h) => score(withEdge(h), 'compute'));
    for (let i = 1; i < s.length; i++) expect(s[i]).toBeGreaterThanOrEqual(s[i - 1]);
  });

  it('a faster memory technology raises the score of a memory-bound workload', () => {
    const s = ['sdr', 'ddr', 'gddr3'].map((m) => score(withEdge(4, m), 'matrix'));
    expect(increasing(s)).toBe(true);
  });

  it('installing less memory than the working set lowers the score', () => {
    // matrix working set is 96 MB (raster's is now 12 MB, which fits even in 16 MB)
    const s = [0.016, 0.032, 0.064, 0.128].map((memoryGB) => score(withPkg(base(), { memoryGB }), 'matrix'));
    expect(s[0]).toBeLessThan(s[1]);
    expect(s[1]).toBeLessThan(s[2]);
    expect(s[2]).toBeLessThan(s[3]);
    const small = run(withPkg(base(), { memoryGB: 0.016 }), 'matrix');
    expect(share(small, 'memory-capacity')).toBeGreaterThan(0.3);
  });

  it('memory beyond the working set adds nothing', () => {
    const a = score(withPkg(base(), { memoryGB: 0.25 }), 'raster');
    const b = score(withPkg(base(), { memoryGB: 8 }), 'raster');
    expect(b).toBeCloseTo(a, 9);
    expect(share(run(withPkg(base(), { memoryGB: 8 }), 'raster'), 'memory-capacity')).toBe(0);
  });

  it('stacked memory works from an interior controller', () => {
    const d = withPkg(withBlock(base(), 'mem0', { x: 7, y: 7, w: 2, h: 2 }), { memory: 'hbm', memoryGB: 2 });
    const r = run(d, 'compute');
    expect(r.valid).toBe(true);
    expect(r.score).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Voltage, temperature, power
// ---------------------------------------------------------------------------

describe('voltage', () => {
  const node = TECH.nodes[starterDesign().pkg.node];
  const vs = [node.vMin, 1.75, 2.0, 2.25, 2.5, 2.75, 3.0];
  // workstation is used because it stays below the thermal limit across the whole sweep; on the
  // execute-bound derived compute benchmark the die hits 100 C near 3 V and the throttle then
  // (correctly) pulls the shipped clock back down.
  const at = (v: number, wl = 'compute') => run(setVoltage(base(), v), wl);

  it('raising the supply raises the clock', () => {
    expect(increasing(vs.map((v) => blockReport(at(v, 'workstation'), 'core0').clockGHz))).toBe(true);
    expect(increasing(vs.map((v) => blockReport(at(v, 'workstation'), 'core0').fmaxGHz))).toBe(true);
  });

  it('raising the supply raises power', () => {
    expect(increasing(vs.map((v) => at(v).powerW))).toBe(true);
  });

  it('efficiency (score per watt) falls as voltage rises', () => {
    expect(decreasing(vs.map((v) => at(v).efficiency))).toBe(true);
    expect(at(node.vMin).efficiency).toBeGreaterThan(2 * at(3.0).efficiency);
  });

  it('lowering toward vMin lowers the clock below nominal', () => {
    const lo = blockReport(at(node.vMin), 'core0').clockGHz;
    const nom = blockReport(at(node.vNominal), 'core0').clockGHz;
    expect(lo).toBeLessThan(nom * 0.9);
  });

  it('score rises with voltage and the chip runs hotter at the node limit', () => {
    const s = vs.map((v) => at(v, 'workstation').score);
    expect(increasing(s)).toBe(true);
    // At the node limit the chip runs hotter; whether it throttles depends on the workload.
    expect(at(node.vMax, 'workstation').peakTempC).toBeGreaterThan(at(3.0, 'workstation').peakTempC);
  });

  it('the reported block voltage tracks the supply, minus droop', () => {
    const r = at(2.5);
    const v = blockReport(r, 'core0').voltage;
    expect(v).toBeLessThanOrEqual(2.5 + 1e-9);
    expect(v).toBeGreaterThan(2.3);
  });

  it('out-of-range voltages are handled without NaN (clamped to the node range)', () => {
    for (const v of [0, 0.1, 9, 100]) {
      const r = at(v);
      for (const [k, x] of numbersIn(r)) expect(Number.isFinite(x), `${v} ${k}`).toBe(true);
      expect(r.score).toBeGreaterThanOrEqual(0);
    }
  });

  it('a weaker VRM (fewer phases) droops more at high current', () => {
    const weak = blockReport(run(withPkg(setVoltage(base(), 3.0), { vrmPhases: 2 }), 'compute'), 'core0').voltage;
    const strong = blockReport(run(withPkg(setVoltage(base(), 3.0), { vrmPhases: 24 }), 'compute'), 'core0').voltage;
    expect(weak).toBeLessThan(strong);
  });
});

describe('cooling and throttling', () => {
  const at = (cooler: string, v = 2.5, wl = 'compute') => run(withPkg(setVoltage(base(), v), { cooler }), wl);

  it('a weaker cooler raises the peak temperature', () => {
    const t = ['copper-tower', 'alu-fan', 'passive'].map((c) => at(c).peakTempC);
    expect(increasing(t)).toBe(true);
  });

  it('a design above 100 C throttles, and a better cooler removes the throttle', () => {
    // matrix: compute is so lightly loaded now that its throttled equilibrium sits at 99.48 C
    const wl = 'matrix';
    const passive = at('passive', 2.5, wl);
    expect(passive.peakTempC).toBeGreaterThanOrEqual(MODEL.tjMax - 0.5);
    expect(passive.throttle).toBeGreaterThan(0);
    expect(share(passive, 'thermal')).toBeGreaterThan(0);
    const fan = at('alu-fan', 2.5, wl);
    expect(fan.throttle).toBe(0);
    expect(fan.score).toBeGreaterThan(passive.score);
    expect(at('copper-tower', 2.5, wl).throttle).toBe(0);
  });

  it('pushing voltage to the node limit throttles on a passive cooler and a bigger cooler fixes it', () => {
    const vMax = TECH.nodes.n250.vMax;
    const stock = at('passive', vMax);
    const good = at('vapor-chamber', vMax);
    expect(stock.throttle).toBeGreaterThan(0);
    expect(good.throttle).toBe(0);
    expect(good.score).toBeGreaterThan(stock.score);
    expect(good.peakTempC).toBeLessThan(stock.peakTempC);
  });

  it('the reported peak temperature does not run far past the limit', () => {
    for (const c of ['passive', 'alu-fan']) for (const v of [2.5, 3.0, 3.25]) expect(at(c, v).peakTempC).toBeLessThan(MODEL.tjMax + 15);
  });

  it('throttling lowers the clock below fmax', () => {
    const passive = at('passive');
    const b = blockReport(passive, 'core0');
    expect(b.clockGHz).toBeLessThan(b.fmaxGHz * 0.95);
    const cool = blockReport(at('copper-tower'), 'core0');
    expect(cool.clockGHz / cool.fmaxGHz).toBeGreaterThan(b.clockGHz / b.fmaxGHz);
  });

  it('a hotter die leaks more', () => {
    const leak = (c: string) => at(c).blocks.reduce((s, b) => s + b.leakageW, 0);
    expect(leak('passive')).toBeGreaterThan(leak('copper-tower'));
  });
});

describe('power cap (mobile, 5 W)', () => {
  const cap = WORKLOAD_BY_ID.mobile.powerCapW!;

  it('is a 5 W workload', () => {
    expect(cap).toBe(5);
  });

  for (const v of [1.5, 1.75, 2.0, 2.5, 3.0]) {
    it(`reported power stays within ~10% of the cap at ${v} V`, () => {
      const r = run(setVoltage(base(), v), 'mobile');
      expect(r.powerW).toBeLessThanOrEqual(cap * 1.1);
      expect(r.valid).toBe(true);
    });
  }

  it('the starter exceeds 5 W uncapped and is throttled to the cap on mobile', () => {
    const free = run(base(), 'raster');
    expect(free.powerW).toBeGreaterThan(cap * 1.5);
    const m = run(base(), 'mobile');
    expect(m.throttle).toBeGreaterThan(0.1);
    expect(share(m, 'power-cap')).toBeGreaterThan(0);
    expect(m.powerW).toBeGreaterThan(cap * 0.9);
  });

  it('a design that fits under the cap is not throttled', () => {
    const r = run(setVoltage(base(), TECH.nodes.n250.vMin), 'mobile');
    expect(r.powerW).toBeLessThan(cap);
    expect(r.throttle).toBe(0);
  });

  it('on a power-capped workload efficiency beats peak voltage: lower voltage scores higher', () => {
    const s = [1.5, 1.75, 2.0, 2.5, 3.0].map((v) => score(setVoltage(base(), v), 'mobile'));
    expect(decreasing(s)).toBe(true);
  });

  it('a newer, more efficient node scores far higher under the same cap', () => {
    const at = (node: string, v: number) => {
      const d = withPkg(base(), { node });
      return score(setVoltage(d, v), 'mobile');
    };
    const s = [at('n250', 2.5), at('n180', 1.8), at('n130', 1.3), at('n90', 1.1)];
    expect(increasing(s)).toBe(true);
  });

  // FINDING: when static power (leakage plus memory interface) alone exceeds the cap, throttling
  // the clock cannot help and the reported board power sails past it. 70 of the 200 valid random
  // designs (seeds 5000..5199) exceed 5.5 W on mobile, e.g. #5 (n45 + HBM, 6.6 W, throttle 0.97),
  // #9 (n28, 12.9 W) and runaway-leakage cases such as #128 (n7, passive, 11 410 W).
  it.fails('random designs never exceed the cap by more than 10%', () => {
    const over: string[] = [];
    for (let i = 0; i < 200; i++) {
      const r = evaluate(randomDesign(5000 + i), WORKLOAD_BY_ID.mobile, ctx());
      if (r.valid && r.powerW > cap * 1.1) over.push(`#${i}:${r.powerW.toFixed(1)}W`);
    }
    expect(over).toEqual([]);
  });

  // FINDING: thermal runaway is not bounded in the report. Leakage is clamped at 250 C inside the
  // loop, but peakTempC is the raw thermal-solver output: random design #128 (n7, passive
  // cooler, 0.88 V) reports 16 500 448 C and #148 reports 22 654 202 C.
  it('random designs report a physically plausible peak temperature (< 1000 C)', () => {
    const hot: string[] = [];
    for (let i = 0; i < 200; i++) {
      const r = evaluate(randomDesign(5000 + i), WORKLOAD_BY_ID.mobile, ctx());
      if (r.valid && !(r.peakTempC < 1000)) hot.push(`#${i}:${r.peakTempC.toExponential(2)}C`);
    }
    expect(hot).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Floorplan effects
// ---------------------------------------------------------------------------

describe('clock distance', () => {
  /** Grow the die so the clock can be put far away; the blocks stay where they are. */
  const big = (cx: number, cy: number, tech?: string) => {
    const d = clone(base());
    d.dieW = 20;
    d.dieH = 20;
    const c = block(d, 'clk0');
    c.x = cx;
    c.y = cy;
    if (tech && c.kind === 'clock') c.tech = tech;
    return d;
  };

  it('moving the clock far from the compute blocks lowers their fmax', () => {
    const near = run(big(5, 4), 'raster');
    const far = run(big(19, 19), 'raster');
    for (const id of ['core0', 'core1']) {
      expect(blockReport(far, id).fmaxGHz, id).toBeLessThan(blockReport(near, id).fmaxGHz);
    }
    expect(far.score).toBeLessThan(near.score);
  });

  it('fmax falls monotonically with distance', () => {
    const f = [5, 9, 13, 19].map((x) => blockReport(run(big(x, 4), 'raster'), 'core1').fmaxGHz);
    expect(decreasing(f)).toBe(true);
  });

  it('on the stock die, a corner clock is also worse than a central one', () => {
    const near = run(base(), 'raster');
    const far = run(withBlock(base(), 'clk0', { x: 9, y: 0 }), 'raster');
    for (const id of ['core0', 'core1']) expect(blockReport(far, id).fmaxGHz).toBeLessThan(blockReport(near, id).fmaxGHz);
  });

  it('a clock mesh (low skew per cell) suffers less from distance than an H-tree', () => {
    const loss = (tech: string) => {
      const n = blockReport(run(big(5, 4, tech), 'raster'), 'core1').fmaxGHz;
      const f = blockReport(run(big(19, 19, tech), 'raster'), 'core1').fmaxGHz;
      return 1 - f / n;
    };
    expect(loss('mesh')).toBeLessThan(loss('htree'));
  });

  it('the clock domain of a block is reported', () => {
    expect(blockReport(run(base(), 'raster'), 'core0').clockDomain).toBe('clk0');
  });

  it('a requested target frequency caps the domain clock', () => {
    const d = withBlock(base(), 'clk0', { targetGHz: 0.2 });
    const r = run(d, 'raster');
    expect(blockReport(r, 'core0').clockGHz).toBeLessThanOrEqual(0.2 + 1e-12);
    expect(r.score).toBeLessThan(score(base(), 'raster'));
  });
});

describe('link length', () => {
  /** Shift everything except the memory side to the right: cache-to-core links get longer. */
  const stretched = (dx: number) => {
    const d = clone(base());
    d.dieW = 10 + dx;
    for (const b of d.blocks) if (b.id !== 'mem0' && b.id !== 'cache0') b.x += dx;
    return d;
  };
  const link = (r: Report) => r.links.find((l) => l.a === 'cache0' && l.b === 'core0')!;

  it('moving the cache far from the cores lengthens the link and increases its delay', () => {
    const rs = [0, 4, 8, 12].map((dx) => run(stretched(dx), 'raster'));
    expect(increasing(rs.map((r) => link(r).lengthCells))).toBe(true);
    expect(increasing(rs.map((r) => link(r).delayPs))).toBe(true);
  });

  it('and lowers the score', () => {
    const s = [0, 4, 8, 12].map((dx) => score(stretched(dx), 'raster'));
    expect(decreasing(s)).toBe(true);
  });

  it('link delay is roughly proportional to length at low congestion (optical links excepted)', () => {
    const d = base();
    d.links.forEach((l) => (l.lanes = 1));
    const r = run(stretched(8), 'raster');
    const l = link(r);
    const node = TECH.nodes[base().pkg.node];
    // wire delay per cell (no congestion penalty at 1 lane, same clock domain)
    expect(l.delayPs / l.lengthCells).toBeGreaterThanOrEqual(node.wireDelayPsPerCell - 1e-9);
  });

  it('optical links have a much flatter delay-versus-length curve than metal', () => {
    const optical = (dx: number) => {
      const d = stretched(dx);
      for (const l of d.links) if (l.a === 'cache0' && l.b.startsWith('core')) l.medium = 'optical';
      return link(run(d, 'raster')).delayPs;
    };
    const metal = (dx: number) => link(run(stretched(dx), 'raster')).delayPs;
    expect(optical(12) - optical(0)).toBeLessThan((metal(12) - metal(0)) * 0.3);
  });

  it('more lanes on a link raise congestion and, past the threshold, its delay per cell', () => {
    const at = (lanes: number) => {
      const d = clone(base());
      for (const l of d.links) l.lanes = lanes;
      return link(run(d, 'raster'));
    };
    expect(at(64).congestion).toBeGreaterThan(at(2).congestion);
    expect(at(64).delayPs).toBeGreaterThan(at(2).delayPs);
  });

  it('too few lanes on the memory path saturates it and lowers the score', () => {
    const narrow = clone(base());
    narrow.links.find((l) => l.a === 'mem0')!.lanes = 1;
    expect(score(narrow, 'compute')).toBeLessThan(score(base(), 'compute'));
  });
});

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------

describe('scheduler policy', () => {
  const policies = ['static', 'roundrobin', 'worksteal', 'deadline', 'tiled'] as const;
  const withPolicy = (d: GpuDesign, policy: (typeof policies)[number]) => withBlock(d, 'sched0', { policy });
  const fixedHet = () => addFixed(addFixed(hetero(), 'ras', 'fx0', { x: 7, y: 0 }), 'mat', 'fx1', { x: 7, y: 7 });

  it('heterogeneous design, bursty workstation load: work stealing beats static', () => {
    const w = score(withPolicy(hetero(), 'worksteal'), 'workstation');
    const s = score(withPolicy(hetero(), 'static'), 'workstation');
    expect(w).toBeGreaterThan(s * 1.2);
  });

  it('with fixed-function blocks added, work stealing still beats static on workstation', () => {
    const d = fixedHet();
    expect(run(d, 'workstation').valid).toBe(true);
    expect(score(withPolicy(d, 'worksteal'), 'workstation')).toBeGreaterThan(score(withPolicy(d, 'static'), 'workstation') * 1.2);
  });

  it('homogeneous starter, steady compute load: static is at least as good as deadline', () => {
    expect(score(withPolicy(base(), 'static'), 'compute')).toBeGreaterThanOrEqual(score(withPolicy(base(), 'deadline'), 'compute'));
  });

  it('homogeneous starter, steady compute load: static is within 5% of work stealing (little to gain from balancing)', () => {
    const s = score(withPolicy(base(), 'static'), 'compute');
    const w = score(withPolicy(base(), 'worksteal'), 'compute');
    expect(Math.abs(w / s - 1)).toBeLessThan(0.05);
  });

  it('on a heterogeneous design smarter policies beat static and round robin on every bursty scene', () => {
    // Derived raster is only mildly bursty (0.3) and there deadline scheduling no longer beats
    // static, so the raster scene is exercised with a bursty load (BURSTY_RASTER, 0.7).
    const scenes: [string, Workload][] = [
      ['workstation', WORKLOAD_BY_ID.workstation],
      ['esports', WORKLOAD_BY_ID.esports],
      ['bursty raster', BURSTY_RASTER],
    ];
    for (const [wl, w] of scenes) {
      const s = policies.map((p) => scoreW(withPolicy(hetero(), p), w));
      const [stat, rr, ws, dl] = s;
      expect(ws, wl).toBeGreaterThan(stat);
      expect(ws, wl).toBeGreaterThan(rr);
      expect(dl, wl).toBeGreaterThan(stat);
    }
  });

  it('deadline scheduling gives the tightest frame-time tail on a bursty scene', () => {
    const tail = (p: (typeof policies)[number]) => {
      const r = run(withPolicy(base(), p), 'workstation');
      return r.frameTimeMs.p99 / r.frameTimeMs.p50;
    };
    expect(tail('deadline')).toBeLessThan(tail('static'));
    expect(tail('deadline')).toBeLessThan(tail('roundrobin'));
    expect(tail('deadline')).toBeLessThanOrEqual(tail('worksteal'));
  });

  it('a deeper queue helps work stealing on a bursty load', () => {
    // A deeper queue also lengthens the scheduler's logic and so lowers the shared clock, which
    // is a separate trade-off (workstation peaks near depth 16 unpinned). Pin the clock so the
    // balancing benefit is measured on its own.
    const q = (queueDepth: number) =>
      score(withBlock(withBlock(withPolicy(hetero(), 'worksteal'), 'sched0', { queueDepth }), 'clk0', { targetGHz: 0.3 }), 'workstation');
    expect(q(128)).toBeGreaterThan(q(4));
  });

  it('driver hints help a heterogeneous design under a naive scheduler, and do nothing at zero budget', () => {
    const d = withPolicy(setFocus(hetero(), { hints: 1 }), 'static');
    const none = setFocus(d, {});
    expect(score(d, 'raster', ctx({ swBudget: 0 }))).toBe(score(none, 'raster', ctx({ swBudget: 0 })));
    expect(score(d, 'raster', ctx({ swBudget: 0.6 }))).toBeGreaterThan(score(none, 'raster', ctx({ swBudget: 0.6 })));
  });

  it('a router between the scheduler and an executor lengthens its dispatch path (dispatch share rises)', () => {
    const d = clone(base());
    d.blocks.push({ id: 'r0', kind: 'router', x: 5, y: 5, w: 1, h: 1, arbitration: 'fifo', bufferDepth: 4 });
    d.links = d.links.filter((l) => !(l.a === 'sched0' && l.b === 'core0'));
    d.links.push({ a: 'sched0', b: 'r0', lanes: 2, medium: 'metal' }, { a: 'r0', b: 'core0', lanes: 2, medium: 'metal' });
    const a = blockReport(run(base(), 'raytrace'), 'core0').timeShare!.dispatch;
    const b = blockReport(run(d, 'raytrace'), 'core0').timeShare!.dispatch;
    expect(b).toBeGreaterThan(a);
  });
});

// ---------------------------------------------------------------------------
// Fixed-function hardware
// ---------------------------------------------------------------------------

describe('fixed-function blocks', () => {
  const pairs: [FixedFn, string][] = [['mat', 'matrix'], ['rt', 'raytrace'], ['tex', 'raster'], ['ras', 'raster']];

  for (const [fn, wl] of pairs) {
    it(`adding a ${fn} block raises the ${wl} score`, () => {
      expect(score(addFixed(base(), fn), wl)).toBeGreaterThan(score(base(), wl));
    });
  }

  for (const [fn, wl] of [['mat', 'matrix'], ['rt', 'raytrace']] as [FixedFn, string][]) {
    it(`a ${fn} block raises ${wl} by more than an equal-area compute block does`, () => {
      const gainFixed = score(addFixed(base(), fn), wl) / score(base(), wl);
      const gainCompute = score(addCompute(base()), wl) / score(base(), wl);
      expect(gainFixed).toBeGreaterThan(gainCompute);
    });
  }

  // Derived raster is only 10% texture ops, so a tex block (1.01x) cannot beat an equal-area
  // compute block (1.14x) there; the property needs a texture-bound load.
  it('a tex block raises a texture-bound scene by more than an equal-area compute block does', () => {
    const gainFixed = scoreW(addFixed(base(), 'tex'), TEX_HEAVY) / scoreW(base(), TEX_HEAVY);
    const gainCompute = scoreW(addCompute(base()), TEX_HEAVY) / scoreW(base(), TEX_HEAVY);
    expect(gainFixed).toBeGreaterThan(gainCompute);
  });

  it('the matrix engine helps matrix far more than a ras block helps raster (dominant-class share matters)', () => {
    const matGain = score(addFixed(base(), 'mat'), 'matrix') / score(base(), 'matrix');
    const rasGain = score(addFixed(base(), 'ras'), 'raster') / score(base(), 'raster');
    expect(matGain).toBeGreaterThan(rasGain);
    expect(matGain).toBeGreaterThan(2);
  });

  it('a block built for the wrong class barely helps and costs little', () => {
    const r = score(addFixed(base(), 'ras'), 'matrix') / score(base(), 'matrix');
    expect(r).toBeGreaterThan(0.95);
    expect(r).toBeLessThan(1.05);
  });

  it('fixed blocks are only used for their own class', () => {
    const r = run(addFixed(base(), 'rt'), 'raster'); // raster has no rt work
    expect(blockReport(r, 'fx0').opsPerSec).toBe(0);
    const r2 = run(addFixed(base(), 'rt'), 'raytrace');
    expect(blockReport(r2, 'fx0').opsPerSec).toBeGreaterThan(0);
  });

  it('an unlinked fixed block does nothing', () => {
    const d = addFixed(base(), 'mat');
    d.links = d.links.filter((l) => l.b !== 'fx0');
    // It still leaks and heats the die a little, so allow a small difference.
    expect(Math.abs(score(d, 'matrix') / score(base(), 'matrix') - 1)).toBeLessThan(0.01);
  });

  it('fixed-function blocks cost driver compatibility at low maturity', () => {
    const c = (d: GpuDesign) => run(d, 'raster', ctx({ maturity: 0.2 })).compatibility;
    expect(c(addFixed(base(), 'tex'))).toBeLessThan(c(base()));
    expect(run(addFixed(base(), 'tex'), 'raster', ctx({ maturity: 1 })).compatibility).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Software
// ---------------------------------------------------------------------------

describe('software', () => {
  const foci = [
    { shader: 1, batch: 1, hints: 1, locality: 1 }, { shader: 1 }, { batch: 1 }, { hints: 1 }, { locality: 1 }, { shader: 3, locality: 1 },
  ];

  it('with a zero budget every focus setting gives identical results', () => {
    for (const wl of ['raster', 'workstation', 'esports']) {
      const ref = fingerprint(run(setFocus(hetero(), foci[0]), wl, ctx({ swBudget: 0 })));
      for (const f of foci) expect(fingerprint(run(setFocus(hetero(), f), wl, ctx({ swBudget: 0 })))).toBe(ref);
    }
  });

  it('with a zero maturity-weighted budget only the maturity floor remains (still focus-independent at budget 0)', () => {
    const a = score(setFocus(base(), { locality: 1 }), 'raster', ctx({ swBudget: 0, maturity: 1 }));
    const b = score(setFocus(base(), { batch: 1 }), 'raster', ctx({ swBudget: 0, maturity: 1 }));
    expect(a).toBe(b);
  });

  it('focus on locality reduces the memory share of core time', () => {
    const c = ctx({ swBudget: 0.6 });
    const mem = (f: Record<string, number>) => blockReport(run(setFocus(base(), f), 'raster', c), 'core0').timeShare!.memory;
    const none = mem({ shader: 1 });
    const loc = mem({ locality: 1 });
    expect(loc).toBeLessThan(none);
  });

  it('focus on locality raises the score of a cache-limited workload, more so with more budget', () => {
    const s = [0, 0.3, 0.6, 1].map((swBudget) => score(setFocus(base(), { locality: 1 }), 'raster', ctx({ swBudget })));
    expect(increasing(s)).toBe(true);
  });

  it('locality shrinks the effective working set: it raises the cache hit rate', () => {
    const hit = (swBudget: number) => blockReport(run(setFocus(base(), { locality: 1 }), 'raster', ctx({ swBudget })), 'cache0').hitRate!;
    expect(hit(1)).toBeGreaterThan(hit(0));
  });

  it('focus on shader raises the score of an ALU/FP-heavy workload (any focus beats none)', () => {
    const c = ctx({ swBudget: 0.6 });
    expect(score(setFocus(base(), { shader: 1 }), 'compute', c)).toBeGreaterThan(score(setFocus(base(), {}), 'compute', c));
  });

  it('batching cuts the dispatch share on small-task workloads', () => {
    const c = ctx({ swBudget: 0.8 });
    const disp = (f: Record<string, number>) => blockReport(run(setFocus(base(), f), 'raytrace', c), 'core0').timeShare!.dispatch;
    expect(disp({ batch: 1 })).toBeLessThan(disp({ shader: 1 }));
  });

  it('more budget never hurts when focus is spread evenly (compute scene)', () => {
    const s = [0, 0.25, 0.5, 1].map((swBudget) => score(setFocus(base(), ALL_FOCUS), 'compute', ctx({ swBudget })));
    for (let i = 1; i < s.length; i++) expect(s[i]).toBeGreaterThan(s[i - 1] * 0.99);
  });

  it('driver maturity scales the benefit of the budget', () => {
    const gain = (maturity: number) =>
      score(setFocus(base(), { locality: 1 }), 'raster', ctx({ swBudget: 0.6, maturity })) /
      score(setFocus(base(), { locality: 1 }), 'raster', ctx({ swBudget: 0, maturity }));
    expect(gain(1)).toBeGreaterThan(gain(0));
  });

  it('an all-zero focus is accepted and equals zero budget', () => {
    const r = run(setFocus(base(), {}), 'raster', ctx({ swBudget: 1 }));
    expect(Number.isFinite(r.score)).toBe(true);
    expect(r.score).toBeCloseTo(score(base(), 'raster', ctx({ swBudget: 0 })), 9);
  });
});

// ---------------------------------------------------------------------------
// Guardband
// ---------------------------------------------------------------------------

describe('guardband', () => {
  const gs = [0, 0.05, 0.1, 0.2, 0.3];
  const at = (g: number, wl = 'raster') => run(withPkg(base(), { guardband: g }), wl);

  it('a lower guardband gives a higher clock', () => {
    expect(decreasing(gs.map((g) => blockReport(at(g), 'core0').clockGHz))).toBe(true);
  });

  it('the shipped clock is fmax scaled by (1 - guardband) when nothing else limits it', () => {
    for (const g of gs) {
      const r = at(g);
      const dom = Math.min(...r.blocks.filter((b) => b.fmaxGHz > 0).map((b) => b.fmaxGHz));
      expect(blockReport(r, 'core0').clockGHz).toBeCloseTo(dom * (1 - g), 3);
    }
  });

  it('a lower guardband never lowers the score but costs power', () => {
    const s = gs.map((g) => at(g).score);
    for (let i = 1; i < s.length; i++) expect(s[i]).toBeLessThanOrEqual(s[i - 1] + 1e-9);
    expect(at(0).powerW).toBeGreaterThan(at(0.3).powerW);
  });
});

// ---------------------------------------------------------------------------
// Specialisation
// ---------------------------------------------------------------------------

describe('specialisation', () => {
  const texFp = (): GpuDesign => {
    const d = base();
    for (const id of ['core0', 'core1']) block<ComputeBlock>(d, id).units = { alu: 1, fp: 4, vec: 0.5, tex: 4, bp: 0.5 };
    return d;
  };
  const vec = (): GpuDesign => {
    const d = base();
    for (const id of ['core0', 'core1']) block<ComputeBlock>(d, id).units = { alu: 1.5, fp: 1, vec: 6, tex: 0.3, bp: 0.5 };
    return d;
  };

  it('the texture/fp build wins graphics benchmarks, the vector build wins compute benchmarks', () => {
    for (const wl of ['raster', 'esports']) expect(score(texFp(), wl), wl).toBeGreaterThan(score(vec(), wl));
    // mobile is now an int8 convolution: 73% vector ops, so it belongs with the compute loads
    for (const wl of ['compute', 'matrix', 'mobile']) expect(score(vec(), wl), wl).toBeGreaterThan(score(texFp(), wl));
  });

  it('each specialist beats the other by a wide margin on its home benchmark', () => {
    // derived raster is mixed (47% fp, 29% raster, 10% tex) and gives only ~1.23x; the strict
    // 1.3x margin is asserted on the texture-bound scene
    expect(scoreW(texFp(), TEX_HEAVY) / scoreW(vec(), TEX_HEAVY)).toBeGreaterThan(1.3);
    expect(score(vec(), 'compute') / score(texFp(), 'compute')).toBeGreaterThan(1.5);
  });

  it('each specialist also beats the generalist starter at home', () => {
    // texFp halves the starter's alu, which the mixed derived raster needs, so it only beats
    // the generalist on a texture-bound scene
    expect(scoreW(texFp(), TEX_HEAVY)).toBeGreaterThan(scoreW(base(), TEX_HEAVY));
    expect(score(vec(), 'compute')).toBeGreaterThan(score(base(), 'compute'));
  });

  it('the allocation bottleneck is visible in the hostile case', () => {
    const r = run(vec(), 'raster');
    expect(share(r, 'allocation') + share(r, 'memory-latency')).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Other bottleneck bookkeeping
// ---------------------------------------------------------------------------

describe('parallel width and bottleneck reporting', () => {
  it('more lanes than independent tasks shows up as a parallel-width bottleneck', () => {
    const narrow = { ...WORKLOAD_BY_ID.esports, parallelWidth: 0.5 };
    const wide = { ...WORKLOAD_BY_ID.esports, parallelWidth: 1e6 };
    const a = evaluate(base(), narrow, ctx());
    const b = evaluate(base(), wide, ctx());
    expect(share(a, 'parallel-width')).toBeGreaterThan(0.3);
    expect(share(b, 'parallel-width')).toBe(0);
    expect(a.score).toBeLessThan(b.score);
  });

  it('the serial fraction of esports appears as a serial bottleneck; matrix has almost none', () => {
    expect(share(run(base(), 'esports'), 'serial')).toBeGreaterThan(share(run(base(), 'matrix'), 'serial'));
  });
});

// ---------------------------------------------------------------------------
// Performance budget
// ---------------------------------------------------------------------------

describe('performance', () => {
  it('100 evaluations of the starter design on one workload take under 1.5 s', () => {
    const d = base();
    const w = WORKLOAD_BY_ID.raster;
    const c = ctx();
    evaluate(d, w, c); // warm up the JIT
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) evaluate(d, w, c);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(1500);
  });
});

describe('throttle settles at the limit', () => {
  // A large four-core chip that wants about 120 W: far more than small coolers can take.
  const hot = (cooler: string): GpuDesign => {
    const U = { alu: 2, fp: 3, vec: 1, tex: 3, bp: 0.5 };
    const core = (id: string, x: number, y: number): ComputeBlock => ({ id, kind: 'compute', x, y, w: 6, h: 6, pipelineDepth: 5, issueWidth: 1, units: { ...U } });
    return {
      name: 'hot',
      dieW: 30,
      dieH: 30,
      blocks: [
        { id: 'mem0', kind: 'memctl', x: 0, y: 0, w: 30, h: 3 },
        core('core0', 3, 6), core('core1', 3, 15), core('core2', 21, 6), core('core3', 21, 15),
        { id: 'sched0', kind: 'scheduler', x: 3, y: 12, w: 3, h: 3, policy: 'static', queueDepth: 16 },
        { id: 'sched1', kind: 'scheduler', x: 21, y: 12, w: 3, h: 3, policy: 'static', queueDepth: 16 },
        { id: 'cache0', kind: 'cache', x: 9, y: 3, w: 3, h: 18, assoc: 2, lineBytes: 64, cell: 'sram' },
        { id: 'cache1', kind: 'cache', x: 18, y: 3, w: 3, h: 18, assoc: 2, lineBytes: 64, cell: 'sram' },
        { id: 'clk0', kind: 'clock', x: 14, y: 11, w: 1, h: 1, tech: 'htree', targetGHz: null },
        { id: 'pwr0', kind: 'power', x: 13, y: 16, w: 4, h: 4, voltage: 2.5 },
      ],
      links: [
        { a: 'mem0', b: 'cache0', lanes: 8, medium: 'metal' }, { a: 'mem0', b: 'cache1', lanes: 8, medium: 'metal' },
        { a: 'cache0', b: 'core0', lanes: 8, medium: 'metal' }, { a: 'cache0', b: 'core1', lanes: 8, medium: 'metal' },
        { a: 'cache1', b: 'core2', lanes: 8, medium: 'metal' }, { a: 'cache1', b: 'core3', lanes: 8, medium: 'metal' },
        { a: 'sched0', b: 'core0', lanes: 2, medium: 'metal' }, { a: 'sched0', b: 'core1', lanes: 2, medium: 'metal' },
        { a: 'sched1', b: 'core2', lanes: 2, medium: 'metal' }, { a: 'sched1', b: 'core3', lanes: 2, medium: 'metal' },
      ],
      pkg: { node: 'n250', memory: 'sdr', memoryGB: 0.064, cooler, vrmPhases: 4, guardband: 0.1, cacheRedundancy: 0.05 },
      software: { focus: { shader: 1, batch: 0, hints: 0, locality: 0 } },
    };
  };
  const raster = WORKLOADS.find((w) => w.id === 'raster')!;

  it('a throttled chip ends with its hottest spot near 100 C, not far below it', () => {
    for (const cooler of ['passive', 'alu-fan']) {
      const r = evaluate(hot(cooler), raster, ctx());
      expect(r.throttle, cooler).toBeGreaterThan(0.05);
      expect(r.peakTempC, cooler).toBeGreaterThan(MODEL.tjMax - 3);
      expect(r.peakTempC, cooler).toBeLessThan(MODEL.tjMax + 3);
    }
  });

  it('better cooling never lowers achieved throughput, and removes the throttle when it can', () => {
    const rates = ['passive', 'alu-fan', 'copper-tower', 'vapor-chamber'].map((c) => evaluate(hot(c), raster, ctx()));
    for (let i = 1; i < rates.length; i++) expect(rates[i].opsPerSec).toBeGreaterThanOrEqual(rates[i - 1].opsPerSec * 0.999);
    expect(rates[2].throttle).toBe(0);
  });

  it('the answer does not depend on how many solver rounds are allowed', () => {
    const saved = MODEL.maxIterations;
    try {
      const at = (n: number) => {
        MODEL.maxIterations = n;
        return evaluate(hot('alu-fan'), raster, ctx()).score;
      };
      const base = at(40);
      expect(Math.abs(at(80) - base) / base).toBeLessThan(0.01);
    } finally {
      MODEL.maxIterations = saved;
    }
  });

  it('a power-capped run ends just under its cap', () => {
    const mobile = WORKLOADS.find((w) => w.id === 'mobile')!;
    const r = evaluate(hot('vapor-chamber'), mobile, ctx());
    expect(r.powerW).toBeLessThanOrEqual(mobile.powerCapW! * 1.03);
    expect(r.powerW).toBeGreaterThan(mobile.powerCapW! * 0.9);
  });
});

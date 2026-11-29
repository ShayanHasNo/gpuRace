/**
 * Direct-sum gravitational N-body with softening and leapfrog (kick-drift-kick) integration.
 *
 * Precision model: every stored quantity (positions, velocities, accelerations, masses) is
 * rounded to the working format after it is written; the arithmetic between stores is carried
 * out wider, as accumulators in real hardware are.
 */
import type { Precision } from '../../sim/types';
import { makeRng } from '../../sim/rng';
import { BYTES, compare, relativeTolerance, roundTo } from '../precision';
import type { Probe, RealWorkload, Validation } from '../types';

interface Cfg extends Record<string, number | string> {
  particles: number;
  steps: number;
}

interface Input {
  /** Interleaved x, y, z. */
  pos: Float64Array;
  vel: Float64Array;
  mass: Float64Array;
}

interface Output {
  pos: Float64Array;
  vel: Float64Array;
  /** Total energy before the first step and after the last, from the stored state. */
  e0: number;
  e1: number;
  steps: number;
}

const EXEC_MAX = 4096;
const TRACE_MAX = 512;
const TRACE_STEPS_MAX = 2;
const EPS2 = 0.05 * 0.05;
const DT = 0.01;
/** Scalar operations per pair interaction: 3 sub, 6 (r^2 + softening), sqrt, div, 2 mul (cube), 1 mul (mass), 6 (accumulate). */
const OPS_PER_PAIR = 20;
/** Per particle per kick or drift: 3 multiply-adds written as 6 scalar ops. */
const OPS_PER_UPDATE = 6;

function account(cfg: Cfg, precision: Precision, probe: Probe): { pos: number; vel: number; acc: number } {
  const n = cfg.particles;
  const eb = BYTES[precision];
  const regions = {
    // x, y, z and mass packed together, so a pair interaction reads one 4-element record.
    pos: probe.region('positions+mass', n * 4 * eb),
    vel: probe.region('velocities', n * 3 * eb),
    acc: probe.region('accelerations', n * 3 * eb),
  };
  const evaluations = cfg.steps + 1;
  probe.ops('vec', OPS_PER_PAIR * n * n * evaluations + 3 * OPS_PER_UPDATE * n * cfg.steps);
  // The force sum of every particle is independent of the others.
  probe.tasks(n);
  probe.ilp(8);
  return regions;
}

function roundStore(a: Float64Array, precision: Precision): void {
  if (precision === 'fp64') return;
  if (precision === 'fp32') {
    for (let i = 0; i < a.length; i++) a[i] = Math.fround(a[i]);
  } else {
    for (let i = 0; i < a.length; i++) a[i] = roundTo(a[i], precision);
  }
}

function energy(n: number, pos: Float64Array, vel: Float64Array, mass: Float64Array): number {
  let ke = 0;
  let pe = 0;
  for (let i = 0; i < n; i++) {
    const vx = vel[3 * i];
    const vy = vel[3 * i + 1];
    const vz = vel[3 * i + 2];
    ke += 0.5 * mass[i] * (vx * vx + vy * vy + vz * vz);
    for (let j = i + 1; j < n; j++) {
      const dx = pos[3 * j] - pos[3 * i];
      const dy = pos[3 * j + 1] - pos[3 * i + 1];
      const dz = pos[3 * j + 2] - pos[3 * i + 2];
      pe -= (mass[i] * mass[j]) / Math.sqrt(dx * dx + dy * dy + dz * dz + EPS2);
    }
  }
  return ke + pe;
}

export const nbody: RealWorkload<Cfg, Input, Output> = {
  id: 'nbody',
  name: 'N-body gravity',
  family: 'science',
  version: 1,
  description:
    'Advances a cloud of gravitating particles with exact all-pairs forces (softened) and leapfrog integration. The inner loop is dense vector math over a stream of positions, so it rewards vector throughput and wide parallelism.',
  unit: 'run',
  floatingPoint: true,
  precisions: ['fp64', 'fp32', 'fp16', 'bf16'],
  params: [
    {
      key: 'particles',
      label: 'Particles',
      help: 'Bodies in the simulation. Work grows with the square, data only linearly. Runs are checked at up to 4096 particles.',
      kind: 'int',
      min: 256,
      max: 262144,
      values: [256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536, 131072, 262144],
      default: 2048,
    },
    {
      key: 'steps',
      label: 'Time steps',
      help: 'Leapfrog steps per run. Each needs one full set of pair forces.',
      kind: 'int',
      min: 1,
      max: 8,
      values: [1, 2, 3, 4, 6, 8],
      default: 4,
    },
  ],

  generateInput(cfg, seed) {
    const rng = makeRng(seed);
    const n = cfg.particles;
    const pos = new Float64Array(3 * n);
    const vel = new Float64Array(3 * n);
    const mass = new Float64Array(n);
    for (let i = 0; i < pos.length; i++) pos[i] = rng.next() * 2 - 1;
    for (let i = 0; i < vel.length; i++) vel[i] = rng.normal() * 0.2;
    for (let i = 0; i < n; i++) mass[i] = (0.5 + rng.next()) / n;
    return { pos, vel, mass };
  },

  execConfig(cfg) {
    return cfg.particles <= EXEC_MAX ? cfg : { ...cfg, particles: EXEC_MAX };
  },
  traceConfig(cfg) {
    if (cfg.particles <= TRACE_MAX && cfg.steps <= TRACE_STEPS_MAX) return cfg;
    return { particles: Math.min(cfg.particles, TRACE_MAX), steps: Math.min(cfg.steps, TRACE_STEPS_MAX) };
  },
  count(cfg, precision, probe) {
    account(cfg, precision, probe);
  },

  run(input, cfg, precision, probe) {
    const n = cfg.particles;
    const regions = account(cfg, precision, probe);
    const eb = BYTES[precision];
    const pos = Float64Array.from(input.pos);
    const vel = Float64Array.from(input.vel);
    const mass = Float64Array.from(input.mass);
    roundStore(pos, precision);
    roundStore(vel, precision);
    roundStore(mass, precision);
    const acc = new Float64Array(3 * n);
    const px = new Float64Array(n);
    const py = new Float64Array(n);
    const pz = new Float64Array(n);
    const e0 = energy(n, pos, vel, mass);

    const forces = () => {
      for (let i = 0; i < n; i++) {
        px[i] = pos[3 * i];
        py[i] = pos[3 * i + 1];
        pz[i] = pos[3 * i + 2];
      }
      for (let i = 0; i < n; i++) {
        const xi = px[i];
        const yi = py[i];
        const zi = pz[i];
        let sx = 0;
        let sy = 0;
        let sz = 0;
        for (let j = 0; j < n; j++) {
          const dx = px[j] - xi;
          const dy = py[j] - yi;
          const dz = pz[j] - zi;
          const inv = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz + EPS2);
          const s = mass[j] * inv * inv * inv;
          sx += dx * s;
          sy += dy * s;
          sz += dz * s;
        }
        acc[3 * i] = sx;
        acc[3 * i + 1] = sy;
        acc[3 * i + 2] = sz;
        if (probe.tracing) {
          probe.run(regions.pos, i * 4 * eb, 4 * eb, 'vec');
          probe.run(regions.pos, 0, n * 4 * eb, 'vec');
          probe.run(regions.acc, i * 3 * eb, 3 * eb, 'vec');
        }
      }
      roundStore(acc, precision);
    };
    const update = (target: Float64Array, rate: Float64Array, factor: number, a: number, b: number, c: number) => {
      for (let i = 0; i < target.length; i++) target[i] += rate[i] * factor;
      roundStore(target, precision);
      if (probe.tracing) {
        probe.run(a, 0, n * 3 * eb, 'vec');
        probe.run(b, 0, n * 3 * eb, 'vec');
        probe.run(c, 0, n * 3 * eb, 'vec');
      }
    };

    forces();
    for (let s = 0; s < cfg.steps; s++) {
      update(vel, acc, DT / 2, regions.vel, regions.acc, regions.vel);
      update(pos, vel, DT, regions.pos, regions.vel, regions.pos);
      forces();
      update(vel, acc, DT / 2, regions.vel, regions.acc, regions.vel);
    }
    const e1 = energy(n, pos, vel, mass);
    return { pos, vel, e0, e1, steps: cfg.steps };
  },

  reference(input, cfg) {
    // Independent formulation: each pair is visited once and Newton's third law applied.
    const n = cfg.particles;
    const pos = Float64Array.from(input.pos);
    const vel = Float64Array.from(input.vel);
    const m = input.mass;
    const acc = new Float64Array(3 * n);
    const accel = () => {
      acc.fill(0);
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const dx = pos[3 * j] - pos[3 * i];
          const dy = pos[3 * j + 1] - pos[3 * i + 1];
          const dz = pos[3 * j + 2] - pos[3 * i + 2];
          const r2 = dx * dx + dy * dy + dz * dz + EPS2;
          const k = 1 / (r2 * Math.sqrt(r2));
          acc[3 * i] += m[j] * k * dx;
          acc[3 * i + 1] += m[j] * k * dy;
          acc[3 * i + 2] += m[j] * k * dz;
          acc[3 * j] -= m[i] * k * dx;
          acc[3 * j + 1] -= m[i] * k * dy;
          acc[3 * j + 2] -= m[i] * k * dz;
        }
      }
    };
    const e0 = energy(n, pos, vel, m);
    accel();
    for (let s = 0; s < cfg.steps; s++) {
      for (let i = 0; i < 3 * n; i++) vel[i] += 0.5 * DT * acc[i];
      for (let i = 0; i < 3 * n; i++) pos[i] += DT * vel[i];
      accel();
      for (let i = 0; i < 3 * n; i++) vel[i] += 0.5 * DT * acc[i];
    }
    return { pos, vel, e0, e1: energy(n, pos, vel, m), steps: cfg.steps };
  },

  validate(output, reference, precision): Validation {
    const n = reference.pos.length / 3;
    const tol = relativeTolerance(precision, n * Math.max(1, reference.steps));
    const p = compare(output.pos, reference.pos, tol);
    const v = compare(output.vel, reference.vel, tol);
    const drift = (e0: number, e1: number) => ((e1 - e0) / Math.abs(e0)) * 100;
    const fmt = (x: number) => x.toExponential(2);
    return {
      pass: p.pass && v.pass,
      maxError: Math.max(p.maxError, v.maxError),
      meanError: (p.meanError + v.meanError) / 2,
      tolerance: Math.max(p.tolerance, v.tolerance),
      detail: `positions: ${p.detail}; velocities: ${v.detail}; energy drift ${fmt(drift(output.e0, output.e1))}% (reference ${fmt(drift(reference.e0, reference.e1))}%)`,
    };
  },

  visual(_input, output) {
    const n = output.pos.length / 3;
    const x = new Float32Array(n);
    const y = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      x[i] = output.pos[3 * i];
      y[i] = output.pos[3 * i + 1];
    }
    return { kind: 'points', x, y, caption: `Particle positions (x, y) after ${output.steps} leapfrog steps.` };
  },
};

import type { OpClass, Workload } from './types';

const MB = 1024 * 1024;
const GB = 1024 * MB;

const BASE_MEM: Record<OpClass, number> = {
  alu: 0.1,
  fp: 0.05,
  vec: 0.25,
  tex: 1.2,
  rt: 0.9,
  mat: 0.5,
  ras: 0.3,
};

/** Baseline memory touches per op, scaled per class (each factor within 0.7..1.3). */
function mem(nudge: Partial<Record<OpClass, number>> = {}): Record<OpClass, number> {
  const out = { ...BASE_MEM };
  for (const k of Object.keys(nudge) as OpClass[]) out[k] = BASE_MEM[k] * (nudge[k] as number);
  return out;
}

function mix(m: Partial<Record<OpClass, number>>): Record<OpClass, number> {
  return { alu: 0, fp: 0, vec: 0, tex: 0, rt: 0, mat: 0, ras: 0, ...m };
}

export const WORKLOADS: Workload[] = [
  {
    id: 'raster',
    name: 'Polygon Parade',
    description:
      'A classic game scene: triangles, textures and pixel shading at high resolution. Rewards a balanced pipeline with solid texturing and rasterisation hardware.',
    mix: mix({ ras: 0.25, tex: 0.3, fp: 0.25, alu: 0.1, vec: 0.1 }),
    parallelWidth: 4096,
    serialFraction: 0.02,
    ilp: 3,
    branchRate: 0.1,
    branchEntropy: 0.3,
    memPerOp: mem({ tex: 1.1, ras: 1.1 }),
    workingSetBytes: 96 * MB,
    localityAlpha: 0.9,
    streamFraction: 0.5,
    taskOps: 4000,
    burstiness: 0.3,
    opsPerFrame: 1.5e8,
    powerCapW: null,
    latencyWeight: 0.3,
    refFps: 30,
  },
  {
    id: 'raytrace',
    name: 'Photon Chase',
    description:
      'Path-traced lighting through a huge scene. Branchy, pointer-chasing traversal punishes weak branch prediction and small caches, and rewards dedicated ray hardware.',
    mix: mix({ rt: 0.5, fp: 0.2, vec: 0.1, tex: 0.1, alu: 0.1 }),
    parallelWidth: 1e6,
    serialFraction: 0.005,
    ilp: 2,
    branchRate: 0.35,
    branchEntropy: 0.7,
    memPerOp: mem({ rt: 1.2, tex: 0.9, alu: 1.2 }),
    workingSetBytes: 512 * MB,
    localityAlpha: 0.55,
    streamFraction: 0.1,
    taskOps: 600,
    burstiness: 0.4,
    opsPerFrame: 6e8,
    powerCapW: null,
    latencyWeight: 0.2,
    refFps: 30,
  },
  {
    id: 'compute',
    name: 'Particle Forge',
    description:
      'A physics and simulation solver chewing through wide vector math in large steady batches. Rewards raw vector throughput and memory bandwidth over graphics hardware.',
    mix: mix({ vec: 0.5, fp: 0.25, alu: 0.2, mat: 0.05 }),
    parallelWidth: 65536,
    serialFraction: 0.05,
    ilp: 5,
    branchRate: 0.08,
    branchEntropy: 0.2,
    memPerOp: mem({ vec: 1.2, fp: 1.2, alu: 0.8, mat: 0.9 }),
    workingSetBytes: 256 * MB,
    localityAlpha: 0.8,
    streamFraction: 0.7,
    taskOps: 50000,
    burstiness: 0.1,
    opsPerFrame: 1e9,
    powerCapW: null,
    latencyWeight: 0,
    refFps: 10,
  },
  {
    id: 'matrix',
    name: 'Tensor Grind',
    description:
      'Neural-network training: enormous dense matrix multiplies streaming gigabytes of weights. Rewards matrix engines, wide memory and sustained cooling above all else.',
    mix: mix({ mat: 0.7, vec: 0.2, alu: 0.1 }),
    parallelWidth: 1e6,
    serialFraction: 0.01,
    ilp: 6,
    branchRate: 0.02,
    branchEntropy: 0.1,
    memPerOp: mem({ mat: 0.7, vec: 1.2, alu: 0.8 }),
    workingSetBytes: 2 * GB,
    localityAlpha: 1.2,
    streamFraction: 0.9,
    taskOps: 200000,
    burstiness: 0.05,
    opsPerFrame: 4e9,
    powerCapW: null,
    latencyWeight: 0,
    refFps: 10,
  },
  {
    id: 'esports',
    name: 'Twitch Arena',
    description:
      'A fast competitive shooter at extreme frame rates on a small scene. Little parallelism and a heavy serial part: low latency and consistent frame times beat brute width.',
    mix: mix({ ras: 0.3, fp: 0.25, alu: 0.25, tex: 0.2 }),
    parallelWidth: 512,
    serialFraction: 0.12,
    ilp: 2.5,
    branchRate: 0.15,
    branchEntropy: 0.5,
    memPerOp: mem({ tex: 0.8, ras: 0.8, alu: 1.1 }),
    workingSetBytes: 24 * MB,
    localityAlpha: 1.0,
    streamFraction: 0.4,
    taskOps: 800,
    burstiness: 0.7,
    opsPerFrame: 3e7,
    powerCapW: null,
    latencyWeight: 0.9,
    refFps: 120,
  },
  {
    id: 'mobile',
    name: 'Pocket Quest',
    description:
      'A handheld game under a strict five-watt board limit. Every watt counts: efficient design and low voltage matter more than peak clocks.',
    mix: mix({ ras: 0.25, tex: 0.25, fp: 0.3, alu: 0.2 }),
    parallelWidth: 1024,
    serialFraction: 0.04,
    ilp: 3,
    branchRate: 0.1,
    branchEntropy: 0.3,
    memPerOp: mem({ tex: 0.9, ras: 0.9 }),
    workingSetBytes: 16 * MB,
    localityAlpha: 1.0,
    streamFraction: 0.5,
    taskOps: 2000,
    burstiness: 0.4,
    opsPerFrame: 5e7,
    powerCapW: 5,
    latencyWeight: 0.4,
    refFps: 30,
  },
  {
    id: 'workstation',
    name: 'Studio Crunch',
    description:
      'A content-creation suite that flips between rendering, simulation and encoding in sudden bursts. Rewards versatile hardware and a scheduler that copes with changing load.',
    mix: mix({ alu: 0.14, fp: 0.16, vec: 0.16, tex: 0.14, rt: 0.12, mat: 0.14, ras: 0.14 }),
    parallelWidth: 16384,
    serialFraction: 0.08,
    ilp: 4,
    branchRate: 0.2,
    branchEntropy: 0.5,
    memPerOp: mem({ rt: 1.1, vec: 1.1, mat: 1.1 }),
    workingSetBytes: 1 * GB,
    localityAlpha: 0.7,
    streamFraction: 0.4,
    taskOps: 8000,
    burstiness: 0.8,
    opsPerFrame: 5e8,
    powerCapW: null,
    latencyWeight: 0.5,
    refFps: 30,
  },
];

export const WORKLOAD_BY_ID: Record<string, Workload> = Object.fromEntries(
  WORKLOADS.map((w) => [w.id, w]),
);

/**
 * Derives the seven market benchmarks from real workloads and writes
 * src/sim/workloads.generated.ts. Each benchmark is a fixed configuration of a real
 * computation from src/workloads; its descriptor (operation mix, memory behaviour, measured
 * miss curve, parallel structure) comes from actually running and tracing it.
 *
 *   npx tsx tools/derive-workloads.ts
 */
import { writeFileSync } from 'node:fs';
import { OP_CLASSES, type OpClass, type Precision, type Workload } from '../src/sim/types';
import { LIBRARY_BY_ID, prepare } from '../src/workloads';
import type { Config } from '../src/workloads/types';

interface Part {
  workload: string;
  config: Config;
  precision: Precision;
}

interface Preset {
  id: string;
  name: string;
  description: string;
  parts: Part[];
  burstiness: number;
  latencyWeight: number;
  powerCapW: number | null;
  /**
   * Share of the frame spent in the application's and driver's command stream: draw-call
   * submission, state changes, scene bookkeeping. It is integer control work that must run
   * in order on one lane. The library workloads measure only the kernel, so it is added here.
   */
  commandFraction: number;
}

const PRESETS: Preset[] = [
  {
    id: 'raster',
    name: 'Polygon Parade',
    description: 'A textured 3D scene rasterised at 1280x720: 16,384 perspective-correct, depth-tested, bilinear-textured triangles. The classic game workload.',
    parts: [{ workload: 'rasterize', config: { width: 1280, height: 720, triangles: 16384, textureSize: 1024, overdraw: 'medium' }, precision: 'fp32' }],
    burstiness: 0.3,
    latencyWeight: 0.3,
    powerCapW: null,
    commandFraction: 0.02,
  },
  {
    id: 'raytrace',
    name: 'Photon Chase',
    description: 'Rays traced through a bounding-volume hierarchy over 65,536 triangles with one bounce. Branchy pointer-chasing through a tree that does not fit in small caches.',
    parts: [{ workload: 'raytrace', config: { primitives: 65536, width: 256, height: 192, bounces: 1 }, precision: 'fp32' }],
    burstiness: 0.4,
    latencyWeight: 0.2,
    powerCapW: null,
    commandFraction: 0.005,
  },
  {
    id: 'compute',
    name: 'Particle Forge',
    description: 'A direct-sum gravitational simulation of 16,384 particles: wide, regular vector arithmetic streaming over particle arrays.',
    parts: [{ workload: 'nbody', config: { particles: 16384, steps: 2 }, precision: 'fp32' }],
    burstiness: 0.1,
    latencyWeight: 0,
    powerCapW: null,
    commandFraction: 0.005,
  },
  {
    id: 'matrix',
    name: 'Tensor Grind',
    description: 'Batches of 2048x2048 half-precision matrix multiplications, tiled. The shape of neural-network training: multiply-accumulate limited by how fast data can be fed.',
    parts: [{ workload: 'matmul', config: { size: 2048, tile: 64, batch: 4 }, precision: 'fp16' }],
    burstiness: 0.05,
    latencyWeight: 0,
    powerCapW: null,
    commandFraction: 0.002,
  },
  {
    id: 'esports',
    name: 'Twitch Arena',
    description: 'A light 640x360 scene of 2,048 triangles rendered against a deadline. Little parallel work per frame, so worst-case frame time and the serial path decide it.',
    parts: [{ workload: 'rasterize', config: { width: 640, height: 360, triangles: 2048, textureSize: 256, overdraw: 'low' }, precision: 'fp32' }],
    burstiness: 0.7,
    latencyWeight: 0.9,
    powerCapW: null,
    commandFraction: 0.06,
  },
  {
    id: 'mobile',
    name: 'Pocket Quest',
    description: 'A separable Gaussian filter over a 1024x1024 image in 8-bit integers, run under a 5 W board limit. Efficiency is the whole game.',
    parts: [{ workload: 'convolve', config: { width: 1024, height: 1024, pattern: 'scene', kernel: 'gauss5', mode: 'separable' }, precision: 'int8' }],
    burstiness: 0.4,
    latencyWeight: 0.4,
    powerCapW: 5,
    commandFraction: 0.02,
  },
  {
    id: 'workstation',
    name: 'Studio Crunch',
    description: 'A mixed professional session: edge detection on a 2048x2048 image, a 1024x1024 matrix multiply and a ray-traced preview of 16,384 triangles, arriving in bursts.',
    parts: [
      { workload: 'convolve', config: { width: 2048, height: 2048, pattern: 'scene', kernel: 'sobel', mode: 'full' }, precision: 'fp32' },
      { workload: 'matmul', config: { size: 1024, tile: 32, batch: 1 }, precision: 'fp32' },
      { workload: 'raytrace', config: { primitives: 16384, width: 192, height: 144, bounces: 1 }, precision: 'fp32' },
    ],
    burstiness: 0.8,
    latencyWeight: 0.5,
    powerCapW: null,
    commandFraction: 0.03,
  },
];

/** Merge several descriptors run one after another into one, weighting by operation count. */
function combine(parts: Workload[]): Workload {
  if (parts.length === 1) return parts[0];
  const total = parts.reduce((s, p) => s + p.opsPerFrame, 0);
  const zero = () => Object.fromEntries(OP_CLASSES.map((c) => [c, 0])) as Record<OpClass, number>;
  const mix = zero();
  const touches = zero();
  let stream = 0;
  let allTouches = 0;
  let serial = 0;
  let ilp = 0;
  let branches = 0;
  let entropy = 0;
  for (const p of parts) {
    const w = p.opsPerFrame / total;
    let t = 0;
    for (const c of OP_CLASSES) {
      mix[c] += w * p.mix[c];
      touches[c] += w * p.mix[c] * p.memPerOp[c];
      t += w * p.mix[c] * p.memPerOp[c];
    }
    stream += t * p.streamFraction;
    allTouches += t;
    serial += w * p.serialFraction;
    ilp += w * p.ilp;
    branches += w * p.branchRate;
    entropy += w * p.branchRate * p.branchEntropy;
  }
  const memPerOp = zero();
  for (const c of OP_CLASSES) memPerOp[c] = mix[c] > 0 ? touches[c] / mix[c] : 0;
  // Miss curve: touch-weighted average of the parts at a common set of sizes.
  const sizes = [...new Set(parts.flatMap((p) => (p.missCurve ?? []).map((m) => m.bytes)))].sort((a, b) => a - b);
  const at = (p: Workload, bytes: number) => {
    const c = p.missCurve ?? [];
    if (!c.length) return 1;
    let v = c[0].miss;
    for (const m of c) if (m.bytes <= bytes) v = m.miss;
    return v;
  };
  const weightOf = (p: Workload) => OP_CLASSES.reduce((s, c) => s + p.mix[c] * p.memPerOp[c], 0) * p.opsPerFrame;
  const wsum = parts.reduce((s, p) => s + weightOf(p), 0) || 1;
  const missCurve = sizes.map((bytes) => ({ bytes, miss: parts.reduce((s, p) => s + (weightOf(p) / wsum) * at(p, bytes), 0) }));
  const first = parts[0];
  return {
    ...first,
    mix,
    memPerOp,
    missCurve,
    // The phases run in turn, so the chip sees the widest phase's parallelism and the
    // largest phase's data.
    parallelWidth: Math.max(...parts.map((p) => p.parallelWidth)),
    workingSetBytes: Math.max(...parts.map((p) => p.workingSetBytes)),
    serialFraction: serial,
    ilp,
    branchRate: branches,
    branchEntropy: branches > 0 ? entropy / branches : 0,
    streamFraction: allTouches > 0 ? stream / allTouches : 0,
    taskOps: total / parts.reduce((s, p) => s + p.opsPerFrame / p.taskOps, 0),
    opsPerFrame: total,
    precision: 'fp32',
  };
}

const round = (v: number) => Number(v.toPrecision(5));

const out: Workload[] = [];
for (const preset of PRESETS) {
  const t0 = Date.now();
  const descriptors = preset.parts.map((part) => {
    const w = LIBRARY_BY_ID[part.workload];
    if (!w) throw new Error(`Unknown workload ${part.workload}`);
    const prepared = prepare(w, part.config, part.precision, 1);
    if (!prepared.validation.pass) throw new Error(`${preset.id}: ${part.workload} failed validation: ${prepared.validation.detail}`);
    return prepared.descriptor;
  });
  const d = combine(descriptors);
  // Fold in the serial command stream.
  const cf = preset.commandFraction;
  for (const c of OP_CLASSES) d.mix[c] *= 1 - cf;
  d.mix.alu += cf;
  d.serialFraction = d.serialFraction * (1 - cf) + cf;
  d.opsPerFrame = d.opsPerFrame / (1 - cf);
  const tidy: Workload = {
    id: preset.id,
    name: preset.name,
    description: preset.description,
    mix: Object.fromEntries(OP_CLASSES.map((c) => [c, round(d.mix[c])])) as Record<OpClass, number>,
    parallelWidth: Math.round(d.parallelWidth),
    serialFraction: round(d.serialFraction),
    ilp: round(d.ilp),
    branchRate: round(d.branchRate),
    branchEntropy: round(d.branchEntropy),
    memPerOp: Object.fromEntries(OP_CLASSES.map((c) => [c, round(d.memPerOp[c])])) as Record<OpClass, number>,
    workingSetBytes: Math.round(d.workingSetBytes),
    localityAlpha: 1,
    missCurve: (d.missCurve ?? []).map((m) => ({ bytes: Math.round(m.bytes), miss: round(m.miss) })),
    precision: d.precision,
    streamFraction: round(d.streamFraction),
    taskOps: round(d.taskOps),
    burstiness: preset.burstiness,
    opsPerFrame: Math.round(d.opsPerFrame),
    powerCapW: preset.powerCapW,
    latencyWeight: preset.latencyWeight,
    refFps: 1,
  };
  // Keep the mix summing to exactly 1 after rounding.
  const sum = OP_CLASSES.reduce((s, c) => s + tidy.mix[c], 0);
  const biggest = OP_CLASSES.reduce((a, c) => (tidy.mix[c] > tidy.mix[a] ? c : a), OP_CLASSES[0]);
  tidy.mix[biggest] = round(tidy.mix[biggest] + (1 - sum));
  out.push(tidy);
  console.log(`${preset.id.padEnd(12)} ops ${tidy.opsPerFrame.toExponential(2)} ws ${(tidy.workingSetBytes / 1048576).toFixed(1)}MB tasks ${tidy.parallelWidth} serial ${tidy.serialFraction} stream ${tidy.streamFraction} (${Date.now() - t0} ms)`);
}

const banner = `/**
 * GENERATED by tools/derive-workloads.ts from the real workloads in src/workloads.
 * Do not edit by hand; change the presets there and regenerate.
 */
import type { Workload } from './types';

export const DERIVED: Workload[] = `;
writeFileSync(new URL('../src/sim/workloads.generated.ts', import.meta.url), `${banner}${JSON.stringify(out, null, 2)};\n`);
console.log('wrote src/sim/workloads.generated.ts');

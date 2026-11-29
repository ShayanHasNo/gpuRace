/** The seven classes of work. Hardware rates come from EFF; which workloads lean on each is checked in the tests. */
import { BRANCHY, EFF, MODEL, type Exec } from '../../sim/evaluate';
import { OP_CLASSES, type FixedFn, type OpClass } from '../../sim/types';
import { LIBRARY_BY_ID } from '../../workloads';
import type { Entry, Key } from '../types';
import { list, needsOf, sig } from './util';

const NAME: Record<OpClass, string> = {
  alu: 'integer and control work',
  fp: 'scalar floating-point work',
  vec: 'vector arithmetic',
  tex: 'texture sampling',
  rt: 'ray traversal',
  mat: 'matrix multiply-accumulate',
  ras: 'rasterisation',
};
const TITLE: Record<OpClass, string> = {
  alu: 'Integer and control operations',
  fp: 'Scalar float operations',
  vec: 'Vector operations',
  tex: 'Texture sampling',
  rt: 'Ray traversal',
  mat: 'Matrix multiply-accumulate',
  ras: 'Rasterisation',
};
const UNIT_NAME: Record<Exec, string> = { alu: 'ALU', fp: 'FP unit', vec: 'vector unit', tex: 'texture unit' };
const EXECS: Exec[] = ['alu', 'fp', 'vec', 'tex'];
const FIXED: Partial<Record<OpClass, FixedFn>> = { tex: 'tex', rt: 'rt', mat: 'mat', ras: 'ras' };
const FIXED_NAME: Record<FixedFn, string> = { tex: 'texture', rt: 'ray-traversal', mat: 'matrix', ras: 'raster' };

/**
 * Library workloads for which each class is at least a quarter of the operations at the default
 * configuration. tests/handbook.test.ts runs `prepare` on each and checks this.
 */
export const OP_HEAVY: Record<OpClass, string[]> = {
  alu: ['radixSort', 'histogram', 'memcpy', 'gather', 'scatter', 'pointerChase', 'resize', 'threshold', 'histogramEqualize'],
  fp: ['rasterize', 'raytrace'],
  vec: ['nbody', 'vecAdd', 'vecMul', 'saxpy', 'dot', 'reduceSum', 'prefixSum', 'colorConvert', 'convolve', 'alphaBlend', 'threshold', 'histogramEqualize'],
  tex: ['resize'],
  rt: ['raytrace'],
  mat: ['matmul'],
  ras: ['rasterize'],
};

const nameOf = (id: string) => LIBRARY_BY_ID[id]?.name ?? id;

const TEXT: Record<OpClass, { what: string; limits: string; tryThis: string; see: Key[] }> = {
  alu: {
    what: 'Integer arithmetic, address calculation and control: counting, comparing, indexing, moving data around. Every workload has some.',
    limits: 'Integer work is the branchiest of the ordinary classes, so it is where branch predictors and shallow pipelines matter. It is memory-heavy in sorting, histogram and copy workloads, where the memory system sets the speed.',
    tryThis: 'Run Radix sort with the ALU share raised, and again with the Branch predict share raised, and compare which moves the time.',
    see: ['unit:alu', 'unit:bp', 'bottleneck:branch'],
  },
  fp: {
    what: 'Scalar floating-point arithmetic, one value at a time: the maths of shading a pixel or a ray.',
    limits: 'No fixed-function block exists for it; the FP unit is the best hardware and the vector unit is half as good. The shader compiler optimisation speeds it up.',
    tryThis: 'Run the Triangle rasteriser with a large FP share and compare against a large Vector share.',
    see: ['unit:fp', 'sw:shader', 'workload:rasterize'],
  },
  vec: {
    what: 'The same arithmetic on many values at once: blurs, vector sums, particle forces. Its speed depends on the numeric format, because narrow formats pack more elements per lane.',
    limits: 'No fixed-function block exists for it. Most vector workloads stream through data once, so they are limited by memory bandwidth long before the arithmetic is.',
    tryThis: 'Run Vector add and N-body on the same design: one is limited by memory, the other by the arithmetic.',
    see: ['unit:vec', 'concept:numeric-formats', 'workload:nbody', 'workload:vecAdd'],
  },
  tex: {
    what: 'Filtered sampling of a texture: reading several neighbouring texels and blending them.',
    limits: 'It is the most memory-heavy of the classes (up to one memory touch per operation in the library workloads that use it), so it needs a cache and a quick path to memory as much as it needs texture hardware.',
    tryThis: 'Run Bilinear resize with a texture unit share, then compare with a fixed texture block.',
    see: ['unit:tex', 'block:fixed', 'block:cache', 'workload:resize'],
  },
  rt: {
    what: 'Walking a tree of bounding volumes to find what a ray hits: a branchy chase through memory in an order that rays do not follow.',
    limits: 'It branches the most of any class and has poor cache behaviour, so branch prediction, memory latency and a fixed ray unit all matter.',
    tryThis: 'Run Ray tracing at a small and a large triangle count and watch the memory-latency share as the tree stops fitting in cache.',
    see: ['unit:alu', 'unit:bp', 'bottleneck:memory-latency', 'workload:raytrace'],
  },
  mat: {
    what: 'Dense multiply-accumulate: the inner loop of a matrix multiply.',
    limits: 'A fixed matrix block is far denser than general lanes, but it can do nothing else; the vector unit is the next best. Matrix work is limited by how fast data can be fed, which depends on how much fits in cache.',
    tryThis: 'Run Matrix multiply with the vector unit alone, then with a fixed matrix block, then run it in FP16 with the format listed on the matrix block.',
    see: ['unit:vec', 'block:fixed', 'concept:numeric-formats', 'workload:matmul'],
  },
  ras: {
    what: 'Turning triangles into pixels: setting up edges and deciding which pixels each triangle covers.',
    limits: 'It is branchy (less than integer work) and shares the memory of the framebuffer and depth buffer. A fixed rasteriser does it best; of the general units the FP unit does it a little better than the ALU.',
    tryThis: 'Run the Triangle rasteriser with and without a fixed rasteriser block.',
    see: ['unit:fp', 'unit:alu', 'block:fixed', 'workload:rasterize'],
  },
};

const opEntry = (c: OpClass): Entry => {
  const sorted = [...EXECS].sort((a, b) => EFF[b][c] - EFF[a][c]);
  const f = FIXED[c];
  const t = TEXT[c];
  const heavy = OP_HEAVY[c].map(nameOf);
  return {
    key: `op:${c}`,
    title: TITLE[c],
    group: 'Operations',
    summary: `${NAME[c][0].toUpperCase()}${NAME[c].slice(1)}: best run by ${f ? `a fixed ${FIXED_NAME[f]} block, then ` : ''}the ${UNIT_NAME[sorted[0]]}.`,
    what: t.what,
    does: `Rate per lane per cycle in a compute block, by unit: ${sorted.map((u) => `${UNIT_NAME[u]} ${sig(EFF[u][c])}`).join(', ')}.${
      f ? ` A fixed ${FIXED_NAME[f]} block runs it at 1 per lane, with lanes four times as dense as a one-wide compute lane (${MODEL.fixedLaneUnits} capacity units against ${MODEL.laneUnits}).` : ' There is no fixed-function block for it.'
    }${c === 'vec' || c === 'mat' ? ' Narrow numeric formats pack more elements into the vector lanes (and into a matrix block) that list them.' : ''}${c === 'alu' || c === 'fp' || c === 'vec' ? ' The shader compiler optimisation speeds up compute units on it.' : ''}`,
    costs: `The workload's branch rate applies to this class at ${sig(BRANCHY[c])} times, so the more of it a workload has, the more pipeline flushes the compute block that runs it pays. A unit with a low rate for it needs proportionally more lanes, and so area, to deliver the same throughput.`,
    limits: `${t.limits} Workloads where it is at least a quarter of the operations (at their default settings): ${list(heavy)}.`,
    tryThis: t.tryThis,
    seeAlso: ['concept:workload', ...t.see].slice(0, 5),
    needs: f ? needsOf('block:fixed', `fixed:${f}`) : undefined,
  };
};

export const OPERATIONS: Entry[] = OP_CLASSES.map(opEntry);

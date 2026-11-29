/**
 * One entry per library workload. Name, description, settings and formats come from LIBRARY; the
 * lines on what hardware each stresses are written by hand and checked against the simulator in
 * tests/handbook.test.ts (see WORKLOAD_CLAIMS).
 */
import { LIBRARY } from '../../workloads';
import type { ParamSpec, RealWorkload } from '../../workloads';
import type { Entry, Key } from '../types';
import { list } from './util';

interface Hand {
  /** Short line for lists (with the name it must stay under 160 characters). */
  line: string;
  /** What hardware it stresses. */
  stresses: string;
  /** What it asks of a design. */
  demands: string;
  /** What usually limits it on the reference design. */
  limit: string;
  /** A suggested experiment. */
  exp: string;
  see: Key[];
}

const HAND: Record<string, Hand> = {
  matmul: {
    line: 'Matrix or vector throughput, and a cache big enough for the active tile.',
    stresses: 'Dense multiply-accumulate on matrix units (best), or vector units. How much of B and C stays in cache depends on the tile size.',
    demands: 'Throughput for a very large number of multiply-accumulates, and a cache that holds a tile.',
    limit: 'On the reference design the lanes spend part of their time waiting on memory. With no cache at all most of it goes there. A tile that is too big leaves too few tasks for the lanes.',
    exp: 'At size 128, run tile 0 (whole rows), 8, 32 and 128. Tile 32 is quickest on the reference design: smaller tiles waste cache reuse, and tile 128 is a single task.',
    see: ['op:mat', 'unit:vec', 'block:cache', 'concept:miss-curve', 'concept:numeric-formats'],
  },
  convolve: {
    line: 'Vector throughput, and how well a few rows of the image stay in cache.',
    stresses: 'Multiply-accumulate on vector units, over a sliding window of neighbouring pixels, in 32 by 32 tiles.',
    demands: 'Many arithmetic operations per pixel; larger kernels do more.',
    limit: 'On the reference design it is close to compute-bound: lanes spend little time waiting on memory.',
    exp: 'Run a Gaussian kernel in Full mode and in Separable mode, and see which is quicker on your design: separable does fewer operations but an extra pass through memory.',
    see: ['op:vec', 'unit:vec', 'block:cache', 'workload:colorConvert'],
  },
  resize: {
    line: 'Texture sampling units, and the scattered reads that shrinking an image causes.',
    stresses: 'Texture sampling and integer address arithmetic, with a memory touch for each sample.',
    demands: 'Texture-unit throughput and a quick path to memory.',
    limit: 'Memory: shrinking (scale 0.25) leaves the lanes waiting on memory for most of their time, far more than enlarging does (scale 2).',
    exp: 'Run scale 0.25 and scale 2 and compare the memory-latency share. Then move area from the Texture share to the others and back.',
    see: ['op:tex', 'unit:tex', 'block:fixed', 'bottleneck:memory-latency'],
  },
  colorConvert: {
    line: 'Memory bandwidth and vector throughput; every pixel is read once, so a cache helps little.',
    stresses: 'A streaming pass through the image with a handful of vector operations per pixel.',
    demands: 'Memory bandwidth. Its tasks are small, so dispatch matters more than it does for a matrix multiply.',
    limit: 'Memory. It gains much less from a cache than a matrix multiply does.',
    exp: 'Run it on Stage 1 and Stage 2 of the first-GPU chapter and compare the gain with Matrix multiply\'s: the cache helps this much less.',
    see: ['concept:task', 'block:memctl', 'bottleneck:dispatch', 'workload:matmul'],
  },
  threshold: {
    line: 'Branch prediction and pipeline depth: one hard-to-guess branch per pixel.',
    stresses: 'Trivial arithmetic, and a data-dependent branch per pixel whose outcome can be close to a coin flip.',
    demands: 'Good branch prediction, and shallow pipelines.',
    limit: 'Memory, and branch flushes on top of it.',
    exp: 'Raise the Branch predict share on a core step by step, and watch the Branch flush bar in its Time share shrink while other work loses area.',
    see: ['unit:bp', 'concept:pipeline-depth', 'bottleneck:branch'],
  },
  alphaBlend: {
    line: 'Memory bandwidth: three streams read and one written for a few operations per pixel.',
    stresses: 'Streaming through two images and a mask, with little arithmetic.',
    demands: 'Memory bandwidth.',
    limit: 'Memory: half of the lanes\' time on the reference design is spent waiting for it.',
    exp: 'Switch the memory type to a faster one and compare the time and the memory-bandwidth share.',
    see: ['pkg:memory', 'block:memctl', 'bottleneck:saturated:memory-bandwidth'],
  },
  histogramEqualize: {
    line: 'Small-table memory access and a short serial scan.',
    stresses: 'A scattered histogram table, a serial prefix sum over the bins, then a lookup for every pixel.',
    demands: 'Fast access to a small table, so a cache.',
    limit: 'Memory: most of the lanes\' time on the reference design goes to waiting for it.',
    exp: 'Run it on a design with a cache and on one without, and compare the cache hit rate in the Live panel.',
    see: ['block:cache', 'workload:histogram', 'concept:serial-fraction'],
  },
  vecAdd: {
    line: 'Memory bandwidth: one operation per three accesses and no reuse.',
    stresses: 'Streaming through long arrays, with almost no arithmetic.',
    demands: 'Memory bandwidth; at large sizes, memory capacity.',
    limit: 'Memory. At a small length there are too few tasks for the lanes; at a large one the arrays may not fit the installed memory.',
    exp: 'Run length 1024, the default, and 16 million. Compare the parallel-width, memory-latency and memory-capacity shares.',
    see: ['pkg:memory-size', 'concept:parallel-width', 'bottleneck:memory-capacity', 'block:memctl'],
  },
  vecMul: {
    line: 'Memory bandwidth: like vector add, it is nearly all streaming.',
    stresses: 'Streaming through long arrays, with almost no arithmetic.',
    demands: 'Memory bandwidth.',
    limit: 'Memory.',
    exp: 'Run Vector add and Vector multiply on the same design. They ask for the same operation mix and memory behaviour, so they should give the same time.',
    see: ['workload:vecAdd', 'pkg:memory', 'block:memctl'],
  },
  dot: {
    line: 'Memory bandwidth, with a tree reduction at the end.',
    stresses: 'Two streams read and multiplied, and the products summed by a tree.',
    demands: 'Memory bandwidth, and a little arithmetic.',
    limit: 'Memory.',
    exp: 'Compare it with Sum reduction on the same design: it reads two arrays where reduction reads one.',
    see: ['workload:reduceSum', 'pkg:memory', 'op:vec'],
  },
  reduceSum: {
    line: 'Memory bandwidth, with a narrowing tree as its only serial part.',
    stresses: 'One long array read once and added up in a pairwise tree.',
    demands: 'Memory bandwidth.',
    limit: 'Memory.',
    exp: 'Run it at a few lengths and compare with Dot product: one array read, one addition per element.',
    see: ['workload:dot', 'concept:serial-fraction', 'pkg:memory'],
  },
  prefixSum: {
    line: 'Bandwidth plus a real dependence chain across chunks.',
    stresses: 'A work-efficient scan: chunks scanned in parallel, then the chunk totals, then offsets added back.',
    demands: 'Memory bandwidth, and a fast single lane for the dependent part.',
    limit: 'Memory, and the serial part, which is a larger share here than in the other vector workloads.',
    exp: 'Compare the serial fraction the bench shows for Prefix sum and Sum reduction, then raise the issue width of a core and see which workload moves more.',
    see: ['concept:serial-fraction', 'concept:issue-width', 'workload:reduceSum'],
  },
  saxpy: {
    line: 'Memory bandwidth, with a fused multiply-add per element.',
    stresses: 'Three streams (two read, one written) and one multiply-add per element.',
    demands: 'Memory bandwidth.',
    limit: 'Memory.',
    exp: 'Run it in FP32 and in FP16 on a design whose vector formats list both.',
    see: ['concept:numeric-formats', 'op:vec', 'pkg:memory'],
  },
  rasterize: {
    line: 'Raster and texture hardware, branches, and the cache for texture and framebuffer.',
    stresses: 'Scan conversion, depth tests, bilinear texturing and shading: mostly scalar float work, with raster setup, texture sampling and branches.',
    demands: 'FP and raster throughput (a fixed rasteriser if you have one), texture hardware, and good branch prediction.',
    limit: 'Memory, and branch flushes. It is bursty, and scored partly on worst-case frame time.',
    exp: 'Run overdraw low and high: the high setting takes several times as long. Then add a fixed rasteriser.',
    see: ['op:ras', 'op:fp', 'block:fixed', 'concept:score'],
  },
  raytrace: {
    line: 'Ray-traversal hardware, branch prediction and cache latency.',
    stresses: 'Walks of a bounding-volume tree: branchy pointer chasing in an order the rays do not follow, plus scalar float maths.',
    demands: 'Quick memory access, good branch prediction, and ray-traversal throughput.',
    limit: 'Memory latency and branches. It is bursty with small tasks, so the scheduler matters too.',
    exp: 'Run 256 and 16384 triangles: the small scene fits in cache and the large one does not, and the memory-latency share jumps.',
    see: ['op:rt', 'unit:bp', 'policy:worksteal', 'bottleneck:memory-latency'],
  },
  nbody: {
    line: 'Vector throughput and wide parallelism; compute-bound.',
    stresses: 'Dense vector arithmetic over a streamed set of positions, with all-pairs forces.',
    demands: 'Vector throughput, and numeric formats if you want to trade accuracy for speed.',
    limit: 'The arithmetic: on the reference design the lanes spend almost no time waiting on memory.',
    exp: 'Run it in FP32 and FP16 on a design that lists only FP32: FP16 is slightly slower. Add FP16 to the vector formats and run it again.',
    see: ['op:vec', 'format:fp16', 'unit:vec', 'concept:numeric-formats'],
  },
  radixSort: {
    line: 'Integer units, and the memory scatter of a sort.',
    stresses: 'Integer counting, a serial scan of 256 bins and a scatter of keys to data-dependent slots.',
    demands: 'Integer throughput and memory that copes with scattered writes.',
    limit: 'Memory. Beyond a few million keys the data stops fitting in cache, and then in installed memory.',
    exp: 'Run 4096 keys and 16 million: the small sort sits in cache; the large one overflows it. Raise the ALU share in between.',
    see: ['op:alu', 'unit:alu', 'pkg:memory-size', 'workload:histogram'],
  },
  histogram: {
    line: 'Cache capacity against the size of the bin table.',
    stresses: 'A sequential stream of values, and a data-dependent increment of a bin for each.',
    demands: 'A cache big enough for the bin table.',
    limit: 'Memory. Once the bin table is bigger than the cache, hits fall and the lanes wait on memory.',
    exp: 'Run 256 bins and 65536 bins: the small table hits nearly always, the large one much less often. Then try the Zipf distribution.',
    see: ['block:cache', 'concept:miss-curve', 'workload:histogramEqualize'],
  },
  memcpy: {
    line: 'Memory bandwidth: a pure streaming copy with no arithmetic.',
    stresses: 'Sequential loads and stores of a large array.',
    demands: 'Memory bandwidth and memory capacity.',
    limit: 'Memory. A footprint bigger than the installed memory adds a capacity penalty.',
    exp: 'Run a footprint larger than your installed memory, then raise the installed memory in the Package tab. Then try a faster memory type.',
    see: ['pkg:memory', 'pkg:memory-size', 'block:memctl', 'bottleneck:memory-capacity'],
  },
  gather: {
    line: 'Cache hit rate as the locality of the indices varies.',
    stresses: 'Streaming index and output arrays, and data-dependent reads from a table.',
    demands: 'A cache that holds the table, or indices that stay near one another.',
    limit: 'Memory.',
    exp: 'Run Uniform, Clustered and Sorted index locality and compare the cache hit rate: sorted is quickest, uniform slowest.',
    see: ['workload:scatter', 'block:cache', 'concept:miss-curve'],
  },
  scatter: {
    line: 'Cache hit rate for data-dependent writes.',
    stresses: 'Streaming value and index arrays, and data-dependent writes into a table.',
    demands: 'A cache that holds the table, or indices that stay near one another.',
    limit: 'Memory.',
    exp: 'Run Uniform, Clustered and Sorted index locality and compare the memory-latency share.',
    see: ['workload:gather', 'block:cache', 'concept:miss-curve'],
  },
  pointerChase: {
    line: 'Raw memory latency: every load waits for the one before, so nothing overlaps.',
    stresses: 'A chain of loads, each address coming from the last load. It cannot be split across lanes.',
    demands: 'Low memory latency and a fast single lane.',
    limit: 'It is almost entirely serial work, and most of its time is in memory latency. More lanes do not help.',
    exp: 'Run it on a design with one core and with two. Then give a footprint bigger than your installed memory.',
    see: ['concept:serial-fraction', 'bottleneck:serial', 'bottleneck:memory-latency', 'concept:issue-width'],
  },
};

const range = (p: ParamSpec): string => {
  if (p.kind === 'choice') return (p.choices ?? []).map((c) => c.label).join(', ');
  if (p.values && p.values.length) return p.values.length > 6 ? `${p.values[0]} to ${p.values[p.values.length - 1]}` : p.values.join(', ');
  return `${p.min ?? '?'} to ${p.max ?? '?'}`;
};

const defaultLabel = (p: ParamSpec): string => {
  if (p.kind === 'choice') return (p.choices ?? []).find((c) => c.value === p.default)?.label ?? String(p.default);
  return String(p.default);
};

const entry = (w: RealWorkload): Entry => {
  const h = HAND[w.id];
  return {
    key: `workload:${w.id}`,
    title: w.name,
    group: 'Workloads',
    summary: `${w.name}: ${h.line[0].toLowerCase()}${h.line.slice(1)}`,
    what: `${w.description} It is in the ${w.family} family, and one run counts as one ${w.unit}.`,
    does: `What it stresses: ${h.stresses} Settings: ${w.params.map((p) => `${p.label} (${range(p)}; default ${defaultLabel(p)}): ${p.help}`).join(' ')} It can run in ${list(w.precisions.map((p) => p.toUpperCase()))}.`,
    costs: `What it asks of a design: ${h.demands}`,
    limits: h.limit,
    tryThis: h.exp,
    seeAlso: ['concept:workload', ...h.see].slice(0, 5),
  };
};

export const WORKLOAD_ENTRIES: Entry[] = LIBRARY.map(entry);

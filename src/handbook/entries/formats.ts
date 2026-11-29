/** Numeric formats: one entry per Precision, generated from the pack and bit tables, plus the overview. */
import { FORMAT_BITS, FORMAT_PACK, MODEL } from '../../sim/evaluate';
import { PRECISIONS, type Precision } from '../../sim/types';
import { LIBRARY } from '../../workloads';
import { BYTES, relativeTolerance } from '../../workloads/precision';
import type { Entry } from '../types';
import { list, pct, sig } from './util';

const LABEL: Record<Precision, string> = { fp64: 'FP64', fp32: 'FP32', fp16: 'FP16', bf16: 'BF16', int8: 'INT8', int4: 'INT4' };

const KIND: Record<Precision, string> = {
  fp64: 'double-precision floating point. Values are held exactly as the host holds them, so the bench reference and the result agree to rounding error.',
  fp32: 'single-precision floating point, the default format of the game: every value is rounded to 32 bits.',
  fp16: 'half-precision floating point: every value is rounded to an IEEE half. Values above the largest half saturate instead of overflowing.',
  bf16: 'brain floating point: a float32 with its low 16 bits dropped, so it keeps fp32\'s range and about three decimal digits.',
  int8: 'an 8-bit integer. Values are quantised linearly to codes from -127 to 127 with one scale for the whole array, so very large and very small values in the same array lose precision.',
  int4: 'a 4-bit integer. Values are quantised linearly to codes from -7 to 7 with one scale for the whole array, so only coarse differences survive.',
};

/** What a datapath carrying `formats` does with work in `precision`: the factor on vector/matrix throughput. */
export function formatRate(precision: Precision, formats: Precision[]): number {
  const fs = formats.length ? formats : (['fp32'] as Precision[]);
  const tax = 1 / (1 + MODEL.formatAreaTax * (fs.length - 1));
  if (fs.includes(precision)) return FORMAT_PACK[precision] * tax;
  let best = 0;
  for (const f of fs) if (FORMAT_BITS[f] >= FORMAT_BITS[precision]) best = Math.max(best, FORMAT_PACK[f]);
  return (best > 0 ? best * 0.8 : 0.2) * tax;
}

const supporters = (p: Precision) => LIBRARY.filter((w) => w.precisions.includes(p)).map((w) => w.name);

const formatEntry = (p: Precision): Entry => {
  const onFp32 = formatRate(p, ['fp32']);
  const names = supporters(p);
  const tolerance = relativeTolerance(p);
  return {
    key: `format:${p}`,
    title: LABEL[p],
    group: 'Formats',
    summary: `${FORMAT_BITS[p]}-bit format: ${sig(FORMAT_PACK[p])}x the elements per vector lane compared with FP32, ${sig(BYTES[p])} byte${BYTES[p] === 1 ? '' : 's'} per element.`,
    what: `${LABEL[p]} is ${KIND[p]} It uses ${sig(BYTES[p])} byte${BYTES[p] === 1 ? '' : 's'} per element, so the same data takes ${pct(BYTES[p] / BYTES.fp32)} of the space it takes in FP32.`,
    does: `On a vector datapath or matrix block that lists ${LABEL[p]}, each lane handles ${sig(FORMAT_PACK[p])}x as many elements per cycle as it does FP32, for the vector and matrix parts of the workload. Where the workload itself runs in ${LABEL[p]}, its data is also smaller, so its working set and its memory traffic shrink with the element size.`,
    costs: `Every format a datapath lists beyond the first costs ${pct(MODEL.formatAreaTax)} more area per unit of throughput, whichever format the work is in. ${p === 'fp32' ? 'FP32 is always the floor: listing it is free, and the designer will not let you remove the last format.' : ''}`.trim(),
    limits: `Only the vector and matrix classes of work gain; scalar float, integer, texture, ray and raster operations do not. ${
      p === 'fp32'
        ? 'On a datapath that lists only FP32 (the default) this format is native.'
        : FORMAT_BITS.fp32 >= FORMAT_BITS[p]
          ? `A workload run in ${LABEL[p]} on a datapath that does not list it is widened to the narrowest listed format that can hold it, with no packing gain and ${pct(1 - onFp32)} of the rate lost to conversion: on an FP32-only datapath it runs at ${sig(onFp32)}x the FP32 rate.`
          : `A workload run in ${LABEL[p]} on a datapath with nothing wide enough listed is emulated, at ${sig(onFp32)}x the FP32 rate.`
    } The bench checks correctness against a double-precision reference with a tolerance of about ${tolerance.toExponential(1)} relative per term, loosening with the number of terms. ${names.length ? `Workloads that can run in ${LABEL[p]}: ${names.slice(0, 8).join(', ')}${names.length > 8 ? `, and ${names.length - 8} more` : ''}.` : 'No library workload runs in this format.'}`,
    tryThis: `Pick a workload that offers ${LABEL[p]} (${names[0] ?? 'none'}), run it in ${LABEL[p]} on the reference design, then add ${LABEL[p]} to the vector formats of your compute blocks and run it again. Watch the Peak line on the Why panel.`,
    seeAlso: ['concept:numeric-formats', 'block:compute', 'block:fixed', 'concept:correctness', 'op:vec'],
  };
};

export const FORMATS: Entry[] = [
  ...PRECISIONS.map(formatEntry),
  {
    key: 'concept:numeric-formats',
    title: 'Numeric formats',
    group: 'Formats',
    summary: 'Narrow number formats pack more elements into each vector lane and shrink data, but each extra one costs area and the answer must stay accurate.',
    what: `A workload does its arithmetic in one numeric format. The simulator knows ${PRECISIONS.length} of them: ${list(PRECISIONS.map((p) => LABEL[p]))}. A compute block's vector datapath, and a matrix fixed block's array, list the formats they are built for; FP32 is the default floor.`,
    does: `Elements per lane, relative to FP32: ${PRECISIONS.map((p) => `${LABEL[p]} ${sig(FORMAT_PACK[p])}x`).join(', ')}. The gain applies to the vector and matrix parts of the workload on a datapath that lists the format. The data also shrinks with the element size (${PRECISIONS.map((p) => `${LABEL[p]} ${sig(BYTES[p])} B`).join(', ')}), which can make it fit in a cache.`,
    costs: `Each format after the first costs ${pct(MODEL.formatAreaTax)} more area per unit of throughput, for all work on that datapath. A format that is not listed is widened to the narrowest listed one that can hold it, with no packing gain and ${pct(1 - formatRate('fp16', ['fp32']))} of the rate lost to conversion; if nothing listed is wide enough, it is emulated at ${sig(formatRate('fp64', ['fp32']))}x the FP32 rate.`,
    limits: 'Narrow formats lose accuracy, and the test bench checks every result against a double-precision reference: a result that is fast and wrong does not count. Integer formats quantise the data with one scale for the whole array. Each library workload offers only some formats.',
    tryThis: 'Run Matrix multiply in FP32, FP16 and INT8 on the same design with the vector formats listing only FP32, then again after adding the narrow formats. Compare time and the correctness verdict.',
    seeAlso: PRECISIONS.map((p) => `format:${p}`).slice(0, 3).concat(['concept:correctness', 'block:compute']),
  },
];

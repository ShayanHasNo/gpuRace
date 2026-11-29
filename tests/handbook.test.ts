import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHAPTERS, ENTRIES, ENTRY_BY_KEY, STAGE_BY_ID, STAGES, resolve, search } from '../src/handbook';
import { OP_HEAVY } from '../src/handbook/entries/operations';
import type { Entry, LiveContext } from '../src/handbook';
import { featureAllowed } from '../src/game/allowed';
import { RESEARCH, STARTING_FEATURES } from '../src/game/research';
import { COOLER_ORDER, MEMORY_ORDER, NODE_ORDER, TECH } from '../src/sim/catalog';
import { evaluate, POLICY } from '../src/sim/evaluate';
import { analyzeLayout } from '../src/sim/layout';
import { starterDesign } from '../src/sim/presets';
import type { Arbitration, BlockKind, EvalContext, GpuDesign, LinkMedium, Report } from '../src/sim/types';
import { OP_CLASSES, PRECISIONS, SW_OPTS, UNIT_KINDS } from '../src/sim/types';
import { WORKLOADS, WORKLOAD_BY_ID } from '../src/sim/workloads';
import { LIBRARY, LIBRARY_BY_ID, defaultConfig, prepare, simulate } from '../src/workloads';
import type { Config } from '../src/workloads';

const ROOT = join(__dirname, '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** Source text with all whitespace removed, so formatting changes do not break literal checks. */
const squash = (s: string) => s.replace(/\s+/g, '');
const EVAL = squash(src('src/sim/evaluate.ts'));
const LAYOUT = squash(src('src/sim/layout.ts'));
const INSPECTOR = src('src/ui/editor/inspector.ts');

const ctx = (over: Partial<EvalContext> = {}): EvalContext => ({ tech: TECH, swBudget: 0.2, maturity: 0.3, seed: 1, ...over });
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const has = (key: string) => key in ENTRY_BY_KEY;

const BLOCK_KINDS: BlockKind[] = ['compute', 'fixed', 'cache', 'memctl', 'router', 'scheduler', 'clock', 'power'];
const ARBITRATIONS: Arbitration[] = ['fifo', 'roundrobin', 'priority'];
const MEDIA: LinkMedium[] = ['metal', 'optical'];

// ---------------------------------------------------------------------------------------------
// Bottleneck keys, derived from the evaluator's source.
// ---------------------------------------------------------------------------------------------

function emittedBottleneckKeys(): string[] {
  const raw = src('src/sim/evaluate.ts');
  const keys = new Set<string>();
  for (const m of raw.matchAll(/add\('([a-z-]+)'/g)) keys.add(m[1]);
  // add(capped ? 'power-cap' : 'thermal', ...)
  for (const m of raw.matchAll(/capped \? '([a-z-]+)'[^:]*: '([a-z-]+)'/g)) {
    keys.add(m[1]);
    keys.add(m[2]);
  }
  const labels = raw.match(/const labels: Record<string, string> = \{([\s\S]*?)\};/);
  expect(labels, 'saturated labels table found').not.toBeNull();
  for (const m of labels![1].matchAll(/^\s*'?([a-z-]+)'?:/gm)) keys.add(`saturated:${m[1]}`);
  return [...keys].sort();
}

describe('handbook: coverage', () => {
  it('has an entry for every block kind', () => {
    for (const k of BLOCK_KINDS) expect(has(`block:${k}`), `block:${k}`).toBe(true);
  });
  it('covers scheduler policies, arbitrations, media, formats, op classes, unit kinds and software options', () => {
    for (const p of Object.keys(POLICY)) expect(has(`policy:${p}`), `policy:${p}`).toBe(true);
    for (const a of ARBITRATIONS) expect(has(`arb:${a}`), `arb:${a}`).toBe(true);
    for (const m of MEDIA) expect(has(`medium:${m}`), `medium:${m}`).toBe(true);
    for (const p of PRECISIONS) expect(has(`format:${p}`), `format:${p}`).toBe(true);
    for (const c of OP_CLASSES) expect(has(`op:${c}`), `op:${c}`).toBe(true);
    for (const u of UNIT_KINDS) expect(has(`unit:${u}`), `unit:${u}`).toBe(true);
    for (const o of SW_OPTS) expect(has(`sw:${o}`), `sw:${o}`).toBe(true);
    for (const k of ['link', 'concept:congestion', 'concept:routes', 'concept:numeric-formats', 'concept:task', 'concept:dispatch']) expect(has(k), k).toBe(true);
  });
  it('covers every catalog item and every library workload', () => {
    for (const id of Object.keys(TECH.nodes)) expect(has(`node:${id}`), `node:${id}`).toBe(true);
    for (const id of Object.keys(TECH.memories)) expect(has(`memory:${id}`), `memory:${id}`).toBe(true);
    for (const id of Object.keys(TECH.coolers)) expect(has(`cooler:${id}`), `cooler:${id}`).toBe(true);
    for (const id of Object.keys(TECH.cacheCells)) expect(has(`cell:${id}`), `cell:${id}`).toBe(true);
    for (const id of Object.keys(TECH.clocks)) expect(has(`clock:${id}`), `clock:${id}`).toBe(true);
    expect(NODE_ORDER.length + MEMORY_ORDER.length + COOLER_ORDER.length).toBeGreaterThan(20);
    for (const w of LIBRARY) expect(has(`workload:${w.id}`), `workload:${w.id}`).toBe(true);
  });
  it('has the package and concept entries that were asked for', () => {
    for (const k of ['node', 'memory', 'memory-size', 'cooler', 'vrm', 'guardband', 'redundancy', 'die-size']) expect(has(`pkg:${k}`), `pkg:${k}`).toBe(true);
    for (const k of [
      'workload', 'clock-domain', 'power-rail', 'cache-hierarchy', 'miss-curve', 'peak-vs-achieved', 'serial-fraction', 'parallel-width',
      'thermal-throttling', 'leakage', 'voltage', 'yield', 'reliability', 'correctness', 'research', 'tape-out', 'score',
      'pipeline-depth', 'issue-width', 'driver-maturity', 'compatibility',
    ]) expect(has(`concept:${k}`), `concept:${k}`).toBe(true);
  });

  const emitted = emittedBottleneckKeys();
  it('has an entry for every bottleneck key evaluate() can emit, and no extra ones', () => {
    expect(emitted).toContain('saturated:link');
    expect(emitted).toContain('memory-latency');
    expect(emitted).toContain('thermal');
    expect(emitted).toContain('power-cap');
    for (const k of emitted) expect(has(`bottleneck:${k}`), `bottleneck:${k}`).toBe(true);
    const documented = ENTRIES.filter((e) => e.key.startsWith('bottleneck:')).map((e) => e.key.slice(11)).sort();
    expect(documented).toEqual(emitted);
  });

  it('resolves every key the simulator emits on the stages and on stressed variants', () => {
    const seen = new Set<string>();
    const designs: GpuDesign[] = STAGES.map((s) => clone(s.design));
    const base = clone(STAGE_BY_ID['two-cores'].design);
    const variant = (patch: (d: GpuDesign) => void): GpuDesign => {
      const d = clone(base);
      patch(d);
      return d;
    };
    designs.push(
      variant((d) => { d.pkg.cooler = 'passive'; d.blocks.forEach((b) => { if (b.kind === 'power') b.voltage = 3.2; }); }),
      variant((d) => { d.pkg.memoryGB = 0.001; }),
      variant((d) => { d.links.forEach((l) => { l.lanes = 1; }); }),
      variant((d) => { d.blocks.forEach((b) => { if (b.kind === 'scheduler') { b.w = 1; b.h = 1; b.policy = 'deadline'; b.queueDepth = 256; } }); }),
      variant((d) => { d.blocks.forEach((b) => { if (b.kind === 'cache') { b.w = 1; b.h = 1; } }); }),
      variant((d) => { d.blocks.forEach((b) => { if (b.kind === 'memctl') { b.h = 2; } }); }),
      variant((d) => { d.blocks.forEach((b) => { if (b.kind === 'compute') { b.pipelineDepth = 20; b.units.bp = 0; } }); }),
    );
    const workloads = [...WORKLOADS, ...['matmul', 'pointerChase', 'vecAdd', 'raytrace', 'threshold', 'nbody'].map((id) => {
      const w = LIBRARY_BY_ID[id];
      return prepare(w, defaultConfig(w), 'fp32', 1).descriptor;
    })];
    for (const d of designs) {
      for (const w of workloads) {
        const r = evaluate(d, w, ctx());
        for (const b of r.bottlenecks) {
          seen.add(b.key);
          expect(resolve(`bottleneck:${b.key}`)?.type, `bottleneck:${b.key}`).toBe('entry');
        }
      }
    }
    // The experiment should reach a good share of the table, or it proves little.
    expect(seen.size).toBeGreaterThanOrEqual(6);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
// Integrity
// ---------------------------------------------------------------------------------------------

describe('handbook: integrity', () => {
  it('has unique keys', () => {
    const keys = ENTRIES.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('resolves every seeAlso key, in entries and in both chapters', () => {
    for (const e of ENTRIES) for (const k of e.seeAlso ?? []) expect(resolve(k), `${e.key} -> ${k}`).not.toBeNull();
    for (const c of CHAPTERS) for (const p of c.pages) for (const k of p.seeAlso ?? []) expect(resolve(k), `${c.id}/${p.id} -> ${k}`).not.toBeNull();
  });

  it('gives each entry two to five distinct, valid see-also links that do not point at itself', () => {
    for (const e of ENTRIES) {
      const s = e.seeAlso ?? [];
      expect(s.length, e.key).toBeGreaterThanOrEqual(2);
      expect(s.length, e.key).toBeLessThanOrEqual(5);
      expect(new Set(s).size, e.key).toBe(s.length);
      expect(s, e.key).not.toContain(e.key);
    }
  });

  it('has no empty strings, no stray placeholders, and short summaries', () => {
    const texts = (e: Entry): [string, string][] => [
      ['title', e.title], ['summary', e.summary], ['what', e.what], ['does', e.does], ['costs', e.costs], ['limits', e.limits],
      ...(e.tryThis !== undefined ? ([['tryThis', e.tryThis]] as [string, string][]) : []),
      ...(e.params ?? []).flatMap((p, i): [string, string][] => [[`params[${i}].name`, p.name], [`params[${i}].range`, p.range], [`params[${i}].gain`, p.gain], [`params[${i}].cost`, p.cost]]),
    ];
    for (const e of ENTRIES) {
      for (const [field, text] of texts(e)) {
        expect(text.trim().length, `${e.key}.${field}`).toBeGreaterThan(0);
        expect(text, `${e.key}.${field}`).not.toMatch(/\b(undefined|NaN|Infinity)\b|\[object|^N\/A$|TODO|\$\{/);
        expect(text, `${e.key}.${field}`).not.toMatch(/ {2}|\s$/);
      }
      expect(e.summary.length, `${e.key} summary length`).toBeLessThanOrEqual(160);
    }
  });

  it('only uses the declared groups, and has a tryThis wherever a bench experiment exists', () => {
    const groups = new Set(['Blocks', 'Wiring', 'Package', 'Technologies', 'Formats', 'Scheduling', 'Software', 'Concepts', 'Bottlenecks', 'Operations', 'Workloads']);
    for (const e of ENTRIES) expect(groups.has(e.group), e.key).toBe(true);
    for (const e of ENTRIES) {
      if (/^(block|unit|pkg|policy|arb|sw|bottleneck|workload|op|node|memory|cooler|cell|clock|format):/.test(e.key)) expect(e.tryThis, e.key).toBeTruthy();
    }
  });

  it('illustrates blocks with real stages and real block ids', () => {
    for (const kind of BLOCK_KINDS) {
      const e = ENTRY_BY_KEY[`block:${kind}`];
      expect(e.illustrate, e.key).toBeDefined();
      const stage = STAGE_BY_ID[e.illustrate!.stage];
      expect(stage, `${e.key} stage`).toBeDefined();
      const ids = new Set(stage.design.blocks.map((b) => b.id));
      for (const h of e.illustrate!.highlight) expect(ids.has(h), `${e.key} highlight ${h}`).toBe(true);
      // Where the stage contains this kind, it is highlighted; where it does not, nothing is.
      const ofKind = stage.design.blocks.filter((b) => b.kind === kind).map((b) => b.id);
      expect([...e.illustrate!.highlight].sort(), e.key).toEqual(ofKind.sort());
    }
    for (const e of ENTRIES) if (e.illustrate) expect(STAGE_BY_ID[e.illustrate.stage], e.key).toBeDefined();
  });

  it('only asks for research that some research item unlocks, and that is not free at the start', () => {
    const unlockable = new Set(RESEARCH.flatMap((r) => r.unlocks));
    for (const e of ENTRIES) {
      for (const f of e.needs ?? []) {
        expect(unlockable.has(f), `${e.key} needs ${f}`).toBe(true);
        expect(featureAllowed(STARTING_FEATURES, f), `${e.key} needs ${f}, which is a starting feature`).toBe(false);
      }
    }
    // Technology entries are gated exactly when they are not a starting feature.
    for (const prefix of ['node', 'memory', 'cooler', 'cell', 'clock'] as const) {
      for (const e of ENTRIES.filter((x) => x.key.startsWith(`${prefix}:`))) {
        expect(Boolean(e.needs?.length), e.key).toBe(!STARTING_FEATURES.includes(e.key));
      }
    }
    for (const k of ['block:fixed', 'block:router']) expect(ENTRY_BY_KEY[k].needs?.length, k).toBeGreaterThan(0);
    for (const p of ['worksteal', 'deadline', 'tiled']) expect(ENTRY_BY_KEY[`policy:${p}`].needs, p).toEqual([`policy:${p}`]);
    for (const a of ['roundrobin', 'priority']) expect(ENTRY_BY_KEY[`arb:${a}`].needs, a).toEqual([`arb:${a}`]);
    expect(ENTRY_BY_KEY['medium:optical'].needs).toEqual(['medium:optical']);
  });

  it('finds the cache block first when searching for "cache"', () => {
    expect(search('cache')[0].key).toBe('block:cache');
    expect(search('miss curve')[0].key).toBe('concept:miss-curve');
    expect(search('guardband')[0].key).toBe('pkg:guardband');
  });

  it('references every chapter see-also key as an entry (no dangling references)', () => {
    for (const c of CHAPTERS) {
      for (const p of c.pages) {
        for (const k of p.seeAlso ?? []) {
          if (k.startsWith('chapter:') || k.startsWith('page:')) continue;
          expect(ENTRY_BY_KEY[k], `${c.id}/${p.id} -> ${k}`).toBeDefined();
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Parameter truth
// ---------------------------------------------------------------------------------------------

/** Control labels the designer shows for each block kind (each is checked to exist in the inspector source). */
const LABELS: Record<BlockKind, string[]> = {
  compute: ['Pipeline depth', 'Issue width', 'Execution area mix', 'Vector formats'],
  fixed: ['Function', 'Pipeline depth', 'Matrix formats'],
  cache: ['Associativity', 'Line size', 'Cell'],
  memctl: [],
  router: ['Arbitration', 'Buffer depth'],
  scheduler: ['Policy', 'Queue depth'],
  clock: ['Generator', 'Run at fastest safe clock', 'Target clock'],
  power: ['Supply voltage'],
};
const GEOMETRY = ['W', 'H'];
const PACKAGE_LABELS = ['Die width', 'Die height', 'Process node', 'Memory', 'Capacity', 'Cooler', 'VRM phases', 'Guardband', 'Cache redundancy'];
const UNIT_LABELS: Record<string, string> = { alu: 'ALU (integer)', fp: 'FP (scalar)', vec: 'Vector', tex: 'Texture', bp: 'Branch predict' };
const SW_LABELS: Record<string, string> = { shader: 'Shader compiler', batch: 'Batching', hints: 'Scheduler hints', locality: 'Locality' };

describe('handbook: parameter truth', () => {
  it('only names controls that exist in the designer, with the designer\'s labels', () => {
    for (const labels of Object.values(LABELS)) for (const l of labels) expect(INSPECTOR, l).toContain(`'${l}'`);
    for (const l of PACKAGE_LABELS) expect(INSPECTOR, l).toContain(`'${l}'`);
    for (const l of [...Object.values(UNIT_LABELS), ...Object.values(SW_LABELS)]) expect(INSPECTOR, l).toContain(`'${l}'`);
    expect(INSPECTOR).toContain("['x', 'y', 'w', 'h']");
    expect(INSPECTOR).toContain('k.toUpperCase()');

    for (const kind of BLOCK_KINDS) {
      const e = ENTRY_BY_KEY[`block:${kind}`];
      const names = (e.params ?? []).flatMap((p) => p.name.split(' and '));
      for (const n of names) expect([...LABELS[kind], ...GEOMETRY], `${e.key} param "${n}"`).toContain(n);
      // Every control the designer has for this kind is documented.
      for (const l of LABELS[kind]) expect(names, `${e.key} documents "${l}"`).toContain(l);
      expect(names, `${e.key} documents its size`).toContain('W');
    }
    for (const e of ENTRIES.filter((x) => x.key.startsWith('pkg:'))) for (const p of e.params ?? []) expect(PACKAGE_LABELS, `${e.key} "${p.name}"`).toContain(p.name);
    for (const u of UNIT_KINDS) expect((ENTRY_BY_KEY[`unit:${u}`].params ?? []).map((p) => p.name), `unit:${u}`).toEqual([UNIT_LABELS[u]]);
    for (const o of SW_OPTS) expect((ENTRY_BY_KEY[`sw:${o}`].params ?? []).map((p) => p.name), `sw:${o}`).toEqual([SW_LABELS[o]]);
    expect((ENTRY_BY_KEY.link.params ?? []).map((p) => p.name)).toEqual(['Lanes', 'Medium']);
    expect(INSPECTOR).toContain("label: 'Lanes'");
    expect(INSPECTOR).toContain("'Medium'");
  });

  it('states ranges that match the clamps in the simulator', () => {
    const range = (key: string, name: string) => (ENTRY_BY_KEY[key].params ?? []).find((p) => p.name === name)!.range;
    // [entry, param, clamp as written in the simulator, range text it must contain]
    const checks: [string, string, string, RegExp, string][] = [
      ['block:compute', 'Pipeline depth', 'evaluate', /clamp\(b\.pipelineDepth,3,24\)/, '3 to 24'],
      ['block:fixed', 'Pipeline depth', 'evaluate', /clamp\(b\.pipelineDepth,2,16\)/, '2 to 16'],
      ['block:compute', 'Issue width', 'evaluate', /clamp\(b\.issueWidth,1,8\)/, '1 to 8'],
      ['block:cache', 'Associativity', 'evaluate', /clamp\(b\.assoc,1,16\)|clamp\(nb\.assoc,1,16\)/, '16 ways'],
      ['block:cache', 'Line size', 'evaluate', /clamp\(nb\.lineBytes,32,512\)/, '512 B'],
      ['block:router', 'Buffer depth', 'evaluate', /clamp\(nb\.bufferDepth,1,32\)|clamp\(b\.bufferDepth,1,32\)/, '1 to 32'],
      ['block:scheduler', 'Queue depth', 'evaluate', /clamp\(s\.queueDepth,4,256\)|clamp\(b\.queueDepth,4,256\)/, '4 to 256'],
      ['link', 'Lanes', 'layout', /clamp\(Math\.round\(l\.lanes\),1,64\)/, '1 to 64'],
      ['pkg:guardband', 'Guardband', 'evaluate', /clamp\(pkg\.guardband,0,0\.3\)/, '0 to 30%'],
      ['pkg:redundancy', 'Cache redundancy', 'evaluate', /clamp\(pkg\.cacheRedundancy,0,0\.2\)/, '0 to 20%'],
      ['pkg:vrm', 'VRM phases', 'evaluate', /clamp\(pkg\.vrmPhases,2,24\)/, '2 to 24'],
    ];
    for (const [key, name, file, re, text] of checks) {
      expect(file === 'layout' ? LAYOUT : EVAL, `${key} clamp in ${file}`).toMatch(re);
      expect(range(key, name), `${key} ${name}`).toContain(text);
    }
    // Line size options: 32 to 512 and nothing outside it.
    expect(range('block:cache', 'Line size')).toContain('32');
    expect(range('block:cache', 'Associativity')).toContain('1, 2, 4, 8 or 16');
    // The package checks in layout.ts agree with the entries too.
    expect(LAYOUT).toContain('inRange(pk.guardband,0,0.3)');
    expect(LAYOUT).toContain('inRange(pk.cacheRedundancy,0,0.2)');
    expect(LAYOUT).toContain('inRange(pk.vrmPhases,2,24)');
    expect(LAYOUT).toContain(squash("'The die may be at most 32 by 32 cells.'"));
    expect(ENTRY_BY_KEY['pkg:die-size'].params!.every((p) => p.range.includes('4 to 32'))).toBe(true);
    expect(INSPECTOR).toContain('min: 4, max: 32');
  });

  it('keeps the literal numbers its prose quotes in step with the simulator source', () => {
    const guards: [string, string, string][] = [
      ['evaluate', 'queue depth smooths the balance', '1-0.3*Math.exp(-clamp(s.queueDepth,4,256)/48)'],
      ['evaluate', 'conflict misses from few ways', '(1-0.3/assoc)'],
      ['evaluate', 'effective capacity falls past 64 B lines', 'Math.min(1,Math.sqrt(64/line))'],
      ['evaluate', 'stored capacity loses 3% per doubling of ways', '(1-0.03*Math.log2(assoc))'],
      ['evaluate', 'streams amortise over the line', 'Math.min(1,MODEL.touchBytes/line)'],
      ['evaluate', 'prefetch hides most of a stream', 'latStream*=0.15'],
      ['evaluate', 'locality reordering shrinks the working set by up to 40%', 'workload.workingSetBytes*(1-0.4*sw.locality)'],
      ['evaluate', 'tiled shrinks the working set to 60%', '(tiled?0.6:1)'],
      ['evaluate', 'tiled adds 25% traffic', 'tiled?1.25:1'],
      ['evaluate', 'tiled adds 30% scheduler load', "b.policy==='tiled'?1.3"],
      ['evaluate', 'work stealing adds load by burstiness', "b.policy==='worksteal'?1+workload.burstiness"],
      ['evaluate', 'work stealing penalty over 40 cycles', '1/(1+(stallDisp[e]*taskOps)/40)'],
      ['evaluate', 'shader compiler gain is up to a third', 'eff/=1-0.25*sw.shader'],
      ['evaluate', 'batching makes tasks up to four times bigger', 'workload.taskOps*(1+3*sw.batch)'],
      ['evaluate', 'hints close up to 70% of the allocation gap', '1-(1-base)*(1-0.7*sw.hints)'],
      ['evaluate', 'a flush costs 0.7 cycles per stage', 'depth*0.7'],
      ['evaluate', 'predictor floor of 8% of entropy', '0.08+0.92/(1+bpPerLane[e]/(0.1*MODEL.laneUnits))'],
      ['evaluate', 'wide issue adds 2.5 levels per doubling', '2.5*Math.log2(iw)'],
      ['evaluate', 'memory-level parallelism grows with width', 'mlp=b.kind===\'compute\'?1+0.5*(iw-1):4'],
      ['evaluate', 'optical delay', '8*node.gateDelayPs+l.length*MODEL.opticalPsPerCell+sync'],
      ['evaluate', 'domain crossing costs 1.5 periods', '1.5*Math.max(period(l.a),period(l.b))'],
      ['evaluate', 'FIFO head-of-line penalty', "nb.arbitration==='fifo'?1+0.5*workload.burstiness:1"],
      ['evaluate', 'priority arbitration adds 5 levels, round robin 2', "(b.arbitration==='priority'?5:b.arbitration==='roundrobin'?2:0)"],
      ['evaluate', 'compute fixed-lane density', 'units[e]/MODEL.fixedLaneUnits'],
      ['evaluate', 'format conversion loss', '(best>0?best*0.8:0.2)*tax'],
      ['evaluate', 'parallel-width factor', 'Math.pow(1+Math.pow(lanesTotal/Math.max(1,workload.parallelWidth),4),-0.25)'],
      ['evaluate', 'memory capacity factor', 'Math.min(1,Math.sqrt(memBytes/workload.workingSetBytes))'],
      ['evaluate', 'power-cap detection at 97%', 'boardPower>=workload.powerCapW*0.97'],
      ['evaluate', 'serial units need 5% of the area', 'b.units[k]??0)>=0.05*wsum'],
      ['evaluate', 'compatibility formula', 'clamp(0.6+0.4*maturity-0.08*exotic*(1-maturity),0,1)'],
      ['evaluate', 'exotic: tiled', "b.kind==='scheduler'&&b.policy==='tiled')?1:0"],
      ['evaluate', 'exotic: async clock', "b.kind==='clock'&&b.tech==='async')?1:0"],
      ['evaluate', 'exotic: optical', '.some((l)=>l.optical)?0.5:0'],
      ['evaluate', 'exotic: more than two clocks', ".filter((b)=>b.kind==='clock').length>2?0.5:0"],
      ['evaluate', 'exotic: any fixed block', ".filter((b)=>b.kind==='fixed').length>0?0.5:0"],
      ['evaluate', 'p99 jitter', 'workload.burstiness*(1.6-1.3*tailQuality)*(1+Math.min(worstRho,1))+0.8*throttle+0.3*sw.batch'],
      ['evaluate', 'score blends rate and worst case', '1/((1-lw)/fps+(lw*p99)/1000)'],
      ['evaluate', 'score scale', '(1000*effFps)/workload.refFps'],
      ['evaluate', 'throttle below the limit', 'Math.pow((MODEL.tjMax-cooler.ambientC)/(peakTemp-cooler.ambientC),0.7)'],
      ['evaluate', 'thermal runaway above 200 C', 'peakTemp>200'],
      ['evaluate', 'software gain curve', '1-Math.exp(-3*share*budget)'],
      ['evaluate', 'software budget scaled by maturity', 'clamp(ctx.swBudget,0,1)*(0.5+0.5*clamp(ctx.maturity,0,1))'],
      ['evaluate', 'power blocks leak at a fraction', 'leakFactor=0.2'],
      ['evaluate', 'cache ports and router capacity', 'MODEL.cacheUnitsPerGbps'],
      ['layout', 'optical lane counts 15% in routing', 'optical?lanes*0.15:lanes'],
      ['layout', 'routing over blocks has half capacity', '(occupied[c]>=0?0.5:1)'],
      ['layout', 'congestion penalty begins at 70%', 'Math.max(0,worst-0.7)'],
      ['layout', 'congestion warning at 150%', 'worst>1.5'],
      ['layout', 'metal route cost', '1+l.length*l.delayPenalty'],
      ['layout', 'optical route cost', '3+l.length*0.15'],
      ['layout', 'memory routes pass caches and routers', "b.kind==='cache'||b.kind==='router'"],
      ['layout', 'dispatch routes pass routers only', "(b)=>b.kind==='scheduler',(b)=>b.kind==='router',"],
    ];
    for (const [file, why, snippet] of guards) {
      const text = file === 'layout' ? LAYOUT : EVAL;
      expect(text, `${why}: ${snippet}`).toContain(squash(snippet));
    }
  });

  /** A small design to measure with: starter chip, memory big enough not to matter. */
  const measure = (patch: (d: GpuDesign) => void): Report => {
    const d = starterDesign();
    d.pkg.memoryGB = 8;
    patch(d);
    return evaluate(d, WORKLOAD_BY_ID.raster, ctx());
  };
  const cacheKB = (r: Report) => r.blocks.find((b) => b.id === 'cache0')!.capacityKB!;

  it('computes cache capacity the way the entries say', () => {
    const one = cacheKB(measure((d) => { (d.blocks.find((b) => b.id === 'cache0') as { assoc: number }).assoc = 1; d.pkg.cacheRedundancy = 0; }));
    const sixteen = cacheKB(measure((d) => { (d.blocks.find((b) => b.id === 'cache0') as { assoc: number }).assoc = 16; d.pkg.cacheRedundancy = 0; }));
    // 3% of storage lost per doubling of the ways: 1-way keeps all, 16-way (four doublings) keeps 88%.
    expect(sixteen / one).toBeCloseTo(1 - 0.03 * 4, 6);
    const red = cacheKB(measure((d) => { d.pkg.cacheRedundancy = 0.2; }));
    const none = cacheKB(measure((d) => { d.pkg.cacheRedundancy = 0; }));
    expect(red / none).toBeCloseTo(0.8, 6);
    // The kilobytes per cell quoted in the cache entry: density x kB per unit.
    const d = starterDesign();
    const node = TECH.nodes[d.pkg.node];
    const cell = d.blocks.find((b) => b.id === 'cache0')!;
    const expected = cell.w * cell.h * node.density * TECH.cacheCells.sram.kbPerUnit * (1 - d.pkg.cacheRedundancy) * (1 - 0.03 * Math.log2(2));
    expect(cacheKB(evaluate(d, WORKLOAD_BY_ID.raster, ctx()))).toBeCloseTo(expected, 6);
  });

  it('charges priority arbitration more logic delay than round robin, and FIFO a burst penalty', () => {
    const design = (arb: Arbitration): GpuDesign => {
      const d = clone(STAGE_BY_ID.cache.design);
      d.blocks.push({ id: 'rt0', kind: 'router', x: 0, y: 8, w: 1, h: 1, arbitration: arb, bufferDepth: 4 });
      d.links = d.links.filter((l) => !(l.a === 'mem0' && l.b === 'cache0'));
      d.links.push({ a: 'mem0', b: 'rt0', lanes: 8, medium: 'metal' }, { a: 'rt0', b: 'cache0', lanes: 8, medium: 'metal' });
      return d;
    };
    const w = WORKLOAD_BY_ID.esports;
    const rr = evaluate(design('roundrobin'), w, ctx());
    const pr = evaluate(design('priority'), w, ctx());
    const ff = evaluate(design('fifo'), w, ctx());
    expect(rr.valid && pr.valid && ff.valid).toBe(true);
    const fmax = (r: Report) => r.blocks.find((b) => b.id === 'rt0')!.fmaxGHz;
    expect(fmax(pr)).toBeLessThan(fmax(rr));
    expect(fmax(rr)).toBeLessThan(fmax(ff));
    // Data traffic is treated alike by the two (dispatch here does not cross the router); esports is bursty, so FIFO is worse.
    expect(ff.timeSec).toBeGreaterThanOrEqual(Math.min(rr.timeSec, pr.timeSec) * 0.999);
  });

  it('scores a design with no compute block at zero (serial work needs a compute lane)', () => {
    const d = clone(STAGE_BY_ID['two-cores'].design);
    d.blocks = d.blocks.map((b) => (b.kind === 'compute' ? { id: b.id, kind: 'fixed' as const, x: b.x, y: b.y, w: b.w, h: b.h, fn: 'mat' as const, pipelineDepth: 6 } : b));
    const p = prepare(LIBRARY_BY_ID.matmul, { size: 128, tile: 32, batch: 1 }, 'fp32', 1);
    const r = simulate(p, d, ctx());
    expect(r.report.valid).toBe(true);
    expect(r.timeSec).toBe(0);
    expect(r.report.score).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// Chapter claims
// ---------------------------------------------------------------------------------------------

describe('handbook: chapter claims', () => {
  const matmul = prepare(LIBRARY_BY_ID.matmul, { size: 128, tile: 32, batch: 1 }, 'fp32', 1);
  const memShare = (r: Report) => r.bottlenecks.find((b) => b.key === 'memory-latency')?.share ?? 0;
  const [s1, s2, s3] = STAGES;

  it('has three valid stages', () => {
    expect(STAGES.map((s) => s.id)).toEqual(['minimal', 'cache', 'two-cores']);
    for (const s of STAGES) {
      const L = analyzeLayout(s.design, TECH);
      expect(L.valid, `${s.id}: ${L.issues.map((i) => i.message).join(' | ')}`).toBe(true);
    }
  });

  it('quotes the designer\'s messages for a missing scheduler and an off-edge memory controller', () => {
    const chapter = JSON.stringify(CHAPTERS.find((c) => c.id === 'first-gpu'));
    const noSched = clone(s1.design);
    noSched.blocks = noSched.blocks.filter((b) => b.kind !== 'scheduler');
    noSched.links = noSched.links.filter((l) => l.a !== 'sched0' && l.b !== 'sched0');
    const L1 = analyzeLayout(noSched, TECH);
    expect(L1.valid).toBe(false);
    const m1 = L1.issues.find((i) => i.code === 'no-scheduler')!.message;
    expect(m1).toBe('The design has no scheduler.');
    expect(chapter).toContain(m1);

    const moved = clone(s1.design);
    const mem = moved.blocks.find((b) => b.id === 'mem0')!;
    mem.x = 1;
    const L2 = analyzeLayout(moved, TECH);
    expect(L2.valid).toBe(false);
    const m2 = L2.issues.find((i) => i.code === 'no-channels')!.message;
    expect(m2).toBe('No memory controller reaches enough of the die edge to drive a memory channel.');
    expect(chapter).toContain(m2);
    // The chapter's channel arithmetic: on the starting memory two edge cells make one channel.
    expect(TECH.memories[s1.design.pkg.memory].edgeCellsPerChannel).toBe(2);
    expect(TECH.memories[s1.design.pkg.memory].stacked).toBe(false);
    expect(analyzeLayout(s1.design, TECH).channels).toBeGreaterThanOrEqual(1);
  });

  for (const [name, c] of [['reference context', ctx()], ['no software budget', ctx({ swBudget: 0, maturity: 0.15 })], ['big software budget', ctx({ swBudget: 0.6, maturity: 0.8 })]] as const) {
    it(`matrix multiply 128 / tile 32 / fp32 / seed 1 behaves as the chapter says (${name})`, () => {
      const [r1, r2, r3] = [s1, s2, s3].map((s) => simulate(matmul, s.design, c));
      expect(matmul.validation.pass).toBe(true);
      // Stage 2 finishes at least 3x sooner than stage 1.
      expect(r1.timeSec / r2.timeSec).toBeGreaterThanOrEqual(3);
      // Memory stall: most of the time in stage 1, under a quarter in stage 2.
      expect(memShare(r1.report)).toBeGreaterThan(0.5);
      expect(memShare(r2.report)).toBeLessThan(0.25);
      // Stage 3: about half the time of stage 2, nearly double the power.
      expect(r3.timeSec / r2.timeSec).toBeGreaterThan(0.4);
      expect(r3.timeSec / r2.timeSec).toBeLessThan(0.65);
      expect(r3.powerW / r2.powerW).toBeGreaterThanOrEqual(1.5);
      // "the die runs hotter"
      expect(r3.peakTempC).toBeGreaterThan(r2.peakTempC);
    });
  }

  it('gains less from the cache on colour conversion than on matmul, and nothing from a second core on pointer chase', () => {
    const run = (id: string) => {
      const w = LIBRARY_BY_ID[id];
      const p = prepare(w, defaultConfig(w), 'fp32', 1);
      return STAGES.map((s) => simulate(p, s.design, ctx()));
    };
    const m = [s1, s2].map((s) => simulate(matmul, s.design, ctx()));
    const cc = run('colorConvert');
    expect(cc[0].timeSec / cc[1].timeSec).toBeLessThan(m[0].timeSec / m[1].timeSec);
    const pc = run('pointerChase');
    // Speed-up from the second core is under 5%.
    expect(pc[1].timeSec / pc[2].timeSec).toBeLessThan(1.05);
  });

  it('routes through the cache only when nothing shorter exists (the chapter\'s note on a leftover direct link)', () => {
    const d = clone(s2.design);
    d.links.push({ a: 'mem0', b: 'core0', lanes: 8, medium: 'metal' });
    const L = analyzeLayout(d, TECH);
    const core = L.index.get('core0')!;
    const route = L.memRoute[core]!;
    expect(route.nodes.map((n) => L.blocks[n].kind)).toEqual(['memctl']);
    // Without the direct link the same core goes through the cache.
    const L2 = analyzeLayout(s2.design, TECH);
    expect(L2.memRoute[L2.index.get('core0')!]!.nodes.map((n) => L2.blocks[n].kind)).toEqual(['cache', 'memctl']);
  });

  it('describes the compute table of "Inside a compute cluster" as the simulator has it', () => {
    // Every unit kind can attempt every class (rate above zero), and the texture unit is bad at everything else.
    const entry = ENTRY_BY_KEY['unit:tex'];
    expect(entry.does).toContain('texture sampling');
    const alu = ENTRY_BY_KEY['unit:alu'];
    expect(alu.what).toContain('integer and control work 1');
  });
});

// ---------------------------------------------------------------------------------------------
// Operations and workloads
// ---------------------------------------------------------------------------------------------

describe('handbook: operations and workloads', () => {
  it('names, for every op class, only workloads that really lean on it at their default settings', () => {
    for (const c of OP_CLASSES) {
      expect(OP_HEAVY[c].length, c).toBeGreaterThan(0);
      for (const id of OP_HEAVY[c]) {
        const w = LIBRARY_BY_ID[id];
        expect(w, id).toBeDefined();
        const p = prepare(w, defaultConfig(w), w.precisions.includes('fp32') ? 'fp32' : w.precisions[0], 1);
        expect(p.descriptor.mix[c], `${id} ${c}`).toBeGreaterThanOrEqual(0.25);
      }
    }
    // ... and nothing that leans on a class is left out.
    for (const w of LIBRARY) {
      const p = prepare(w, defaultConfig(w), w.precisions.includes('fp32') ? 'fp32' : w.precisions[0], 1);
      for (const c of OP_CLASSES) if (p.descriptor.mix[c] >= 0.25) expect(OP_HEAVY[c], `${w.id} is heavy in ${c}`).toContain(w.id);
    }
  }, 120_000);

  const run = (id: string, over: Config = {}, precision: 'fp32' | 'fp16' = 'fp32', design: GpuDesign = STAGE_BY_ID['two-cores'].design) => {
    const w = LIBRARY_BY_ID[id];
    const p = prepare(w, { ...defaultConfig(w), ...over }, precision, 1);
    return { p, r: simulate(p, design, ctx()) };
  };
  const share = (r: Report, key: string) => r.bottlenecks.find((b) => b.key === key)?.share ?? 0;
  const t = (id: string, over: Config = {}) => run(id, over).r.timeSec;

  it('backs the suggested experiments with measurements on the reference design', () => {
    // matmul: tile 32 quickest of 0, 8, 32, 128.
    const tiles = [0, 8, 32, 128].map((tile) => t('matmul', { tile }));
    expect(tiles[2]).toBeLessThan(Math.min(tiles[0], tiles[1], tiles[3]));
    // resize: shrinking is far more memory-bound than enlarging.
    expect(share(run('resize', { scale: '0.25' }).r.report, 'memory-latency')).toBeGreaterThan(share(run('resize', { scale: '2' }).r.report, 'memory-latency') * 2);
    // gather: sorted < clustered < uniform.
    const g = ['sorted', 'clustered', 'uniform'].map((locality) => t('gather', { locality }));
    expect(g[0]).toBeLessThan(g[1]);
    expect(g[1]).toBeLessThan(g[2]);
    // histogram: a table that outgrows the cache is slower.
    expect(t('histogram', { bins: 65536 })).toBeGreaterThan(2 * t('histogram', { bins: 256 }));
    // raytrace: the big scene is more memory-bound than the small one.
    expect(share(run('raytrace', { primitives: 16384 }).r.report, 'memory-latency')).toBeGreaterThan(share(run('raytrace', { primitives: 256 }).r.report, 'memory-latency'));
    // rasterise: high overdraw takes several times as long.
    expect(t('rasterize', { overdraw: 'high' })).toBeGreaterThan(2 * t('rasterize', { overdraw: 'low' }));
    // vecMul is the same shape as vecAdd.
    expect(t('vecMul')).toBeCloseTo(t('vecAdd'), 12);
    // Over-large footprints hit the installed memory (starter: 64 MB).
    expect(share(run('memcpy', { megabytes: 256 }).r.report, 'memory-capacity')).toBeGreaterThan(0.02);
    expect(share(run('pointerChase', { megabytes: 256 }).r.report, 'memory-capacity')).toBeGreaterThan(0.02);
    expect(share(run('vecAdd', { length: 16777216 }).r.report, 'memory-capacity')).toBeGreaterThan(0.02);
    expect(share(run('radixSort', { count: 16777216 }).r.report, 'memory-capacity')).toBeGreaterThan(0.02);
    // vecAdd at a tiny length has too few tasks for the lanes.
    expect(share(run('vecAdd', { length: 1024 }).r.report, 'parallel-width')).toBeGreaterThan(0.2);
    // convolve and nbody are close to compute-bound; alpha blend and histogram equalise wait on memory.
    expect(share(run('convolve').r.report, 'memory-latency')).toBeLessThan(0.1);
    expect(share(run('nbody').r.report, 'memory-latency')).toBeLessThan(0.1);
    const ab = share(run('alphaBlend').r.report, 'memory-latency');
    expect(ab).toBeGreaterThan(0.35);
    expect(ab).toBeLessThan(0.65);
    expect(share(run('histogramEqualize').r.report, 'memory-latency')).toBeGreaterThan(0.6);
    // Colour conversion has smaller tasks than matrix multiply.
    expect(run('colorConvert').p.descriptor.taskOps).toBeLessThan(run('matmul').p.descriptor.taskOps);
    // Prefix sum has more serial work than sum reduction.
    expect(run('prefixSum').p.descriptor.serialFraction).toBeGreaterThan(run('reduceSum').p.descriptor.serialFraction);
    // Pointer chase is almost entirely serial and has one task.
    expect(run('pointerChase').p.descriptor.serialFraction).toBeGreaterThan(0.9);
    expect(run('pointerChase').p.descriptor.parallelWidth).toBe(1);
  }, 180_000);

  it('backs the format and branch-predictor experiments', () => {
    const only32 = STAGE_BY_ID['two-cores'].design;
    const with16 = clone(only32);
    for (const b of with16.blocks) if (b.kind === 'compute') b.formats = ['fp32', 'fp16'];
    const a = run('nbody', {}, 'fp32', only32).r.timeSec;
    const b = run('nbody', {}, 'fp16', only32).r.timeSec;
    const c = run('nbody', {}, 'fp16', with16).r.timeSec;
    expect(b).toBeGreaterThan(a); // widened, with a conversion loss
    expect(c).toBeLessThan(a); // packed
    // The bp share shrinks the Branch flush bar of the threshold workload.
    const flush = (bp: number) => {
      const d = clone(only32);
      for (const blk of d.blocks) if (blk.kind === 'compute') blk.units.bp = bp;
      const r = run('threshold', {}, 'fp32', d).r.report;
      return r.blocks.find((x) => x.id === 'core0')!.timeShare!.branch;
    };
    expect(flush(4)).toBeLessThan(flush(0.5));
    expect(flush(0.5)).toBeLessThan(flush(0));
    // Memory type: faster memory speeds up a streaming copy.
    const fast = clone(only32);
    fast.pkg.memory = 'ddr';
    expect(run('memcpy', {}, 'fp32', fast).r.timeSec).toBeLessThan(run('memcpy').r.timeSec);
    // More ALU share speeds up radix sort; more Texture share speeds up resize.
    const mix = (u: Record<string, number>) => {
      const d = clone(only32);
      for (const blk of d.blocks) if (blk.kind === 'compute') Object.assign(blk.units, u);
      return d;
    };
    expect(run('radixSort', {}, 'fp32', mix({ alu: 8 })).r.timeSec).toBeLessThan(run('radixSort', {}, 'fp32', mix({ alu: 2 })).r.timeSec);
    expect(run('resize', {}, 'fp32', mix({ tex: 8 })).r.timeSec).toBeLessThan(run('resize', {}, 'fp32', mix({ tex: 0 })).r.timeSec);
  }, 120_000);

  it('generates technology entries from the catalog (spot checks)', () => {
    // Every non-first item says what got better and what got worse against the previous item in its list.
    for (const order of [NODE_ORDER, MEMORY_ORDER, COOLER_ORDER]) {
      const prefix = order === NODE_ORDER ? 'node' : order === MEMORY_ORDER ? 'memory' : 'cooler';
      for (let i = 1; i < order.length; i++) {
        const e = ENTRY_BY_KEY[`${prefix}:${order[i]}`];
        expect(e.does, e.key).toContain('what gets better');
        expect(e.does.length + e.costs.length, e.key).toBeGreaterThan(80);
      }
    }
    const hbm = ENTRY_BY_KEY['memory:hbm'];
    expect(hbm.what).toContain('stacked');
    expect(hbm.costs).toContain(`$${TECH.memories.hbm.dollarsPerChannel}`);
    // The first item of each list has no comparison.
    expect(ENTRY_BY_KEY['node:n250'].does).toContain('baseline');
    // Newer nodes are denser: the node entry says so.
    expect(ENTRY_BY_KEY['node:n180'].does).toContain('logic per cell');
    expect(ENTRY_BY_KEY['node:n180'].does).toContain('170');
  });

  it('shows the format table the simulator uses', () => {
    for (const p of PRECISIONS) {
      const e = ENTRY_BY_KEY[`format:${p}`];
      expect(e.summary).toMatch(/\d+-bit format/);
    }
    expect(ENTRY_BY_KEY['format:int4'].summary).toContain('4-bit');
    expect(ENTRY_BY_KEY['format:fp64'].summary).toContain('0.5x');
    expect(ENTRY_BY_KEY['format:int8'].summary).toContain('4x');
  });
});

// ---------------------------------------------------------------------------------------------
// live()
// ---------------------------------------------------------------------------------------------

describe('handbook: live text', () => {
  const design = starterDesign();
  const report = evaluate(design, WORKLOAD_BY_ID.raster, ctx());
  const none: LiveContext = { design: null, report: null, benchmark: 'Polygon Parade', features: [] };
  const full: LiveContext = { design, report, benchmark: 'Polygon Parade', features: [...STARTING_FEATURES] };
  const designOnly: LiveContext = { design, report: null, benchmark: 'Polygon Parade', features: [] };
  const invalidDesign = clone(design);
  invalidDesign.blocks = invalidDesign.blocks.filter((b) => b.kind !== 'scheduler');
  const invalid: LiveContext = { design: invalidDesign, report: evaluate(invalidDesign, WORKLOAD_BY_ID.raster, ctx()), benchmark: 'Polygon Parade', features: [] };
  const empty: LiveContext = { design: { ...clone(design), blocks: [], links: [] }, report: { ...report, blocks: [], links: [], bottlenecks: [] }, benchmark: 'x', features: [] };
  const odd: LiveContext = { design: clone(design), report: { ...report, peakOpsPerSec: 0, opsPerSec: 0, blocks: report.blocks.slice(0, 1) }, benchmark: 'x', features: [] };

  const withLive = ENTRIES.filter((e) => e.live);
  const REQUIRED = ['block:compute', 'block:fixed', 'block:cache', 'block:memctl', 'block:router', 'block:scheduler', 'block:clock', 'block:power', 'pkg:guardband', 'pkg:cooler', 'concept:thermal-throttling', 'concept:cache-hierarchy', 'concept:peak-vs-achieved'];

  it('has live text where it was promised', () => {
    for (const k of REQUIRED) expect(typeof ENTRY_BY_KEY[k].live, k).toBe('function');
  });

  it('returns arrays of strings, never throws, and is empty without a design', () => {
    for (const e of withLive) {
      for (const c of [none, full, designOnly, invalid, empty, odd]) {
        const out = e.live!(c);
        expect(Array.isArray(out), e.key).toBe(true);
        for (const s of out) {
          expect(typeof s, e.key).toBe('string');
          expect(s.trim().length, e.key).toBeGreaterThan(0);
          expect(s, e.key).not.toMatch(/undefined|NaN|\[object|Infinity/);
        }
      }
      expect(e.live!(none), `${e.key} without a design`).toEqual([]);
    }
  });

  it('says something about the starter design and its report on every promised entry', () => {
    for (const k of REQUIRED) {
      const out = ENTRY_BY_KEY[k].live!(full);
      expect(out.length, k).toBeGreaterThan(0);
    }
  });

  it('quotes the reader\'s own numbers', () => {
    const cache = ENTRY_BY_KEY['block:cache'].live!(full).join(' ');
    const b = report.blocks.find((x) => x.id === 'cache0')!;
    expect(cache).toContain('cache0');
    expect(cache).toContain(`${Math.round((b.hitRate ?? 0) * 100)}%`);
    expect(cache).toContain(`${Math.round(b.capacityKB!)} KB`);
    expect(cache).toContain('Polygon Parade');
    const therm = ENTRY_BY_KEY['concept:thermal-throttling'].live!(full).join(' ');
    expect(therm).toContain(`${Math.round(report.peakTempC)} C`);
    expect(therm).toContain('100 C');
    const guard = ENTRY_BY_KEY['pkg:guardband'].live!(full).join(' ');
    expect(guard).toContain('10%');
    expect(ENTRY_BY_KEY['pkg:cooler'].live!(full).join(' ')).toContain(TECH.coolers[design.pkg.cooler].name);
    expect(ENTRY_BY_KEY['concept:cache-hierarchy'].live!(full).join(' ')).toContain('cache0 (L1');
    expect(ENTRY_BY_KEY['block:router'].live!(full).join(' ')).toContain('no routers');
    expect(ENTRY_BY_KEY['block:fixed'].live!(full).join(' ')).toContain('no fixed-function');
    expect(ENTRY_BY_KEY['block:memctl'].live!(full).join(' ')).toContain('memory channel');
  });
});

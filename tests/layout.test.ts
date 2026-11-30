import { describe, expect, it } from 'vitest';
import { analyzeLayout } from '../src/sim/layout';
import { evaluate } from '../src/sim/evaluate';
import { WORKLOAD_BY_ID } from '../src/sim/workloads';
import type { Block, GpuDesign } from '../src/sim/types';
import { TECH, clone, ctx, errorCodes, setLanes, starterDesign, warnCodes, withBlock, withPkg, withoutBlock } from './helpers';

const lay = (d: GpuDesign) => analyzeLayout(d, TECH);
const ids = (L: ReturnType<typeof lay>, idxs: number[]) => idxs.map((i) => L.blocks[i].id);

describe('baseline', () => {
  it('the starter design is valid with two channels and both cores connected', () => {
    const L = lay(starterDesign());
    expect(L.valid).toBe(true);
    expect(errorCodes(L)).toEqual([]);
    expect(L.channels).toBe(2);
    expect(L.executors).toHaveLength(2);
    for (const e of L.executors) {
      expect(L.memRoute[e]).not.toBeNull();
      expect(L.schedRoute[e]).not.toBeNull();
    }
  });
});

describe('missing required blocks', () => {
  const cases: [string, string[], string][] = [
    ['clock', ['clk0'], 'no-clock'],
    ['power', ['pwr0'], 'no-power'],
    ['scheduler', ['sched0'], 'no-scheduler'],
    ['executor', ['core0', 'core1'], 'no-executor'],
    ['memctl', ['mem0'], 'no-memctl'],
  ];
  for (const [name, remove, code] of cases) {
    it(`no ${name} gives ${code}`, () => {
      let d = starterDesign();
      for (const id of remove) d = withoutBlock(d, id);
      const L = lay(d);
      expect(L.valid).toBe(false);
      expect(errorCodes(L)).toContain(code);
      // And the evaluator refuses it.
      const r = evaluate(d, WORKLOAD_BY_ID.raster, ctx());
      expect(r.valid).toBe(false);
      expect(r.score).toBe(0);
      expect(errorCodes(r)).toContain(code);
    });
  }

  it('each missing block reports only its own code (no cascade of unrelated errors)', () => {
    expect(errorCodes(lay(withoutBlock(starterDesign(), 'clk0')))).toEqual(['no-clock']);
    expect(errorCodes(lay(withoutBlock(starterDesign(), 'pwr0')))).toEqual(['no-power']);
  });
});

describe('geometry', () => {
  it('overlapping blocks are an error naming a block', () => {
    const d = withBlock(starterDesign(), 'core1', { y: 2 });
    const L = lay(d);
    expect(errorCodes(L)).toContain('overlap');
    expect(L.issues.find((i) => i.code === 'overlap')?.blockId).toBeTruthy();
  });

  it('out-of-bounds blocks are an error (every side)', () => {
    for (const patch of [{ x: 8 }, { y: 8 }, { x: -1 }, { y: -1 }, { w: 0 }]) {
      const L = lay(withBlock(starterDesign(), 'core0', patch));
      expect(errorCodes(L), JSON.stringify(patch)).toContain('out-of-bounds');
    }
  });

  it('duplicate ids are an error', () => {
    const d = starterDesign();
    d.blocks.push({ ...clone(d.blocks[0]), x: 7, y: 8 } as Block);
    expect(errorCodes(lay(d))).toContain('duplicate-id');
  });

  it('dies larger than 32x32 are an error', () => {
    const d = starterDesign();
    d.dieW = 33;
    expect(errorCodes(lay(d))).toContain('die-too-large');
  });

  it('unknown technology ids are errors', () => {
    expect(errorCodes(lay(withPkg(starterDesign(), { node: 'n1' })))).toContain('unknown-node');
    expect(errorCodes(lay(withPkg(starterDesign(), { memory: 'x' })))).toContain('unknown-memory');
    expect(errorCodes(lay(withPkg(starterDesign(), { cooler: 'x' })))).toContain('unknown-cooler');
  });
});

describe('memory channels', () => {
  const interior = (d: GpuDesign) => withBlock(d, 'mem0', { x: 7, y: 7, w: 2, h: 2 });

  it('a memctl away from the die edge yields no channels and the design is invalid', () => {
    const L = lay(interior(starterDesign()));
    expect(L.channels).toBe(0);
    expect(L.channelsOf[L.index.get('mem0')!]).toBe(0);
    expect(errorCodes(L)).toContain('no-channels');
    expect(L.valid).toBe(false);
  });

  it('channels scale with edge cells touched (2 cells per SDR channel)', () => {
    const d = starterDesign();
    expect(lay(withBlock(d, 'mem0', { y: 3, h: 2 })).channels).toBe(1);
    expect(lay(withBlock(d, 'mem0', { y: 3, h: 4 })).channels).toBe(2);
    // One edge cell is not enough for one channel.
    expect(lay(withBlock(d, 'mem0', { y: 3, h: 1 })).channels).toBe(0);
  });

  it('a corner block counts both edges', () => {
    const d = withBlock(starterDesign(), 'mem0', { x: 0, y: 0, w: 2, h: 2 });
    // cells (0,0) (1,0) (0,1) are on the perimeter; (1,1) is not.
    expect(lay(d).channels).toBe(1);
  });

  it('stacked memory ignores the die edge and scales with controller area', () => {
    const d = withPkg(withBlock(starterDesign(), 'mem0', { x: 7, y: 7, w: 2, h: 2 }), { memory: 'hbm' });
    const L = lay(d);
    expect(L.channels).toBe(2); // 4 cells * 0.5 channels per cell
    expect(errorCodes(L)).not.toContain('no-channels');
  });

  it('a memctl too small for one channel is an error even when stacked', () => {
    const d = withPkg(withBlock(starterDesign(), 'mem0', { w: 1, h: 1 }), { memory: 'hbm' });
    expect(errorCodes(lay(d))).toContain('no-channels');
  });

  it('a controller without channels is not a route destination', () => {
    // Two controllers: one interior (no channels), one on the edge. Cores link to both.
    const d = starterDesign();
    d.blocks.push({ id: 'memX', kind: 'memctl', x: 7, y: 7, w: 2, h: 2 });
    d.links.push({ a: 'core1', b: 'memX', lanes: 4, medium: 'metal' });
    const L = lay(d);
    const c1 = L.index.get('core1')!;
    const route = L.memRoute[c1]!;
    expect(ids(L, route.nodes).at(-1)).toBe('mem0');
  });
});

describe('connectivity', () => {
  it('an unlinked executor gets warnings and the design stays valid', () => {
    const d = starterDesign();
    d.blocks.push({ id: 'core2', kind: 'compute', x: 7, y: 0, w: 2, h: 2, pipelineDepth: 5, issueWidth: 1, units: { alu: 1, fp: 1, vec: 1, tex: 1, bp: 0 } });
    const L = lay(d);
    expect(L.valid).toBe(true);
    const w = L.issues.filter((i) => i.blockId === 'core2').map((i) => i.code).sort();
    expect(w).toEqual(['no-dispatch-route', 'no-memory-route']);
  });

  it('an executor without a scheduler route warns, the others still work', () => {
    const d = starterDesign();
    d.links = d.links.filter((l) => !(l.a === 'sched0' && l.b === 'core1'));
    const L = lay(d);
    expect(L.valid).toBe(true);
    expect(warnCodes(L)).toContain('no-dispatch-route');
    expect(L.schedRoute[L.index.get('core1')!]).toBeNull();
    expect(L.schedRoute[L.index.get('core0')!]).not.toBeNull();
  });

  it('an executor without a memory route warns', () => {
    const d = starterDesign();
    d.links = d.links.filter((l) => l.b !== 'core1' || l.a !== 'cache0');
    const L = lay(d);
    expect(L.valid).toBe(true);
    expect(warnCodes(L)).toContain('no-memory-route');
    expect(L.memRoute[L.index.get('core1')!]).toBeNull();
  });

  it('it is an error when no executor is connected to both scheduler and memory', () => {
    const d = starterDesign();
    d.links = d.links.filter((l) => l.a !== 'sched0');
    const L = lay(d);
    expect(L.valid).toBe(false);
    expect(errorCodes(L)).toEqual(['nothing-connected']);
  });

  it('it is an error when the only scheduled executor lacks memory and vice versa', () => {
    const d = starterDesign();
    // core0 only has a scheduler; core1 only has memory.
    d.links = d.links.filter((l) => !(l.a === 'sched0' && l.b === 'core1') && !(l.a === 'cache0' && l.b === 'core0'));
    expect(errorCodes(lay(d))).toContain('nothing-connected');
  });

  it('routes to the scheduler may pass through routers but not through caches or executors', () => {
    const d = starterDesign();
    d.links = d.links.filter((l) => l.a !== 'sched0');
    d.blocks.push({ id: 'r0', kind: 'router', x: 5, y: 5, w: 1, h: 1, arbitration: 'fifo', bufferDepth: 4 });
    d.links.push({ a: 'sched0', b: 'r0', lanes: 2, medium: 'metal' }, { a: 'r0', b: 'core0', lanes: 2, medium: 'metal' });
    const L = lay(d);
    const s = L.schedRoute[L.index.get('core0')!]!;
    expect(ids(L, s.nodes)).toEqual(['r0', 'sched0']);
    expect(L.schedRoute[L.index.get('core1')!]).toBeNull();
    // Scheduler reached via a cache is not a route.
    const d2 = starterDesign();
    d2.links = d2.links.filter((l) => l.a !== 'sched0');
    d2.links.push({ a: 'sched0', b: 'cache0', lanes: 2, medium: 'metal' });
    const L2 = lay(d2);
    expect(L2.schedRoute[L2.index.get('core0')!]).toBeNull();
  });

  it('bad link endpoints and self links are warnings', () => {
    const d = starterDesign();
    d.links.push({ a: 'core0', b: 'ghost', lanes: 1, medium: 'metal' }, { a: 'core0', b: 'core0', lanes: 1, medium: 'metal' });
    const L = lay(d);
    expect(L.valid).toBe(true);
    expect(warnCodes(L).filter((c) => c === 'bad-link')).toHaveLength(2);
    expect(L.links).toHaveLength(starterDesign().links.length);
  });
});

describe('duplicate links', () => {
  it('a repeated link (either direction) is warned and ignored', () => {
    const d = starterDesign();
    d.links.push({ a: 'core0', b: 'cache0', lanes: 32, medium: 'metal' });
    const L = lay(d);
    expect(warnCodes(L)).toContain('duplicate-link');
    expect(L.links).toHaveLength(starterDesign().links.length);
    // The first definition wins.
    const l = L.links.find((x) => L.blocks[x.a].id === 'cache0' && L.blocks[x.b].id === 'core0')!;
    expect(l.lanes).toBe(8);
  });
});

describe('congestion', () => {
  const worst = (d: GpuDesign) => Math.max(...lay(d).links.map((l) => l.congestion));
  const wide = (lanes: number) => {
    let d = starterDesign();
    for (const l of d.links) d = setLanes(d, l.a, l.b, lanes);
    return d;
  };

  it('rises with lane count', () => {
    const a = worst(wide(1));
    const b = worst(wide(8));
    const c = worst(wide(32));
    const e = worst(wide(64));
    expect(a).toBeLessThan(b);
    expect(b).toBeLessThan(c);
    expect(c).toBeLessThan(e);
  });

  it('rises when many wide links share a channel', () => {
    const base = starterDesign();
    const one = worst(base);
    const d = clone(base);
    // Several extra wide links from the far cache side to distant blocks, all crossing the middle rows.
    d.blocks.push({ id: 'cacheB', kind: 'cache', x: 1, y: 7, w: 2, h: 2, assoc: 2, lineBytes: 64, cell: 'sram' });
    d.links.push(
      { a: 'cacheB', b: 'core0', lanes: 24, medium: 'metal' },
      { a: 'cacheB', b: 'sched0', lanes: 24, medium: 'metal' },
      { a: 'cacheB', b: 'pwr0', lanes: 24, medium: 'metal' },
      { a: 'cacheB', b: 'clk0', lanes: 24, medium: 'metal' },
    );
    expect(worst(d)).toBeGreaterThan(one);
  });

  it('a heavily congested link has a delay penalty above 1 and a warning', () => {
    const L = lay(wide(64));
    expect(Math.max(...L.links.map((l) => l.delayPenalty))).toBeGreaterThan(1);
    expect(warnCodes(L)).toContain('congested');
    for (const l of lay(starterDesign()).links) expect(l.delayPenalty).toBeGreaterThanOrEqual(1);
  });

  it('optical links count for a fraction of metal and carry no penalty', () => {
    const m = wide(64);
    const o = clone(m);
    for (const l of o.links) l.medium = 'optical';
    const Lm = lay(m);
    const Lo = lay(o);
    expect(Math.max(...Lo.links.map((l) => l.congestion))).toBeLessThan(Math.max(...Lm.links.map((l) => l.congestion)));
    for (const l of Lo.links) expect(l.delayPenalty).toBe(1);
  });

  it('the per-cell congestion map is non-negative and sized to the die', () => {
    const L = lay(wide(16));
    expect(L.congestion.length).toBe(100);
    for (const v of L.congestion) expect(v).toBeGreaterThanOrEqual(0);
  });
});

describe('clock and power domains', () => {
  function twoDomains() {
    const d = starterDesign();
    d.blocks.push(
      { id: 'clk1', kind: 'clock', x: 5, y: 9, w: 1, h: 1, tech: 'mesh', targetGHz: null },
      { id: 'pwr1', kind: 'power', x: 7, y: 6, w: 2, h: 2, voltage: 2.0 },
    );
    return d;
  }

  it('single sources serve everything', () => {
    const L = lay(starterDesign());
    for (let i = 0; i < L.blocks.length; i++) {
      expect(L.blocks[L.clockOf[i]].id).toBe('clk0');
      expect(L.blocks[L.powerOf[i]].id).toBe('pwr0');
    }
  });

  it('each block picks the nearest clock and nearest power block', () => {
    const L = lay(twoDomains());
    const c0 = L.index.get('core0')!;
    const c1 = L.index.get('core1')!;
    expect(L.blocks[L.clockOf[c0]].id).toBe('clk0');
    expect(L.blocks[L.clockOf[c1]].id).toBe('clk1');
    expect(L.blocks[L.powerOf[c0]].id).toBe('pwr0');
    expect(L.blocks[L.powerOf[c1]].id).toBe('pwr1');
    // Distances are Manhattan between centres.
    expect(L.clockDist[c1]).toBeCloseTo(Math.abs(5 - 5.5) + Math.abs(7.5 - 9.5), 9);
    expect(L.powerDist[c1]).toBeCloseTo(Math.abs(5 - 8) + Math.abs(7.5 - 7), 9);
    // Clock tech comes from the assigned source.
    expect(L.clockTech[c1]!.id).toBe('mesh');
    expect(L.clockTech[c0]!.id).toBe('htree');
  });

  it('moving a clock source reassigns domains', () => {
    const d = twoDomains();
    const near = lay(d);
    const c1 = near.index.get('core1')!;
    expect(near.blocks[near.clockOf[c1]].id).toBe('clk1');
    const moved = lay(withBlock(d, 'clk1', { x: 9, y: 0 }));
    expect(moved.blocks[moved.clockOf[c1]].id).toBe('clk0');
  });

  it('report block domains match the layout', () => {
    const r = evaluate(twoDomains(), WORKLOAD_BY_ID.raster, ctx());
    const b = (id: string) => r.blocks.find((x) => x.id === id)!;
    expect(b('core1').clockDomain).toBe('clk1');
    expect(b('core0').clockDomain).toBe('clk0');
    expect(b('core1').powerDomain).toBe('pwr1');
  });
});

describe('routes', () => {
  function threeLevel() {
    const d = starterDesign();
    d.blocks.push({ id: 'l2', kind: 'cache', x: 1, y: 7, w: 2, h: 2, assoc: 4, lineBytes: 64, cell: 'sram' });
    d.links = d.links.filter((l) => !(l.a === 'mem0' && l.b === 'cache0'));
    d.links.push({ a: 'mem0', b: 'l2', lanes: 8, medium: 'metal' }, { a: 'l2', b: 'cache0', lanes: 8, medium: 'metal' });
    return d;
  }

  it('the route from an executor lists caches in order and ends at the controller', () => {
    const L = lay(threeLevel());
    const r = L.memRoute[L.index.get('core0')!]!;
    expect(ids(L, r.nodes)).toEqual(['cache0', 'l2', 'mem0']);
    expect(r.links).toHaveLength(3);
  });

  it('a direct link bypasses the caches', () => {
    const d = starterDesign();
    d.links = d.links.filter((l) => l.a !== 'cache0' || l.b === 'mem0');
    d.links.push({ a: 'core0', b: 'mem0', lanes: 4, medium: 'metal' });
    const L = lay(d);
    expect(ids(L, L.memRoute[L.index.get('core0')!]!.nodes)).toEqual(['mem0']);
    expect(L.memRoute[L.index.get('core1')!]).toBeNull();
  });

  it('routes cannot pass through other executors', () => {
    const d = starterDesign();
    d.links = d.links.filter((l) => !(l.a === 'cache0' && l.b === 'core1'));
    d.links.push({ a: 'core0', b: 'core1', lanes: 4, medium: 'metal' });
    const L = lay(d);
    expect(L.memRoute[L.index.get('core1')!]).toBeNull();
    expect(L.memRoute[L.index.get('core0')!]).not.toBeNull();
  });

  it('the shortest route wins when two exist', () => {
    const d = threeLevel();
    d.links.push({ a: 'cache0', b: 'mem0', lanes: 8, medium: 'metal' });
    const L = lay(d);
    expect(ids(L, L.memRoute[L.index.get('core0')!]!.nodes)).toEqual(['cache0', 'mem0']);
  });
});

describe('blocks nothing uses', () => {
  it('the reference design has no unused caches, routers or controllers', () => {
    const L = analyzeLayout(starterDesign(), TECH);
    expect(L.issues.filter((i) => i.code.startsWith('unused-'))).toEqual([]);
  });

  it('warns about a cache that is on no core\'s route to memory', () => {
    const d = starterDesign();
    // Cores go straight to the controller; the cache is linked only to the controller.
    d.links = d.links.filter((l) => l.a !== 'cache0').concat([
      { a: 'mem0', b: 'core0', lanes: 8, medium: 'metal' },
      { a: 'mem0', b: 'core1', lanes: 8, medium: 'metal' },
    ]);
    const L = analyzeLayout(d, TECH);
    expect(L.valid).toBe(true);
    const w = L.issues.filter((i) => i.code === 'unused-cache');
    expect(w.map((i) => i.blockId)).toEqual(['cache0']);
  });

  it('warns about a router and a memory controller that no route uses', () => {
    const d = starterDesign();
    d.blocks.push({ id: 'rt0', kind: 'router', x: 8, y: 0, w: 1, h: 1, arbitration: 'fifo', bufferDepth: 4 });
    d.blocks.push({ id: 'mem1', kind: 'memctl', x: 9, y: 3, w: 1, h: 4 });
    const L = analyzeLayout(d, TECH);
    expect(L.issues.some((i) => i.code === 'unused-router' && i.blockId === 'rt0')).toBe(true);
    expect(L.issues.some((i) => i.code === 'unused-memctl' && i.blockId === 'mem1')).toBe(true);
  });
});

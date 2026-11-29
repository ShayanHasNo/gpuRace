import { describe, expect, it } from 'vitest';
import { RESEARCH, RESEARCH_BY_ID, STARTING_FEATURES, availableResearch, researchStatus } from '../src/game/research';
import { capOf, designIssuesForFeatures, featureAllowed, featuresOf } from '../src/game/allowed';
import { TECH } from '../src/sim/catalog';
import { starterDesign } from '../src/sim/presets';
import type { GameState } from '../src/game/types';

const unlockable = new Set<string>([...STARTING_FEATURES, ...RESEARCH.flatMap((r) => r.unlocks)]);
const allFeatures = (extra: string[] = []) => [...STARTING_FEATURES, ...extra];

function stateWith(partial: Partial<GameState['research']>, month: number): GameState {
  return { month, research: { done: [], active: null, progress: 0, queue: [], ...partial } } as unknown as GameState;
}

describe('research data', () => {
  it('has unique ids and sane size', () => {
    const ids = RESEARCH.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(RESEARCH.length).toBeGreaterThanOrEqual(55);
    expect(RESEARCH.length).toBeLessThanOrEqual(75);
    expect(Object.keys(RESEARCH_BY_ID).length).toBe(ids.length);
  });

  it('prereqs exist, are not self-referential, precede in time, and form no cycles', () => {
    for (const r of RESEARCH) {
      for (const p of r.prereqs) {
        expect(RESEARCH_BY_ID[p], `${r.id} -> ${p}`).toBeDefined();
        expect(p).not.toBe(r.id);
        expect(RESEARCH_BY_ID[p]!.availableMonth, `${p} before ${r.id}`).toBeLessThanOrEqual(r.availableMonth);
      }
    }
    const state = new Map<string, number>();
    const visit = (id: string) => {
      if (state.get(id) === 2) return;
      expect(state.get(id), `cycle at ${id}`).not.toBe(1);
      state.set(id, 1);
      for (const p of RESEARCH_BY_ID[id]!.prereqs) visit(p);
      state.set(id, 2);
    };
    for (const r of RESEARCH) visit(r.id);
  });

  it('has descriptions, positive costs, and unlocks something new', () => {
    for (const r of RESEARCH) {
      expect(r.description.trim().length, r.id).toBeGreaterThan(20);
      expect(r.name.trim().length).toBeGreaterThan(0);
      expect(r.cost).toBeGreaterThan(0);
      expect(r.unlocks.length, r.id).toBeGreaterThan(0);
      for (const u of r.unlocks) expect(STARTING_FEATURES, `${r.id} unlocks starting ${u}`).not.toContain(u);
    }
  });

  it('costs rise from ~40 to thousands and the tree spans ~35 years', () => {
    expect(Math.min(...RESEARCH.map((r) => r.cost))).toBeLessThanOrEqual(60);
    expect(Math.max(...RESEARCH.map((r) => r.cost))).toBeGreaterThanOrEqual(3000);
    expect(RESEARCH_BY_ID.n180!.availableMonth).toBe(18);
    expect(RESEARCH_BY_ID.n3!.availableMonth).toBe(300);
  });

  it('covers every catalog id and design option', () => {
    for (const id of Object.keys(TECH.nodes)) expect(unlockable, `node:${id}`).toContain(`node:${id}`);
    for (const id of Object.keys(TECH.memories)) expect(unlockable).toContain(`memory:${id}`);
    for (const id of Object.keys(TECH.coolers)) expect(unlockable).toContain(`cooler:${id}`);
    for (const id of Object.keys(TECH.cacheCells)) expect(unlockable).toContain(`cell:${id}`);
    for (const id of Object.keys(TECH.clocks)) expect(unlockable).toContain(`clock:${id}`);
    for (const k of ['compute', 'fixed', 'cache', 'memctl', 'router', 'scheduler', 'clock', 'power']) expect(unlockable).toContain(`block:${k}`);
    for (const f of ['tex', 'rt', 'mat', 'ras']) expect(unlockable).toContain(`fixed:${f}`);
    for (const p of ['static', 'roundrobin', 'worksteal', 'deadline', 'tiled']) expect(unlockable).toContain(`policy:${p}`);
    for (const m of ['metal', 'optical']) expect(unlockable).toContain(`medium:${m}`);
    for (const a of ['fifo', 'roundrobin', 'priority']) expect(unlockable).toContain(`arb:${a}`);
    for (const s of ['shader', 'batch', 'hints', 'locality']) expect(unlockable).toContain(`sw:${s}`);
    expect(unlockable).toContain('multi:clock');
    expect(unlockable).toContain('multi:power');
  });

  it('numeric caps reach their maxima', () => {
    const all = [...unlockable];
    expect(capOf(all, 'die')).toBe(32);
    expect(capOf(all, 'depth')).toBe(24);
    expect(capOf(all, 'issue')).toBe(8);
    expect(capOf(all, 'assoc')).toBe(16);
    expect(capOf(all, 'vrm')).toBe(24);
    expect(capOf(all, 'lanes')).toBe(64);
    expect(capOf(all, 'blocks')).toBe(48);
  });

  it('everything is reachable by chaining prerequisites in era order', () => {
    const done = new Set<string>();
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const r of RESEARCH) if (!done.has(r.id) && r.prereqs.every((p) => done.has(p))) { done.add(r.id); progressed = true; }
    }
    expect(done.size).toBe(RESEARCH.length);
  });
});

describe('status helpers', () => {
  it('reports statuses and available items', () => {
    const s = stateWith({ done: ['ddr'], active: 'die14', queue: ['depth10'] }, 40);
    expect(researchStatus(s, 'ddr')).toBe('done');
    expect(researchStatus(s, 'die14')).toBe('active');
    expect(researchStatus(s, 'depth10')).toBe('queued');
    expect(researchStatus(s, 'gddr3')).toBe('locked-era'); // month 60
    expect(researchStatus(s, 'die18')).toBe('locked-era'); // month 60
    expect(researchStatus(s, 'router-basic')).toBe('available');
    expect(researchStatus(s, 'arb-rr')).toBe('locked-prereq');
    const avail = availableResearch(s).map((r) => r.id);
    expect(avail).toContain('router-basic');
    expect(avail).not.toContain('ddr');
    expect(avail).not.toContain('arb-rr');
    expect(avail).not.toContain('n130');
  });
});

describe('allowed', () => {
  it('featureAllowed / capOf', () => {
    expect(featureAllowed(STARTING_FEATURES, 'node:n250')).toBe(true);
    expect(featureAllowed(STARTING_FEATURES, 'node:n180')).toBe(false);
    expect(featureAllowed(STARTING_FEATURES, 'die:12')).toBe(true);
    expect(featureAllowed(STARTING_FEATURES, 'die:10')).toBe(true);
    expect(featureAllowed(STARTING_FEATURES, 'die:14')).toBe(false);
    expect(featureAllowed(allFeatures(['die:16', 'die:14']), 'die:15')).toBe(true);
    expect(capOf(allFeatures(['die:16', 'die:14']), 'die')).toBe(16);
    expect(capOf([], 'die')).toBe(0);
  });

  it('featuresOf lists what a design needs', () => {
    const f = featuresOf(starterDesign());
    for (const x of ['node:n250', 'memory:sdr', 'cooler:alu-fan', 'block:compute', 'cell:sram', 'policy:static', 'clock:htree', 'medium:metal', 'die:10', 'blocks:7', 'vrm:4', 'assoc:2', 'depth:5', 'issue:1', 'lanes:8', 'sw:shader']) expect(f).toContain(x);
    expect(f).not.toContain('multi:clock');
  });

  it('starterDesign needs only the three non-default software focus options on the starting features', () => {
    const issues = designIssuesForFeatures(starterDesign(), STARTING_FEATURES);
    const msgs = issues.map((i) => i.message).join('\n');
    // starterDesign weights all four software options > 0 but only sw:shader is a starting feature.
    expect(issues.length, msgs).toBe(3);
    for (const i of issues) expect(i.code).toBe('needs-research');
    expect(msgs).toMatch(/batch/);
    expect(msgs).toMatch(/hints/);
    expect(msgs).toMatch(/locality/);
    expect(designIssuesForFeatures(starterDesign(), allFeatures(['sw:batch', 'sw:hints', 'sw:locality']))).toEqual([]);
  });

  it('designIssuesForFeatures reports each unmet requirement', () => {
    const d = starterDesign();
    d.software.focus = { shader: 1, batch: 0, hints: 0, locality: 0 };
    expect(designIssuesForFeatures(d, STARTING_FEATURES)).toEqual([]);
    d.pkg.node = 'n90';
    d.dieW = 14;
    d.blocks.push({ id: 'clk1', kind: 'clock', x: 8, y: 8, w: 1, h: 1, tech: 'mesh', targetGHz: null });
    d.blocks.push({ id: 'r0', kind: 'router', x: 9, y: 0, w: 1, h: 1, arbitration: 'priority', bufferDepth: 4 });
    const core = d.blocks.find((b) => b.id === 'core0')!;
    if (core.kind === 'compute') { core.pipelineDepth = 12; core.issueWidth = 4; }
    d.links[0]!.medium = 'optical';
    const issues = designIssuesForFeatures(d, STARTING_FEATURES);
    const text = issues.map((i) => i.message).join('\n');
    for (const needle of ['90 nm', 'die', 'mesh', 'clock domain', 'router', 'arbitration', 'optical', 'depth', 'Issue']) {
      expect(text.toLowerCase(), needle).toContain(needle.toLowerCase());
    }
    expect(issues.every((i) => i.severity === 'error' && i.code === 'needs-research')).toBe(true);
    expect(issues.filter((i) => i.blockId === 'core0').length).toBe(2);
    expect(issues.find((i) => i.blockId === 'r0')).toBeDefined();
    const ok = allFeatures(['node:n90', 'die:14', 'clock:mesh', 'multi:clock', 'block:router', 'arb:priority', 'medium:optical', 'depth:12', 'issue:4']);
    expect(designIssuesForFeatures(d, ok)).toEqual([]);
  });
});

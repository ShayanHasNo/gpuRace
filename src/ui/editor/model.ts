/** Editor state: the working design, selection, tools, undo history and view settings. */
import { analyzeLayout, type Layout } from '../../sim/layout';
import type { Arbitration, Block, BlockKind, FixedFn, SchedPolicy, GpuDesign, Link, ManufacturingResult, ReliabilityResult, Report, TechCatalog } from '../../sim/types';

export type Sel = { type: 'block'; id: string } | { type: 'link'; a: string; b: string } | null;
export type Tool = { kind: 'select' } | { kind: 'link' } | { kind: 'place'; block: BlockKind };
export type OverlayMode = 'none' | 'temp' | 'power' | 'voltage' | 'congestion';
export const ZOOMS = [12, 16, 24] as const;

export interface EvalResult {
  seq: number;
  design: GpuDesign;
  reports: Report[];
  byId: Record<string, Report>;
  mfg: ManufacturingResult;
  rel: ReliabilityResult;
  meanTempC: number;
  maxVoltage: number;
  fmaxGHz: number;
  ms: number;
}

export type EdEvent =
  | { type: 'design'; source?: string; structural: boolean }
  | { type: 'selection' }
  | { type: 'tool' }
  | { type: 'result' }
  | { type: 'view' }
  | { type: 'saved' }
  | { type: 'features' };

export const KIND_ORDER: BlockKind[] = ['compute', 'fixed', 'cache', 'memctl', 'router', 'scheduler', 'clock', 'power'];

export const BLOCK_INFO: Record<BlockKind, { name: string; desc: string; w: number; h: number; prefix: string; key: string }> = {
  compute: { name: 'Compute', desc: 'Programmable shader cluster. Runs any op; area grows fast with issue width.', w: 3, h: 3, prefix: 'core', key: '1' },
  fixed: { name: 'Fixed fn', desc: 'Hard-wired unit for one op class. Dense and fast, useless for anything else.', w: 2, h: 2, prefix: 'ff', key: '2' },
  cache: { name: 'Cache', desc: 'Keeps data close. Its level is its place on the route to memory. Leaks, costs yield.', w: 2, h: 2, prefix: 'cache', key: '3' },
  memctl: { name: 'Mem ctrl', desc: 'Memory channels + PHY. Channels need die-edge cells; adds I/O power.', w: 1, h: 3, prefix: 'mem', key: '4' },
  router: { name: 'Router', desc: 'Interconnect switch to share links. Adds a hop of latency and some area.', w: 1, h: 1, prefix: 'rt', key: '5' },
  scheduler: { name: 'Scheduler', desc: 'Dispatches work; executors must link to one. Smarter policies cost logic.', w: 1, h: 2, prefix: 'sched', key: '6' },
  clock: { name: 'Clock', desc: 'Clock source. Blocks use the nearest one; distance adds skew.', w: 1, h: 1, prefix: 'clk', key: '7' },
  power: { name: 'Power', desc: 'Bumps and regulators. Distance adds droop; voltage trades speed for heat.', w: 2, h: 2, prefix: 'pwr', key: '8' },
};

export function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export function uniqueId(design: GpuDesign, kind: BlockKind): string {
  const p = BLOCK_INFO[kind].prefix;
  const used = new Set(design.blocks.map((b) => b.id));
  for (let i = 0; ; i++) if (!used.has(p + i)) return p + i;
}

export function makeBlock(kind: BlockKind, id: string, x: number, y: number, w: number, h: number, opts: { vNominal: number; fixedFn?: FixedFn; cell?: string; clockTech?: string; policy?: SchedPolicy; arb?: Arbitration }): Block {
  const base = { id, x, y, w, h };
  switch (kind) {
    case 'compute': return { ...base, kind, pipelineDepth: 6, issueWidth: 1, units: { alu: 2, fp: 3, vec: 1, tex: 2, bp: 0.5 } };
    case 'fixed': return { ...base, kind, fn: opts.fixedFn ?? 'tex', pipelineDepth: 6 };
    case 'cache': return { ...base, kind, assoc: 2, lineBytes: 64, cell: opts.cell ?? 'sram' };
    case 'memctl': return { ...base, kind };
    case 'router': return { ...base, kind, arbitration: opts.arb ?? 'fifo', bufferDepth: 4 };
    case 'scheduler': return { ...base, kind, policy: opts.policy ?? 'static', queueDepth: 16 };
    case 'clock': return { ...base, kind, tech: opts.clockTech ?? 'htree', targetGHz: null };
    case 'power': return { ...base, kind, voltage: opts.vNominal };
  }
}

export interface Rect { x: number; y: number; w: number; h: number }

export function inDie(d: GpuDesign, r: Rect): boolean {
  return r.w >= 1 && r.h >= 1 && r.x >= 0 && r.y >= 0 && r.x + r.w <= d.dieW && r.y + r.h <= d.dieH;
}

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** True when r is on the die and touches no other block (ignoring `ignore`). */
export function rectFree(d: GpuDesign, r: Rect, ignore?: string): boolean {
  if (!inDie(d, r)) return false;
  for (const b of d.blocks) if (b.id !== ignore && overlaps(b, r)) return false;
  return true;
}

/** Nearest free position for a w*h rect, searching outward from (x0,y0). */
export function findFree(d: GpuDesign, x0: number, y0: number, w: number, h: number): { x: number; y: number } | null {
  let best: { x: number; y: number } | null = null;
  let bd = Infinity;
  for (let y = 0; y + h <= d.dieH; y++) for (let x = 0; x + w <= d.dieW; x++) {
    const dist = Math.abs(x - x0) + Math.abs(y - y0);
    if (dist < bd && rectFree(d, { x, y, w, h })) { bd = dist; best = { x, y }; }
  }
  return best;
}

export const linkKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
export const sameLink = (l: Link, a: string, b: string) => (l.a === a && l.b === b) || (l.a === b && l.b === a);

export class Editor {
  design: GpuDesign;
  savedId: string | null = null;
  private savedJson = '';
  dirty = false;
  sel: Sel = null;
  tool: Tool = { kind: 'select' };
  pendingLink: string | null = null;
  cellPx = 16;
  overlay: OverlayMode = 'none';
  linkLoad = false;
  benchmark = 'raster';
  result: EvalResult | null = null;
  prevResult: EvalResult | null = null;
  layout: Layout;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private lastKey = '';
  private lastTime = 0;
  private listeners = new Set<(e: EdEvent) => void>();

  constructor(private tech: TechCatalog, design: GpuDesign, savedId: string | null) {
    this.design = clone(design);
    this.layout = analyzeLayout(this.design, tech);
    this.load(design, savedId);
  }

  on(fn: (e: EdEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit(e: EdEvent) { for (const fn of [...this.listeners]) fn(e); }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }

  load(design: GpuDesign, savedId: string | null) {
    this.design = clone(design);
    this.savedId = savedId;
    this.savedJson = savedId ? JSON.stringify(this.design) : '';
    this.undoStack = [];
    this.redoStack = [];
    this.lastKey = '';
    this.sel = null;
    this.pendingLink = null;
    this.prevResult = null;
    this.result = null;
    this.afterChange({ structural: true, source: 'load' });
    this.emit({ type: 'selection' });
  }

  markSaved(id: string) {
    this.savedId = id;
    this.savedJson = JSON.stringify(this.design);
    this.dirty = false;
    this.emit({ type: 'saved' });
  }

  /**
   * Apply a change. `key` coalesces rapid edits of the same control into one undo step.
   * The mutator may return false to abort (nothing is recorded).
   */
  commit(mutate: (d: GpuDesign) => void | boolean, opts: { key?: string; source?: string; structural?: boolean } = {}): boolean {
    const before = JSON.stringify(this.design);
    const draft = clone(this.design);
    if (mutate(draft) === false) return false;
    const after = JSON.stringify(draft);
    if (after === before) return false;
    const now = performance.now();
    const coalesce = !!opts.key && opts.key === this.lastKey && now - this.lastTime < 1200;
    if (!coalesce) {
      this.undoStack.push(before);
      if (this.undoStack.length > 200) this.undoStack.shift();
    }
    this.redoStack = [];
    this.lastKey = opts.key ?? '';
    this.lastTime = now;
    this.design = draft;
    this.afterChange({ structural: opts.structural ?? !opts.key, source: opts.source });
    return true;
  }

  undo() { this.step(this.undoStack, this.redoStack); }
  redo() { this.step(this.redoStack, this.undoStack); }
  private step(from: string[], to: string[]) {
    const s = from.pop();
    if (s === undefined) return;
    to.push(JSON.stringify(this.design));
    this.design = JSON.parse(s) as GpuDesign;
    this.lastKey = '';
    this.validateSelection();
    this.afterChange({ structural: true, source: 'history' });
  }

  private afterChange(e: { structural: boolean; source?: string }) {
    this.layout = analyzeLayout(this.design, this.tech);
    this.dirty = JSON.stringify(this.design) !== this.savedJson;
    this.validateSelection();
    this.emit({ type: 'design', ...e });
  }

  private validateSelection() {
    const s = this.sel;
    if (!s) return;
    const ok = s.type === 'block' ? this.design.blocks.some((b) => b.id === s.id) : this.design.links.some((l) => sameLink(l, s.a, s.b));
    if (!ok) { this.sel = null; this.emit({ type: 'selection' }); }
  }

  select(sel: Sel) {
    const same = JSON.stringify(sel) === JSON.stringify(this.sel);
    this.sel = sel;
    if (!same) this.emit({ type: 'selection' });
  }

  setTool(t: Tool) {
    this.tool = t;
    this.pendingLink = null;
    this.emit({ type: 'tool' });
  }

  setResult(r: EvalResult) {
    this.prevResult = this.result;
    this.result = r;
    this.emit({ type: 'result' });
  }

  block(id: string): Block | undefined { return this.design.blocks.find((b) => b.id === id); }
  selectedBlock(): Block | undefined { return this.sel?.type === 'block' ? this.block(this.sel.id) : undefined; }
  selectedLink(): Link | undefined {
    const s = this.sel;
    return s?.type === 'link' ? this.design.links.find((l) => sameLink(l, s.a, s.b)) : undefined;
  }
  report(): Report | undefined { return this.result?.byId[this.benchmark]; }
}

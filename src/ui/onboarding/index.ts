/**
 * First-steps checklist (docked in the HUD) and the "How the simulator thinks" primer.
 *
 * The checklist is derived from GameState and the test-bench run history, so it survives reloads
 * without extra bookkeeping. The only thing stored under 'gpurace:onboarding' in localStorage is
 * whether the player dismissed the checklist.
 */
import type { App, ScreenId } from '../app';
import type { GameState } from '../../game/types';
import { starterDesign } from '../../sim/presets';
import type { Block, Link } from '../../sim/types';
import { benchHistory, type BenchRecord } from '../bench';
import { preparedKey } from '../bench/format';
import { drawBlock, drawDieBackground, drawLink } from '../../render/blocks';
import { drawText } from '../../render/font';
import { PAL } from '../../render/palette';
import { button, h, modal } from '../kit/kit';
import { openHandbook } from '../handbook';
import './onboarding.css';

const STORAGE_KEY = 'gpurace:onboarding';

interface Stored {
  dismissed: boolean;
}

function readStored(): Stored {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { dismissed: false };
    const v = JSON.parse(raw) as Partial<Stored>;
    return { dismissed: v.dismissed === true };
  } catch {
    return { dismissed: false };
  }
}

function writeStored(v: Stored): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(v));
  } catch {
    /* storage unavailable: the checklist still works for this session */
  }
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

interface Step {
  id: string;
  title: string;
  /** One or two sentences: where to walk, what to use there, what to do and why. */
  why: string;
  /** The station that opens when the step is clicked (a shortcut; the text describes the walk). */
  screen?: ScreenId;
  /** Opens something other than a station when clicked (used instead of `screen`). */
  open?: () => void;
  done(s: GameState, bench: BenchRecord[]): boolean;
}

let starterJson: string | null = null;
const starter = (): string => (starterJson ??= JSON.stringify(starterDesign()));

const mine = (s: GameState) => s.products.filter((p) => p.owner === 'player');

/**
 * Bench runs that belong to this company. The run history lives in the browser, not in the save,
 * so a run counts when it was made on a design or product this game has (by id) and not in a
 * month that has not happened yet. A brand-new game can still see old runs on the same ids; the
 * game keeps no per-run flags to rule that out.
 */
function benchRuns(s: GameState, all: BenchRecord[]): BenchRecord[] {
  const ids = new Set([...s.designs.map((d) => d.id), ...s.products.map((p) => p.id)]);
  return all.filter((r) => ids.has(r.designId) && r.time <= s.month);
}

/** Two valid runs of the same workload, size, precision and seed on different hardware. */
function hasComparison(runs: BenchRecord[]): boolean {
  const groups = new Map<string, Set<string>>();
  for (const r of runs) {
    if (!r.valid) continue;
    const key = preparedKey(r.workloadId, r.workloadVersion, r.config, r.precision, r.seed);
    const set = groups.get(key) ?? new Set<string>();
    set.add(r.designHash);
    groups.set(key, set);
  }
  for (const set of groups.values()) if (set.size >= 2) return true;
  return false;
}

/** The handbook screen stores its progress here; any read chapter or a remembered page counts as having opened it. */
const HANDBOOK_KEY = 'silicon-dominion:handbook';
function handbookOpened(): boolean {
  try {
    const raw = localStorage.getItem(HANDBOOK_KEY);
    if (!raw) return false;
    const v = JSON.parse(raw) as { read?: unknown; last?: unknown } | null;
    if (!v || typeof v !== 'object') return false;
    return (Array.isArray(v.read) && v.read.length > 0) || (typeof v.last === 'string' && v.last.length > 0);
  } catch {
    return false;
  }
}

/**
 * Proxies (the game keeps no "player did X" flags, so each step reads the nearest durable fact):
 *  0 handbook        : the handbook's saved progress in localStorage shows something was read or opened.
 *  1 edit + save     : any saved design differs from the reference design, two designs are saved,
 *                      or a product exists (taping out needs a saved design).
 *  2 second design   : two saved designs with different contents, or two products.
 *  3 first bench run : any bench run on one of this company's designs or products.
 *  4 comparison      : two valid runs with identical workload, size, precision and seed on
 *                      different design hashes (the bench history records all of those).
 *  5 research        : something is done, active or queued.
 *  6 tape out        : the player owns any product.
 *  7 launch          : a product has a launchMonth (kept even if discontinued later); getting
 *                      there means silicon came back first.
 *  8 1,000 units     : summed unitsSold over the player's products.
 */
const STEPS: Step[] = [
  {
    id: 'handbook', title: "Read 'How a GPU works' in the Engineering handbook",
    why: "Walk to the reference stand in the Architecture Lab (north of the corridor, middle room) and press E, or press the ? in the corner. The first chapter explains what a GPU is before you start designing one.",
    open: () => { openHandbook('chapter:how-it-works'); },
    done: () => handbookOpened(),
  },
  {
    id: 'design', screen: 'design', title: 'Edit the reference design and save it',
    why: 'Walk to the Architecture Lab (north of the corridor, middle room) and press E at the architecture workstation. Move or resize a block, then press Save: every result is computed from your floorplan.',
    done: (s) => s.designs.some((d) => JSON.stringify(d.design) !== starter()) || s.designs.length > 1 || mine(s).length > 0,
  },
  {
    id: 'second', screen: 'design', title: 'Save a second, different design',
    why: 'At the architecture workstation change something else (more cache, a matrix block, another scheduler) and press Save as new, so the test bench has two chips to compare.',
    done: (s) => new Set(s.designs.map((d) => JSON.stringify(d.design))).size >= 2 || mine(s).length >= 2,
  },
  {
    id: 'bench', screen: 'lab', title: 'Run a real workload on the test bench',
    why: 'Walk to the Computational Testing Lab (north of the corridor, east of the Architecture Lab) and press E at the test bench. Pick a workload such as Matrix multiply and press Run: it is really computed and checked, then timed on your chip.',
    done: (s, bench) => benchRuns(s, bench).length > 0,
  },
  {
    id: 'compare', screen: 'lab', title: 'Run it on both designs and read the comparison',
    why: 'At the test bench run the same workload, size, precision and seed on each design, then open Compare and read why one is faster; the answer is the bottleneck, not the total.',
    done: (s, bench) => hasComparison(benchRuns(s, bench)),
  },
  {
    id: 'research', screen: 'research', title: 'Start a research project',
    why: 'Walk to the Research Lab (south of the corridor, toward the east end) and press E at the research terminal. Start any project; it runs while months pass and unlocks options, never plain bonuses.',
    done: (s) => s.research.done.length > 0 || s.research.active !== null || s.research.queue.length > 0,
  },
  {
    id: 'tapeout', screen: 'company', title: 'Tape out at the executive desk',
    why: 'Walk to the Executive Office (north-west end of the corridor) and press E at the executive desk. Press Tape out beside a saved design and order masks; nothing can be sold until a design has been built.',
    done: (s) => mine(s).length > 0,
  },
  {
    id: 'launch', screen: 'company', title: 'Advance months until silicon is back, then launch',
    why: 'Press Next month in the top bar (hold it to fast-forward) until your chips return, usually 3 to 12 months. Then press E at the executive desk again and Launch: price above unit cost, and build only what you can afford.',
    done: (s) => mine(s).some((p) => p.launchMonth !== null),
  },
  {
    id: 'sell', screen: 'market', title: 'Sell your first 1,000 units',
    why: 'Keep pressing Next month. The market review at the conference table (Conference Room, south-west of the corridor) shows which segments buy your chip and how it compares with rivals on price and speed.',
    done: (s) => mine(s).reduce((t, p) => t + p.unitsSold, 0) >= 1000,
  },
];

// ---------------------------------------------------------------------------
// Checklist
// ---------------------------------------------------------------------------

export interface Onboarding {
  /** Mount point for the shell: the collapsed header plus its drop-down. */
  el: HTMLElement;
  /** Bring the checklist back after it was dismissed. */
  reopen(): void;
  dispose(): void;
}

export function mountOnboarding(app: App): Onboarding {
  let stored = readStored();
  let open = false;
  let lastSig = '';
  const el = h('div', { class: 'ob-strip' });

  const render = (force = false) => {
    const s = app.store.get();
    const bench = benchHistory();
    const done = STEPS.map((st) => st.done(s, bench));
    // A step is also done once any later step is: the player evidently got past it.
    for (let i = done.length - 2; i >= 0; i--) if (done[i + 1]) done[i] = true;
    const sig = `${done.map((d) => (d ? 1 : 0)).join('')}|${open}|${stored.dismissed}`;
    if (!force && sig === lastSig) return;
    lastSig = sig;
    el.replaceChildren();
    el.className = `ob-strip${open && !stored.dismissed ? ' ob-open' : ''}`;

    if (stored.dismissed) {
      el.append(button('First steps', () => api.reopen(), { variant: 'ghost', title: 'Show the first-steps checklist again' }));
      return;
    }
    const count = done.filter(Boolean).length;
    const current = done.findIndex((d) => !d);
    const all = current < 0;
    const head = h(
      'button',
      { class: 'ob-head', type: 'button', 'aria-expanded': String(open), title: 'First steps checklist', onclick: () => { open = !open; render(); } },
      'First steps ', h('b', null, `${count}/${STEPS.length}`),
      h('span', { class: 'ob-next' }, all ? 'All done' : `Next: ${STEPS[current]!.title}`),
      h('span', { class: 'ob-caret' }),
    );
    el.append(head, button('x', () => { stored.dismissed = true; open = false; writeStored(stored); render(true); }, { variant: 'ghost', title: 'Hide the checklist (the ? button can bring it back)' }));
    el.lastElementChild!.classList.add('ob-x');
    if (!open) return;

    const pop = h('div', { class: 'ob-pop', role: 'dialog', 'aria-label': 'First steps' });
    STEPS.forEach((st, i) => {
      pop.append(
        h(
          'button',
          {
            class: `ob-step${done[i] ? ' ob-done' : ''}${i === current ? ' ob-current' : ''}`, type: 'button', title: 'Open this now (the text says how to walk there)',
            onclick: () => {
              open = false;
              if (st.open) st.open(); else if (st.screen) app.navigate(st.screen);
              render(true);
            },
          },
          h('span', { class: 'ob-box' }),
          h('span', { class: 'ob-title' }, `${i + 1}. ${st.title}`),
          h('span', { class: 'ob-why' }, st.why),
        ),
      );
    });
    pop.append(h('div', { class: 'ob-foot' }, h('span', null, 'Ticks come from your designs, products and test-bench runs, so they stay put after a reload. Clicking a step opens its station now.'), button('How it works', () => openPrimer({ onShowSteps: () => api.reopen() }), { variant: 'ghost' })));
    el.append(pop);
  };

  const onDown = (e: Event) => { if (open && !el.contains(e.target as Node)) { open = false; render(); } };
  const onKey = (e: KeyboardEvent) => { if (open && e.key === 'Escape') { open = false; render(); } };
  document.addEventListener('pointerdown', onDown);
  document.addEventListener('keydown', onKey);
  const unsub = app.store.subscribe(() => render());
  // Test-bench runs do not touch the game store, so look for new ones now and then (render() skips unchanged ticks).
  const poll = window.setInterval(() => render(), 1000);

  const api: Onboarding = {
    el,
    reopen() {
      stored.dismissed = false;
      writeStored(stored);
      open = true;
      render(true);
    },
    dispose() {
      unsub();
      window.clearInterval(poll);
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
      el.remove();
    },
  };
  render(true);
  return api;
}

// ---------------------------------------------------------------------------
// Primer: "How the simulator thinks"
// ---------------------------------------------------------------------------

const CELL = 12;
const W = 12;
const H = 4;

const compute = (id: string, x: number, y: number, w: number, hh: number): Block => ({ id, kind: 'compute', x, y, w, h: hh, pipelineDepth: 6, issueWidth: 1, units: { alu: 2, fp: 3, vec: 1, tex: 2, bp: 0.5 } });
const cache = (id: string, x: number, y: number): Block => ({ id, kind: 'cache', x, y, w: 2, h: 2, assoc: 2, lineBytes: 64, cell: 'sram' });
const memctl = (id: string, x: number, y: number): Block => ({ id, kind: 'memctl', x, y, w: 3, h: 2 });
const sched = (id: string, x: number, y: number): Block => ({ id, kind: 'scheduler', x, y, w: 2, h: 2, policy: 'static', queueDepth: 16 });
const clock = (id: string, x: number, y: number): Block => ({ id, kind: 'clock', x, y, w: 2, h: 2, tech: 'htree', targetGHz: null });
const power = (id: string, x: number, y: number): Block => ({ id, kind: 'power', x, y, w: 2, h: 2, voltage: 1.8 });
const link = (a: string, b: string, lanes = 4): Link => ({ a, b, lanes, medium: 'metal' });

/** Draw a tiny static floorplan with the real block and link renderers. */
function diagram(blocks: Block[], links: Link[], labels: Array<[string, number, number]>, opts: { temps?: Record<string, number> } = {}): HTMLCanvasElement {
  const cv = h('canvas', { width: W * CELL, height: H * CELL, style: `width:${W * CELL * 2}px;height:${H * CELL * 2}px` });
  const ctx = cv.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  drawDieBackground(ctx, W, H, CELL);
  const byId = new Map(blocks.map((b) => [b.id, b]));
  for (const l of links) drawLink(ctx, l, byId.get(l.a)!, byId.get(l.b)!, CELL, 0, 0.4);
  for (const b of blocks) drawBlock(ctx, b, CELL, 0, { util: 0.5, dieW: W, dieH: H, tempC: opts.temps?.[b.id] });
  for (const [t, x, y] of labels) drawText(ctx, t, x, y, { color: PAL.ink4, shadow: PAL.void });
  return cv;
}

export function openPrimer(opts: { onShowSteps?: () => void } = {}): { close(): void } {
  const sec = (title: string, text: string, cv?: HTMLCanvasElement) =>
    cv ? h('div', { class: 'pr-sec' }, cv, h('div', null, h('h4', null, title), h('p', null, text)))
       : h('div', null, h('h4', null, title), h('p', null, text));

  const d1 = diagram(
    [sched('s', 0, 1), compute('c1', 4, 0, 3, 2), compute('c2', 4, 2, 3, 2), memctl('m', 9, 1)],
    [link('s', 'c1', 2), link('s', 'c2', 2), link('c1', 'm', 8), link('c2', 'm', 8)],
    [['work', 2, 2]],
  );
  const d2 = diagram(
    [compute('c', 0, 1, 2, 2), cache('a', 3, 1), cache('b', 6, 1), memctl('m', 9, 1)],
    [link('c', 'a', 4), link('a', 'b', 4), link('b', 'm', 8)],
    [['L1', 38, 2], ['L2', 74, 2]],
  );
  const d3 = diagram(
    [clock('k', 0, 1), compute('hot', 4, 0, 3, 2), compute('cool', 4, 2, 3, 2), power('p', 9, 1)],
    [link('k', 'hot', 1), link('k', 'cool', 1)],
    [['hot = slower', 62, 2]],
    { temps: { hot: 105, cool: 50 } },
  );

  const body = h(
    'div',
    { class: 'pr-body' },
    h(
      'div',
      { class: 'pr-plain' },
      sec('Getting around', 'WASD or the arrow keys walk; click the floor to walk there. E (or Enter) uses the object in front of you or talks to an employee. Esc steps back out of a station. Next month in the top bar moves the calendar; hold it to fast-forward.'),
      sec('Real workloads', 'The test bench really computes each workload and checks it against a double-precision reference: that decides whether the answer is correct. The work it did and the memory it touched, in order, become a trace: that decides what the hardware is asked to do. The hardware model of your chip decides how fast it goes. The time your computer took is never used.'),
    ),
    sec('Blocks and links', 'A chip is blocks on a grid joined by links. The scheduler sends work to compute blocks; their data goes out to memory.', d1),
    sec('Routes define the caches', 'There is no L1 or L2 setting. The caches on the route from a compute block to a memory controller are its hierarchy.', d2),
    sec('Heat and droop feed the clock', 'A hot or voltage-starved block clocks slower, which changes its heat again. Each block follows its nearest clock and power block.', d3),
    h(
      'div',
      { class: 'pr-plain' },
      sec('Wires cost time', 'Long wires and crowded links add delay, so distance and congestion cost speed.'),
      sec('Benchmarks disagree', 'The seven benchmarks reward different hardware, so no single design wins them all.'),
      sec('Research unlocks options', 'It never gives plain bonuses; each unlock opens a choice with a downside.'),
    ),
  );
  const actions = opts.onShowSteps ? [{ label: 'Show first steps', onClick: () => { opts.onShowSteps!(); } }, { label: 'Close', variant: 'primary' as const }] : [{ label: 'Close', variant: 'primary' as const }];
  return modal('How the simulator thinks', body, actions);
}

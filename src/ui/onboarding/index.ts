/**
 * First-steps checklist (docked under the top bar) and the "How the simulator thinks" primer.
 *
 * The checklist is derived from GameState, so it survives reloads without any extra bookkeeping.
 * Only two things are stored in localStorage under 'gpurace:onboarding': whether the player
 * dismissed it, and (for the one step that leaves no trace in the game state) an acknowledgement
 * tagged with the game seed so a new game starts fresh.
 */
import type { App, ScreenId } from '../app';
import type { GameState } from '../../game/types';
import { starterDesign } from '../../sim/presets';
import type { Block, Link } from '../../sim/types';
import { drawBlock, drawDieBackground, drawLink } from '../../render/blocks';
import { drawText } from '../../render/font';
import { PAL } from '../../render/palette';
import { button, h, modal } from '../kit/kit';
import './onboarding.css';

const STORAGE_KEY = 'gpurace:onboarding';

interface Stored {
  dismissed: boolean;
  /** Acknowledged step ids for the game with this seed. */
  ack: { seed: number; steps: string[] };
}

function readStored(): Stored {
  const empty: Stored = { dismissed: false, ack: { seed: -1, steps: [] } };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return empty;
    const v = JSON.parse(raw) as Partial<Stored>;
    return {
      dismissed: v.dismissed === true,
      ack: v.ack && typeof v.ack.seed === 'number' && Array.isArray(v.ack.steps) ? { seed: v.ack.seed, steps: v.ack.steps.filter((x) => typeof x === 'string') } : empty.ack,
    };
  } catch {
    return empty;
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
  /** One sentence: what to do, why it matters, where to click. */
  why: string;
  screen: ScreenId;
  done(s: GameState, acked: boolean): boolean;
}

let starterJson: string | null = null;
const starter = (): string => (starterJson ??= JSON.stringify(starterDesign()));

const mine = (s: GameState) => s.products.filter((p) => p.owner === 'player');
const isMine = (s: GameState, holder: string) => holder === 'player' || holder === s.companyName;

/**
 * Proxies (the game keeps no "player did X" flags, so each step reads the nearest durable fact):
 *  1 edit + save  : any saved design differs from the reference design, a second design exists,
 *                   or a product has been taped out (which needs a saved design).
 *  2 read scores  : no state exists for reading, so opening the step (it opens the Lab) is stored
 *                   as an acknowledgement; having taped out also counts, since you cannot tape out blind.
 *  3 tape out     : the player owns any product.
 *  4 research     : something is done, active or queued.
 *  5 silicon back : a product has left the 'tapeout' status, or the calendar has reached its readyMonth.
 *  6 launch       : a product has a launchMonth (kept even if discontinued later).
 *  7 1,000 units  : summed unitsSold over the player's products.
 *  8 world record : any record is held by the player's company.
 */
const STEPS: Step[] = [
  {
    id: 'design', screen: 'design', title: 'Edit the reference design and save it',
    why: 'Open Design, move or resize a block, then press Save: every score is simulated from your floorplan, so edits are how you learn what each block does.',
    done: (s) => s.designs.some((d) => JSON.stringify(d.design) !== starter()) || s.designs.length > 1 || mine(s).length > 0,
  },
  {
    id: 'read', screen: 'lab', title: 'Read the benchmark scores and top bottleneck',
    why: 'In Lab, run the seven benchmarks and read the biggest bottleneck: that is the part of the chip holding performance back, so fix it first.',
    done: (s, acked) => acked || mine(s).length > 0,
  },
  {
    id: 'tapeout', screen: 'company', title: 'Tape out a design',
    why: 'In Company, press Tape out beside a saved design and order masks; nothing can be sold until a design has been built.',
    done: (s) => mine(s).length > 0,
  },
  {
    id: 'research', screen: 'research', title: 'Start a research project',
    why: 'Open Research and start any project; it runs while months pass and unlocks new blocks, process nodes or options, never plain bonuses.',
    done: (s) => s.research.done.length > 0 || s.research.active !== null || s.research.queue.length > 0,
  },
  {
    id: 'silicon', screen: 'company', title: 'Advance months until silicon is back',
    why: 'Press Next month, or hold it to fast-forward; it stops by itself when your first chips return from the fab, usually after 3 to 12 months.',
    done: (s) => mine(s).some((p) => p.status !== 'tapeout' || s.month >= p.readyMonth),
  },
  {
    id: 'launch', screen: 'company', title: 'Launch the product with a price and build rate',
    why: 'In Company, press Launch on the product: price it above unit cost and build only what you can afford, because every unit built is paid for before it sells.',
    done: (s) => mine(s).some((p) => p.launchMonth !== null),
  },
  {
    id: 'sell', screen: 'market', title: 'Sell your first 1,000 units',
    why: 'Keep pressing Next month; the Market screen shows which segments buy your chip and how it compares with rivals on price and speed.',
    done: (s) => mine(s).reduce((t, p) => t + p.unitsSold, 0) >= 1000,
  },
  {
    id: 'record', screen: 'records', title: 'Hold a world record',
    why: 'Records lists the best score on each benchmark; build a chip that beats one and launch it to put your name on it.',
    done: (s) => Object.values(s.records).some((r) => isMine(s, r.holder)),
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

  const acked = (s: GameState) => stored.ack.seed === s.seed && stored.ack.steps.includes('read');
  const ack = (s: GameState, id: string) => {
    if (stored.ack.seed !== s.seed) stored = { ...stored, ack: { seed: s.seed, steps: [] } };
    if (!stored.ack.steps.includes(id)) stored.ack.steps.push(id);
    writeStored(stored);
  };

  const render = (force = false) => {
    const s = app.store.get();
    const done = STEPS.map((st) => st.done(s, acked(s)));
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
            class: `ob-step${done[i] ? ' ob-done' : ''}${i === current ? ' ob-current' : ''}`, type: 'button',
            onclick: () => {
              if (st.id === 'read') ack(app.store.get(), 'read');
              open = false;
              app.navigate(st.screen);
              render(true);
            },
          },
          h('span', { class: 'ob-box' }),
          h('span', { class: 'ob-title' }, `${i + 1}. ${st.title}`),
          h('span', { class: 'ob-why' }, st.why),
        ),
      );
    });
    pop.append(h('div', { class: 'ob-foot' }, h('span', null, 'Ticks come from your company, so they stay put after a reload.'), button('How it works', () => openPrimer({ onShowSteps: () => api.reopen() }), { variant: 'ghost' })));
    el.append(pop);
  };

  const onDown = (e: Event) => { if (open && !el.contains(e.target as Node)) { open = false; render(); } };
  const onKey = (e: KeyboardEvent) => { if (open && e.key === 'Escape') { open = false; render(); } };
  document.addEventListener('pointerdown', onDown);
  document.addEventListener('keydown', onKey);
  const unsub = app.store.subscribe(() => render());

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

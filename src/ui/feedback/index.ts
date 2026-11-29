/**
 * Moment-to-moment feedback for the game view: a month summary chip, news toasts, event
 * moments (silicon back, launch, research, records, debt, game over) and hold-to-fast-forward.
 *
 * Everything is derived from store notifications by diffing a small snapshot of the previous
 * state; news text is only used to avoid showing a toast twice for something an event already
 * announced. mountFeedback() returns a dispose function that cancels every timer, frame,
 * listener and DOM node it created (the shell calls it when the game view is torn down).
 */
import { monthLabel } from '../../game/game';
import { RESEARCH_BY_ID } from '../../game/research';
import type { GameState, NewsItem, Product } from '../../game/types';
import { Fx } from '../../render/fx';
import { PAL } from '../../render/palette';
import { WORKLOAD_BY_ID, WORKLOADS } from '../../sim/workloads';
import type { App } from '../app';
import { h, modal, table, toast, type Tone } from '../kit/kit';
import { formatInt, formatMoney, formatNum } from '../shared/format';
import './feedback.css';

export interface FeedbackOptions {
  /** Where the month summary chip lives (the shell puts it right under the Next month button). */
  chipHost: HTMLElement;
  next: HTMLButtonElement;
  /** Element the record sparkle bursts from; null centres it near the top of the view. */
  recordsTab: HTMLElement | null;
  /** Space pans the die in the design editor, so hold-Space fast-forward is off there and in the walkable office. */
  spaceDisabled(): boolean;
  /** Start a fresh company (game-over modal). */
  onNewGame(): void;
}

/** Hold this long before a press turns into fast-forward; shorter presses are plain clicks. */
const HOLD_MS = 400;
/** 6 months per second at most (each step also waits for the month's own processing). */
const FF_STEP_MS = 1000 / 6;
const CHIP_MS = 2500;
const MAX_NEWS_TOASTS = 3;
/** The overlay canvas is drawn at half resolution and scaled up, so sparkles stay chunky. */
const FX_SCALE = 2;
const FX_HEIGHT = 140;

/** News the event detection already announces, so the generic news toast would be a duplicate. */
const COVERED_NEWS = [/^First silicon of /, /^Research complete:/, / goes on sale at /, /^World record:/, / beats your /, /^The company is in debt/, / can no longer pay its debts/];

const TONE: Record<NewsItem['tone'], Tone> = { good: 'good', bad: 'bad', neutral: 'info' };

const isMine = (s: GameState, holder: string) => holder === 'player' || holder === s.companyName;
const player = (s: GameState): Product[] => s.products.filter((p) => p.owner === 'player');

interface Snapshot {
  state: GameState;
  month: number;
  cash: number;
  gameOver: boolean;
  lastNews: NewsItem | undefined;
  units: Map<string, number>;
  status: Map<string, Product['status']>;
  ready: Set<string>;
  done: Set<string>;
  records: Map<string, { holder: string; value: number; product: string }>;
}

function take(s: GameState): Snapshot {
  return {
    state: s,
    month: s.month,
    cash: s.cash,
    gameOver: s.gameOver,
    lastNews: s.news[s.news.length - 1],
    units: new Map(player(s).map((p) => [p.id, p.unitsSold])),
    status: new Map(player(s).map((p) => [p.id, p.status])),
    ready: new Set(player(s).filter((p) => p.status === 'tapeout' && s.month >= p.readyMonth).map((p) => p.id)),
    done: new Set(s.research.done),
    records: new Map(Object.values(s.records).map((r) => [r.key, { holder: r.holder, value: r.value, product: r.productName }])),
  };
}

interface Moment {
  text: string;
  tone: Tone;
  /** Ends a fast-forward run. */
  stop?: boolean;
  sparkle?: boolean;
}

const benchName = (key: string) => {
  const [kind, id] = key.split(':');
  const name = WORKLOAD_BY_ID[id ?? '']?.name ?? id ?? key;
  return kind === 'efficiency' ? `${name} efficiency` : `${name} speed`;
};

export function mountFeedback(app: App, opts: FeedbackOptions): () => void {
  let disposed = false;
  let snap = take(app.store.get());
  const timers = new Set<number>();
  const live = new Set<HTMLElement>();
  const after = (ms: number, fn: () => void): number => {
    const id = window.setTimeout(() => { timers.delete(id); fn(); }, ms);
    timers.add(id);
    return id;
  };
  const clear = (id: number) => { window.clearTimeout(id); timers.delete(id); };
  const say = (text: string, tone: Tone, ms = 3600) => {
    const t = toast(text, tone, ms);
    live.add(t);
    after(ms + 500, () => live.delete(t));
    return t;
  };

  // ---- overlay canvas (sparkles and floating numbers) ----------------------------------------
  const fx = new Fx();
  const canvas = h('canvas', { class: 'fb-fx', 'aria-hidden': 'true' });
  const ctx = canvas.getContext('2d')!;
  const sizeCanvas = () => {
    const w = Math.ceil(window.innerWidth / FX_SCALE);
    if (canvas.width === w) return;
    canvas.width = w;
    canvas.height = FX_HEIGHT / FX_SCALE;
    canvas.style.width = `${w * FX_SCALE}px`;
    canvas.style.height = `${FX_HEIGHT}px`;
  };
  sizeCanvas();
  document.body.appendChild(canvas);
  window.addEventListener('resize', sizeCanvas);
  let raf = 0;
  let lastFrame = 0;
  const frame = (t: number) => {
    raf = 0;
    fx.update(Math.min(64, t - lastFrame));
    lastFrame = t;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    fx.draw(ctx, canvas.width, canvas.height);
    if (fx.active && !disposed) raf = requestAnimationFrame(frame);
  };
  const kick = () => {
    if (raf || disposed) return;
    lastFrame = performance.now();
    raf = requestAnimationFrame(frame);
  };
  const center = (el: Element | null) => {
    const r = el?.getBoundingClientRect();
    return r ? { x: (r.left + r.width / 2) / FX_SCALE, y: (r.top + r.height / 2) / FX_SCALE } : { x: canvas.width / 2, y: 20 };
  };

  // ---- month summary chip -------------------------------------------------------------------
  const chip = h('div', { class: 'fb-chip', role: 'status', 'aria-live': 'off' });
  opts.chipHost.classList.add('fb-chip-host');
  opts.chipHost.appendChild(chip);
  let chipTimer = 0;
  const showSummary = (s: GameState, units: number, sellingNow: boolean) => {
    const fin = s.finance[s.finance.length - 1];
    if (!fin || fin.month !== s.month) return;
    const costs = fin.production + fin.salaries + fin.research + fin.oneOff;
    const net = fin.revenue - costs;
    const netText = `${net >= 0 ? '+' : ''}${formatMoney(net)}`;
    const kids: Array<Node | string> = [
      h('span', { class: 'fb-date' }, monthLabel(s.month)),
      h('span', null, 'Revenue ', h('b', null, formatMoney(fin.revenue))),
      h('span', null, 'Costs ', h('b', null, formatMoney(costs))),
      h('span', null, 'Net ', h('b', { class: net >= 0 ? 'fb-good' : 'fb-bad' }, netText)),
    ];
    if (sellingNow || units > 0) kids.push(h('span', null, h('b', null, formatInt(units)), ' units'));
    if (ff.active) kids.push(h('span', { class: 'fb-ff' }, 'FAST-FORWARD'));
    chip.replaceChildren(...kids);
    const wasShown = chip.classList.contains('fb-show');
    chip.classList.remove('fb-out');
    chip.classList.add('fb-show');
    chip.classList.toggle('fb-still', wasShown);
    clear(chipTimer);
    chipTimer = after(CHIP_MS, () => {
      chip.classList.add('fb-out');
      chipTimer = after(240, () => chip.classList.remove('fb-show', 'fb-out', 'fb-still'));
    });
    if (net !== 0 && !ff.active) {
      const at = center(opts.next);
      fx.floatText(at.x, at.y + 4, netText, { color: net >= 0 ? PAL.good : PAL.bad, ms: 1200, rise: 10 });
      kick();
    }
  };

  // ---- game over -----------------------------------------------------------------------------
  let overModal: { close(): void } | null = null;
  const showGameOver = (s: GameState) => {
    const launched = player(s).filter((p) => p.launchMonth !== null);
    const held = Object.values(s.records).filter((r) => isMine(s, r.holder));
    const rows = WORKLOADS.map((w) => {
      let best = 0;
      for (const p of launched) best = Math.max(best, p.spec.scores[w.id] ?? 0);
      const rec = s.records[`score:${w.id}`];
      return [w.name, best > 0 ? formatNum(best, 4) : '-', rec && isMine(s, rec.holder) ? 'World record' : ''];
    });
    const body = h('div', { class: 'fb-over' },
      h('p', null, `${s.companyName} can no longer pay its debts. The creditors have closed the company.`),
      h('p', null, `Months survived: ${s.month} (to ${monthLabel(s.month)}). Products shipped: ${launched.length}. Records held at the end: ${held.length}. Cash: ${formatMoney(s.cash)}.`),
      table(['Benchmark', 'Your best score', ''], rows));
    overModal = modal('Game over', body, [
      { label: 'Keep looking' },
      { label: 'New game', variant: 'primary', onClick: () => { opts.onNewGame(); } },
    ]);
  };

  // ---- diff -> moments ----------------------------------------------------------------------
  let pendingStop = false;

  const momentsFor = (prev: Snapshot, s: GameState): Moment[] => {
    const out: Moment[] = [];

    for (const p of player(s)) {
      if (p.status === 'tapeout' && s.month >= p.readyMonth && !prev.ready.has(p.id)) {
        out.push({ text: `Silicon is back: ${p.name}. Walk to the Executive Office and launch it at the executive desk.`, tone: 'good', stop: true });
      }
      if (p.status === 'selling' && prev.status.get(p.id) === 'tapeout') {
        out.push({ text: `${p.name} launched at $${p.price}; the first sales arrive next month.`, tone: 'good' });
      }
    }

    const newlyDone = s.research.done.filter((id) => !prev.done.has(id));
    if (newlyDone.length) {
      const names = newlyDone.map((id) => RESEARCH_BY_ID[id]?.name ?? id);
      const idle = s.research.active === null && s.research.queue.length === 0;
      out.push({ text: `Research complete: ${names.join(', ')}.${idle ? ' The queue is empty.' : ''}`, tone: 'good', stop: idle });
    }

    const taken: string[] = [];
    const lost: string[] = [];
    for (const r of Object.values(s.records)) {
      const before = prev.records.get(r.key);
      const mineNow = isMine(s, r.holder);
      const mineBefore = before ? isMine(s, before.holder) : false;
      if (mineNow && (!before || !mineBefore || before.value !== r.value)) taken.push(r.key);
      else if (!mineNow && mineBefore) lost.push(r.key);
    }
    if (taken.length) {
      const names = taken.slice(0, 2).map(benchName).join(' and ');
      const product = s.records[taken[0]!]?.productName ?? 'Your chip';
      out.push({
        text: taken.length === 1 ? `World record: ${product} takes ${names}.` : `${taken.length} world records: ${names}${taken.length > 2 ? ' and more' : ''}.`,
        tone: 'gold', sparkle: true,
      });
    }
    if (lost.length) {
      const names = lost.slice(0, 2).map(benchName).join(' and ');
      out.push({ text: lost.length === 1 ? `Record lost: ${names} now belongs to ${s.records[lost[0]!]?.holder ?? 'a rival'}.` : `${lost.length} records lost: ${names}${lost.length > 2 ? ' and more' : ''}.`, tone: 'bad' });
    }

    if (prev.cash >= 0 && s.cash < 0 && !s.gameOver) {
      out.push({ text: `In debt: cash is ${formatMoney(s.cash)}. Creditors close the company at -$1M.`, tone: 'bad', stop: true });
    }
    return out;
  };

  const newsToasts = (prev: Snapshot, s: GameState) => {
    let from = prev.lastNews ? s.news.lastIndexOf(prev.lastNews) + 1 : 0;
    if (prev.lastNews && from === 0) from = s.news.findIndex((n) => n.month > prev.month);
    if (from < 0) return;
    const fresh = s.news.slice(from).filter((n) => !COVERED_NEWS.some((re) => re.test(n.text)));
    // Show the most consequential items first when there are many.
    const rank = { bad: 0, good: 1, neutral: 2 } as const;
    const ordered = fresh.map((n, i) => ({ n, i })).sort((a, b) => rank[a.n.tone] - rank[b.n.tone] || a.i - b.i);
    const shown = fresh.length > MAX_NEWS_TOASTS ? ordered.slice(0, MAX_NEWS_TOASTS) : ordered;
    for (const { n } of shown) say(n.text, TONE[n.tone]);
    if (fresh.length > MAX_NEWS_TOASTS) say(`+${fresh.length - MAX_NEWS_TOASTS} more: read the News panel at the executive desk`, 'info');
  };

  const onStore = () => {
    if (disposed) return;
    const s = app.store.get();
    if (s !== snap.state) {
      // A new game or a loaded save replaced the state: start over without announcing anything.
      snap = take(s);
      pendingStop = false;
      ff.stop();
      return;
    }
    const prev = snap;
    snap = take(s);

    if (s.month > prev.month) {
      let units = 0;
      for (const p of player(s)) units += p.unitsSold - (prev.units.get(p.id) ?? p.unitsSold);
      showSummary(s, units, player(s).some((p) => p.status === 'selling'));
    }

    const moments = momentsFor(prev, s);
    for (const m of moments) {
      const stopping = m.stop && ff.active;
      say(stopping ? `${m.text} Fast-forward stopped.` : m.text, m.tone, 4200);
      if (m.stop) pendingStop = true;
      if (m.sparkle) {
        const at = center(opts.recordsTab);
        fx.sparkle(at.x, at.y + 6, { count: 16, speed: 34, ms: 800 });
        kick();
      }
    }
    newsToasts(prev, s);

    if (s.gameOver && !prev.gameOver) {
      pendingStop = true;
      showGameOver(s);
    }
  };
  const unsub = app.store.subscribe(onStore);

  // ---- hold to fast-forward -----------------------------------------------------------------
  type HoldKind = 'pointer' | 'space';
  let hold: { kind: HoldKind; timer: number; ranFf: boolean } | null = null;
  let stepTimer = 0;
  let swallowClick = false;
  const ff = {
    active: false,
    stop(reason?: string) {
      if (stepTimer) { clear(stepTimer); stepTimer = 0; }
      if (!ff.active) return;
      ff.active = false;
      opts.next.classList.remove('px-pressed');
      if (reason) say(reason, 'warn');
    },
  };

  const step = () => {
    stepTimer = 0;
    if (!ff.active || disposed) return;
    pendingStop = false;
    const r = app.actions.advanceMonth();
    if (!r.ok) { ff.stop(r.message ? `Fast-forward stopped: ${r.message}` : 'Fast-forward stopped.'); return; }
    if (pendingStop) { pendingStop = false; ff.stop(); return; }
    if (app.store.get().gameOver) { ff.stop(); return; }
    stepTimer = after(FF_STEP_MS, step);
  };

  const beginFf = () => {
    if (!hold || disposed) return;
    hold.timer = 0;
    const s = app.store.get();
    if (s.gameOver) return;
    if (s.cash < 0) { say('Cash is negative, so fast-forward is off. Click Next month to step one month at a time.', 'warn'); return; }
    hold.ranFf = true;
    ff.active = true;
    opts.next.classList.add('px-pressed');
    step();
  };

  const startHold = (kind: HoldKind) => {
    if (hold || disposed || opts.next.disabled) return;
    swallowClick = false;
    hold = { kind, timer: after(HOLD_MS, beginFf), ranFf: false };
  };
  const endHold = (kind: HoldKind): boolean => {
    if (!hold || hold.kind !== kind) return false;
    const ran = hold.ranFf;
    if (hold.timer) clear(hold.timer);
    hold = null;
    ff.stop();
    return ran;
  };

  const onPointerDown = (e: PointerEvent) => { if (e.button === 0) startHold('pointer'); };
  const onPointerEnd = () => {
    if (!endHold('pointer')) return;
    // The click that follows this release must not add a month; forget the flag if no click comes.
    swallowClick = true;
    after(80, () => { swallowClick = false; });
  };
  // Runs before the button's own click handler: a click that ends a fast-forward must not add one more month.
  const onClickCapture = (e: MouseEvent) => {
    if (swallowClick) { swallowClick = false; e.stopImmediatePropagation(); e.preventDefault(); }
  };
  opts.next.addEventListener('pointerdown', onPointerDown);
  opts.next.addEventListener('click', onClickCapture, true);
  window.addEventListener('pointerup', onPointerEnd);
  window.addEventListener('pointercancel', onPointerEnd);

  const spaceTarget = (e: KeyboardEvent): 'free' | 'button' | 'blocked' => {
    const t = e.target as HTMLElement | null;
    const tag = t?.tagName ?? '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable) return 'blocked';
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return 'blocked';
    if (document.querySelector('.px-modal-backdrop') || opts.spaceDisabled()) return 'blocked';
    return tag === 'BUTTON' || tag === 'A' ? 'button' : 'free';
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== ' ') return;
    const kind = spaceTarget(e);
    if (kind === 'blocked') return;
    // A focused button keeps its normal Space activation for a quick tap; only a hold takes over.
    if (kind === 'free') e.preventDefault();
    if (!e.repeat) startHold('space');
    if (e.repeat && kind === 'button' && hold?.ranFf) e.preventDefault();
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key !== ' ') return;
    // Releasing a fast-forward hold must not also click a focused button.
    if (endHold('space')) e.preventDefault();
  };
  const onBlur = () => { endHold('pointer'); endHold('space'); };
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', onBlur);

  return () => {
    disposed = true;
    unsub();
    ff.stop();
    hold = null;
    for (const id of timers) window.clearTimeout(id);
    timers.clear();
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    opts.next.removeEventListener('pointerdown', onPointerDown);
    opts.next.removeEventListener('click', onClickCapture, true);
    opts.next.classList.remove('px-pressed');
    window.removeEventListener('pointerup', onPointerEnd);
    window.removeEventListener('pointercancel', onPointerEnd);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('resize', sizeCanvas);
    overModal?.close();
    overModal = null;
    for (const t of live) t.remove();
    live.clear();
    canvas.remove();
    chip.remove();
    opts.chipHost.classList.remove('fb-chip-host');
  };
}

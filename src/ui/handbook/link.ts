/**
 * Deep links into the handbook from any screen, without importing the shell.
 *
 * The shell registers an opener that shows the handbook as an overlay on top of the current
 * station. Without one (demos, tests, early boot), a kit modal shows a compact rendering of the
 * single entry or page.
 */
import { resolve, titleOf, type Key } from '../../handbook';
import { TECH } from '../../sim/catalog';
import type { App } from '../app';
import { h, modal } from '../kit/kit';
import { LiveData } from './live';
import { renderView, type RCtx } from './render';
import './handbook.css';

let opener: ((key: string) => void) | null = null;
let fallbackApp: App | null = null;

/** The shell calls this with a function that opens the handbook overlay at a key (or null to clear). */
export function setHandbookOpener(fn: ((key: string) => void) | null): void {
  opener = fn;
}

/** Lets the fallback modal compute live numbers. Optional; set by the handbook screen when it mounts. */
export function setHandbookApp(app: App | null): void {
  fallbackApp = app;
}

export function openHandbook(key: string): void {
  if (opener) {
    opener(key);
    return;
  }
  openFallback(key);
}

function openFallback(key: Key): void {
  const body = h('div', { class: 'hb hb-compact' });
  const cleanups: Array<() => void> = [];
  const draw = (k: Key) => {
    for (const fn of cleanups.splice(0)) fn();
    const rc: RCtx = {
      app: fallbackApp ?? stubApp(),
      live: fallbackApp ? new LiveData(fallbackApp) : new LiveData(stubApp()),
      go: draw,
      own: (fn) => cleanups.push(fn),
      isRead: () => false,
      compact: true,
    };
    const v = renderView(k, rc);
    body.replaceChildren(v.el, h('p', { class: 'hb-hint' }, 'Open in handbook: the full handbook adds search, both chapters and every reference entry.'));
    body.scrollTop = 0;
  };
  draw(key);
  const m = modal('Engineering handbook', body, [{ label: 'Close', variant: 'primary' }]);
  m.el.classList.add('hb-modal');
  // Run view cleanups (diagram loops) when the modal goes away.
  const mo = new MutationObserver(() => {
    if (!m.el.isConnected) {
      for (const fn of cleanups.splice(0)) fn();
      mo.disconnect();
    }
  });
  mo.observe(document.body, { childList: true });
}

/** A minimal App for rendering when no game is available: no designs, nothing unlocked. */
function stubApp(): App {
  return {
    store: { get: () => ({ features: [], designs: [] }) as never, subscribe: () => () => {} },
    actions: {} as App['actions'],
    tech: TECH,
    evalContext: () => { throw new Error('no game'); },
    navigate: () => {},
  };
}

/**
 * A small inline link that opens the handbook at `key`. `label` defaults to the key's title;
 * '?' renders a compact square help button. Renders nothing (an empty hidden span) if the key
 * does not resolve, so callers can link speculatively.
 */
export function handbookLink(key: string, label?: string): HTMLElement {
  if (!resolve(key)) return h('span', { class: 'hb-link-none', hidden: true, dataset: { hbKey: key } });
  const text = label ?? titleOf(key);
  const q = text === '?';
  const el = h('button', {
    class: q ? 'hb-q' : 'hb-link',
    type: 'button',
    title: `Handbook: ${titleOf(key)}`,
    'aria-label': `Open the handbook: ${titleOf(key)}`,
    dataset: { hbKey: key },
  }, text);
  const stop = (e: Event) => e.stopPropagation();
  el.addEventListener('mousedown', stop);
  el.addEventListener('pointerdown', stop);
  el.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openHandbook(key);
  });
  el.addEventListener('keydown', stop);
  return el;
}

/** App shell: title screen, top bar with navigation and HUD, and the active screen. */
import { createGame, monthLabel } from '../game/game';
import { loadFromStorage } from '../game/save';
import { TECH } from '../sim/catalog';
import type { App, ScreenId } from './app';
import { mountCompanyScreen } from './company';
import { mountDesignScreen } from './editor';
import { mountFeedback } from './feedback';
import { button, h, panel, tabs, toast } from './kit/kit';
import { mountLabScreen } from './lab';
import { mountMarketScreen } from './market';
import { mountOnboarding, openPrimer, type Onboarding } from './onboarding';
import { mountRecordsScreen } from './records';
import { mountResearchScreen } from './research';
import './shell.css';

const SCREENS: { id: ScreenId; label: string }[] = [
  { id: 'design', label: 'Design' },
  { id: 'lab', label: 'Lab' },
  { id: 'research', label: 'Research' },
  { id: 'company', label: 'Company' },
  { id: 'market', label: 'Market' },
  { id: 'records', label: 'Records' },
];

function money(v: number): string {
  const a = Math.abs(v);
  const s = a >= 1e9 ? `${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(2)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(0)}K` : a.toFixed(0);
  return `${v < 0 ? '-' : ''}$${s}`;
}

export function startApp(root: HTMLElement): void {
  root.classList.add('px-root');
  const saved = loadFromStorage('auto');
  const game = createGame(TECH, saved.ok ? saved.state : undefined);
  let cleanup: (() => void) | null = null;
  let unsubscribe: (() => void) | null = null;
  /** Onboarding and feedback: everything they own is released here when the game view goes away. */
  let extras: Array<() => void> = [];
  let current: ScreenId = 'design';

  const teardownGame = () => {
    cleanup?.();
    unsubscribe?.();
    cleanup = unsubscribe = null;
    for (const fn of extras) fn();
    extras = [];
  };

  const showTitle = () => {
    teardownGame();
    root.replaceChildren();
    const name = h('input', { type: 'text', placeholder: 'Company name', maxLength: 28, value: '' });
    const start = () => {
      game.actions.newGame(name.value || 'Untitled Silicon');
      current = 'design';
      showGame();
    };
    name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') start();
    });
    const actions = [button('Found company', start, { variant: 'primary' })];
    const existing = game.store.get();
    if (saved.ok || existing.month > 0) actions.push(button(`Continue ${existing.companyName}`, () => showGame()));
    const card = panel(
      'New venture',
      h(
        'div',
        { class: 'px-col' },
        h('h1', null, 'GPU', h('span', null, 'RACE')),
        h(
          'p',
          null,
          'It is January 1998. You have a rented office, a small team and one reference design. Build the fastest graphics processors the world has seen.',
        ),
        name,
        h('div', { class: 'px-row' }, actions),
      ),
    );
    card.classList.add('title-card');
    root.append(h('div', { class: 'title' }, card));
    name.focus();
  };

  const showGame = () => {
    teardownGame();
    root.replaceChildren();
    const hud = h('div', { class: 'shell-hud' });
    const screen = h('div', { class: 'shell-screen' });
    const nav = tabs(SCREENS, (id) => app.navigate(id as ScreenId), current);
    const next = button(
      'Next month',
      () => {
        const r = game.actions.advanceMonth();
        if (!r.ok && r.message) toast(r.message, 'bad');
      },
      { variant: 'primary', title: 'Advance the calendar by one month' },
    );
    const menu = button('Menu', showTitle, { variant: 'ghost', title: 'Back to the title screen (the game autosaves each month)' });
    const subLeft = h('div', { class: 'shell-sub-left' });
    const chipHost = h('div', { class: 'shell-chip' });
    const helpBtn = button('?', () => openPrimer({ onShowSteps: () => onboarding?.reopen() }), { variant: 'ghost', title: 'How the simulator thinks' });
    let onboarding: Onboarding | null = null;
    root.append(
      h('div', { class: 'shell-bar' }, h('div', { class: 'shell-logo' }, 'GPU', h('span', null, 'RACE')), nav, hud, helpBtn, next, menu),
      h('div', { class: 'shell-sub' }, subLeft, chipHost),
      screen,
    );

    const drawHud = () => {
      const s = game.store.get();
      hud.replaceChildren(
        h('span', null, s.companyName),
        h('span', null, h('b', null, monthLabel(s.month))),
        h('span', null, h('b', { class: s.cash < 0 ? 'neg' : '' }, money(s.cash))),
        h('span', null, 'Rep ', h('b', null, s.reputation.toFixed(0))),
      );
      next.disabled = s.gameOver;
    };

    const app: App = {
      store: game.store,
      actions: game.actions,
      tech: TECH,
      evalContext: game.evalContext,
      navigate(id, params) {
        cleanup?.();
        cleanup = null;
        current = id;
        nav.select(id, true);
        screen.replaceChildren();
        const host = h('div');
        screen.append(host);
        switch (id) {
          case 'design':
            cleanup = mountDesignScreen(host, app, params);
            break;
          case 'lab':
            cleanup = mountLabScreen(host, app);
            break;
          case 'research':
            cleanup = mountResearchScreen(host, app);
            break;
          case 'company':
            cleanup = mountCompanyScreen(host, app, params);
            break;
          case 'market':
            cleanup = mountMarketScreen(host, app);
            break;
          case 'records':
            cleanup = mountRecordsScreen(host, app);
            break;
        }
      },
    };
    unsubscribe = game.store.subscribe(drawHud);
    drawHud();

    onboarding = mountOnboarding(app);
    subLeft.append(onboarding.el);
    extras.push(() => onboarding?.dispose());
    extras.push(
      mountFeedback(app, {
        chipHost,
        next,
        recordsTab: (nav.children[SCREENS.findIndex((x) => x.id === 'records')] as HTMLElement | undefined) ?? null,
        // Space pans the die in the design editor, so hold-Space fast-forward is off there.
        spaceDisabled: () => current === 'design',
        onNewGame: () => {
          game.actions.newGame(game.store.get().companyName);
          current = 'design';
          showGame();
        },
      }),
    );
    app.navigate(current);
  };

  showTitle();
}

/**
 * App shell. The walkable company is the main view and the only navigation: stations in
 * the world open focused, full-screen workstation interfaces and Esc returns to the office.
 * There is no global menu or tab bar.
 */
import { createGame, monthLabel } from '../game/game';
import { loadFromStorage } from '../game/save';
import { TECH } from '../sim/catalog';
import { mountWorld } from '../world/engine';
import { OFFICE } from '../world/map';
import { employeeSays } from '../world/dialogue';
import type { StationId, WorldHandle } from '../world/types';
import type { App, ScreenId } from './app';
import { mountBenchScreen } from './bench';
import { mountCompanyScreen } from './company';
import { mountDesignScreen } from './editor';
import { mountFeedback } from './feedback';
import { mountHandbookOverlay, mountHandbookScreen, setHandbookOpener } from './handbook';
import { button, h, modal, panel, toast } from './kit/kit';
import { mountMarketScreen } from './market';
import { mountOnboarding, type Onboarding } from './onboarding';
import { mountRecordsScreen } from './records';
import { mountResearchScreen } from './research';
import { mountSoftwareScreen } from './software';
import './shell.css';

interface StationView {
  title: string;
  /** Activities at this station. More than one shows a small switch inside the station. */
  views: { label: string; mount(host: HTMLElement, app: App, params?: { designId?: string }): () => void }[];
}

function money(v: number): string {
  const a = Math.abs(v);
  const s = a >= 1e9 ? `${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(2)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(0)}K` : a.toFixed(0);
  return `${v < 0 ? '-' : ''}$${s}`;
}

/** Where the old screen ids live now. */
const SCREEN_STATION: Record<ScreenId, { station: StationId; view: number }> = {
  design: { station: 'architecture', view: 0 },
  lab: { station: 'testing', view: 0 },
  research: { station: 'research', view: 0 },
  company: { station: 'executive', view: 0 },
  market: { station: 'conference', view: 0 },
  records: { station: 'conference', view: 1 },
};

const STATION_NAMES: Partial<Record<StationId, string>> = {
  architecture: 'Architecture lab',
  testing: 'Testing lab',
  research: 'Research lab',
  executive: 'Executive office',
  conference: 'Conference room',
  software: 'Software desk',
  handbook: 'Engineering handbook',
};

export function startApp(root: HTMLElement): void {
  root.classList.add('px-root');
  const saved = loadFromStorage('auto');
  const game = createGame(TECH, saved.ok ? saved.state : undefined);
  let teardown: Array<() => void> = [];

  const teardownGame = () => {
    for (const fn of teardown.reverse()) fn();
    teardown = [];
  };

  const showTitle = () => {
    teardownGame();
    root.replaceChildren();
    const name = h('input', { type: 'text', placeholder: 'Company name', maxLength: 28, value: '' });
    const start = () => {
      // Bench history belongs to one company; a new one starts with an empty log.
      try {
        localStorage.removeItem('silicon-dominion:bench');
      } catch {
        /* storage unavailable: nothing to clear */
      }
      game.actions.newGame(name.value || 'Untitled Silicon');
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
        h('h1', null, 'SILICON ', h('span', null, 'DOMINION')),
        h(
          'p',
          null,
          'January 1998. A rented office, a handful of engineers and one reference design. Walk the floor, design a graphics processor, put it on the test bench and find out what it can really do.',
        ),
        name,
        h('div', { class: 'px-row' }, actions),
        h('p', { class: 'title-keys' }, 'Move with WASD or the arrow keys. E to use what is in front of you. Esc to step back.'),
      ),
    );
    card.classList.add('title-card');
    root.append(h('div', { class: 'title' }, card));
    name.focus();
  };

  const showGame = () => {
    teardownGame();
    root.replaceChildren();

    const worldHost = h('div', { class: 'world-host' });
    const hudLeft = h('div', { class: 'hud-left' });
    const hudRight = h('div', { class: 'hud-right' });
    const chipHost = h('div', { class: 'shell-chip' });
    const stationLayer = h('div', { class: 'station-layer', hidden: true });
    const talkLayer = h('div', { class: 'talk-layer', hidden: true });
    root.append(h('div', { class: 'game' }, worldHost, h('div', { class: 'hud' }, hudLeft, hudRight), talkLayer, stationLayer));

    let world: WorldHandle | null = null;
    let benchRunning = false;
    let openStation: StationId | null = null;
    let closeStation: (() => void) | null = null;
    let onboarding: Onboarding | null = null;
    /** Entry to open the handbook station at, when it is reached through a link. */
    let handbookKey: string | null = null;

    const stations: Partial<Record<StationId, StationView>> = {
      architecture: { title: 'Architecture workstation', views: [{ label: 'Designer', mount: (host, a, p) => mountDesignScreen(host, a, p) }] },
      testing: {
        title: 'Computational test bench',
        views: [
          {
            label: 'Bench',
            mount: (host, a) =>
              mountBenchScreen(host, a, {
                onRunning: (r) => {
                  benchRunning = r;
                },
                onClose: () => closeStation?.(),
              }),
          },
        ],
      },
      research: { title: 'Research terminal', views: [{ label: 'Research', mount: (host, a) => mountResearchScreen(host, a) }] },
      executive: { title: 'Executive desk', views: [{ label: 'Company', mount: (host, a, p) => mountCompanyScreen(host, a, p) }] },
      conference: {
        title: 'Conference room',
        views: [
          { label: 'Market review', mount: (host, a) => mountMarketScreen(host, a) },
          { label: 'Industry records', mount: (host, a) => mountRecordsScreen(host, a) },
        ],
      },
      software: { title: 'Software desk', views: [{ label: 'Drivers', mount: (host, a) => mountSoftwareScreen(host, a) }] },
      handbook: { title: 'Engineering handbook', views: [{ label: 'Handbook', mount: (host, a) => mountHandbookScreen(host, a, handbookKey ? { key: handbookKey } : undefined) }] },
    };

    const enter = (station: StationId, view = 0, params?: { designId?: string }) => {
      const def = stations[station];
      if (!def) {
        modal(
          station === 'fab' ? 'Manufacturing wing' : 'Hardware lab',
          h('p', null, 'The company does not have this space yet. For now silicon is built by outside foundries, arranged from the executive desk.'),
        );
        return;
      }
      closeStation?.();
      world?.pause();
      openStation = station;
      let cleanup: (() => void) | null = null;
      const body = h('div', { class: 'station-body' });
      const switcher = h('div', { class: 'station-views' });
      const show = (index: number, p?: { designId?: string }) => {
        cleanup?.();
        body.replaceChildren();
        const host = h('div');
        body.append(host);
        cleanup = def.views[index].mount(host, app, p);
        [...switcher.children].forEach((c, i) => c.classList.toggle('on', i === index));
      };
      if (def.views.length > 1) {
        def.views.forEach((v, i) => switcher.append(button(v.label, () => show(i), { variant: 'ghost' })));
      }
      const back = button('Back to the office', () => closeStation?.(), { variant: 'ghost', title: 'Esc' });
      stationLayer.replaceChildren(
        h('div', { class: 'station-bar' }, h('div', { class: 'station-title' }, def.title), switcher, h('div', { class: 'station-spacer' }), back),
        body,
      );
      stationLayer.hidden = false;
      closeStation = () => {
        cleanup?.();
        cleanup = null;
        stationLayer.hidden = true;
        stationLayer.replaceChildren();
        openStation = null;
        closeStation = null;
        benchRunning = false;
        world?.resume();
        drawHud();
      };
      show(Math.min(view, def.views.length - 1), params);
    };

    const app: App = {
      store: game.store,
      actions: game.actions,
      tech: TECH,
      evalContext: game.evalContext,
      navigate(id, params) {
        const target = SCREEN_STATION[id];
        // Leaving for another station also puts the handbook overlay away.
        closeHandbook?.();
        enter(target.station, target.view, params);
      },
    };

    // Conversation with an employee: a small panel at the bottom, dismissed by any key.
    let talkOpen = false;
    const closeTalk = () => {
      if (!talkOpen) return;
      talkOpen = false;
      talkLayer.hidden = true;
      world?.resume();
    };
    const talk = (name: string, role: string, lines: string[]) => {
      world?.pause();
      talkOpen = true;
      talkLayer.replaceChildren(
        h(
          'div',
          { class: 'talk' },
          h('div', { class: 'talk-who' }, name, h('span', null, role)),
          ...lines.map((l) => h('p', null, l)),
          h('div', { class: 'talk-hint' }, 'Press E or Esc'),
        ),
      );
      talkLayer.hidden = false;
    };

    // "?" links anywhere open the handbook. From inside a station it comes up as an overlay
    // and closing it returns to what the player was doing; from the office it is the station.
    const handbookLayer = h('div', { class: 'handbook-layer', hidden: true });
    stationLayer.after(handbookLayer);
    let closeHandbook: (() => void) | null = null;
    setHandbookOpener((key) => {
      if (!openStation) {
        handbookKey = key;
        enter('handbook');
        handbookKey = null;
        return;
      }
      closeHandbook?.();
      handbookLayer.hidden = false;
      const off = mountHandbookOverlay(handbookLayer, app, key, () => closeHandbook?.());
      closeHandbook = () => {
        off();
        handbookLayer.hidden = true;
        handbookLayer.replaceChildren();
        closeHandbook = null;
      };
    });
    teardown.push(() => {
      closeHandbook?.();
      setHandbookOpener(null);
    });

    world = mountWorld(worldHost, OFFICE, {
      onInteract: (station) => enter(station),
      onTalk: (npc) => {
        const said = employeeSays(npc, game.store.get(), app);
        talk(npc.name, said.role, said.lines);
      },
      activity: () => ({ benchRunning, attention: [] }),
    });
    teardown.push(() => world?.destroy());

    const onKey = (e: KeyboardEvent) => {
      if (talkOpen && (e.key === 'Escape' || e.key === 'e' || e.key === 'E' || e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        closeTalk();
        return;
      }
      if (e.key !== 'Escape' || !openStation || e.defaultPrevented) return;
      // A dialog inside the station gets Esc first, then the handbook overlay, then the station.
      if (document.querySelector('.px-modal-backdrop')) return;
      if (closeHandbook) {
        closeHandbook();
        return;
      }
      closeStation?.();
    };
    window.addEventListener('keydown', onKey);
    talkLayer.addEventListener('click', closeTalk);
    teardown.push(() => window.removeEventListener('keydown', onKey));
    teardown.push(() => closeStation?.());

    // Minimal HUD: date, cash, where to go next, and a few conveniences.
    const next = button(
      'Next month',
      () => {
        const r = game.actions.advanceMonth();
        if (!r.ok && r.message) toast(r.message, 'bad');
      },
      { variant: 'primary', title: 'Advance the calendar by one month (hold to fast-forward)' },
    );
    const travel = h('select', { class: 'px-select hud-travel', title: 'Walk straight to a place you have already used' });
    travel.addEventListener('change', () => {
      const v = travel.value as StationId | '';
      travel.value = '';
      if (v && !openStation) world?.travel(v);
      travel.blur();
    });
    const dateEl = h('b');
    const cashEl = h('b');
    hudLeft.append(h('div', { class: 'hud-stats' }, h('span', { class: 'hud-company' }), dateEl, cashEl));
    hudRight.append(
      travel,
      button('?', () => enter('handbook'), { variant: 'ghost', title: 'Engineering handbook: how a GPU works, how to build one, and what every part does' }),
      h('div', { class: 'hud-next' }, next, chipHost),
      button('Menu', showTitle, { variant: 'ghost', title: 'Back to the title screen (the game saves itself each month)' }),
    );

    const drawHud = () => {
      const s = game.store.get();
      (hudLeft.querySelector('.hud-company') as HTMLElement).textContent = s.companyName;
      dateEl.textContent = monthLabel(s.month);
      cashEl.textContent = money(s.cash);
      cashEl.className = s.cash < 0 ? 'neg' : '';
      next.disabled = s.gameOver;
      const seen = world?.visited() ?? [];
      const want = seen.filter((id) => STATION_NAMES[id]);
      if (travel.options.length !== want.length + 1) {
        travel.replaceChildren(
          h('option', { value: '' }, 'Go to…'),
          ...want.map((id) => h('option', { value: id }, STATION_NAMES[id] ?? id)),
        );
        travel.hidden = want.length === 0;
      }
    };
    teardown.push(game.store.subscribe(drawHud));
    drawHud();

    onboarding = mountOnboarding(app);
    hudLeft.append(onboarding.el);
    teardown.push(() => onboarding?.dispose());
    teardown.push(
      mountFeedback(app, {
        chipHost,
        next,
        recordsTab: null,
        // Space belongs to the world and the editor; fast-forward is by holding the button.
        spaceDisabled: () => true,
        onNewGame: () => {
          game.actions.newGame(game.store.get().companyName);
          showGame();
        },
      }),
    );
  };

  showTitle();
}

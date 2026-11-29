/**
 * The handbook reader: a sidebar (search, chapters with read ticks, reference groups) and a
 * reading pane with breadcrumb and Back/Forward history. Used both as a station screen and as
 * an overlay on top of another station.
 */
import { CHAPTERS, entriesByGroup, resolve, search, type Hit, type Key } from '../../handbook';
import type { App } from '../app';
import { button, h } from '../kit/kit';
import { LiveData } from './live';
import { GROUP_PREFIX, INDEX_KEY, READING_ORDER, knownKey, pageKey, renderView, type RCtx } from './render';
import './handbook.css';

const STORE = 'silicon-dominion:handbook';

interface Saved {
  last?: string;
  read?: string[];
  /** Reference groups the reader opened or closed in the sidebar. */
  open?: Record<string, boolean>;
}

function load(): Saved {
  try {
    const raw = localStorage.getItem(STORE);
    const v = raw ? (JSON.parse(raw) as Saved) : {};
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function store(s: Saved) {
  try {
    localStorage.setItem(STORE, JSON.stringify(s));
  } catch {
    /* storage unavailable: the reader still works, it just forgets */
  }
}

/** Groups with many generated items start collapsed. */
const COLLAPSED_BY_DEFAULT = (group: string, count: number) => group === 'Technologies' || count > 16;

export interface ReaderOpts {
  initial?: Key;
  /** Shown as a Close button in the top bar; Esc also calls it. */
  onClose?: () => void;
}

const isEditable = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');

export function mountReader(host: HTMLElement, app: App, opts: ReaderOpts = {}): () => void {
  const saved = load();
  const read = new Set<string>(Array.isArray(saved.read) ? saved.read : []);
  const openGroups: Record<string, boolean> = saved.open && typeof saved.open === 'object' ? { ...saved.open } : {};
  const live = new LiveData(app);
  const persist = (last?: string) => {
    const s = load();
    store({ ...s, last: last ?? s.last, read: [...read], open: openGroups });
  };

  // ---- DOM ----------------------------------------------------------------------------
  const searchInput = h('input', {
    class: 'hb-input hb-search', type: 'search', placeholder: 'Search the handbook', 'aria-label': 'Search the handbook',
    autocomplete: 'off', spellcheck: false,
  }) as HTMLInputElement;
  const searchKbd = h('kbd', { class: 'hb-kbd', title: 'Press / to search' }, '/');
  const nav = h('nav', { class: 'hb-nav', 'aria-label': 'Handbook contents' });
  const side = h('aside', { class: 'hb-side' }, h('div', { class: 'hb-side-head' }, h('div', { class: 'hb-brand' }, 'Engineering handbook'), h('div', { class: 'hb-search-wrap' }, searchInput, searchKbd)), nav);

  const backBtn = button('< Back', () => back(), { variant: 'ghost', title: 'Back (Alt+Left)' });
  const fwdBtn = button('Forward >', () => forward(), { variant: 'ghost', title: 'Forward (Alt+Right)' });
  const crumbs = h('div', { class: 'hb-crumbs', 'aria-label': 'You are here' });
  const closeBtn = opts.onClose ? button('Close', () => opts.onClose?.(), { variant: 'ghost', title: 'Close the handbook (Esc)' }) : null;
  const top = h('div', { class: 'hb-top' }, backBtn, fwdBtn, crumbs, h('div', { class: 'hb-spacer' }), closeBtn);
  const view = h('div', { class: 'hb-view' });
  const pane = h('div', { class: 'hb-pane', tabIndex: -1 }, view);
  const main = h('main', { class: 'hb-main' }, top, pane);
  const root = h('div', { class: 'hb px-root' }, side, main);
  host.replaceChildren(root);

  // ---- state ----------------------------------------------------------------------------
  const hist: { key: Key; scroll: number }[] = [];
  let at = -1;
  let current: Key = '';
  let viewCleanups: Array<() => void> = [];
  const indexState = { filter: '' };
  let disposed = false;

  const rc: RCtx = {
    app,
    live,
    go: (k) => go(k),
    own: (fn) => viewCleanups.push(fn),
    isRead: (k) => read.has(k),
    beforeLeave: () => opts.onClose?.(),
  };

  const markRead = (k: Key) => {
    if (!k.startsWith('page:') || read.has(k)) return;
    read.add(k);
    persist();
    drawNav();
  };

  // ---- sidebar --------------------------------------------------------------------------
  let hits: Hit[] = [];
  let hitAt = 0;

  const navItem = (key: Key, label: string, extra?: HTMLElement | null, cls = '') =>
    h('button', { class: `hb-nav-item${cls}${key === current ? ' hb-on' : ''}`, type: 'button', dataset: { key }, onclick: () => go(key), 'aria-current': key === current ? 'page' : null }, extra ?? null, h('span', { class: 'hb-nav-t' }, label));

  const drawTree = () => {
    const kids: HTMLElement[] = [h('div', { class: 'hb-nav-sec' }, 'Read in order')];
    CHAPTERS.forEach((c, ci) => {
      const done = c.pages.filter((p) => read.has(pageKey(c, p))).length;
      kids.push(h('button', { class: `hb-nav-ch${current === `chapter:${c.id}` ? ' hb-on' : ''}`, type: 'button', dataset: { key: `chapter:${c.id}` }, onclick: () => go(`chapter:${c.id}`) },
        h('span', { class: 'hb-nav-chn' }, String(ci + 1)), h('span', { class: 'hb-nav-t' }, c.title), h('span', { class: 'hb-nav-count' }, `${done}/${c.pages.length}`)));
      kids.push(h('div', { class: 'hb-nav-pages' }, ...c.pages.map((p) => {
        const k = pageKey(c, p);
        return navItem(k, p.title, h('span', { class: `hb-tick${read.has(k) ? ' hb-read' : ''}`, title: read.has(k) ? 'Read' : 'Not read yet' }), read.has(k) ? ' hb-was-read' : '');
      })));
    });
    kids.push(h('div', { class: 'hb-nav-sec' }, 'Reference'));
    kids.push(navItem(INDEX_KEY, 'A to Z index', h('span', { class: 'hb-nav-glyph' }, 'AZ')));
    const groups = entriesByGroup();
    if (!groups.length) kids.push(h('p', { class: 'hb-nav-empty' }, 'Reference entries are still being written.'));
    for (const g of groups) {
      const curEntry = resolve(current);
      const holdsCurrent = curEntry?.type === 'entry' && curEntry.entry.group === g.group;
      const isOpen = openGroups[g.group] ?? !COLLAPSED_BY_DEFAULT(g.group, g.entries.length);
      const shown = isOpen || holdsCurrent;
      const head = h('div', { class: `hb-nav-group${shown ? ' hb-open' : ''}` },
        h('button', { class: 'hb-nav-caret', type: 'button', 'aria-expanded': String(shown), title: shown ? 'Collapse' : 'Expand', onclick: () => {
          openGroups[g.group] = !shown;
          persist();
          drawNav();
        } }, h('span', { class: 'hb-caret' })),
        h('button', { class: `hb-nav-gname${current === GROUP_PREFIX + g.group ? ' hb-on' : ''}`, type: 'button', dataset: { key: GROUP_PREFIX + g.group }, onclick: () => go(GROUP_PREFIX + g.group) }, g.group, h('span', { class: 'hb-nav-count' }, String(g.entries.length))));
      kids.push(head);
      if (shown) kids.push(h('div', { class: 'hb-nav-entries' }, ...g.entries.map((e) => navItem(e.key, e.title))));
    }
    return kids;
  };

  const drawResults = () => {
    if (!hits.length) return [h('p', { class: 'hb-nav-empty' }, `Nothing found for "${searchInput.value.trim()}".`)];
    return [
      h('div', { class: 'hb-nav-sec' }, `${hits.length} result${hits.length === 1 ? '' : 's'}`),
      h('ul', { class: 'hb-results', role: 'listbox', 'aria-label': 'Search results' }, ...hits.map((hit, i) =>
        h('li', null, h('button', {
          class: `hb-result${i === hitAt ? ' hb-active' : ''}${hit.key === current ? ' hb-on' : ''}`, type: 'button', role: 'option', 'aria-selected': String(i === hitAt), dataset: { key: hit.key },
          onclick: () => go(hit.key), onmouseenter: () => { hitAt = i; markActive(); },
        }, h('b', null, hit.title), h('small', null, hit.where), h('span', null, hit.snippet))))),
    ];
  };

  const markActive = () => {
    nav.querySelectorAll('.hb-result').forEach((el, i) => {
      el.classList.toggle('hb-active', i === hitAt);
      el.setAttribute('aria-selected', String(i === hitAt));
    });
  };

  const drawNav = () => {
    if (disposed) return;
    const scroll = nav.scrollTop;
    const q = searchInput.value.trim();
    nav.replaceChildren(...(q ? drawResults() : drawTree()));
    nav.scrollTop = scroll;
  };

  const revealActive = () => {
    const el = nav.querySelector<HTMLElement>('.hb-on');
    if (!el) return;
    const nr = nav.getBoundingClientRect(), er = el.getBoundingClientRect();
    if (er.top < nr.top + 8 || er.bottom > nr.bottom - 8) nav.scrollTop += er.top - nr.top - nr.height / 3;
  };

  const runSearch = () => {
    const q = searchInput.value.trim();
    hits = q ? search(q, 40) : [];
    hitAt = 0;
    drawNav();
    if (!q) revealActive();
  };

  searchInput.addEventListener('input', runSearch);
  searchInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') e.stopPropagation(); // the world and the editor must not see typing
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!hits.length) return;
      e.preventDefault();
      hitAt = (hitAt + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length;
      markActive();
      nav.querySelectorAll<HTMLElement>('.hb-result')[hitAt]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const hit = hits[hitAt] ?? hits[0];
      if (hit) go(hit.key);
    } else if (e.key === 'Escape') {
      if (searchInput.value) {
        e.preventDefault();
        searchInput.value = '';
        runSearch();
      } else {
        // an empty box gives Esc back to the shell / overlay, which closes as usual
        searchInput.blur();
      }
    }
  });

  // ---- navigation -----------------------------------------------------------------------
  const show = (key: Key, scroll = 0) => {
    for (const fn of viewCleanups) fn();
    viewCleanups = [];
    current = key;
    let v;
    try {
      v = renderView(key, rc, indexState, (f) => { indexState.filter = f; });
    } catch (err) {
      console.error('handbook: could not render', key, err);
      v = { el: h('article', { class: 'hb-article' }, h('p', { class: 'hb-missing' }, 'This page could not be shown.')), title: '', crumbs: [{ label: 'Handbook' }] };
    }
    view.replaceChildren(v.el);
    crumbs.replaceChildren(...v.crumbs.flatMap((c, i) => [
      ...(i ? [h('span', { class: 'hb-crumb-sep', 'aria-hidden': 'true' }, '/')] : []),
      c.key && i < v.crumbs.length - 1 ? h('button', { class: 'hb-crumb-link', type: 'button', onclick: () => go(c.key!) }, c.label)
        : h('span', { class: i === v.crumbs.length - 1 ? 'hb-crumb-here' : 'hb-crumb' }, c.label),
    ]));
    backBtn.disabled = at <= 0;
    fwdBtn.disabled = at >= hist.length - 1;
    pane.scrollTop = scroll;
    if (knownKey(key)) persist(key);
    drawNav();
    revealActive();
    // a page that fits without scrolling counts as read once shown
    requestAnimationFrame(() => {
      if (!disposed && current === key && pane.scrollHeight <= pane.clientHeight + 24) markRead(key);
    });
  };

  function go(key: Key) {
    if (disposed) return;
    if (key === current) {
      pane.scrollTop = 0;
      return;
    }
    // finishing a page with Next marks it read
    const i = READING_ORDER.findIndex((r) => r.key === current);
    if (i >= 0 && (READING_ORDER[i + 1]?.key === key || (i === READING_ORDER.length - 1 && key === INDEX_KEY))) markRead(current);
    if (at >= 0) hist[at]!.scroll = pane.scrollTop;
    hist.splice(at + 1);
    hist.push({ key, scroll: 0 });
    if (hist.length > 100) hist.shift();
    at = hist.length - 1;
    show(key);
    pane.focus({ preventScroll: true });
  }

  function back() {
    if (at <= 0) return;
    hist[at]!.scroll = pane.scrollTop;
    at--;
    show(hist[at]!.key, hist[at]!.scroll);
  }

  function forward() {
    if (at >= hist.length - 1) return;
    hist[at]!.scroll = pane.scrollTop;
    at++;
    show(hist[at]!.key, hist[at]!.scroll);
  }

  const onScroll = () => {
    if (pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 40) markRead(current);
  };
  pane.addEventListener('scroll', onScroll, { passive: true });

  // ---- keyboard -------------------------------------------------------------------------
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !root.isConnected) return;
    if (document.querySelector('.px-modal-backdrop')) return;
    if (e.key === '/' && !isEditable(e.target) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    } else if (e.altKey && e.key === 'ArrowLeft') {
      e.preventDefault();
      back();
    } else if (e.altKey && e.key === 'ArrowRight') {
      e.preventDefault();
      forward();
    }
  };
  // In an overlay, Esc closes the handbook before the station underneath sees it.
  const onEsc = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !opts.onClose || !root.isConnected) return;
    if (document.querySelector('.px-modal-backdrop')) return;
    if (document.activeElement === searchInput && searchInput.value) return;
    e.preventDefault();
    e.stopPropagation();
    opts.onClose();
  };
  window.addEventListener('keydown', onKey);
  if (opts.onClose) window.addEventListener('keydown', onEsc, true);

  // ---- start ----------------------------------------------------------------------------
  const first = opts.initial && opts.initial.trim() ? opts.initial : saved.last && knownKey(saved.last) ? saved.last : `chapter:${CHAPTERS[0]!.id}`;
  go(first);

  return () => {
    disposed = true;
    for (const fn of viewCleanups) fn();
    viewCleanups = [];
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('keydown', onEsc, true);
    pane.removeEventListener('scroll', onScroll);
    root.remove();
  };
}

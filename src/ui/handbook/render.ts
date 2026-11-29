/**
 * Handbook views: chapter landings, chapter pages, reference entries, group lists, the A-Z
 * index and the "no entry" message. Pure DOM builders; the reader supplies navigation.
 */
import {
  CHAPTERS, ENTRIES, STAGE_BY_ID, STAGES, entriesByGroup, resolve, titleOf,
  type Body, type Chapter, type Entry, type Group, type Key, type Page,
} from '../../handbook';
import { describeFeature } from '../../game/allowed';
import type { BlockKind } from '../../sim/types';
import type { App } from '../app';
import { fmtPct, fmtTime } from '../bench/format';
import { button, h, table, toast, type Child } from '../kit/kit';
import { diagram } from './diagram';
import { STAGE_WORKLOAD_LABEL, cheapestResearchFor, type LiveData } from './live';

export const INDEX_KEY = 'hb:index';
export const GROUP_PREFIX = 'hb:group:';

export interface RCtx {
  app: App;
  live: LiveData;
  go(key: Key): void;
  /** Register a cleanup that runs when this view is replaced. */
  own(dispose: () => void): void;
  isRead(key: Key): boolean;
  /** Compact rendering for the fallback modal: no stage panel, no prev/next. */
  compact?: boolean;
  /** Called before the reader leaves for the designer. */
  beforeLeave?(): void;
}

export interface Crumb { label: string; key?: Key }
export interface View { el: HTMLElement; title: string; crumbs: Crumb[] }

/** All chapter pages in reading order, with their keys. */
export const READING_ORDER: { key: Key; chapter: Chapter; page: Page; index: number }[] = CHAPTERS.flatMap((chapter) =>
  chapter.pages.map((page, index) => ({ key: `page:${chapter.id}/${page.id}`, chapter, page, index })));

export const pageKey = (c: Chapter, p: Page) => `page:${c.id}/${p.id}`;

// ---------------------------------------------------------------------------
// small pieces

/** Split prose on blank lines into paragraphs. */
function paras(text: string, cls?: string): HTMLElement[] {
  return text.split(/\n\s*\n/).map((t) => t.trim()).filter(Boolean).map((t) => h('p', { class: cls }, t));
}

export function keyChip(key: Key, rc: RCtx): HTMLElement | null {
  const t = resolve(key);
  if (!t) return null;
  const where = t.type === 'entry' ? t.entry.group : t.type === 'page' ? 'Chapter' : 'Chapter';
  return h('button', { class: 'hb-chip', type: 'button', title: where, onclick: () => rc.go(key) }, titleOf(key));
}

function seeAlso(keys: Key[] | undefined, rc: RCtx): HTMLElement | null {
  const chips = (keys ?? []).map((k) => keyChip(k, rc)).filter((c): c is HTMLElement => !!c);
  if (!chips.length) return null;
  return h('nav', { class: 'hb-seealso', 'aria-label': 'See also' }, h('div', { class: 'hb-eyebrow' }, 'See also'), h('div', { class: 'hb-chips' }, chips));
}

function callout(kind: 'note' | 'game' | 'try' | 'live', title: string | null, ...body: Child[]): HTMLElement {
  return h('aside', { class: `hb-callout hb-callout-${kind}` }, title ? h('div', { class: 'hb-callout-title' }, title) : null, ...body);
}

const blockKey = (k: BlockKind) => `block:${k}`;

function figure(stageId: string, rc: RCtx, opts: { highlight?: string[]; routes?: boolean; caption: string; maxWidth?: number; maxHeight?: number }): HTMLElement {
  const st = STAGE_BY_ID[stageId];
  if (!st) return h('p', { class: 'hb-muted' }, `(Diagram "${stageId}" is missing.)`);
  const d = diagram(st.design, rc.app.tech, {
    highlight: opts.highlight,
    routes: opts.routes,
    caption: opts.caption,
    maxWidth: opts.maxWidth ?? (rc.compact ? 420 : 560),
    maxHeight: opts.maxHeight ?? (rc.compact ? 300 : 420),
    onBlock: (k) => rc.go(blockKey(k)),
    canOpen: (k) => !!resolve(blockKey(k)),
  });
  rc.own(d.dispose);
  return d.el;
}

export function renderBody(b: Body, rc: RCtx): HTMLElement {
  switch (b.kind) {
    case 'text': return h('p', null, b.text);
    case 'list': return h('ul', { class: 'hb-list' }, ...b.items.map((i) => h('li', null, i)));
    case 'steps': return h('ol', { class: 'hb-steps' }, ...b.items.map((i, n) => h('li', null, h('span', { class: 'hb-step-n' }, String(n + 1)), h('span', null, i))));
    case 'note': return callout('note', 'Note', h('p', null, b.text));
    case 'table': return h('div', { class: 'hb-table-wrap' }, table(b.head, b.rows));
    case 'diagram': return figure(b.stage, rc, { highlight: b.highlight, routes: b.routes, caption: b.caption });
    default: return h('div');
  }
}

// ---------------------------------------------------------------------------
// stage panel

function savedStageId(rc: RCtx, name: string): string | null {
  try {
    return rc.app.store.get().designs.find((d) => d.design.name === name)?.id ?? null;
  } catch {
    return null;
  }
}

function stagePanel(stageId: string, rc: RCtx): HTMLElement | null {
  const st = STAGE_BY_ID[stageId];
  if (!st) return null;
  const n = STAGES.indexOf(st) + 1;
  const prevId = rc.live.previousStage(stageId);
  const prev = prevId ? STAGE_BY_ID[prevId]! : null;
  const cur = rc.live.stage(stageId);
  const was = prevId ? rc.live.stage(prevId) : null;
  const time = (x: typeof cur) => (x && x.valid ? fmtTime(x.timeSec) : '-');
  const power = (x: typeof cur) => (x && x.valid ? `${x.powerW.toFixed(1)} W` : '-');
  const top = (x: typeof cur) => (x && x.valid && x.top ? h('span', null, x.top.label.replace(/\.$/, ''), ' ', h('b', { class: 'hb-share' }, fmtPct(x.top.share))) : '-');
  const head = ['', ...(prev ? [`Stage ${n - 1}: ${prev.name}`] : []), `Stage ${n}: ${st.name}`];
  const row = (label: string, f: (x: typeof cur) => Child) => [label, ...(prev ? [h('span', { class: 'hb-was' }, f(was))] : []), h('span', { class: 'hb-now' }, f(cur))];
  const rows: Child[][] = [row('Time per run', time), row('Board power', power), row('Biggest loss', top)];
  let gain: HTMLElement | null = null;
  if (cur?.valid && was?.valid && cur.timeSec > 0) {
    const x = was.timeSec / cur.timeSec;
    gain = h('p', { class: 'hb-gain' }, x >= 1.05 ? `${x.toFixed(1)}x faster than the previous stage.` : x <= 0.95 ? `${(1 / x).toFixed(1)}x slower than the previous stage.` : 'About as fast as the previous stage.');
  }
  const existing = savedStageId(rc, st.design.name);
  const open = button('Open this in the designer', () => {
    let id = savedStageId(rc, st.design.name);
    if (!id) {
      const r = rc.app.actions.saveDesign(JSON.parse(JSON.stringify(st.design)));
      if (!r.ok || !r.message) {
        toast(r.message ?? 'Could not save the design.', 'bad');
        return;
      }
      id = r.message;
    }
    rc.beforeLeave?.();
    rc.app.navigate('design', { designId: id });
  }, { variant: 'primary' });
  open.classList.add('hb-open-designer');
  return h('section', { class: 'hb-stage', 'aria-label': `Stage ${n}` },
    h('div', { class: 'hb-stage-head' }, h('span', { class: 'hb-eyebrow' }, `Stage ${n} of ${STAGES.length}`), h('h2', null, st.name)),
    h('div', { class: 'hb-stage-grid' },
      figure(stageId, rc, { caption: st.design.name, maxWidth: 320, maxHeight: 320 }),
      h('div', { class: 'hb-stage-info' },
        h('p', { class: 'hb-adds' }, h('b', null, 'What this stage adds: '), st.adds),
        h('div', { class: 'hb-table-wrap' }, table(head, rows)),
        h('p', { class: 'hb-muted hb-small' }, `Computed live for ${STAGE_WORKLOAD_LABEL}: the run this chapter asks you to try on the test bench.`),
        gain,
        h('div', { class: 'hb-stage-actions' }, open,
          h('span', { class: 'hb-muted hb-small' }, existing ? 'Already in your saved designs; opens that copy.' : 'Saves it as a design you can edit.')))));
}

// ---------------------------------------------------------------------------
// views

function chapterNumber(c: Chapter): number {
  return CHAPTERS.indexOf(c) + 1;
}

function chapterView(c: Chapter, rc: RCtx): View {
  const done = c.pages.filter((p) => rc.isRead(pageKey(c, p))).length;
  const firstUnread = c.pages.find((p) => !rc.isRead(pageKey(c, p))) ?? c.pages[0]!;
  const el = h('article', { class: 'hb-article' },
    h('div', { class: 'hb-eyebrow' }, `Chapter ${chapterNumber(c)} · ${c.pages.length} pages`),
    h('h1', null, c.title),
    h('p', { class: 'hb-lede' }, c.intro),
    h('ol', { class: 'hb-toc' }, ...c.pages.map((p, i) => h('li', null,
      h('button', { class: `hb-toc-item${rc.isRead(pageKey(c, p)) ? ' hb-read' : ''}`, type: 'button', onclick: () => rc.go(pageKey(c, p)) },
        h('span', { class: 'hb-toc-n' }, String(i + 1)), h('span', { class: 'hb-toc-t' }, p.title), h('span', { class: 'hb-tick', 'aria-label': rc.isRead(pageKey(c, p)) ? 'read' : 'not read' }))))),
    h('div', { class: 'hb-actions' }, button(done === 0 ? 'Start reading' : done === c.pages.length ? 'Read it again' : 'Continue reading', () => rc.go(pageKey(c, done === c.pages.length ? c.pages[0]! : firstUnread)), { variant: 'primary' }),
      h('span', { class: 'hb-muted' }, `${done} of ${c.pages.length} read`)),
  );
  return { el, title: c.title, crumbs: [{ label: 'Handbook' }, { label: c.title }] };
}

function pageView(c: Chapter, p: Page, index: number, rc: RCtx): View {
  const at = READING_ORDER.findIndex((r) => r.chapter === c && r.page === p);
  const prev = READING_ORDER[at - 1];
  const next = READING_ORDER[at + 1];
  const nav = rc.compact ? null : h('nav', { class: 'hb-pager' },
    prev ? h('button', { class: 'hb-pager-btn', type: 'button', onclick: () => rc.go(prev.key) }, h('small', null, 'Previous'), h('span', null, prev.page.title))
      : h('button', { class: 'hb-pager-btn', type: 'button', onclick: () => rc.go(`chapter:${c.id}`) }, h('small', null, 'Back to'), h('span', null, 'Chapter contents')),
    h('span', { class: 'hb-pager-at' }, `Page ${index + 1} of ${c.pages.length}`),
    next ? h('button', { class: 'hb-pager-btn hb-next', type: 'button', dataset: { next: '1' }, onclick: () => rc.go(next.key) }, h('small', null, next.chapter === c ? 'Next' : `Next chapter`), h('span', null, next.page.title))
      : h('button', { class: 'hb-pager-btn hb-next', type: 'button', dataset: { next: '1' }, onclick: () => rc.go(INDEX_KEY) }, h('small', null, 'Finished'), h('span', null, 'Browse the reference')),
  );
  const el = h('article', { class: 'hb-article' },
    h('div', { class: 'hb-eyebrow' }, `Chapter ${chapterNumber(c)} · ${c.title} · Page ${index + 1} of ${c.pages.length}`),
    h('h1', null, p.title),
    ...p.body.map((b) => renderBody(b, rc)),
    p.stage && !rc.compact ? stagePanel(p.stage, rc) : null,
    p.inGame ? callout('game', 'See it in the game', h('p', null, p.inGame)) : null,
    seeAlso(p.seeAlso, rc),
    nav,
  );
  return { el, title: p.title, crumbs: [{ label: 'Handbook' }, { label: c.title, key: `chapter:${c.id}` }, { label: p.title }] };
}

function entryView(e: Entry, rc: RCtx): View {
  const sec = (title: string, text: string | undefined) => (text && text.trim() ? h('section', { class: 'hb-sec' }, h('h2', null, title), ...paras(text)) : null);
  const params = e.params?.length
    ? h('section', { class: 'hb-sec' }, h('h2', null, 'Parameters'),
      h('div', { class: 'hb-table-wrap' }, table(['Setting', 'Range', 'Turning it up buys', 'and costs'], e.params.map((p) => [h('b', null, p.name), p.range, p.gain, p.cost]))))
    : null;
  let liveLines: string[] = [];
  if (e.live && !rc.compact) {
    try {
      const ctx = rc.live.context();
      if (ctx.design && ctx.report) liveLines = e.live(ctx).filter((s) => typeof s === 'string' && s.trim());
    } catch {
      liveLines = [];
    }
  }
  const lctx = liveLines.length ? rc.live.context() : null;
  const live = lctx && liveLines.length
    ? callout('live', 'In your design', h('p', { class: 'hb-small hb-muted' }, `${lctx.design?.name ?? 'Your design'} on ${lctx.benchmark}`), ...liveLines.map((l) => h('p', null, l)))
    : null;
  const needs = e.needs?.length
    ? h('section', { class: 'hb-sec' }, h('h2', null, 'Needs research'),
      h('ul', { class: 'hb-needs' }, ...e.needs.map((f) => {
        const ok = rc.live.allowed(f);
        const r = ok ? null : cheapestResearchFor(f);
        return h('li', { class: ok ? 'hb-ok' : 'hb-locked' },
          h('span', { class: 'hb-need-mark' }, ok ? 'Unlocked' : 'Locked'),
          h('span', null, describeFeature(f), ok ? null : h('span', { class: 'hb-muted' }, r ? ` · research "${r.name}" (${r.cost} points)` : ' · not on the research tree')));
      })))
    : null;
  const ill = e.illustrate ? figure(e.illustrate.stage, rc, { highlight: e.illustrate.highlight, caption: `Outlined in gold: ${e.illustrate.highlight.join(', ')} in the handbook's "${STAGE_BY_ID[e.illustrate.stage]?.name ?? e.illustrate.stage}" design. Click any block to read about it.` }) : null;
  const el = h('article', { class: 'hb-article hb-entry' },
    h('div', { class: 'hb-eyebrow' }, rc.compact ? e.group : h('button', { class: 'hb-crumb-link', type: 'button', onclick: () => rc.go(GROUP_PREFIX + e.group) }, e.group)),
    h('h1', null, e.title),
    h('p', { class: 'hb-lede' }, e.summary),
    ill,
    sec('What it is', e.what),
    sec('What it does', e.does),
    sec('What it costs', e.costs),
    sec('What limits it', e.limits),
    params,
    e.tryThis ? callout('try', 'Try this', ...paras(e.tryThis)) : null,
    live,
    needs,
    seeAlso(e.seeAlso, rc),
  );
  return { el, title: e.title, crumbs: [{ label: 'Handbook' }, { label: 'Reference', key: INDEX_KEY }, { label: e.group, key: GROUP_PREFIX + e.group }, { label: e.title }] };
}

function groupView(group: string, rc: RCtx): View {
  const g = entriesByGroup().find((x) => x.group === group);
  const el = h('article', { class: 'hb-article' },
    h('div', { class: 'hb-eyebrow' }, 'Reference'),
    h('h1', null, group),
    g ? h('ul', { class: 'hb-entrylist' }, ...g.entries.map((e) => h('li', null,
      h('button', { class: 'hb-entry-item', type: 'button', onclick: () => rc.go(e.key) }, h('b', null, e.title), h('span', null, e.summary)))))
      : h('p', { class: 'hb-muted' }, 'No entries in this group yet.'),
  );
  return { el, title: group, crumbs: [{ label: 'Handbook' }, { label: 'Reference', key: INDEX_KEY }, { label: group }] };
}

interface IndexItem { key: Key; title: string; where: string; summary: string }

function indexItems(): IndexItem[] {
  const items: IndexItem[] = ENTRIES.map((e) => ({ key: e.key, title: e.title, where: e.group, summary: e.summary }));
  for (const r of READING_ORDER) items.push({ key: r.key, title: r.page.title, where: `${r.chapter.title}, page ${r.index + 1}`, summary: '' });
  for (const c of CHAPTERS) items.push({ key: `chapter:${c.id}`, title: c.title, where: 'Chapter', summary: c.intro });
  return items.sort((a, b) => sortTitle(a.title).localeCompare(sortTitle(b.title)));
}

/** Sort "Stage 1: ..." and leading articles sensibly. */
function sortTitle(t: string): string {
  return t.replace(/^(the|a|an)\s+/i, '').replace(/^["']/, '').toLowerCase();
}

function letterOf(t: string): string {
  const c = sortTitle(t).charAt(0).toUpperCase();
  return /[A-Z]/.test(c) ? c : '#';
}

function indexView(rc: RCtx, state: { filter: string }, onFilter: (f: string) => void): View {
  const all = indexItems();
  const list = h('div', { class: 'hb-az' });
  const letters = h('nav', { class: 'hb-az-letters', 'aria-label': 'Letters' });
  const input = h('input', { class: 'hb-input hb-az-filter', type: 'search', placeholder: 'Filter the index', value: state.filter, 'aria-label': 'Filter the index' }) as HTMLInputElement;
  const count = h('span', { class: 'hb-muted hb-small' });
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const shown = q ? all.filter((i) => i.title.toLowerCase().includes(q) || i.summary.toLowerCase().includes(q) || i.where.toLowerCase().includes(q)) : all;
    count.textContent = `${shown.length} of ${all.length}`;
    const by = new Map<string, IndexItem[]>();
    for (const i of shown) {
      const l = letterOf(i.title);
      if (!by.has(l)) by.set(l, []);
      by.get(l)!.push(i);
    }
    list.replaceChildren(...(shown.length ? [...by].map(([l, items]) => h('section', { class: 'hb-az-sec', id: `hb-az-${l}` },
      h('h2', { class: 'hb-az-letter' }, l),
      h('ul', { class: 'hb-entrylist' }, ...items.map((i) => h('li', null,
        h('button', { class: 'hb-entry-item', type: 'button', onclick: () => rc.go(i.key) },
          h('b', null, i.title), h('small', null, i.where), i.summary ? h('span', null, i.summary) : null)))))) : [h('p', { class: 'hb-muted' }, 'Nothing in the index matches.')]));
    letters.replaceChildren(...[...by.keys()].map((l) => h('button', { class: 'hb-az-l', type: 'button', onclick: () => list.querySelector(`#hb-az-${l === '#' ? '\\#' : l}`)?.scrollIntoView({ block: 'start' }) }, l)));
  };
  input.addEventListener('input', () => {
    onFilter(input.value);
    draw();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const first = list.querySelector<HTMLButtonElement>('.hb-entry-item');
      first?.click();
    }
  });
  draw();
  const el = h('article', { class: 'hb-article hb-index' },
    h('div', { class: 'hb-eyebrow' }, 'Reference'),
    h('h1', null, 'A to Z index'),
    h('p', { class: 'hb-lede' }, 'Every reference entry and every chapter page, in one list.'),
    h('div', { class: 'hb-az-tools' }, input, count),
    letters,
    list,
  );
  return { el, title: 'A to Z index', crumbs: [{ label: 'Handbook' }, { label: 'Reference' }, { label: 'A to Z index' }] };
}

function missingView(key: string, rc: RCtx): View {
  const el = h('article', { class: 'hb-article' },
    h('div', { class: 'hb-eyebrow' }, 'Not found'),
    h('h1', null, 'No entry'),
    h('p', { class: 'hb-missing' }, 'No entry for ', h('code', null, key), '.'),
    h('p', { class: 'hb-muted' }, 'The handbook does not cover this yet. Try the search box, or browse the index.'),
    h('div', { class: 'hb-actions' }, button('Open the A to Z index', () => rc.go(INDEX_KEY))),
  );
  return { el, title: 'No entry', crumbs: [{ label: 'Handbook' }, { label: 'No entry' }] };
}

/** Render whatever a key points at. Never throws for an unknown key. */
export function renderView(key: Key, rc: RCtx, indexState: { filter: string } = { filter: '' }, onFilter: (f: string) => void = () => {}): View {
  if (key === INDEX_KEY) return indexView(rc, indexState, onFilter);
  if (key.startsWith(GROUP_PREFIX)) return groupView(key.slice(GROUP_PREFIX.length) as Group, rc);
  const t = resolve(key);
  if (!t) return missingView(key, rc);
  if (t.type === 'chapter') return chapterView(t.chapter, rc);
  if (t.type === 'page') return pageView(t.chapter, t.page, t.index, rc);
  return entryView(t.entry, rc);
}

/** True if the reader can show this key (resolvable or one of its own pages). */
export function knownKey(key: Key): boolean {
  return key === INDEX_KEY || key.startsWith(GROUP_PREFIX) || !!resolve(key);
}

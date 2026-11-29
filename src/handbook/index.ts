/** Handbook registry: chapters, reference entries, lookup by key and search. */
import { FIRST_GPU } from './chapters/first-gpu';
import { HOW_IT_WORKS } from './chapters/how-it-works';
import { ENTRIES } from './entries';
import { GROUP_ORDER, type Chapter, type Entry, type Group, type Key, type Page } from './types';

export const CHAPTERS: Chapter[] = [HOW_IT_WORKS, FIRST_GPU];

export const ENTRY_BY_KEY: Record<Key, Entry> = Object.fromEntries(ENTRIES.map((e) => [e.key, e]));

export type Target =
  | { type: 'chapter'; chapter: Chapter }
  | { type: 'page'; chapter: Chapter; page: Page; index: number }
  | { type: 'entry'; entry: Entry };

/** Resolve any link key to what it points at, or null if nothing has that key. */
export function resolve(key: Key): Target | null {
  if (key.startsWith('chapter:')) {
    const chapter = CHAPTERS.find((c) => c.id === key.slice(8));
    return chapter ? { type: 'chapter', chapter } : null;
  }
  if (key.startsWith('page:')) {
    const [cid, pid] = key.slice(5).split('/');
    const chapter = CHAPTERS.find((c) => c.id === cid);
    const index = chapter ? chapter.pages.findIndex((p) => p.id === pid) : -1;
    return chapter && index >= 0 ? { type: 'page', chapter, page: chapter.pages[index], index } : null;
  }
  const entry = ENTRY_BY_KEY[key];
  return entry ? { type: 'entry', entry } : null;
}

/** Title to show for a link key (falls back to the key itself). */
export function titleOf(key: Key): string {
  const t = resolve(key);
  if (!t) return key;
  return t.type === 'entry' ? t.entry.title : t.type === 'page' ? t.page.title : t.chapter.title;
}

export function entriesByGroup(): { group: Group; entries: Entry[] }[] {
  return GROUP_ORDER.map((group) => ({
    group,
    entries: ENTRIES.filter((e) => e.group === group).sort((a, b) => a.title.localeCompare(b.title)),
  })).filter((g) => g.entries.length > 0);
}

export interface Hit {
  key: Key;
  title: string;
  where: string;
  snippet: string;
}

/** Case-insensitive search over titles first, then text. Best matches first. */
export function search(query: string, limit = 30): Hit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const scored: { hit: Hit; score: number }[] = [];
  const snippet = (text: string) => {
    const i = text.toLowerCase().indexOf(q);
    if (i < 0) return text.slice(0, 110);
    const from = Math.max(0, i - 40);
    return (from > 0 ? '...' : '') + text.slice(from, i + q.length + 70) + (i + q.length + 70 < text.length ? '...' : '');
  };
  for (const e of ENTRIES) {
    const text = [e.summary, e.what, e.does, e.costs, e.limits, e.tryThis ?? '', ...(e.params ?? []).flatMap((p) => [p.name, p.gain, p.cost])].join(' ');
    const inTitle = e.title.toLowerCase().includes(q);
    if (!inTitle && !text.toLowerCase().includes(q)) continue;
    scored.push({ hit: { key: e.key, title: e.title, where: e.group, snippet: inTitle ? e.summary : snippet(text) }, score: inTitle ? (e.title.toLowerCase() === q ? 0 : 1) : 3 });
  }
  for (const c of CHAPTERS) {
    for (const p of c.pages) {
      const text = p.body
        .map((b) => (b.kind === 'text' || b.kind === 'note' ? b.text : b.kind === 'list' || b.kind === 'steps' ? b.items.join(' ') : b.kind === 'table' ? b.rows.flat().join(' ') : b.caption))
        .join(' ');
      const inTitle = p.title.toLowerCase().includes(q);
      if (!inTitle && !text.toLowerCase().includes(q)) continue;
      scored.push({ hit: { key: `page:${c.id}/${p.id}`, title: p.title, where: c.title, snippet: snippet(text) }, score: inTitle ? 2 : 4 });
    }
  }
  return scored.sort((a, b) => a.score - b.score || a.hit.title.localeCompare(b.hit.title)).slice(0, limit).map((s) => s.hit);
}

export { ENTRIES };
export { STAGES, STAGE_BY_ID } from './stages';
export * from './types';

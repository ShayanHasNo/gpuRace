/** Records screen: world records per benchmark, the player's own best, hall-of-fame timeline. */
import type { App } from '../app';
import type { GameState, RecordEntry } from '../../game/types';
import { WORKLOADS } from '../../sim/workloads';
import { h, panel, bar } from '../kit/kit';
import { formatNum, formatMonth, formatPct, ownerName, isPlayerHolder, chip, empty, prepareRoot } from '../shared';

type Kind = 'score' | 'efficiency';

function playerBest(s: GameState, kind: Kind, bm: string): { value: number; product: string } | null {
  let best: { value: number; product: string } | null = null;
  for (const p of s.products) {
    if (p.owner !== 'player' || p.status === 'tapeout') continue;
    const sc = p.spec.scores[bm];
    if (sc === undefined) continue;
    const v = kind === 'score' ? sc : p.spec.powerW > 0 ? sc / p.spec.powerW : 0;
    if (!best || v > best.value) best = { value: v, product: p.name };
  }
  return best;
}

const fmt = (kind: Kind, v: number) => (kind === 'score' ? formatNum(v, 4) : `${formatNum(v, 3)} /W`);

export function mountRecordsScreen(root: HTMLElement, app: App): () => void {
  const shell = prepareRoot(root);
  let disposed = false;
  const unsub = app.store.subscribe(() => render());

  function tile(s: GameState, kind: Kind, bm: { id: string; name: string }) {
    const rec: RecordEntry | undefined = s.records[`${kind}:${bm.id}`];
    const mine = playerBest(s, kind, bm.id);
    if (!rec) {
      return h('div', { class: 'sc-tile sc-empty-tile' },
        h('div', { class: 'sc-tile-bm' }, h('span', null, bm.name)),
        h('div', { class: 'sc-tile-val sc-t-dim' }, '-'),
        h('div', { class: 'sc-sub' }, 'No record set yet.'),
        mine ? h('div', { class: 'sc-sub' }, `Your best: ${fmt(kind, mine.value)} (${mine.product})`) : null);
    }
    const yours = isPlayerHolder(s, rec.holder);
    const gap = mine ? rec.value - mine.value : null;
    return h('div', { class: `sc-tile${yours ? ' sc-gold' : ''}` },
      h('div', { class: 'sc-tile-bm' }, h('span', null, bm.name), yours ? chip('You hold it', 'gold') : null),
      h('div', { class: 'sc-tile-val' }, fmt(kind, rec.value)),
      h('div', null, h('span', { class: yours ? 'sc-t-gold' : '' }, ownerName(s, rec.holder)), h('span', { class: 'sc-sub' }, ` - ${rec.productName}`)),
      h('div', { class: 'sc-sub' }, `Set ${formatMonth(rec.month)}`),
      mine
        ? [bar(Math.min(1, rec.value > 0 ? mine.value / rec.value : 0), { tone: yours ? 'gold' : 'info' }),
          h('div', { class: 'sc-sub' }, yours ? `Your best ${fmt(kind, mine.value)}` : `Your best ${fmt(kind, mine.value)} (${mine.product}) - gap ${fmt(kind, Math.max(0, gap ?? 0))}, ${formatPct(rec.value > 0 ? mine.value / rec.value : 0)} of record`)]
        : h('div', { class: 'sc-sub' }, 'You have no product with this benchmark yet.'));
  }

  function timeline(s: GameState) {
    const items = s.news.filter((n) => /record/i.test(n.text)).slice().sort((a, b) => b.month - a.month);
    if (!items.length) return null;
    const tone = { good: 'var(--c-good)', bad: 'var(--c-bad)', neutral: 'var(--c-ink2)' } as const;
    return panel('Hall of fame', h('div', { class: 'sc-timeline' }, ...items.map((n) => h('div', { class: 'sc-tl-item', style: `--tone:${tone[n.tone]}` }, h('time', null, formatMonth(n.month)), n.text))));
  }

  function render() {
    if (disposed) return;
    const s = app.store.get();
    const have = Object.keys(s.records).length;
    const held = Object.values(s.records).filter((r) => isPlayerHolder(s, r.holder)).length;
    const total = WORKLOADS.length * 2;
    shell.setContent(
      h('div', { class: 'sc-hdr' }, h('div', { class: 'sc-title' }, 'World records'),
        h('span', { class: 'sc-sub' }, have ? `You hold ${held} of ${total}.` : 'No records have been set yet.')),
      !have && !s.products.some((p) => p.owner === 'player') ? panel('Records', empty('No records yet. Get a product on sale and the benchmark race begins.')) : null,
      panel('Score records', h('div', { class: 'sc-tiles' }, ...WORKLOADS.map((w) => tile(s, 'score', w)))),
      panel('Efficiency records (score per watt)', h('div', { class: 'sc-tiles' }, ...WORKLOADS.map((w) => tile(s, 'efficiency', w)))),
      timeline(s));
  }

  render();
  return () => { disposed = true; unsub(); shell.release(); };
}

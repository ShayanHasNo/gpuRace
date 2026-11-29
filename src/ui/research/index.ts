/** Research screen: a tech tree laid out like PCB traces. Lanes per category, columns by era. */
import './research.css';
import type { App } from '../app';
import type { ActionResult, GameState, ResearchCategory, ResearchItem } from '../../game/types';
import { START_YEAR } from '../../game/types';
import { RESEARCH, RESEARCH_BY_ID, researchStatus, type ResearchStatus } from '../../game/research';
import { describeFeature } from '../../game/allowed';
import { handbookLink } from '../handbook/link';
import { resolve as resolveHandbook } from '../../handbook';

/** Handbook key for a research feature string, or null. See the mapping in the handbook notes. */
const NUMERIC_KEY: Record<string, string> = {
  die: 'pkg:die-size', depth: 'concept:pipeline-depth', issue: 'concept:issue-width', assoc: 'block:cache',
  vrm: 'pkg:vrm', lanes: 'link', blocks: 'concept:research',
};
function featureKey(f: string): string | null {
  const i = f.indexOf(':');
  const k = f.slice(0, i), arg = f.slice(i + 1);
  const candidates = NUMERIC_KEY[k] ? [NUMERIC_KEY[k]!]
    : k === 'fixed' ? ['block:fixed', `op:${arg}`]
    : k === 'multi' ? [arg === 'clock' ? 'concept:clock-domain' : 'concept:power-rail']
    : k === 'node' || k === 'memory' || k === 'cooler' ? [f, `pkg:${k}`]
    : k === 'cell' || k === 'clock' ? [f, k === 'cell' ? 'block:cache' : 'block:clock']
    : k === 'policy' || k === 'arb' ? [f, k === 'policy' ? 'block:scheduler' : 'block:router']
    : [f];
  return candidates.find((c) => !!resolveHandbook(c)) ?? null;
}
function featureLabel(f: string): HTMLElement {
  const key = featureKey(f);
  return key ? handbookLink(key, describeFeature(f)) : h('span', null, describeFeature(f));
}
import { bar, button, h, panel, stat, tabs, toast, type BarEl, type StatEl } from '../kit/kit';

const LANES: Array<{ id: ResearchCategory; label: string }> = [
  { id: 'process', label: 'Process & die' },
  { id: 'memory', label: 'Memory & cache' },
  { id: 'cooling', label: 'Cooling & power' },
  { id: 'architecture', label: 'Architecture' },
  { id: 'interconnect', label: 'Fabric & floorplan' },
  { id: 'clocking', label: 'Clocking' },
  { id: 'software', label: 'Software' },
  { id: 'experimental', label: 'Experimental' },
];
const CAT_LABEL = Object.fromEntries(LANES.map((l) => [l.id, l.label])) as Record<string, string>;

const NODE_W = 180, NODE_H = 40, ROW_GAP = 8, LANE_PAD = 10, LABEL_W = 116, RULER_H = 22, PX_PER_MONTH = 6, COL_GAP = 22;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const STATUS_LABEL: Record<ResearchStatus, string> = {
  done: 'Done', active: 'In progress', queued: 'Queued', available: 'Ready',
  'locked-prereq': 'Needs prerequisites', 'locked-era': 'Not yet conceivable',
};
const STATUS_TONE: Record<ResearchStatus, string> = {
  done: 'var(--c-si4)', active: 'var(--c-au)', queued: 'var(--c-volt3)', available: 'var(--c-cu3)',
  'locked-prereq': 'var(--c-ink2)', 'locked-era': 'var(--c-ink1)',
};

const dateLabel = (m: number) => `${MONTHS[((m % 12) + 12) % 12]} ${START_YEAR + Math.floor(m / 12)}`;
const SVG_NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag: string, attrs: Record<string, string | number>) => {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

/** Horizontal position of every item: era position, pushed right of its prerequisites. Static. */
function computeX(): Record<string, number> {
  const x: Record<string, number> = {};
  const visit = (r: ResearchItem): number => {
    if (x[r.id] !== undefined) return x[r.id]!;
    let v = LABEL_W + 16 + r.availableMonth * PX_PER_MONTH;
    for (const p of r.prereqs) v = Math.max(v, visit(RESEARCH_BY_ID[p]!) + NODE_W + COL_GAP);
    return (x[r.id] = v);
  };
  RESEARCH.forEach(visit);
  return x;
}
const XPOS = computeX();
const XMAX = Math.max(...Object.values(XPOS)) + NODE_W + 40;

interface Placed { item: ResearchItem; x: number; y: number }

export function mountResearchScreen(root: HTMLElement, app: App): () => void {
  let selected: string | null = null;
  let filter: 'all' | ResearchCategory = 'all';
  let nodeEls = new Map<string, HTMLButtonElement>();
  let edges: Array<{ from: string; to: string; trace: SVGElement; padA: SVGElement; padB: SVGElement }> = [];
  let nowLine: HTMLElement | null = null, nowTag: HTMLElement | null = null;
  let firstBuild = true;

  root.replaceChildren();
  root.classList.add('px-root');
  const wrap = h('div', { class: 'rs-root' });
  root.appendChild(wrap);

  // ---------- header
  const sProject = h('div', { class: 'rs-project-name' });
  const sSub = h('div', { class: 'rs-project-sub' });
  const projBar: BarEl = bar(0, { tone: 'gold', label: 'Progress' });
  const stDate: StatEl = stat('Date', '');
  const stRes: StatEl = stat('Researchers', '');
  const stRate: StatEl = stat('Rate', '', { tone: 'gold' });
  const stDone: StatEl = stat('Researched', '');
  const head = h('div', { class: 'rs-head' },
    h('div', { class: 'rs-project' }, h('div', { class: 'rs-label' }, 'Current project'), sProject, projBar, sSub),
    stDate, stRes, stRate, stDone);

  // ---------- filter
  const filterTabs = tabs([{ id: 'all', label: 'All' }, ...LANES.map((l) => ({ id: l.id as string, label: l.label }))],
    (id) => { filter = id as typeof filter; buildTree(); update(); }, 'all');

  // ---------- tree
  const scroll = h('div', { class: 'rs-scroll' });
  // ---------- detail
  const detailBody = h('div', { class: 'px-col', style: 'gap:8px' });
  const side = h('div', { class: 'rs-side' }, panel('Details', detailBody));
  wrap.append(head, filterTabs, h('div', { class: 'rs-main' }, scroll, side));

  const state = () => app.store.get();
  const rate = (s: GameState) => 10 * s.staff.researchers;

  function buildTree() {
    const prevL = scroll.scrollLeft, prevT = scroll.scrollTop;
    const lanes = LANES.filter((l) => filter === 'all' || l.id === filter);
    const canvas = h('div', { class: 'rs-canvas' });
    const placed = new Map<string, Placed>();
    let y = RULER_H;
    lanes.forEach((lane, li) => {
      const items = RESEARCH.filter((r) => r.category === lane.id).sort((a, b) => XPOS[a.id]! - XPOS[b.id]! || a.cost - b.cost);
      const rowEnd: number[] = [];
      const rowOf = new Map<string, number>();
      for (const r of items) {
        let row = rowEnd.findIndex((e) => e + 10 <= XPOS[r.id]!);
        if (row < 0) { row = rowEnd.length; rowEnd.push(0); }
        rowEnd[row] = XPOS[r.id]! + NODE_W;
        rowOf.set(r.id, row);
      }
      const rows = Math.max(1, rowEnd.length);
      const laneH = LANE_PAD * 2 + rows * NODE_H + (rows - 1) * ROW_GAP;
      const band = h('div', { class: `rs-band${li % 2 ? ' rs-alt' : ''}`, style: `top:${y}px;height:${laneH}px;width:${XMAX}px` },
        h('div', { class: 'rs-band-label' }, lane.label));
      canvas.appendChild(band);
      for (const r of items) placed.set(r.id, { item: r, x: XPOS[r.id]!, y: y + LANE_PAD + rowOf.get(r.id)! * (NODE_H + ROW_GAP) });
      y += laneH + 2;
    });
    const totalH = y;
    canvas.style.width = `${XMAX}px`;
    canvas.style.height = `${totalH}px`;

    // ruler: one tick every 5 years
    const ruler = h('div', { class: 'rs-ruler', style: `width:${XMAX}px` });
    for (let yr = 0; yr <= 40; yr += 5) {
      const tx = LABEL_W + 16 + yr * 12 * PX_PER_MONTH;
      if (tx > XMAX) break;
      ruler.appendChild(h('div', { class: 'rs-tick', style: `left:${tx}px` }, String(START_YEAR + yr)));
      canvas.appendChild(h('div', { class: 'rs-gridline', style: `left:${tx}px;height:${totalH - RULER_H}px` }));
    }
    canvas.appendChild(ruler);
    nowLine = h('div', { class: 'rs-now', style: `height:${totalH}px` });
    nowTag = h('div', { class: 'rs-now-tag' }, 'NOW');
    canvas.append(nowLine, nowTag);

    // traces
    const svg = svgEl('svg', { class: 'rs-svg', width: XMAX, height: totalH });
    edges = [];
    for (const p of placed.values()) {
      for (const pre of p.item.prereqs) {
        const a = placed.get(pre);
        if (!a) continue;
        const x1 = a.x + NODE_W, y1 = a.y + NODE_H / 2, x2 = p.x, y2 = p.y + NODE_H / 2;
        const dy = Math.abs(y2 - y1);
        let d: string;
        const xb = x2 - 12 - dy; // start of the 45 degree run
        if (dy === 0) d = `M${x1} ${y1}H${x2}`;
        else if (xb >= x1 + 6) d = `M${x1} ${y1}H${xb}L${xb + dy} ${y2}H${x2}`;
        else { const xm = x2 - 10; d = `M${x1} ${y1}H${xm}V${y2}H${x2}`; }
        const trace = svgEl('path', { d, class: 'rs-trace' });
        const padA = svgEl('circle', { cx: x1, cy: y1, r: 3, class: 'rs-pad' });
        const padB = svgEl('circle', { cx: x2, cy: y2, r: 3, class: 'rs-pad' });
        svg.append(trace, padA, padB);
        edges.push({ from: pre, to: p.item.id, trace, padA, padB });
      }
    }
    canvas.appendChild(svg);

    // nodes
    nodeEls = new Map();
    for (const p of placed.values()) {
      const r = p.item;
      const b = h('button', {
        class: 'rs-node', type: 'button', title: r.name, style: `left:${p.x}px;top:${p.y}px;width:${NODE_W}px;height:${NODE_H}px`,
        dataset: { id: r.id }, onclick: () => select(r.id),
      }, h('span', { class: 'rs-n-name' }, r.name), h('span', { class: 'rs-n-sub' }));
      nodeEls.set(r.id, b);
      canvas.appendChild(b);
    }
    scroll.replaceChildren(canvas);
    scroll.scrollLeft = prevL; scroll.scrollTop = prevT;
    if (selected && !nodeEls.has(selected)) selected = null;
    if (firstBuild) {
      firstBuild = false;
      const nowX = LABEL_W + 16 + state().month * PX_PER_MONTH;
      scroll.scrollLeft = Math.max(0, nowX - scroll.clientWidth / 2);
    }
  }

  function select(id: string) {
    selected = id;
    update();
  }

  function eta(s: GameState, r: ResearchItem, st: ResearchStatus): string {
    const rt = rate(s);
    if (st === 'done') return 'Finished';
    if (rt <= 0) return 'No researchers hired';
    let pts = r.cost;
    if (st === 'active') pts = Math.max(0, r.cost - s.research.progress);
    else if (st === 'queued') {
      pts = 0;
      const act = s.research.active ? RESEARCH_BY_ID[s.research.active] : null;
      if (act) pts += Math.max(0, act.cost - s.research.progress);
      for (const q of s.research.queue) {
        pts += RESEARCH_BY_ID[q]?.cost ?? 0;
        if (q === r.id) break;
      }
    }
    const months = Math.max(1, Math.ceil(pts / rt));
    return `about ${months} month${months === 1 ? '' : 's'} at ${rt} pts/month`;
  }

  function act(res: ActionResult) {
    if (!res.ok) toast(res.message ?? 'That is not possible right now.', 'bad');
  }

  function renderDetail(s: GameState) {
    detailBody.replaceChildren();
    const r = selected ? RESEARCH_BY_ID[selected] : null;
    if (!r) {
      detailBody.append(
        h('div', { class: 'rs-empty' }, 'Select a node in the tree to see what it opens up and what it costs.'),
        h('div', { class: 'rs-hint' }, 'Research never makes a chip faster by itself. Every item unlocks a new option, and every option has a catch.'));
      return;
    }
    const st = researchStatus(s, r.id);
    const chip = (text: string, tone: string) => h('span', { class: 'px-chip', style: `--tone:${tone}` }, text);
    const queueIdx = s.research.queue.indexOf(r.id);
    const prereqs = r.prereqs.map((p) => {
      const pr = RESEARCH_BY_ID[p]!;
      const met = s.research.done.includes(p);
      return h('li', { class: `rs-pre ${met ? 'rs-met' : 'rs-unmet'}`, onclick: () => select(p) }, `${pr.name}${met ? '' : ' (not researched)'}`);
    });
    const canStart = st === 'available' || st === 'queued';
    const canQueue = st === 'available' || st === 'locked-prereq';
    detailBody.append(
      h('div', { class: 'rs-d-name' }, r.name),
      h('div', { class: 'rs-d-chips' }, chip(CAT_LABEL[r.category] ?? r.category, 'var(--c-ink2)'), chip(STATUS_LABEL[st] + (queueIdx >= 0 ? ` #${queueIdx + 1}` : ''), STATUS_TONE[st])),
      h('div', { class: 'rs-d-desc' }, r.description),
      h('div', { class: 'rs-label' }, 'Opens up'),
      h('ul', { class: 'rs-d-list' }, ...r.unlocks.map((u) => h('li', null, featureLabel(u)))),
      h('div', { class: 'rs-label' }, 'Prerequisites'),
      prereqs.length ? h('ul', { class: 'rs-d-list' }, ...prereqs) : h('div', { class: 'rs-hint' }, 'None'),
      h('div', { class: 'rs-d-kv' },
        h('span', null, 'Cost'), h('span', null, `${r.cost} points`),
        h('span', null, 'Idea exists'), h('span', null, r.availableMonth <= s.month ? `since ${dateLabel(r.availableMonth)}` : `from ${dateLabel(r.availableMonth)}`),
        h('span', null, 'Estimate'), h('span', null, eta(s, r, st))),
      st === 'locked-era' ? h('div', { class: 'rs-hint' }, 'Nobody has thought of this yet. It becomes researchable in ' + dateLabel(r.availableMonth) + '.') : '',
      h('div', { class: 'rs-d-actions' },
        button('Start', () => act(app.actions.startResearch(r.id)), { variant: 'primary', disabled: !canStart, title: 'Begin this project now' }),
        button('Queue', () => act(app.actions.queueResearch(r.id)), { disabled: !canQueue, title: 'Add to the end of the queue' }),
        button('Cancel current', () => act(app.actions.cancelResearch()), { variant: 'danger', disabled: !s.research.active, title: 'Abandon the project in progress' })),
    );
  }

  function update() {
    const s = state();
    // header
    const act0 = s.research.active ? RESEARCH_BY_ID[s.research.active] : null;
    sProject.textContent = act0 ? act0.name : 'Nothing in progress';
    projBar.set(act0 ? s.research.progress / act0.cost : 0, act0 ? 'gold' : 'neutral');
    const queued = s.research.queue.map((q) => RESEARCH_BY_ID[q]?.name).filter(Boolean);
    sSub.textContent = act0
      ? `${Math.floor(s.research.progress)} / ${act0.cost} points, ${eta(s, act0, 'active')}${queued.length ? `. Next: ${queued[0]}${queued.length > 1 ? ` +${queued.length - 1}` : ''}` : ''}`
      : (queued.length ? `Queue waiting: ${queued.join(', ')}` : 'Pick something from the tree and press Start.');
    stDate.set(dateLabel(s.month));
    stRes.set(String(s.staff.researchers), s.staff.researchers > 0 ? 'neutral' : 'bad');
    stRate.set(`${rate(s)} pts/mo`);
    stDone.set(`${s.research.done.length} / ${RESEARCH.length}`);

    // nodes
    for (const [id, el] of nodeEls) {
      const r = RESEARCH_BY_ID[id]!;
      const st = researchStatus(s, id);
      el.className = `rs-node rs-st-${st}${id === selected ? ' rs-sel' : ''}`;
      const sub = el.querySelector('.rs-n-sub') as HTMLElement;
      sub.textContent = st === 'locked-era' ? `${START_YEAR + Math.floor(r.availableMonth / 12)}  ${r.cost} pts`
        : st === 'done' ? 'Done' : st === 'active' ? `${Math.floor(s.research.progress)} / ${r.cost}` : `${r.cost} pts`;
      el.querySelectorAll('.rs-n-prog, .rs-n-badge, .rs-n-mark').forEach((n) => n.remove());
      if (st === 'active') el.appendChild(h('span', { class: 'rs-n-prog', style: `width:${Math.min(100, (s.research.progress / r.cost) * 100)}%` }));
      if (st === 'queued') el.appendChild(h('span', { class: 'rs-n-badge' }, String(s.research.queue.indexOf(id) + 1)));
      if (st === 'done') el.appendChild(h('span', { class: 'rs-n-mark' }));
    }
    // traces
    const rel = new Set<string>();
    if (selected) {
      for (const p of RESEARCH_BY_ID[selected]?.prereqs ?? []) rel.add(`${p}>${selected}`);
      for (const r of RESEARCH) if (r.prereqs.includes(selected)) rel.add(`${selected}>${r.id}`);
    }
    for (const e of edges) {
      const fromDone = s.research.done.includes(e.from), toDone = s.research.done.includes(e.to);
      const cls = rel.has(`${e.from}>${e.to}`) ? 'rs-hot' : toDone && fromDone ? 'rs-ok' : fromDone ? 'rs-live' : '';
      e.trace.setAttribute('class', `rs-trace ${cls}`);
      e.padA.setAttribute('class', `rs-pad ${cls}`);
      e.padB.setAttribute('class', `rs-pad ${cls}`);
    }
    if (nowLine && nowTag) {
      const nx = LABEL_W + 16 + s.month * PX_PER_MONTH;
      nowLine.style.left = `${nx}px`;
      nowTag.style.left = `${nx + 4}px`;
    }
    renderDetail(s);
  }

  buildTree();
  update();
  // First layout may have been measured before the root was attached/sized: re-centre once.
  requestAnimationFrame(() => {
    if (!scroll.isConnected) return;
    scroll.scrollLeft = Math.max(0, LABEL_W + 16 + state().month * PX_PER_MONTH - scroll.clientWidth / 2);
  });
  const unsub = app.store.subscribe(update);

  return () => {
    unsub();
    root.replaceChildren();
    root.classList.remove('px-root');
    nodeEls.clear(); edges = [];
  };
}


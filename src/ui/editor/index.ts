/**
 * The GPU floorplan design editor screen.
 *
 *   mountDesignScreen(root, app, { designId }) -> cleanup
 *
 * Layout: top bar (design management), palette left, die canvas centre, inspector right,
 * results strip bottom. Every edit is a design snapshot on the undo stack and triggers a
 * debounced live evaluation (never inside pointer-move handlers).
 */
import './editor.css';
import { WORKLOAD_BY_ID } from '../../sim/workloads';
import { starterDesign } from '../../sim/presets';
import type { Block, BlockKind, FixedFn, GpuDesign, SchedPolicy, Arbitration } from '../../sim/types';
import type { App } from '../app';
import { button, h, modal, tabs, toast, tooltip } from '../kit/kit';
import { DieView } from './canvas';
import { Evaluator } from './evaluator';
import { Gating, loadAllowed } from './gating';
import { Inspector } from './inspector';
import { BLOCK_INFO, Editor, KIND_ORDER, ZOOMS, clone, findFree, makeBlock, rectFree, sameLink, uniqueId, type OverlayMode, type Rect } from './model';
import { Palette, Results } from './panels';

const SHORTCUTS: Array<[string, string]> = [
  ['V / L', 'Select tool / Link tool'],
  ['1-8', 'Place block kind (drag a rectangle)'],
  ['Shift + place', 'Keep the placement tool'],
  ['Drag / handles', 'Move / resize the selected block'],
  ['Arrows', 'Nudge selection (Shift: 4 cells)'],
  ['R', 'Rotate (swap width and height)'],
  ['Del / Backspace', 'Delete block or link'],
  ['Ctrl+C / Ctrl+V', 'Copy / paste block (Ctrl+D duplicates)'],
  ['Ctrl+Z / Ctrl+Shift+Z', 'Undo / redo (also Ctrl+Y)'],
  ['Ctrl+S', 'Save design'],
  ['Space+drag, right/middle drag', 'Pan the die'],
  ['Wheel, + / -', 'Zoom 12 / 16 / 24 px cells'],
  ['F', 'Fit die in view'],
  ['O', 'Cycle overlays'],
  ['Esc', 'Cancel / deselect'],
];

const OVERLAYS: Array<{ id: OverlayMode; label: string }> = [
  { id: 'none', label: 'Plain' }, { id: 'temp', label: 'Temp' }, { id: 'power', label: 'Power' },
  { id: 'voltage', label: 'Voltage' }, { id: 'congestion', label: 'Routing' },
];

export function mountDesignScreen(root: HTMLElement, app: App, params?: { designId?: string }): () => void {
  let disposed = false;
  const offs: Array<() => void> = [];
  const listen = <T extends EventTarget>(t: T, type: string, fn: (e: Event) => void, o?: AddEventListenerOptions) => {
    t.addEventListener(type, fn, o);
    offs.push(() => t.removeEventListener(type, fn, o));
  };
  const say = (m: string, tone: 'good' | 'warn' | 'bad' | 'info' = 'info') => toast(m, tone, 2600);

  // ---- initial design ----------------------------------------------------------
  const state = app.store.get();
  const gating = new Gating();
  gating.setFeatures(state.features);
  let initial: { design: GpuDesign; id: string | null };
  const byId = params?.designId ? state.designs.find((d) => d.id === params.designId) : undefined;
  if (byId) initial = { design: byId.design, id: byId.id };
  else if (state.designs.length) {
    const last = [...state.designs].sort((a, b) => b.updatedMonth - a.updatedMonth)[0]!;
    initial = { design: last.design, id: last.id };
  } else initial = { design: starterDesign(), id: null };
  const ed = new Editor(app.tech, initial.design, initial.id);

  // ---- new block factory (respects research) ---------------------------------------
  /** Why a new block of this kind cannot be added right now, or null. */
  const blockLock = (kind: BlockKind): string | null => {
    if (!gating.allowed(`block:${kind}`)) return `${BLOCK_INFO[kind].name} blocks need research.`;
    if (ed.design.blocks.length >= gating.cap('blocks', 999)) return `More than ${ed.design.blocks.length} blocks needs research.`;
    if ((kind === 'clock' || kind === 'power') && ed.design.blocks.some((b) => b.kind === kind) && !gating.allowed(`multi:${kind}`)) return `A second ${kind} domain needs research.`;
    return null;
  };
  const firstAllowed = <T extends string>(prefix: string, ids: readonly T[]): T => ids.find((i) => gating.allowed(`${prefix}:${i}`)) ?? ids[0]!;
  const newBlock = (kind: BlockKind, r: Rect): Block | null => {
    if (blockLock(kind)) return null;
    const node = app.tech.nodes[ed.design.pkg.node];
    const b = makeBlock(kind, uniqueId(ed.design, kind), r.x, r.y, r.w, r.h, {
      vNominal: node?.vNominal ?? 1,
      fixedFn: firstAllowed<FixedFn>('fixed', ['tex', 'ras', 'rt', 'mat']),
      cell: firstAllowed('cell', Object.keys(app.tech.cacheCells)),
      clockTech: firstAllowed('clock', Object.keys(app.tech.clocks)),
      policy: firstAllowed<SchedPolicy>('policy', ['static', 'roundrobin', 'worksteal', 'deadline', 'tiled']),
      arb: firstAllowed<Arbitration>('arb', ['fifo', 'roundrobin', 'priority']),
    });
    if (b.kind === 'compute' || b.kind === 'fixed') b.pipelineDepth = Math.min(b.pipelineDepth, gating.cap('depth', 24));
    if (b.kind === 'cache') b.assoc = Math.min(b.assoc, gating.cap('assoc', 16));
    return b;
  };

  // ---- components ------------------------------------------------------------------
  const view = new DieView(ed, { newBlock, blockLock, laneCap: () => gating.cap('lanes', 64), toast: say });
  const palette = new Palette(ed, blockLock);
  const inspector = new Inspector(ed, app, gating, say);
  const results = new Results(ed);
  results.extraIssues = () => gating.issues(ed.design);
  const evaluator = new Evaluator(app, (r) => {
    ed.setResult(r);
    const p = ed.prevResult;
    if (p) {
      const a = p.byId[ed.benchmark], b = r.byId[ed.benchmark];
      if (a && b && Math.abs(b.score - a.score) >= 0.05) {
        const d = b.score - a.score;
        view.floatText(`${d > 0 ? '+' : ''}${d.toFixed(1)} ${WORKLOAD_BY_ID[ed.benchmark]?.name ?? ''}`, d > 0);
      }
    }
  }, (busy) => results.setBusy(busy));

  // ---- top bar ---------------------------------------------------------------------
  const nameInput = h('input', { class: 'ed-name', value: ed.design.name, maxLength: 40, spellcheck: false, 'aria-label': 'Design name' }) as HTMLInputElement;
  listen(nameInput, 'input', () => ed.commit((d) => { d.name = nameInput.value; }, { key: 'name', source: 'top' }));
  listen(nameInput, 'keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') nameInput.blur(); });
  const dirtyEl = h('span', { class: 'ed-dirty' });
  const loadSel = h('select', { class: 'px-select ed-load', 'aria-label': 'Load saved design' }) as HTMLSelectElement;
  const undoBtn = button('Undo', () => ed.undo(), { title: 'Undo (Ctrl+Z)' });
  const redoBtn = button('Redo', () => ed.redo(), { title: 'Redo (Ctrl+Shift+Z)' });
  const helpPop = h('div', { class: 'ed-help-pop', hidden: true },
    h('div', { class: 'ed-sec-title' }, 'Keyboard & mouse'),
    h('table', null, ...SHORTCUTS.map(([k, v]) => h('tr', null, h('td', null, h('kbd', null, k)), h('td', null, v)))));
  const helpBtn = button('?', () => { helpPop.hidden = !helpPop.hidden; }, { title: 'Shortcuts', variant: 'ghost' });
  listen(document, 'pointerdown', (e) => { if (!helpPop.hidden && !helpPop.contains(e.target as Node) && e.target !== helpBtn) helpPop.hidden = true; });

  const save = (asNew: boolean): string | null => {
    const res = app.actions.saveDesign(clone(ed.design), asNew ? undefined : ed.savedId ?? undefined);
    if (!res.ok) { say(res.message ?? 'Could not save.', 'bad'); return null; }
    const id = res.message ?? ed.savedId ?? '';
    ed.markSaved(id);
    say(asNew ? `Saved as a new design.` : `Saved "${ed.design.name}".`, 'good');
    return id;
  };
  const confirmDiscard = (then: () => void) => {
    if (!ed.dirty) { then(); return; }
    modal('Unsaved changes', h('p', null, 'Discard the changes to this design?'), [
      { label: 'Keep editing' },
      { label: 'Discard', variant: 'danger', onClick: () => { then(); } },
    ]);
  };
  const loadDesign = (design: GpuDesign, id: string | null) => {
    ed.load(design, id);
    view.fitZoom();
    view.center();
    ed.emit({ type: 'view' });
  };
  const refreshDesignList = () => {
    const ds = app.store.get().designs;
    loadSel.replaceChildren(h('option', { value: '' }, ds.length ? 'Load design...' : 'No saved designs'), ...ds.map((d) => h('option', { value: d.id }, `${d.design.name}${d.id === ed.savedId ? '  (open)' : ''}`)));
    loadSel.value = '';
  };
  listen(loadSel, 'change', () => {
    const id = loadSel.value;
    loadSel.value = '';
    const sd = app.store.get().designs.find((d) => d.id === id);
    if (sd) confirmDiscard(() => loadDesign(sd.design, sd.id));
  });

  const top = h('header', { class: 'ed-top' },
    h('span', { class: 'ed-logo' }, 'FLOORPLAN'), nameInput, dirtyEl,
    button('Save', () => save(false), { variant: 'primary', title: 'Save (Ctrl+S)' }),
    button('Save as new', () => save(true)),
    loadSel,
    button('New from starter', () => confirmDiscard(() => loadDesign(starterDesign(), null))),
    h('span', { class: 'ed-spacer' }), undoBtn, redoBtn, helpBtn,
    button('Tape out', () => {
      const id = save(false);
      if (id) app.navigate('company', { designId: id });
    }, { variant: 'good', title: 'Save and go to tape-out' }),
    helpPop);

  const syncTop = () => {
    if (document.activeElement !== nameInput && nameInput.value !== ed.design.name) nameInput.value = ed.design.name;
    dirtyEl.textContent = ed.dirty ? (ed.savedId ? '● unsaved changes' : '● not saved yet') : 'saved';
    dirtyEl.dataset.dirty = String(ed.dirty);
    undoBtn.disabled = !ed.canUndo;
    redoBtn.disabled = !ed.canRedo;
  };

  // ---- centre toolbar --------------------------------------------------------------
  const zoomBtns = ZOOMS.map((z) => button(`${z}px`, () => view.setZoom(z), { variant: 'ghost', title: `Zoom to ${z} px cells` }));
  const ovTabs = tabs(OVERLAYS, (id) => { ed.overlay = id as OverlayMode; ed.emit({ type: 'view' }); }, 'none');
  ovTabs.classList.add('ed-ov-tabs');
  const linkLoad = h('input', { type: 'checkbox' }) as HTMLInputElement;
  listen(linkLoad, 'change', () => { ed.linkLoad = linkLoad.checked; ed.emit({ type: 'view' }); });
  const hint = h('div', { class: 'ed-hint' });
  const toolbar = h('div', { class: 'ed-toolbar' },
    h('span', { class: 'ed-tb-label' }, 'Overlay'), ovTabs,
    tooltip(h('label', { class: 'ed-check' }, linkLoad, 'Link load'), 'Colour links by utilisation (green = idle, magenta = saturated).'),
    h('span', { class: 'ed-spacer' }),
    h('span', { class: 'ed-tb-label' }, 'Zoom'), ...zoomBtns,
    button('Fit', () => { view.fitZoom(); view.center(); ed.emit({ type: 'view' }); }, { variant: 'ghost', title: 'Fit die (F)' }));
  const syncToolbar = () => {
    zoomBtns.forEach((b, i) => b.classList.toggle('ed-active', ZOOMS[i] === ed.cellPx));
    const t = ed.tool;
    hint.textContent = t.kind === 'place'
      ? `Drag a rectangle on the die to place a ${BLOCK_INFO[t.block].name} (click for ${BLOCK_INFO[t.block].w}x${BLOCK_INFO[t.block].h}). Shift keeps the tool. Esc cancels.`
      : t.kind === 'link'
        ? ed.pendingLink ? `Now click the block to link ${ed.pendingLink} to. Esc cancels.` : 'Click the first block of the new link (or click a link to select it).'
        : 'Drag blocks to move, handles to resize. R rotates, Del deletes. Right/middle-drag or Space+drag pans, wheel zooms.';
  };

  const center = h('main', { class: 'ed-center' }, toolbar, view.el, hint);
  const shell = h('div', { class: 'ed-root px-root' }, top, h('div', { class: 'ed-main' }, palette.el, center, inspector.el), results.el);
  root.replaceChildren(shell);

  // ---- editor events ---------------------------------------------------------------
  offs.push(ed.on((e) => {
    if (e.type === 'design') { evaluator.schedule(ed.design); syncTop(); if (e.source === 'load') refreshDesignList(); }
    if (e.type === 'saved') { syncTop(); refreshDesignList(); }
    if (e.type === 'tool' || e.type === 'view') syncToolbar();
  }));

  // ---- keyboard --------------------------------------------------------------------
  let clipboard: Block | null = null;
  const nudge = (dx: number, dy: number) => {
    const b = ed.selectedBlock();
    if (!b) return;
    const r = { x: b.x + dx, y: b.y + dy, w: b.w, h: b.h };
    if (!rectFree(ed.design, r, b.id)) { say('No room there.', 'warn'); return; }
    ed.commit((d) => { const bb = d.blocks.find((x) => x.id === b.id)!; bb.x = r.x; bb.y = r.y; }, { key: `nudge:${b.id}`, structural: true });
  };
  const rotate = () => {
    const b = ed.selectedBlock();
    if (!b || b.w === b.h) return;
    const cands = [{ x: b.x, y: b.y }, { x: b.x + Math.floor((b.w - b.h) / 2), y: b.y + Math.floor((b.h - b.w) / 2) }];
    const spot = cands.find((p) => rectFree(ed.design, { ...p, w: b.h, h: b.w }, b.id));
    if (!spot) { say('No room to rotate here.', 'warn'); return; }
    ed.commit((d) => { const bb = d.blocks.find((x) => x.id === b.id)!; bb.x = spot.x; bb.y = spot.y; const w = bb.w; bb.w = bb.h; bb.h = w; });
  };
  const deleteSel = () => {
    const b = ed.selectedBlock(), l = ed.selectedLink();
    if (b) ed.commit((d) => { d.blocks = d.blocks.filter((x) => x.id !== b.id); d.links = d.links.filter((q) => q.a !== b.id && q.b !== b.id); });
    else if (l) ed.commit((d) => { d.links = d.links.filter((q) => !sameLink(q, l.a, l.b)); });
  };
  const paste = (src: Block | null) => {
    if (!src) return;
    const lock = blockLock(src.kind);
    if (lock) { say(lock, 'warn'); return; }
    const spot = findFree(ed.design, src.x + 1, src.y + 1, src.w, src.h);
    if (!spot) { say('No free space for a copy of that size.', 'warn'); return; }
    const nb = { ...clone(src), id: uniqueId(ed.design, src.kind), x: spot.x, y: spot.y } as Block;
    ed.commit((d) => { d.blocks.push(nb); });
    ed.select({ type: 'block', id: nb.id });
  };
  const cycleOverlay = () => {
    const i = OVERLAYS.findIndex((o) => o.id === ed.overlay);
    const next = OVERLAYS[(i + 1) % OVERLAYS.length]!.id;
    ed.overlay = next;
    ovTabs.select(next, true);
    ed.emit({ type: 'view' });
  };
  const zoomStep = (dir: number) => {
    const z = ZOOMS as readonly number[];
    const i = z.indexOf(ed.cellPx);
    view.setZoom(z[Math.max(0, Math.min(z.length - 1, i + dir))]!);
  };

  listen(window, 'keydown', (ev) => {
    const e = ev as KeyboardEvent;
    const t = e.target as HTMLElement | null;
    const tag = t?.tagName ?? '';
    const inputType = (t as HTMLInputElement | null)?.type ?? '';
    const textEntry = (tag === 'INPUT' && !['range', 'checkbox', 'button'].includes(inputType)) || tag === 'TEXTAREA' || !!t?.isContentEditable;
    const formFocus = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (document.querySelector('.px-modal-backdrop')) return;
    if (mod && !textEntry) {
      if (k === 'z') { e.preventDefault(); if (e.shiftKey) ed.redo(); else ed.undo(); return; }
      if (k === 'y') { e.preventDefault(); ed.redo(); return; }
      if (k === 's') { e.preventDefault(); save(false); return; }
      if (formFocus) return;
      if (k === 'c') { const b = ed.selectedBlock(); if (b) { clipboard = clone(b); say(`Copied ${b.id}.`); } e.preventDefault(); return; }
      if (k === 'v') { e.preventDefault(); paste(clipboard); return; }
      if (k === 'd') { e.preventDefault(); paste(ed.selectedBlock() ?? null); return; }
      return;
    }
    if (mod && k === 's') { e.preventDefault(); save(false); return; }
    if (formFocus || mod || e.altKey) { if (e.key === 'Escape' && t) t.blur(); return; }
    if (e.key === ' ') {
      if (tag === 'BUTTON') return;
      e.preventDefault();
      if (!e.repeat) view.setSpace(true);
      return;
    }
    switch (e.key) {
      case 'Escape':
        view.cancelDrag();
        if (!helpPop.hidden) helpPop.hidden = true;
        else if (ed.pendingLink) { ed.pendingLink = null; ed.emit({ type: 'tool' }); }
        else if (ed.tool.kind !== 'select') ed.setTool({ kind: 'select' });
        else ed.select(null);
        return;
      case 'Delete': case 'Backspace': e.preventDefault(); deleteSel(); return;
      case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown': {
        if (!ed.selectedBlock()) return;
        e.preventDefault();
        const s = e.shiftKey ? 4 : 1;
        nudge(e.key === 'ArrowLeft' ? -s : e.key === 'ArrowRight' ? s : 0, e.key === 'ArrowUp' ? -s : e.key === 'ArrowDown' ? s : 0);
        return;
      }
      case '?': helpPop.hidden = !helpPop.hidden; return;
      case '+': case '=': zoomStep(1); return;
      case '-': case '_': zoomStep(-1); return;
    }
    if (k === 'r') rotate();
    else if (k === 'v') ed.setTool({ kind: 'select' });
    else if (k === 'l') ed.setTool({ kind: 'link' });
    else if (k === 'f') { view.fitZoom(); view.center(); ed.emit({ type: 'view' }); }
    else if (k === 'o') cycleOverlay();
    else if (/^[1-8]$/.test(k)) {
      const kind = KIND_ORDER[Number(k) - 1]!;
      const lock = blockLock(kind);
      if (!lock) ed.setTool({ kind: 'place', block: kind });
      else say(lock, 'warn');
    }
  });
  listen(window, 'keyup', (ev) => { if ((ev as KeyboardEvent).key === ' ') view.setSpace(false); });
  listen(window, 'blur', () => view.setSpace(false));

  // ---- store + research --------------------------------------------------------------
  let lastFeatures = JSON.stringify(state.features);
  let lastDesigns = state.designs;
  offs.push(app.store.subscribe(() => {
    const s = app.store.get();
    const f = JSON.stringify(s.features);
    if (f !== lastFeatures) { lastFeatures = f; gating.setFeatures(s.features); ed.emit({ type: 'features' }); }
    if (s.designs !== lastDesigns) { lastDesigns = s.designs; refreshDesignList(); }
  }));
  void loadAllowed().then((mod) => {
    if (disposed || !mod) return;
    gating.mod = mod;
    ed.emit({ type: 'features' });
  });

  refreshDesignList();
  syncTop();
  syncToolbar();
  evaluator.schedule(ed.design, 0);

  return () => {
    disposed = true;
    for (const f of offs) f();
    view.dispose();
    palette.dispose();
    inspector.dispose();
    results.dispose();
    evaluator.dispose();
    helpPop.remove();
    const tip = document.querySelector<HTMLElement>('.px-tooltip');
    if (tip) tip.style.display = 'none';
    root.replaceChildren();
  };
}

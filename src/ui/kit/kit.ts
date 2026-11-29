/** Pixel-styled DOM widgets. No framework: each factory returns a plain HTMLElement. */
import '@fontsource/silkscreen/400.css';
import '@fontsource/silkscreen/700.css';
import '@fontsource/pixelify-sans/400.css';
import '@fontsource/pixelify-sans/600.css';
import './pixel.css';
import { PAL } from '../../render/palette';

export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'gold' | 'neutral';
export type Child = Node | string | number | null | undefined | false | Child[];

export interface Props {
  class?: string; className?: string;
  style?: string | Partial<CSSStyleDeclaration>;
  dataset?: Record<string, string>;
  [attr: string]: unknown;
}

/** Re-apply palette colours as CSS variables (keeps pixel.css and palette.ts in sync). Runs on import. */
export function installTheme(root: HTMLElement = document.documentElement) {
  for (const [k, v] of Object.entries(PAL)) root.style.setProperty(`--c-${k}`, v);
}
if (typeof document !== 'undefined') { installTheme(); document.body?.classList.add('px-body'); }

function append(parent: Node, c: Child) {
  if (c === null || c === undefined || c === false) return;
  if (Array.isArray(c)) { for (const x of c) append(parent, x); return; }
  parent.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
}

/** Hyperscript: h('div', {class:'x', onclick: fn}, child, ...). `on*` props become listeners. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class' || k === 'className') el.className = String(v);
    else if (k === 'style') { if (typeof v === 'string') el.setAttribute('style', v); else Object.assign(el.style, v); }
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (v === true) el.setAttribute(k, '');
    else if (k in el && k !== 'list') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of children) append(el, c);
  return el;
}

// ---------------------------------------------------------------------------
export function panel(title: string, children: Child): HTMLElement {
  return h('section', { class: 'px-panel' }, h('header', { class: 'px-panel-title' }, title), h('div', { class: 'px-panel-body' }, children));
}

export type ButtonVariant = 'default' | 'primary' | 'danger' | 'good' | 'ghost';
export function button(label: Child, onClick?: (e: MouseEvent) => void, opts: { variant?: ButtonVariant; disabled?: boolean; title?: string } = {}): HTMLButtonElement {
  const b = h('button', {
    class: `px-btn${opts.variant && opts.variant !== 'default' ? ` px-${opts.variant}` : ''}`,
    type: 'button', disabled: opts.disabled, title: opts.title,
  }, label);
  if (onClick) b.addEventListener('click', (e) => { if (!b.disabled) onClick(e); });
  return b;
}

export interface TabItem { id: string; label: string }
export type TabsEl = HTMLElement & { select(id: string, silent?: boolean): void };
export function tabs(items: Array<TabItem | string>, onSelect: (id: string) => void, active?: string): TabsEl {
  const list = items.map((i) => (typeof i === 'string' ? { id: i, label: i } : i));
  const root = h('div', { class: 'px-tabs', role: 'tablist' }) as unknown as TabsEl;
  const btns = new Map<string, HTMLButtonElement>();
  const select = (id: string, silent = false) => {
    for (const [k, b] of btns) b.setAttribute('aria-selected', String(k === id));
    if (!silent) onSelect(id);
  };
  for (const it of list) {
    const b = h('button', { class: 'px-tab', type: 'button', role: 'tab', onclick: () => select(it.id) }, it.label);
    btns.set(it.id, b); root.appendChild(b);
  }
  root.select = select;
  if (list.length) select(active ?? list[0]!.id, true);
  return root;
}

export interface SliderOpts { min: number; max: number; step?: number; value: number; label?: string; format?: (v: number) => string; onInput?: (v: number) => void }
export type SliderEl = HTMLElement & { input: HTMLInputElement; set(v: number): void; get(): number };
export function slider(o: SliderOpts): SliderEl {
  const fmt = o.format ?? ((v: number) => String(v));
  const input = h('input', { type: 'range', min: String(o.min), max: String(o.max), step: String(o.step ?? 1), value: String(o.value) });
  const val = h('span', { class: 'px-slider-val' });
  const sync = () => {
    const v = Number(input.value);
    val.textContent = fmt(v);
    input.style.setProperty('--fill', `${((v - o.min) / (o.max - o.min || 1)) * 100}%`);
  };
  input.addEventListener('input', () => { sync(); o.onInput?.(Number(input.value)); });
  const root = h('label', { class: 'px-slider' }, h('div', { class: 'px-slider-head' }, h('span', null, o.label ?? ''), val), input) as unknown as SliderEl;
  root.input = input;
  root.set = (v) => { input.value = String(v); sync(); };
  root.get = () => Number(input.value);
  sync();
  return root;
}

export function select(options: Array<{ value: string; label: string } | string>, value: string, onChange: (v: string) => void): HTMLSelectElement {
  const s = h('select', { class: 'px-select' }, ...options.map((o) => {
    const opt = typeof o === 'string' ? { value: o, label: o } : o;
    return h('option', { value: opt.value }, opt.label);
  }));
  s.value = value;
  s.addEventListener('change', () => onChange(s.value));
  return s;
}

export type StatEl = HTMLElement & { set(value: Child, tone?: Tone): void };
export function stat(label: string, value: Child, opts: { tone?: Tone } = {}): StatEl {
  const v = h('div', { class: 'px-stat-value' }, value);
  const root = h('div', { class: `px-stat px-tone-${opts.tone ?? 'neutral'}` }, h('div', { class: 'px-stat-label' }, label), v) as unknown as StatEl;
  root.set = (nv, tone) => {
    v.replaceChildren(); append(v, nv);
    if (tone) root.className = `px-stat px-tone-${tone}`;
  };
  return root;
}

const TONE_VAR: Record<Tone, string> = { good: PAL.good, warn: PAL.warn, bad: PAL.bad, info: PAL.info, gold: PAL.au, neutral: PAL.si4 };
export type BarEl = HTMLElement & { set(v: number, tone?: Tone): void };
export function bar(value: number, opts: { tone?: Tone; label?: string } = {}): BarEl {
  const fill = h('div', { class: 'px-bar-fill' });
  const pct = h('span', null);
  const root = h('div', { class: 'px-bar' },
    opts.label ? h('div', { class: 'px-bar-label' }, h('span', null, opts.label), pct) : null,
    h('div', { class: 'px-bar-track' }, fill)) as unknown as BarEl;
  root.set = (v, tone) => {
    const c = Math.max(0, Math.min(1, v));
    fill.style.setProperty('--v', String(c));
    fill.style.setProperty('--tone', TONE_VAR[tone ?? opts.tone ?? 'neutral']);
    pct.textContent = `${Math.round(c * 100)}%`;
  };
  root.set(value);
  return root;
}

export function table(headers: string[], rows: Child[][]): HTMLTableElement {
  const isNum = (c: Child) => typeof c === 'number';
  return h('table', { class: 'px-table' },
    h('thead', null, h('tr', null, ...headers.map((t, i) => h('th', { class: rows.length && isNum(rows[0]![i]) ? 'px-num' : '' }, t)))),
    h('tbody', null, ...rows.map((r) => h('tr', null, ...r.map((c) => h('td', { class: isNum(c) ? 'px-num' : '' }, c))))));
}

let tipEl: HTMLElement | null = null;
/** Attach a hover/focus tooltip to an element. Returns the element. */
export function tooltip<T extends HTMLElement>(el: T, content: string | Node): T {
  const show = (e: Event) => {
    if (!tipEl) { tipEl = h('div', { class: 'px-tooltip', role: 'tooltip' }); document.body.appendChild(tipEl); }
    tipEl.replaceChildren(typeof content === 'string' ? document.createTextNode(content) : content.cloneNode(true));
    tipEl.style.display = 'block';
    const r = el.getBoundingClientRect();
    const m = e as MouseEvent;
    const tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
    let x = (m.clientX && e.type === 'mousemove' ? m.clientX + 12 : r.left), y = (m.clientX && e.type === 'mousemove' ? m.clientY + 16 : r.bottom + 8);
    x = Math.max(4, Math.min(innerWidth - tw - 4, x)); if (y + th > innerHeight - 4) y = Math.max(4, r.top - th - 8);
    tipEl.style.left = `${Math.round(x)}px`; tipEl.style.top = `${Math.round(y)}px`;
  };
  const hide = () => { if (tipEl) tipEl.style.display = 'none'; };
  el.addEventListener('mouseenter', show); el.addEventListener('mousemove', show); el.addEventListener('mouseleave', hide);
  el.addEventListener('focus', show); el.addEventListener('blur', hide);
  return el;
}

export interface ModalAction { label: string; onClick?: () => void | false; variant?: ButtonVariant }
export function modal(title: string, body: Child, actions: ModalAction[] = [{ label: 'OK', variant: 'primary' }]): { el: HTMLElement; close(): void } {
  const prev = document.activeElement as HTMLElement | null;
  const close = () => { backdrop.remove(); document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
  const btns = actions.map((a) => button(a.label, () => { if (a.onClick?.() !== false) close(); }, { variant: a.variant }));
  const box = panel(title, [body, h('div', { class: 'px-modal-actions' }, ...btns)]);
  box.classList.add('px-modal'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
  const backdrop = h('div', { class: 'px-modal-backdrop', onmousedown: (e: Event) => { if (e.target === backdrop) close(); } }, box);
  document.body.appendChild(backdrop);
  document.addEventListener('keydown', onKey);
  (btns[btns.length - 1] ?? box).focus?.();
  return { el: backdrop, close };
}

let toastBox: HTMLElement | null = null;
export function toast(message: string, tone: Tone = 'info', ms = 3200): HTMLElement {
  if (!toastBox || !toastBox.isConnected) { toastBox = h('div', { class: 'px-toasts', 'aria-live': 'polite' }); document.body.appendChild(toastBox); }
  const t = h('div', { class: 'px-toast', style: `--tone:${TONE_VAR[tone === 'neutral' ? 'info' : tone]}` }, message);
  toastBox.appendChild(t);
  setTimeout(() => { t.classList.add('px-out'); setTimeout(() => t.remove(), 220); }, ms);
  return t;
}

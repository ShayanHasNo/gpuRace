/** Small editor widgets built on the kit: research-gated selects and capped sliders. */
import { h, select, slider, tooltip, type SliderEl } from '../kit/kit';
import { NEEDS_RESEARCH, type Gating } from './gating';

export interface GOpt { value: string; label: string; feature?: string }

/** A kit select whose locked options are disabled and marked "needs research". */
export function gatedSelect(label: string, opts: GOpt[], value: string, gating: Gating, onChange: (v: string) => void): HTMLElement {
  const locked: string[] = [];
  const s = select(opts.map((o) => ({ value: o.value, label: o.label })), value, onChange);
  opts.forEach((o, i) => {
    const el = s.options[i]!;
    if (o.feature && !gating.allowed(o.feature) && o.value !== value) {
      el.disabled = true;
      el.textContent = `${o.label} (research)`;
      el.title = NEEDS_RESEARCH;
      locked.push(o.label);
    }
  });
  const row = h('label', { class: 'ed-field' }, h('span', { class: 'ed-field-label' }, label), s);
  if (locked.length) tooltip(row, `${NEEDS_RESEARCH}: ${locked.join(', ')}`);
  return row;
}

export interface CapSliderOpts {
  label: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  /** Highest value research allows (inclusive). */
  cap?: number;
  format?: (v: number) => string;
  hint?: string;
  onInput: (v: number) => void;
}

/** Kit slider that refuses values above a research cap and says so. */
export function capSlider(o: CapSliderOpts): SliderEl {
  const cap = o.cap ?? o.max;
  const s = slider({
    min: o.min, max: o.max, step: o.step, value: o.value, label: o.label, format: o.format,
    onInput: (v) => {
      if (v > cap) { s.set(cap); v = cap; }
      o.onInput(v);
    },
  });
  s.classList.add('ed-slider');
  if (cap < o.max) {
    s.style.setProperty('--cap', `${((cap - o.min) / (o.max - o.min || 1)) * 100}%`);
    s.classList.add('ed-capped');
    s.appendChild(h('div', { class: 'ed-cap-note' }, `Max ${o.format ? o.format(cap) : cap} · ${NEEDS_RESEARCH.toLowerCase()} for more`));
  }
  if (o.hint) tooltip(s, o.hint);
  return s;
}

export function readout(label: string, value = '-'): HTMLElement & { set(v: string, tone?: string): void } {
  const v = h('span', { class: 'ed-ro-val' }, value);
  const el = h('div', { class: 'ed-ro' }, h('span', { class: 'ed-ro-label' }, label), v) as unknown as HTMLElement & { set(v: string, tone?: string): void };
  el.set = (nv, tone) => { if (v.textContent !== nv) v.textContent = nv; v.dataset.tone = tone ?? ''; };
  return el;
}

export const fmt = {
  n: (v: number, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '-'),
  pct: (v: number, d = 0) => (Number.isFinite(v) ? `${(v * 100).toFixed(d)}%` : '-'),
  money: (v: number) => {
    if (!Number.isFinite(v)) return '-';
    const a = Math.abs(v);
    return a >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : a >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : a >= 1e4 ? `$${(v / 1e3).toFixed(1)}k` : `$${v.toFixed(0)}`;
  },
  gb: (v: number) => (v >= 1 ? `${v} GB` : `${Math.round(v * 1000)} MB`),
};

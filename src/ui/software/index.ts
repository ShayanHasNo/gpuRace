/**
 * Software desk: the driver team, the software budget it gives every design, and how mature
 * the drivers are for each architecture family the company has in silicon.
 */
import { salaryAt, softwareBudget } from '../../game/game';
import { familyOf } from '../../game/spec';
import type { App } from '../app';
import { bar, button, h, panel, table, toast } from '../kit/kit';
import '../shared';

const pct = (v: number) => `${Math.round(v * 100)}%`;

export function mountSoftwareScreen(root: HTMLElement, app: App): () => void {
  const render = () => {
    const s = app.store.get();
    const budget = softwareBudget(s);
    const hire = (delta: number) => {
      const r = app.actions.hire('driverDevs', delta);
      if (!r.ok && r.message) toast(r.message, 'bad');
    };
    const families = new Map<string, string[]>();
    for (const d of s.designs) {
      const f = familyOf(d.design);
      families.set(f, [...(families.get(f) ?? []), d.design.name]);
    }
    const rows = [...families.entries()].map(([f, names]) => {
      const m = s.maturity[f] ?? 0.15;
      const inSilicon = s.products.some((p) => p.owner === 'player' && p.status !== 'discontinued' && p.spec.family === f);
      return [
        names.join(', '),
        h('span', { class: 'sc-sub', title: f }, f.split('|').slice(0, 6).join(' · ')),
        bar(m, { label: pct(m), tone: m > 0.6 ? 'good' : m > 0.3 ? 'warn' : 'bad' }),
        inSilicon ? 'maturing each month' : 'waiting for silicon',
      ];
    });
    root.replaceChildren(
      h(
        'div',
        { class: 'px-col', style: 'padding:10px; max-width:980px; margin:0 auto;' },
        panel(
          'Driver team',
          h(
            'div',
            { class: 'px-col' },
            h(
              'div',
              { class: 'px-row' },
              button('-', () => hire(-1)),
              h('b', null, `${s.staff.driverDevs} developer${s.staff.driverDevs === 1 ? '' : 's'}`),
              button('+', () => hire(1)),
              h('span', { class: 'sc-sub' }, `$${Math.round(salaryAt(s.month)).toLocaleString()} a month each`),
            ),
            bar(budget, { label: `Software budget ${pct(budget)}`, tone: 'info' }),
            h(
              'p',
              { class: 'sc-sub' },
              'The budget is how much compiler and driver work a design can draw on. Each design decides where to spend it (shader compilation, batching, scheduler hints, memory locality) in the Software tab of the architecture workstation. More developers help with diminishing returns.',
            ),
          ),
        ),
        panel(
          'Driver maturity by architecture family',
          rows.length
            ? h(
                'div',
                { class: 'px-col' },
                table(['Designs', 'Family traits', 'Maturity', 'Status'], rows),
                h(
                  'p',
                  { class: 'sc-sub' },
                  'Drivers mature only for architectures the company has taped out, and faster with a bigger team. Designs that share structure (the same kinds of blocks, scheduler policies and clocking) share drivers; a radically different architecture starts again near the bottom. Immature drivers cost compatibility and blunt software optimisations.',
                ),
              )
            : h('p', { class: 'sc-sub' }, 'No designs on file yet.'),
        ),
      ),
    );
  };
  const off = app.store.subscribe(render);
  render();
  return () => {
    off();
    root.replaceChildren();
  };
}

/**
 * What employees say. Every line is built from the current state of the company and the
 * simulator's own numbers for the player's latest design; nothing here is flavour text.
 */
import { softwareBudget } from '../game/game';
import { RESEARCH_BY_ID } from '../game/research';
import { familyOf } from '../game/spec';
import type { GameState } from '../game/types';
import { evaluate } from '../sim/evaluate';
import { analyzeLayout } from '../sim/layout';
import { manufacture } from '../sim/manufacturing';
import type { Report } from '../sim/types';
import { WORKLOADS } from '../sim/workloads';
import type { App } from '../ui/app';
import type { NpcSpec } from './types';

const ROLE: Record<NpcSpec['role'], string> = {
  architect: 'GPU architect',
  test: 'Validation engineer',
  software: 'Driver developer',
  research: 'Research scientist',
};

const pct = (v: number) => `${Math.round(v * 100)}%`;

function latestDesign(state: GameState) {
  return state.designs.slice().sort((a, b) => b.updatedMonth - a.updatedMonth)[0];
}

export function employeeSays(npc: NpcSpec, state: GameState, app: App): { role: string; lines: string[] } {
  const lines: string[] = [];
  const saved = latestDesign(state);
  let report: Report | null = null;
  if (saved) {
    const layout = analyzeLayout(saved.design, app.tech);
    if (layout.valid) report = evaluate(saved.design, WORKLOADS[0], app.evalContext(saved.design), layout);
    else if (npc.role === 'architect' || npc.role === 'test') {
      lines.push(`${saved.design.name} will not run as drawn: ${layout.issues.find((i) => i.severity === 'error')?.message ?? 'it has errors.'}`);
    }
  }

  switch (npc.role) {
    case 'architect': {
      if (!saved) {
        lines.push('There is no design on file yet. The workstation behind me is free whenever you want to start one.');
        break;
      }
      if (report) {
        const top = report.bottlenecks[0];
        if (top) lines.push(`On ${WORKLOADS[0].name}, the biggest thing holding ${saved.design.name} back: ${top.label} That accounts for about ${pct(top.share)} of what it could be doing.`);
        else lines.push(`${saved.design.name} is well balanced on ${WORKLOADS[0].name}; nothing stands out as a bottleneck.`);
        const slow = report.issues.find((i) => i.code === 'clock-limited');
        if (slow) lines.push(slow.message);
        const caches = report.blocks.filter((b) => b.kind === 'cache');
        if (caches.length) {
          const c = caches[0];
          lines.push(`Its first cache holds ${Math.round(c.capacityKB ?? 0)} KB and is hitting ${pct(c.hitRate ?? 0)} of the time on that workload.`);
        } else {
          lines.push('It has no cache at all, so every memory touch goes out to the board.');
        }
      }
      break;
    }
    case 'test': {
      if (!saved || !report) {
        lines.push('The bench is set up and idle. Bring me a design and we can put real workloads through it.');
        break;
      }
      lines.push(
        `Last numbers I have for ${saved.design.name}: ${report.powerW.toFixed(1)} W at the wall, hottest spot ${report.peakTempC.toFixed(0)} C${report.throttle > 0.02 ? `, and it is throttling ${pct(report.throttle)} of its clock away` : ', no throttling'}.`,
      );
      const m = manufacture({ design: saved.design, tech: app.tech, fmaxGHz: 1, seed: state.seed });
      lines.push(
        `If we built it today I would expect ${pct(m.yield)} of dies to work (${pct(m.defectYield)} survive defects, ${pct(m.speedYield)} of those make timing), about $${Math.round(m.unitCost)} a card.`,
      );
      lines.push('Run the matrix and image workloads at a few sizes on the bench: designs that look alike on paper often split apart once the data stops fitting in cache.');
      break;
    }
    case 'software': {
      const budget = softwareBudget(state);
      const n = state.staff.driverDevs;
      lines.push(`There ${n === 1 ? 'is one of us' : `are ${n} of us`} on drivers, which gets you roughly ${pct(budget)} of the compiler and driver work a design could use.`);
      if (saved) {
        const m = state.maturity[familyOf(saved.design)] ?? 0.15;
        lines.push(
          `Drivers for ${saved.design.name}'s kind of architecture are about ${pct(m)} mature. ${m < 0.4 ? 'Expect games to hit rough edges until we have had it in silicon for a while.' : 'Most titles run cleanly on it now.'}`,
        );
        if (report) lines.push(`Compatibility on the current build is ${pct(report.compatibility)}. Change the architecture a lot and we start over on part of that.`);
      }
      break;
    }
    case 'research': {
      const r = state.research;
      if (r.active && RESEARCH_BY_ID[r.active]) {
        const item = RESEARCH_BY_ID[r.active];
        const rate = 10 * state.staff.researchers;
        const left = Math.max(0, item.cost - r.progress);
        lines.push(`We are working on ${item.name}: ${pct(Math.min(1, r.progress / item.cost))} done, about ${rate > 0 ? Math.ceil(left / rate) : '?'} months to go at our pace.`);
        lines.push(item.description);
      } else {
        lines.push('The lab is between projects. Pick a direction at the terminal and we will get started.');
      }
      lines.push(`${r.done.length} lines of research are finished. Remember that none of it makes a chip faster on its own; it only gives the architects more options.`);
      break;
    }
  }
  return { role: ROLE[npc.role], lines };
}

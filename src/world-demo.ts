/** Full-window walkable office with stub station overlays. Open /world-demo.html. */
import { mountWorld } from './world/engine';
import { OFFICE } from './world/map';
import type { StationId, WorldActivity } from './world/types';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const overlay = $('overlay');
const overlayText = $('overlay-text');
const bench = $<HTMLInputElement>('bench');
const attn = $<HTMLInputElement>('attn');
const visitedEl = $('visited');

let open = false;
const activity: WorldActivity = { benchRunning: false, attention: [] };
bench.addEventListener('change', () => { activity.benchRunning = bench.checked; });
attn.addEventListener('change', () => { activity.attention = attn.checked ? ['research', 'conference'] : []; });

function show(html: string) {
  overlayText.innerHTML = html;
  overlay.classList.add('open');
  open = true;
  world.pause();
}

const world = mountWorld($('world'), OFFICE, {
  onInteract(station, obj) {
    show(`Opened: <b>${station}</b> <span style="color:#6f8a7b">(${obj.label ?? obj.id})</span> — press Esc`);
    visitedEl.textContent = `visited: ${world.visited().join(', ')}`;
  },
  onTalk(npc) {
    show(`Talking to <b>${npc.name}</b> (${npc.role}) — press Esc`);
  },
  activity: () => activity,
});

function close() {
  if (!open) return;
  open = false;
  overlay.classList.remove('open');
  world.resume();
}
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
overlay.addEventListener('pointerdown', close);

const STATIONS: StationId[] = ['executive', 'architecture', 'testing', 'research', 'software', 'conference', 'hardware-lab', 'fab'];
for (const st of STATIONS) {
  const b = document.createElement('button');
  b.textContent = st;
  b.dataset.station = st;
  b.addEventListener('click', () => { world.travel(st); b.blur(); });
  $('travel').appendChild(b);
}
for (const el of [bench, attn]) el.addEventListener('change', () => el.blur());

(window as unknown as { world: typeof world }).world = world;

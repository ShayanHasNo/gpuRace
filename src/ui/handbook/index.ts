/**
 * Engineering Handbook screen: the in-game encyclopedia. Two chapters read in order and a
 * reference section with one entry per thing in the model. Content lives in src/handbook.
 */
import type { App } from '../app';
import { h } from '../kit/kit';
import { setHandbookApp } from './link';
import { mountReader } from './reader';

export { handbookLink, openHandbook, setHandbookApp, setHandbookOpener } from './link';

/**
 * The full handbook as a station screen. Opens at `params.key` if given, else where the reader
 * last was, else the first chapter.
 */
export function mountHandbookScreen(root: HTMLElement, app: App, params?: { key?: string }): () => void {
  setHandbookApp(app);
  const host = h('div', { class: 'hb-host' });
  root.replaceChildren(host);
  const dispose = mountReader(host, app, { initial: params?.key });
  return () => {
    dispose();
    host.remove();
  };
}

/** The same reader in a contained overlay with a Close button (Esc closes it too). */
export function mountHandbookOverlay(host: HTMLElement, app: App, key: string, onClose: () => void): () => void {
  setHandbookApp(app);
  const box = h('div', { class: 'hb-host hb-overlay', role: 'dialog', 'aria-label': 'Engineering handbook' });
  host.append(box);
  let closed = false;
  const dispose = mountReader(box, app, {
    initial: key,
    onClose: () => {
      if (closed) return;
      closed = true;
      onClose();
    },
  });
  return () => {
    closed = true;
    dispose();
    box.remove();
  };
}

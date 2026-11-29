/**
 * Keyboard and pointer input for the world. Keys are read from window, but events whose target
 * is a form field (input/select/textarea/contenteditable) are ignored, and while disabled
 * (world paused) nothing is captured or prevented, so a station interface owns the keyboard.
 */

export interface PointerTap {
  clientX: number;
  clientY: number;
}

export interface WorldInput {
  /** Held direction, each component -1..1. */
  axis(): { x: number; y: number };
  /** True once per press of E / Enter / Space. */
  takeAction(): boolean;
  /** Pointer taps on the canvas since the last call. */
  takeTaps(): PointerTap[];
  setEnabled(on: boolean): void;
  /** Forget held keys and queued presses. */
  release(): void;
  destroy(): void;
}

const MOVE: Record<string, [number, number]> = {
  KeyW: [0, -1], ArrowUp: [0, -1],
  KeyS: [0, 1], ArrowDown: [0, 1],
  KeyA: [-1, 0], ArrowLeft: [-1, 0],
  KeyD: [1, 0], ArrowRight: [1, 0],
};
const ACTION = new Set(['KeyE', 'Enter', 'Space', 'NumpadEnter']);

export function isTypingTarget(t: EventTarget | null): boolean {
  if (!t || typeof (t as HTMLElement).tagName !== 'string') return false;
  const el = t as HTMLElement;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || el.isContentEditable;
}

export function createInput(surface: HTMLElement): WorldInput {
  const held = new Set<string>();
  let action = false;
  let taps: PointerTap[] = [];
  let enabled = true;

  const onKeyDown = (e: KeyboardEvent) => {
    if (!enabled || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isTypingTarget(e.target) || isTypingTarget(document.activeElement)) return;
    const code = e.code;
    if (MOVE[code]) {
      held.add(code);
      e.preventDefault();
    } else if (ACTION.has(code)) {
      // a focused button would also "click" on Enter/Space; let it have those keys
      if ((code === 'Enter' || code === 'Space') && (e.target as HTMLElement)?.tagName === 'BUTTON') return;
      if (!e.repeat) action = true;
      e.preventDefault();
    }
  };
  const onKeyUp = (e: KeyboardEvent) => {
    held.delete(e.code);
  };
  const onBlur = () => held.clear();
  const onPointerDown = (e: PointerEvent) => {
    if (!enabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    taps.push({ clientX: e.clientX, clientY: e.clientY });
    e.preventDefault();
  };
  const onVisibility = () => { if (document.hidden) held.clear(); };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  document.addEventListener('visibilitychange', onVisibility);
  surface.addEventListener('pointerdown', onPointerDown);

  return {
    axis() {
      let x = 0, y = 0;
      for (const c of held) { const m = MOVE[c]; if (m) { x += m[0]; y += m[1]; } }
      return { x: Math.sign(x), y: Math.sign(y) };
    },
    takeAction() { const a = action; action = false; return a; },
    takeTaps() { const t = taps; taps = []; return t; },
    setEnabled(on: boolean) { enabled = on; if (!on) { held.clear(); action = false; taps = []; } },
    release() { held.clear(); action = false; taps = []; },
    destroy() {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
      surface.removeEventListener('pointerdown', onPointerDown);
    },
  };
}

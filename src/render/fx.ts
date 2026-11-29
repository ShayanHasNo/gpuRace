/** Tiny feedback helpers: floating numbers, sparkle bursts, screen shake, flashes and tweens. */
import { drawText, type FontName } from './font';
import { ctxOf, type DrawTarget } from './surface';
import { PAL, alpha as rgba } from './palette';

export const ease = {
  linear: (t: number) => t,
  outQuad: (t: number) => 1 - (1 - t) * (1 - t),
  outCubic: (t: number) => 1 - Math.pow(1 - t, 3),
  inQuad: (t: number) => t * t,
  inOutQuad: (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  outBack: (t: number) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); },
};

interface FloatText { x: number; y: number; text: string; color: string; font: FontName; age: number; life: number; rise: number }
interface Particle { x: number; y: number; vx: number; vy: number; age: number; life: number; color: string; size: number; gravity: number }
interface Tween { age: number; ms: number; from: number; to: number; ease: (t: number) => number; update: (v: number) => void; done?: () => void }

export class Fx {
  private texts: FloatText[] = [];
  private parts: Particle[] = [];
  private tweens: Tween[] = [];
  private shakeAmp = 0; private shakeLeft = 0; private shakeTotal = 1;
  private flashes: Array<{ color: string; age: number; ms: number; peak: number }> = [];
  private seed = 12345;
  private rnd() { this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0; return this.seed / 4294967296; }

  get active(): boolean { return this.texts.length + this.parts.length + this.tweens.length + this.flashes.length > 0 || this.shakeLeft > 0; }

  /** A number/text that rises and fades. */
  floatText(x: number, y: number, text: string, opts: { color?: string; font?: FontName; ms?: number; rise?: number } = {}) {
    this.texts.push({ x, y, text, color: opts.color ?? PAL.good, font: opts.font ?? 'small', age: 0, life: opts.ms ?? 1100, rise: opts.rise ?? 14 });
  }

  /** Burst of square sparkles with a little gravity. */
  sparkle(x: number, y: number, opts: { color?: string; count?: number; speed?: number; ms?: number } = {}) {
    const n = opts.count ?? 14, sp = opts.speed ?? 40;
    const cols = [opts.color ?? PAL.au, PAL.white, PAL.auHi];
    for (let i = 0; i < n; i++) {
      const a = this.rnd() * Math.PI * 2, s = sp * (0.3 + this.rnd() * 0.9);
      this.parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - sp * 0.3, age: 0, life: (opts.ms ?? 700) * (0.6 + this.rnd() * 0.6), color: cols[i % cols.length]!, size: this.rnd() < 0.3 ? 2 : 1, gravity: sp * 1.2 });
    }
  }

  /** Screen shake of up to `amount` px for `ms`. Read the offset with shakeOffset(). */
  shake(amount = 3, ms = 260) { this.shakeAmp = Math.max(this.shakeAmp * (this.shakeLeft > 0 ? 1 : 0), amount); this.shakeLeft = ms; this.shakeTotal = ms; }
  shakeOffset(): { x: number; y: number } {
    if (this.shakeLeft <= 0) return { x: 0, y: 0 };
    const k = this.shakeLeft / this.shakeTotal;
    const amp = this.shakeAmp * k;
    return { x: Math.round((this.rnd() * 2 - 1) * amp), y: Math.round((this.rnd() * 2 - 1) * amp) };
  }

  /** Full-screen colour flash that fades out. */
  flash(color: string = PAL.white, ms = 180, peak = 0.5) { this.flashes.push({ color, age: 0, ms, peak }); }

  tween(from: number, to: number, ms: number, update: (v: number) => void, opts: { ease?: (t: number) => number; done?: () => void } = {}) {
    this.tweens.push({ age: 0, ms, from, to, ease: opts.ease ?? ease.outCubic, update, done: opts.done });
  }

  update(dtMs: number) {
    for (const t of this.texts) t.age += dtMs;
    this.texts = this.texts.filter((t) => t.age < t.life);
    const dt = dtMs / 1000;
    for (const p of this.parts) { p.age += dtMs; p.vy += p.gravity * dt; p.x += p.vx * dt; p.y += p.vy * dt; }
    this.parts = this.parts.filter((p) => p.age < p.life);
    for (const f of this.flashes) f.age += dtMs;
    this.flashes = this.flashes.filter((f) => f.age < f.ms);
    this.shakeLeft = Math.max(0, this.shakeLeft - dtMs);
    for (const tw of this.tweens) { tw.age += dtMs; const k = Math.min(1, tw.age / tw.ms); tw.update(tw.from + (tw.to - tw.from) * tw.ease(k)); }
    const done = this.tweens.filter((t) => t.age >= t.ms);
    this.tweens = this.tweens.filter((t) => t.age < t.ms);
    for (const t of done) t.done?.();
  }

  /** Draw particles, floating text and flashes over a surface of the given size. */
  draw(target: DrawTarget, w: number, h: number) {
    const ctx = ctxOf(target);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    for (const p of this.parts) {
      const k = p.age / p.life;
      ctx.globalAlpha = k > 0.6 ? 1 - (k - 0.6) / 0.4 : 1;
      ctx.fillStyle = p.color;
      ctx.fillRect(Math.round(p.x), Math.round(p.y), p.size, p.size);
    }
    ctx.globalAlpha = 1;
    for (const t of this.texts) {
      const k = t.age / t.life;
      const y = t.y - ease.outQuad(k) * t.rise;
      ctx.globalAlpha = k > 0.7 ? 1 - (k - 0.7) / 0.3 : 1;
      drawText(ctx, t.text, t.x, y, { color: t.color, shadow: PAL.void, align: 'center', font: t.font });
    }
    ctx.globalAlpha = 1;
    for (const f of this.flashes) {
      const k = f.age / f.ms;
      ctx.fillStyle = rgba(f.color, f.peak * (1 - k) * (1 - k));
      ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();
  }
}

/** Flash a rectangle (e.g. a block) additively; t goes 0 -> 1 over the flash. */
export function flashRect(target: DrawTarget, x: number, y: number, w: number, h: number, t: number, color: string = PAL.white) {
  const ctx = ctxOf(target);
  const k = Math.max(0, 1 - t);
  if (k <= 0) return;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = rgba(color, 0.55 * k * k);
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

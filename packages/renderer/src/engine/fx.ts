import { latestEmphasis, type ShotPlan } from './plan.ts';

// Emphasis effects as pure math. A beat of act "emphasize" starts an effect; each style has its own natural length:
// a pulse or shake is over in under half a second, a highlight or underline lingers so the viewer can read it.

export interface Fx {
  /** multiplier on the element's scale (1 = none) */
  scale: number;
  /** horizontal shake in px */
  shakeX: number;
  /** 0..1 strength of an accent highlight behind the element */
  highlight: number;
  /** 0..1 progress of an accent underline drawn under the text */
  underline: number;
}

export const NO_FX: Fx = { scale: 1, shakeX: 0, highlight: 0, underline: 0 };

export const EMPHASIS_FRAMES: Record<string, number> = { pulse: 14, shake: 14, highlight: 42, underline: 48 };

export function emphasisFx(plan: ShotPlan, target: string, frame: number): Fx {
  const e = latestEmphasis(plan, target, frame);
  if (!e) return NO_FX;
  const length = EMPHASIS_FRAMES[e.style] ?? 14;
  if (e.elapsed >= length) return e.style === 'underline' ? { ...NO_FX, underline: 1 } : NO_FX; // an underline stays once drawn
  const t = e.elapsed / length;
  switch (e.style) {
    case 'pulse':
      return { ...NO_FX, scale: 1 + 0.07 * Math.sin(Math.PI * t) };
    case 'shake':
      return { ...NO_FX, shakeX: Math.sin(t * Math.PI * 6) * 12 * (1 - t) };
    case 'highlight': {
      const up = Math.min(1, t / 0.2);
      const down = Math.min(1, (1 - t) / 0.35);
      return { ...NO_FX, highlight: Math.min(up, down) };
    }
    case 'underline':
      return { ...NO_FX, underline: Math.min(1, t / 0.4) };
    default:
      return NO_FX;
  }
}

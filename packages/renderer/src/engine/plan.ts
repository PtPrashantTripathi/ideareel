import type { ResolvedShot } from '@ideareel/contracts';

// Shot plan: pure, format-free, no React. Turns a resolved shot's beats (absolute timeline frames) into the per-target facts every
// template needs: WHEN a target appears, and WHEN it is emphasized. Time and geometry are separate on purpose: this module never
// sees a format, so both formats get identical frame numbers (a parity test asserts it).

export interface Emphasis {
  /** shot-relative frame the emphasis starts */
  frame: number;
  style: string;
}

export interface ShotPlan {
  /** shot-relative frame at which each target becomes visible. A target that is absent here is visible from the start. */
  revealAt: Record<string, number>;
  emphasis: Record<string, Emphasis[]>;
}

const isOrdinal = (target: string): boolean => /\d+$/.test(target);

export function buildShotPlan(shot: ResolvedShot): ShotPlan {
  const revealAt: Record<string, number> = {};
  const emphasis: Record<string, Emphasis[]> = {};
  for (const beat of shot.beats) {
    if (beat.target === undefined) continue;
    const frame = Math.max(0, beat.frame - shot.from);
    if (beat.act === 'reveal') {
      // the earliest reveal wins if a target is (wrongly) revealed twice
      revealAt[beat.target] = Math.min(revealAt[beat.target] ?? Number.POSITIVE_INFINITY, frame);
    } else if (beat.act === 'emphasize') {
      (emphasis[beat.target] ??= []).push({ frame, style: beat.style ?? 'pulse' });
    }
  }
  // Ordinal targets (item1..itemN) are hidden until revealed. The compiler guarantees each has a reveal beat; if one is somehow missing,
  // show it from the start rather than hiding it forever.
  for (const target of Object.keys(shot.text)) {
    if (isOrdinal(target) && revealAt[target] === undefined) revealAt[target] = 0;
  }
  return { revealAt, emphasis };
}

/** 0 before the reveal, then eases to 1 over `frames` (linear 0..1; callers apply spring/easing). */
export function revealProgress(plan: ShotPlan, target: string, frame: number, frames: number): number {
  const at = plan.revealAt[target];
  if (at === undefined) return 1;
  if (frame < at) return 0;
  return Math.min(1, (frame - at) / Math.max(1, frames));
}

/** The most recent emphasis on a target that has already started, with how many frames ago; null before the first one. The caller
 *  decides how long each style lasts (a pulse is short, a highlight lingers) and treats older ones as finished. */
export function latestEmphasis(plan: ShotPlan, target: string, frame: number): { style: string; elapsed: number } | null {
  const list = plan.emphasis[target];
  if (!list) return null;
  let active: Emphasis | null = null;
  for (const e of list) if (e.frame <= frame && (active === null || e.frame > active.frame)) active = e;
  return active ? { style: active.style, elapsed: frame - active.frame } : null;
}

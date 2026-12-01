import { layerOf, type PlannerDiag } from './core/index.ts';

// Small helpers over lists of findings, shared by the stages and the repair loop.

export const errorsOf = (diags: readonly PlannerDiag[]): PlannerDiag[] => diags.filter((d) => d.level === 'error');
export const countErrors = (diags: readonly PlannerDiag[]): number => diags.reduce((n, d) => n + (d.level === 'error' ? 1 : 0), 0);

/** "s3" -> 2 (0-based). Findings that belong to no scene (cast, palette, totals) give null. */
export function sceneIndexOf(diag: PlannerDiag): number | null {
  const id = diag.scene ?? /^(s\d+)(?:\.|$)/.exec(diag.ref ?? '')?.[1];
  const m = id === undefined ? null : /^s(\d+)$/.exec(id);
  return m ? Number(m[1]) - 1 : null;
}

/** The deterministic repairs an autofix made, as info findings (they document what the planner changed in the model's answer). */
export function autofixNotes(fixes: readonly string[], scene?: string): PlannerDiag[] {
  return fixes.map((msg) => (scene === undefined ? { level: 'info', code: 'AUTOFIX', msg } : { level: 'info', code: 'AUTOFIX', msg, scene, ref: scene }));
}

/**
 * Findings with the same code, place and text are one finding: scene-level and whole-video validators overlap on purpose (the first
 * one wins, so list the scene-level findings first: their paths and allowed values are the ones a repair prompt needs). The place is
 * the finding's ref ("s3.1.beats[1]") because both validators agree on it, while their JSON paths differ by a trailing field.
 */
export function dedupeDiags(diags: readonly PlannerDiag[]): PlannerDiag[] {
  const seen = new Map<string, PlannerDiag>();
  for (const d of diags) {
    const key = `${d.level}|${d.code}|${d.scene ?? ''}|${d.ref ?? d.path ?? ''}|${d.msg}`;
    if (!seen.has(key)) seen.set(key, d);
  }
  return [...seen.values()];
}

/** Variety findings (layer 6) are style advice: after the repair passes they stay in the report as warnings instead of blocking. */
export const isVariety = (diag: PlannerDiag): boolean => layerOf(diag.code) === 6;

import type { FitReport, Storyboard } from '@ideareel/contracts';
import { MAX_SECONDS, MIN_SECONDS, PROFILE_WPM, SCENE_WORDS, calibrationFromFit, wordBudget, type Brief, type PlannerDiag } from './core/index.ts';
import { finishEdit, loadProject, rewriteScene } from './edit.ts';
import { firstFailure, runPool } from './pool.ts';
import { repairScenes } from './repair.ts';
import { finishRun, openRun, provenanceOf } from './run.ts';
import { sceneIdOf } from './stages/scene.ts';
import { projectFiles } from './store/project.ts';
import type { PlanOptions, PlanResult } from './types.ts';

// Duration control after the voice and the compiler have measured the video (docs/design/01 algorithm F). The compiler reports
// measurements only (FitReport); the decisions live here: which scenes to trim or expand, and by how many words. This file holds the
// pure decision; the REWRITE calls that carry it out are below it (refit).

/** Stop when the measured length is within this many percent of the target (and inside 60-180 s). */
export const FIT_TOLERANCE_PCT = 15;
/** Pauses, holds and transitions do not scale with the word count, so a change in words moves the length by only this share. */
export const FIT_DAMPING = 0.85;
/** Allocation stops once this share of the needed words is covered. */
export const FIT_COVERAGE = 0.9;
/** A scene gives up at most this share of its words, and never goes below the minimum scene length. */
export const TRIM_MAX_SHARE = 0.35;
/** A hook or an outro this short is already as short as it can be. */
export const TRIM_PROTECTED = { kinds: ['hook', 'outro'], belowWords: 18 } as const;
/** A scene gains at most this share of its words, and never grows past the maximum scene length. */
export const EXPAND_MAX_SHARE = 0.4;
/** Only scenes that explain something can take more words without padding. */
export const EXPAND_KINDS = ['explain', 'data', 'story'] as const;

/** What the fit loop needs to know about a scene of the storyboard. */
export interface FitScene {
  id: string;
  kind: string;
  locked: boolean;
}

export interface FitEdit {
  /** 0-based position of the scene in the storyboard. */
  index: number;
  id: string;
  direction: 'trim' | 'expand';
  fromWords: number;
  toWords: number;
}

export type FitDecision =
  /** The video is inside the tolerance and the 60-180 s window: nothing to do. */
  | { action: 'ok'; deviationPct: number }
  | { action: 'rewrite'; edits: FitEdit[]; needWords: number; coveredWords: number }
  /** The video is off, but no unlocked scene can absorb the change. */
  | { action: 'stuck'; reason: string; needWords: number };

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
};

/** Speaking rate (words per second): the median over the measured scenes, else over the voices, else the explainer default. */
function speakingRate(fit: FitReport): number {
  const perScene = fit.scenes.filter((s) => s.words > 0 && s.voiceSeconds > 0).map((s) => s.words / s.voiceSeconds);
  if (perScene.length > 0) return median(perScene);
  const perVoice = Object.values(fit.wpsByVoice).filter((w) => w > 0);
  return perVoice.length > 0 ? median(perVoice) : PROFILE_WPM.explainer / 60;
}

export function decideFit(scenes: readonly FitScene[], fit: FitReport): FitDecision {
  const deviationPct = fit.targetS > 0 ? ((fit.actualS - fit.targetS) / fit.targetS) * 100 : 0;
  if (Math.abs(deviationPct) <= FIT_TOLERANCE_PCT && fit.actualS >= MIN_SECONDS && fit.actualS <= MAX_SECONDS) return { action: 'ok', deviationPct };

  const aimS = Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, fit.targetS));
  const needWords = Math.round((aimS - fit.actualS) * speakingRate(fit) * FIT_DAMPING);
  if (needWords === 0) return { action: 'stuck', reason: 'the length is off by less than one word of speech', needWords };
  const trimming = needWords < 0;

  const measured = new Map(fit.scenes.map((s) => [s.id, s.words]));
  const candidates = scenes.flatMap((scene, index) => {
    const words = measured.get(scene.id);
    if (scene.locked || words === undefined) return [];
    if (trimming) {
      if ((TRIM_PROTECTED.kinds as readonly string[]).includes(scene.kind) && words < TRIM_PROTECTED.belowWords) return [];
      return [{ index, id: scene.id, words, capacity: Math.floor(Math.min(words * TRIM_MAX_SHARE, words - SCENE_WORDS.min)) }];
    }
    if (!(EXPAND_KINDS as readonly string[]).includes(scene.kind)) return [];
    return [{ index, id: scene.id, words, capacity: Math.floor(Math.min(words * EXPAND_MAX_SHARE, SCENE_WORDS.max - words)) }];
  });
  // trim the longest scenes first, expand the shortest first; ties keep storyboard order
  const ranked = candidates.filter((c) => c.capacity > 0).sort((a, b) => (trimming ? b.words - a.words : a.words - b.words) || a.index - b.index);

  const wanted = Math.abs(needWords);
  const edits: FitEdit[] = [];
  let covered = 0;
  for (const scene of ranked) {
    if (covered >= wanted * FIT_COVERAGE) break;
    const take = Math.min(scene.capacity, wanted - covered);
    covered += take;
    edits.push({ index: scene.index, id: scene.id, direction: trimming ? 'trim' : 'expand', fromWords: scene.words, toWords: trimming ? scene.words - take : scene.words + take });
  }
  if (edits.length === 0) {
    const locked = scenes.filter((s) => s.locked).length;
    return { action: 'stuck', reason: `no unlocked scene can ${trimming ? 'give up' : 'take'} words (${locked} of ${scenes.length} scenes are locked)`, needWords };
  }
  return { action: 'rewrite', edits, needWords, coveredWords: covered };
}

// ---------------------------------------------------------------- one refit pass

/**
 * The brief with its word budget recalibrated to the voice that was measured. The first budget assumed a default speaking rate; once
 * the rate is known the words that fit the target are fewer or more, and validating a trimmed video against the old budget would
 * report the trim itself as an error.
 */
function calibratedBrief(brief: Brief, fit: FitReport, cast: Storyboard['cast']): Brief {
  const measured = wordBudget({ targetSeconds: brief.targetSeconds, style: brief.style, tone: brief.tone }, calibrationFromFit(fit, cast));
  return { ...brief, budget: { ...brief.budget, wpm: measured.wpm, words: measured.words } };
}

const instructionFor = (edit: FitEdit): string =>
  edit.direction === 'trim'
    ? `Trim this scene to about ${edit.toWords} words (it has ${edit.fromWords} now). Keep the key facts and the visual intent; cut filler, not meaning.`
    : `Expand this scene to about ${edit.toWords} words (it has ${edit.fromWords} now). Add one concrete detail or example that serves the takeaway; keep the visual intent.`;

/**
 * One pass of algorithm F: decide from the measurements which unlocked scenes to trim or expand, REWRITE only those, repair them and
 * validate the whole video. The CALLER loops (at most two passes: voice, compile, measure, refit) and decides when to give up (exit 4),
 * because only it can re-synthesize the changed lines and re-measure. Nothing is written when the video is already inside the tolerance
 * or no scene can absorb the change (status 'stopped' with a finding that says why).
 */
export async function refit(opts: PlanOptions & { fit: FitReport }): Promise<PlanResult> {
  const loaded = loadProject(projectFiles(opts.projectDir));
  const run = openRun({ ...opts, brief: calibratedBrief(opts.brief, opts.fit, loaded.storyboard.cast) }, 'fit');
  const { ctx } = run;
  const decision = decideFit(
    loaded.storyboard.scenes.map((s) => ({ id: s.id, kind: s.kind, locked: s.locked })),
    opts.fit,
  );

  if (decision.action === 'ok') {
    const note: PlannerDiag = { level: 'info', code: 'FIT_OK', msg: `the video is ${opts.fit.actualS.toFixed(1)} s, within ${FIT_TOLERANCE_PCT}% of the ${opts.fit.targetS} s target and inside ${MIN_SECONDS}-${MAX_SECONDS} s: nothing to change` };
    return finishRun(run, { storyboard: loaded.storyboard, status: 'ok', diags: [note], unchanged: true });
  }
  if (decision.action === 'stuck') {
    const stuck: PlannerDiag = { level: 'warn', code: 'FIT_STUCK', msg: `the video is ${opts.fit.actualS.toFixed(1)} s against a ${opts.fit.targetS} s target, but ${decision.reason}; edit storyboard.json by hand or unlock scenes` };
    return finishRun(run, { storyboard: loaded.storyboard, status: 'stopped', diags: [stuck], unchanged: true });
  }

  const notes: PlannerDiag[] = decision.edits.map((e) => ({ level: 'info', code: 'FIT_EDIT', msg: `${e.id}: ${e.direction === 'trim' ? 'trim' : 'expand'} from ${e.fromWords} to about ${e.toWords} words`, scene: e.id, ref: e.id }));
  const results = await runPool(decision.edits, ctx.concurrency, async (edit) => {
    ctx.emit({ event: 'plan', stage: 'fit', status: 'start', scene: edit.id, detail: `${edit.direction} ${edit.fromWords} -> ${edit.toWords} words` });
    const answer = await rewriteScene(run, loaded.state, edit.index, instructionFor(edit), 'fit');
    ctx.emit({ event: 'plan', stage: 'fit', status: 'done', scene: edit.id });
    return { edit, answer };
  });
  const failure = firstFailure(results, ctx.signal);
  if (failure !== undefined) throw failure;

  const adopted = new Set<number>();
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    const { edit, answer } = result.value;
    if (answer.adopted) {
      adopted.add(edit.index);
      notes.push(...answer.diags);
    } else notes.push({ level: 'warn', code: 'FIT_REWRITE_FAILED', msg: `${edit.id}: the model's rewrite could not be used, so the scene is unchanged`, scene: edit.id, ref: edit.id });
  }
  if (adopted.size === 0) return finishRun(run, { storyboard: loaded.storyboard, status: 'stopped', diags: notes, unchanged: true });

  ctx.emit({ event: 'plan', stage: 'repair', status: 'start', detail: [...adopted].map(sceneIdOf).join(', ') });
  const assessment = await repairScenes(ctx, loaded.state, { provenance: provenanceOf(run), only: adopted });
  ctx.emit({ event: 'plan', stage: 'repair', status: 'done' });
  return finishEdit(run, loaded, assessment, adopted, notes, opts.fit);
}

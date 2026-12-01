import { parseAnchors, type FitReport, type Storyboard } from '@ideareel/contracts';
import { validatePlan, storyboardToWire, type PlannerDiag, type SceneBodyWire, type ScriptSceneWire, type ScriptWire } from './core/index.ts';
import { dedupeDiags, errorsOf } from './diags.ts';
import { buildRunContext, type Neighbour } from './prompts/index.ts';
import { contextOf, factsOf, settleDiags, type Assessment, type RepairState } from './repair.ts';
import { finishRun, type Run } from './run.ts';
import { requestScene, sceneIdOf } from './stages/scene.ts';
import { projectFiles, readScript, readStoryboard, writeScript, type ProjectFiles } from './store/project.ts';
import type { PlanResult } from './types.ts';

// Editing an existing storyboard.json one scene at a time (revise, restage, refit). The storyboard is the single editable artifact, so
// the model context is rebuilt from it (storyboardToWire), only the scenes that were asked for are sent to the model, and only those
// scenes are replaced in the file: every other scene is written back exactly as it was read, hand edits included.

export interface Loaded {
  storyboard: Storyboard;
  state: RepairState;
}

/** Read storyboard.json and rebuild the staged scenes and the script (with its lines as they are now) from it. */
export function loadProject(files: ProjectFiles): Loaded {
  const storyboard = readStoryboard(files);
  const crooked = storyboard.scenes.findIndex((s, i) => s.id !== sceneIdOf(i));
  if (crooked >= 0) {
    throw new Error(`${files.storyboard}: the scene at position ${crooked + 1} is "${storyboard.scenes[crooked]?.id}", but the planner expects the ids s1..s${storyboard.scenes.length} in order; renumber the scenes before revising`);
  }
  const wire = storyboardToWire(storyboard);
  // the storyboard does not keep the visual ideas the planner wrote; script.json does, and the model works better with them
  const saved = readScript(files);
  const script: ScriptWire = saved?.scenes.length === wire.script.scenes.length ? { ...wire.script, scenes: wire.script.scenes.map((scene, i) => ({ ...scene, visual_idea: saved.scenes[i]?.visual_idea ?? '' })) } : wire.script;
  return { storyboard, state: { script, bodies: wire.scenes, unparsed: new Map(), locked: storyboard.scenes.map((s) => s.locked) } };
}

/** "s3" resolves by id, "3" by position (1-based). An unknown scene is an error that lists the valid ones. */
export function resolveScene(storyboard: Storyboard, ref: string): number {
  const text = ref.trim();
  if (text === '') throw new Error('name the scene to change ("s3" or "3"): an unscoped revise would rewrite the whole video, which needs a new plan');
  const byId = storyboard.scenes.findIndex((s) => s.id === text.toLowerCase());
  if (byId >= 0) return byId;
  if (/^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= storyboard.scenes.length) return Number(text) - 1;
  throw new Error(`no scene "${ref}" in the storyboard (scenes: ${storyboard.scenes.map((s) => s.id).join(', ')}; use an id such as s3 or a position such as 3)`);
}

/** The neighbours of a scene as read-only context for a rewrite. */
function neighboursOf(state: RepairState, index: number): Neighbour[] {
  const around: Neighbour[] = [];
  const add = (relation: Neighbour['relation'], at: number): void => {
    const scene = state.script.scenes[at];
    if (scene === undefined) return;
    const body = state.bodies[at];
    const template = relation === 'previous' ? body?.shots.at(-1)?.layout.template : body?.shots[0]?.layout.template;
    around.push({ relation, id: sceneIdOf(at), kind: scene.kind, template: template ?? scene.lead_template, lines: scene.lines });
  };
  add('previous', index - 1);
  add('next', index + 1);
  return around;
}

/** The script entry of a scene after it was rewritten: the new lines, their length and the template it now opens with. */
function scriptSceneOf(old: ScriptSceneWire, body: SceneBodyWire): ScriptSceneWire {
  const lines = body.shots.flatMap((shot) => shot.lines).map((l) => ({ speaker: l.speaker, text: parseAnchors(l.text).clean, pause_after_ms: l.pause_after_ms }));
  const words = lines.reduce((sum, l) => sum + parseAnchors(l.text).words.length, 0);
  return { ...old, lines, word_target: words, lead_template: String(body.shots[0]?.layout.template ?? old.lead_template) };
}

export interface RewriteResult {
  /** True when the model's answer replaced the scene in `state`. */
  adopted: boolean;
  /** Parse findings when it did not. */
  diags: PlannerDiag[];
}

/**
 * One REWRITE call: the model restages the scene as `instruction` says (its wording may change). On success the new staging replaces
 * the scene in `state` and the script lines follow it, so the script lock now protects the rewritten wording during repair.
 */
export async function rewriteScene(run: Run, state: RepairState, index: number, instruction: string, stage: 'revise' | 'fit'): Promise<RewriteResult> {
  const { ctx } = run;
  const current = state.bodies[index] as SceneBodyWire;
  const answer = await requestScene(
    ctx,
    buildRunContext(ctx.brief, state.script),
    factsOf(ctx, state, index),
    { mode: 'REWRITE', instruction, current, neighbours: neighboursOf(state, index) },
    contextOf(ctx, state, index),
    { stage, attempt: 1 },
  );
  if (answer.body === null) return { adopted: false, diags: answer.diags };
  state.bodies[index] = answer.body;
  state.script = { ...state.script, scenes: state.script.scenes.map((s, i) => (i === index ? scriptSceneOf(s, answer.body as SceneBodyWire) : s)) };
  return { adopted: true, diags: answer.diags };
}

/** One call that stages a scene again with its wording unchanged (the script lock holds); the new staging replaces the old. */
export async function restageScene(run: Run, state: RepairState, index: number): Promise<RewriteResult> {
  const { ctx } = run;
  const answer = await requestScene(ctx, buildRunContext(ctx.brief, state.script), factsOf(ctx, state, index), { mode: 'STAGE' }, contextOf(ctx, state, index), { stage: 'stage', attempt: 1 });
  if (answer.body === null) return { adopted: false, diags: answer.diags };
  state.bodies[index] = answer.body;
  const lead = String(answer.body.shots[0]?.layout.template ?? '');
  state.script = { ...state.script, scenes: state.script.scenes.map((s, i) => (i === index && lead !== '' ? { ...s, lead_template: lead } : s)) };
  return { adopted: true, diags: answer.diags };
}

/**
 * Conclude an edit: the edited scenes of the freshly assembled storyboard replace the same scenes of the stored one (their `locked`
 * flag stays as the user set it); everything else is the stored storyboard untouched. The written file is validated as a whole, so the
 * neighbours of an edited scene are re-checked too. Result: ok, or needs_attention when an error remains anywhere.
 */
export function finishEdit(run: Run, loaded: Loaded, assessment: Assessment, edited: ReadonlySet<number>, notes: readonly PlannerDiag[], fit?: FitReport): PlanResult {
  const { ctx } = run;
  if (assessment.storyboard === null) throw new Error('internal: an edit cannot conclude without an assembled storyboard');
  const fresh = assessment.storyboard;
  const spend = ctx.tracker.snapshot();
  const written: Storyboard = {
    ...loaded.storyboard,
    meta: { ...loaded.storyboard.meta, provenance: { ...loaded.storyboard.meta.provenance, costUsd: Math.round((loaded.storyboard.meta.provenance.costUsd + spend.usd) * 1e6) / 1e6 } },
    scenes: loaded.storyboard.scenes.map((scene, i) => (edited.has(i) ? { ...(fresh.scenes[i] as Storyboard['scenes'][number]), locked: scene.locked } : scene)),
  };
  const diags = dedupeDiags([...notes, ...settleDiags([...assessment.diags, ...validatePlan(written, ctx.brief, ctx.view)], fit === undefined ? [] : ['L5_WORDS_TOTAL'])]);
  patchScript(run, loaded.state, edited);
  return finishRun(run, { storyboard: written, status: errorsOf(diags).length > 0 ? 'needs_attention' : 'ok', diags, ...(fit === undefined ? {} : { fit }) });
}

/** script.json follows rewritten wording: the lines and word target of the edited scenes, nothing else (it is derived data). */
function patchScript(run: Run, state: RepairState, edited: ReadonlySet<number>): void {
  const files = projectFiles(run.opts.projectDir);
  const script = readScript(files);
  if (script === null || script.scenes.length !== state.script.scenes.length) return;
  writeScript(files, {
    ...script,
    scenes: script.scenes.map((scene, i) => {
      const changed = edited.has(i) ? state.script.scenes[i] : undefined;
      return changed === undefined ? scene : { ...scene, lines: changed.lines, word_target: changed.word_target };
    }),
  });
}

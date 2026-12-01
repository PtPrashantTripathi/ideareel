import { autofixScene, parseSceneJson, type PlannerDiag, type SceneBodyWire, type SceneContext, type ScriptWire } from '../core/index.ts';
import { autofixNotes } from '../diags.ts';
import { firstFailure, runPool } from '../pool.ts';
import { buildRunContext, buildSceneTask, stageSystemBlocks, type SceneFacts, type SceneTask } from '../prompts/index.ts';
import { callModel, type PlanContext } from '../runtime.ts';
import { MAX_TOKENS } from '../settings.ts';

// Stage 2 (S2): each scene is staged by one call that sees the whole script. The same call is the repair, revise and refit primitive
// (docs/design/01 "Staged pipeline"): only the last user block (the scene_task) and the stage label differ, so the system prompt and
// the run context are a shared, cached prefix. Scene 1 runs to completion first so that prefix is in the cache before the fan-out.

export interface SceneAnswer {
  /** The parsed and autofixed staging; null when the answer could not be parsed. */
  body: SceneBodyWire | null;
  /** The parse findings when body is null; otherwise the autofix notes (info). */
  diags: PlannerDiag[];
}

export interface StagedScene extends SceneAnswer {
  index: number;
}

export const sceneIdOf = (index: number): string => `s${index + 1}`;

/** The facts of a scene task from the PLAN: neighbours are the planned lead templates, because parallel staging cannot see them yet. */
export function plannedFacts(script: ScriptWire, index: number): SceneFacts {
  return {
    sceneId: sceneIdOf(index),
    total: script.scenes.length,
    scene: script.scenes[index] as ScriptWire['scenes'][number],
    prevLastTemplate: index > 0 ? (script.scenes[index - 1]?.lead_template ?? null) : null,
    nextLeadTemplate: script.scenes[index + 1]?.lead_template ?? null,
  };
}

/** A SceneContext whose neighbours are the planned lead templates (see plannedFacts). */
export function plannedContext(ctx: PlanContext, script: ScriptWire, index: number): SceneContext {
  const facts = plannedFacts(script, index);
  return { index, script: facts.scene, cast: script.cast, brief: ctx.brief, prevLastTemplate: facts.prevLastTemplate, nextLeadTemplate: facts.nextLeadTemplate };
}

export interface SceneRound {
  stage: 'stage' | 'repair' | 'revise' | 'fit';
  /** Which attempt this is for the scene (1 = first). */
  attempt: number;
}

/**
 * One scene call: the cached system prefix, the cached run context, then the uncached task. Parses the answer and applies the
 * deterministic autofixes against `sceneCtx`; validation is the caller's job, because only the caller knows the real neighbours.
 */
export async function requestScene(ctx: PlanContext, runContext: string, facts: SceneFacts, task: SceneTask, sceneCtx: SceneContext, round: SceneRound): Promise<SceneAnswer> {
  const { text } = await callModel(ctx, {
    stage: round.stage,
    label: facts.sceneId,
    mode: task.mode,
    attempt: round.attempt,
    system: stageSystemBlocks(ctx.schemas),
    user: [
      { text: runContext, cache: '5m' },
      { text: buildSceneTask(facts, task), cache: null },
    ],
    jsonSchema: ctx.schemas.sceneJsonSchema,
    maxTokens: MAX_TOKENS.stage,
  });
  const parsed = parseSceneJson(text, ctx.schemas);
  // the parser does not know which scene it read: tag its findings, so the repair loop can charge them to this scene
  const tagged = parsed.diags.map((d): PlannerDiag => (d.scene === undefined ? { ...d, scene: facts.sceneId } : d));
  if (parsed.value === null) return { body: null, diags: tagged };
  const fixed = autofixScene(parsed.value, sceneCtx, ctx.view);
  return { body: fixed.body, diags: [...tagged.filter((d) => d.level !== 'error'), ...autofixNotes(fixed.fixes, facts.sceneId)] };
}

/**
 * Stage every scene of the script. Scene 1 goes first and alone, so the prompt cache is warm when the others start (cache entries
 * become readable only after the first response); then the rest run at `ctx.concurrency`. Every started call runs to completion
 * even when a sibling fails, so the work already paid for is kept; the first failure (in scene order) is thrown afterwards.
 */
export async function stageAllScenes(ctx: PlanContext, script: ScriptWire): Promise<StagedScene[]> {
  const runContext = buildRunContext(ctx.brief, script);
  const stageOne = async (index: number): Promise<StagedScene> => {
    const id = sceneIdOf(index);
    ctx.emit({ event: 'plan', stage: 'stage', status: 'start', scene: id });
    const answer = await requestScene(ctx, runContext, plannedFacts(script, index), { mode: 'STAGE' }, plannedContext(ctx, script, index), { stage: 'stage', attempt: 1 });
    ctx.emit({ event: 'plan', stage: 'stage', status: 'done', scene: id });
    return { index, ...answer };
  };

  const first = await stageOne(0);
  const rest = await runPool(
    script.scenes.slice(1).map((_, i) => i + 1),
    ctx.concurrency,
    stageOne,
  );
  const failure = firstFailure(rest, ctx.signal);
  if (failure !== undefined) throw failure;
  return [first, ...rest.map((r) => (r as PromiseFulfilledResult<StagedScene>).value)];
}

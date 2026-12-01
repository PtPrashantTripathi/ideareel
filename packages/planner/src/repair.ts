import type { Storyboard } from '@ideareel/contracts';
import {
  assembleStoryboard,
  formatRepairErrors,
  validatePlan,
  validateSceneBody,
  type PlannerDiag,
  type Provenance,
  type SceneBodyWire,
  type SceneContext,
  type ScriptWire,
} from './core/index.ts';
import { countErrors, dedupeDiags, errorsOf, isVariety, sceneIndexOf } from './diags.ts';
import { firstFailure, runPool } from './pool.ts';
import { buildRunContext, type SceneFacts } from './prompts/index.ts';
import type { PlanContext } from './runtime.ts';
import { MAX_REPAIR_PASSES, MAX_SCENE_ATTEMPTS } from './settings.ts';
import { plannedFacts, requestScene, sceneIdOf } from './stages/scene.ts';

// Scoped repair (docs/design/01 algorithm E). The whole storyboard is validated; every scene with errors gets a FIX call that shows
// it only its own errors; a scene is replaced only if that really lowered its error count and did not raise the total. Other scenes
// are never sent to the model, so a repair cannot disturb them. Findings that span scenes are charged to the later unlocked scene.

/** The staged scenes of a run, mutated in place as repairs are adopted (so a caller can still write the best result after a failure). */
export interface RepairState {
  /** The script the scenes were staged from; its lines are what the script lock compares against. */
  script: ScriptWire;
  /** One entry per scene; null where the model's answer could not be used. */
  bodies: (SceneBodyWire | null)[];
  /** The parse findings of scenes whose body is null. */
  unparsed: Map<number, PlannerDiag[]>;
  /** Locked scenes are never sent to the model. */
  locked: boolean[];
}

export interface Assessment {
  /** The assembled storyboard; null while some scene has no usable staging. */
  storyboard: Storyboard | null;
  /** Every finding, scene-level and whole-video, deduplicated. */
  diags: PlannerDiag[];
  /** The error findings each scene answers for (a finding that spans scenes is charged to the later unlocked one). */
  charged: Map<number, PlannerDiag[]>;
}

/** The scene context of scene `index` against what is staged now: real neighbours where there are some, the plan where there are not. */
export function contextOf(ctx: PlanContext, state: RepairState, index: number): SceneContext {
  const planned = plannedFacts(state.script, index);
  const previous = state.bodies[index - 1]?.shots.at(-1)?.layout.template;
  const next = state.bodies[index + 1]?.shots[0]?.layout.template;
  return {
    index,
    script: planned.scene,
    cast: state.script.cast,
    brief: ctx.brief,
    prevLastTemplate: index === 0 ? null : (previous ?? planned.prevLastTemplate),
    nextLeadTemplate: index === state.bodies.length - 1 ? null : (next ?? planned.nextLeadTemplate),
  };
}

/** The facts a scene task shows, with the neighbours as staged now. */
export function factsOf(ctx: PlanContext, state: RepairState, index: number): SceneFacts {
  const sceneCtx = contextOf(ctx, state, index);
  return { ...plannedFacts(state.script, index), prevLastTemplate: sceneCtx.prevLastTemplate, nextLeadTemplate: sceneCtx.nextLeadTemplate };
}

/** Which scene answers for a finding: its own scene, except that a locked scene passes a variety finding to its unlocked predecessor. */
function chargeIndex(diag: PlannerDiag, locked: readonly boolean[]): number | null {
  const index = sceneIndexOf(diag);
  if (index === null) return null;
  if (locked[index] === true && isVariety(diag) && index > 0 && locked[index - 1] !== true) return index - 1;
  return index;
}

/** Validate everything: each staged scene against its real neighbours, then the assembled whole video. */
export function assess(ctx: PlanContext, state: RepairState, provenance: Provenance): Assessment {
  const sceneDiags = state.bodies.flatMap((body, i) =>
    body === null ? (state.unparsed.get(i) ?? [{ level: 'error' as const, code: 'L1_EMPTY', msg: 'the model gave no usable staging for this scene', scene: sceneIdOf(i) }]) : validateSceneBody(body, contextOf(ctx, state, i), ctx.view),
  );
  let storyboard: Storyboard | null = null;
  let planDiags: PlannerDiag[] = [];
  if (state.bodies.every((b) => b !== null)) {
    storyboard = assembleStoryboard({ brief: ctx.brief, script: state.script, scenes: state.bodies as SceneBodyWire[], provenance, view: ctx.view });
    planDiags = validatePlan(storyboard, ctx.brief, ctx.view);
  }
  const diags = dedupeDiags([...sceneDiags, ...planDiags]);
  const charged = new Map<number, PlannerDiag[]>();
  for (const d of errorsOf(diags)) {
    const index = chargeIndex(d, state.locked);
    if (index !== null) charged.set(index, [...(charged.get(index) ?? []), d]);
  }
  return { storyboard, diags, charged };
}

/**
 * After the repair passes, variety findings that are still errors become warnings: they are style advice, not a broken storyboard.
 * `alsoDemote` names further codes that should not block (a refit does not fail because the word total is still off: the measured
 * length decides, and the caller trims again).
 */
export function settleDiags(diags: readonly PlannerDiag[], alsoDemote: readonly string[] = []): PlannerDiag[] {
  return diags.map((d) => (d.level === 'error' && (isVariety(d) || alsoDemote.includes(d.code)) ? { ...d, level: 'warn' as const } : d));
}

const totalErrors = (a: Assessment): number => countErrors(a.diags);
const chargedCount = (a: Assessment, index: number): number => a.charged.get(index)?.length ?? 0;

export interface RepairOptions {
  provenance: Provenance;
  /** Repair only these scenes (revise and refit touch one scene and leave its neighbours alone). */
  only?: ReadonlySet<number>;
}

/**
 * Validate, repair the failing scenes (at most MAX_SCENE_ATTEMPTS FIX calls each, in at most MAX_REPAIR_PASSES passes) and return
 * the final assessment. `state` is updated in place. Calls of one pass run at `ctx.concurrency`; they all finish before the first
 * failure (a refusal, the cost cap, an abort) is thrown, and the answers that came back are adopted first.
 */
export async function repairScenes(ctx: PlanContext, state: RepairState, options: RepairOptions): Promise<Assessment> {
  const attempts = state.bodies.map(() => 0);
  let assessment = assess(ctx, state, options.provenance);

  for (let pass = 1; pass <= MAX_REPAIR_PASSES; pass++) {
    const failing = [...assessment.charged.keys()]
      .filter((i) => state.locked[i] !== true && (options.only?.has(i) ?? true) && (attempts[i] as number) < MAX_SCENE_ATTEMPTS)
      .sort((a, b) => a - b);
    if (failing.length === 0) break;

    const runContext = buildRunContext(ctx.brief, state.script);
    const before = assessment;
    const results = await runPool(failing, ctx.concurrency, async (index) => {
      const id = sceneIdOf(index);
      attempts[index] = (attempts[index] as number) + 1;
      ctx.emit({ event: 'plan', stage: 'repair', status: 'start', scene: id, detail: `pass ${pass}, attempt ${attempts[index]}` });
      const errors = formatRepairErrors(before.charged.get(index) ?? []);
      const answer = await requestScene(
        ctx,
        runContext,
        factsOf(ctx, state, index),
        { mode: 'FIX', attempt: attempts[index] as number, maxAttempts: MAX_SCENE_ATTEMPTS, errors, current: state.bodies[index] ?? null },
        contextOf(ctx, state, index),
        { stage: 'repair', attempt: attempts[index] as number },
      );
      ctx.emit({ event: 'plan', stage: 'repair', status: 'done', scene: id });
      return { index, answer };
    });

    for (const result of results) {
      if (result.status !== 'fulfilled') continue;
      const { index, answer } = result.value;
      if (answer.body === null) {
        if (state.bodies[index] === null) state.unparsed.set(index, answer.diags);
        continue;
      }
      const previous = state.bodies[index] ?? null;
      state.bodies[index] = answer.body;
      state.unparsed.delete(index);
      const trial = assess(ctx, state, options.provenance);
      // A scene that had no staging takes any usable one; otherwise the repair must lower the scene's own errors without raising the total.
      const better = previous === null || (chargedCount(trial, index) < chargedCount(assessment, index) && totalErrors(trial) <= totalErrors(assessment));
      if (better) assessment = trial;
      else state.bodies[index] = previous;
    }
    const failure = firstFailure(results, ctx.signal);
    if (failure !== undefined) throw failure;
  }
  return assessment;
}

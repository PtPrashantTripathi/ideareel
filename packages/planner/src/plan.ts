import type { Storyboard } from '@ideareel/contracts';
import type { PlannerDiag } from './core/index.ts';
import { dedupeDiags, errorsOf } from './diags.ts';
import { PlanFailedError } from './llm/errors.ts';
import { assess, repairScenes, settleDiags, type Assessment, type RepairState } from './repair.ts';
import { announce, finishRun, openRun, provenanceOf, recordAbort, type Run } from './run.ts';
import { sceneIdOf, stageAllScenes } from './stages/scene.ts';
import { runScriptStage } from './stages/script.ts';
import { writeBrief, writeScript } from './store/project.ts';
import type { PlanOptions, PlanResult } from './types.ts';

// plan(): the whole pipeline of the planner (docs/design/m2-interfaces.md section 3):
//   S0 brief (given) -> S1 script -> S2 staging (scene 1 first, then the rest at `concurrency`) -> assemble -> validate -> autofix
//   -> scoped repair -> write storyboard.json, storyboard.md and report.json (brief.json, script.json and llm.jsonl are written on the way).
// A script that is off the word budget is only a warning here: the real length is measured after the voice and the fit loop corrects it.
// Outcomes: 'ok'; 'needs_attention' (a storyboard is written, errors remain, edit it by hand); 'stopped' (stopAfter); 'failed' (the
// model never gave a usable script). A refusal, the cost cap, an API failure or an abort end the run with an exception AFTER
// report.json (and, once there is a storyboard, the best one so far) has been written.

/** The storyboard with the run's final spend in its provenance (the one assembled earlier was made before the repairs were paid for). */
function withFinalCost(storyboard: Storyboard, run: Run): Storyboard {
  return { ...storyboard, meta: { ...storyboard.meta, provenance: provenanceOf(run) } };
}

/**
 * Everything the run found, for the report: the notes of the earlier stages, then the findings of the final validation. Variety
 * findings that are still errors are shown as warnings; any other remaining error makes the status needs_attention.
 */
function finalDiags(earlier: readonly PlannerDiag[], assessment: Assessment): PlannerDiag[] {
  const notes = earlier.filter((d) => d.level === 'info');
  return dedupeDiags([...notes, ...settleDiags([...earlier.filter((d) => d.level !== 'info'), ...assessment.diags], ['L5_WORDS_TOTAL', 'L5_LINES_COUNT'])]);
}

function conclude(run: Run, state: RepairState, assessment: Assessment, earlier: readonly PlannerDiag[]): PlanResult {
  const diags = finalDiags(earlier, assessment);
  if (assessment.storyboard === null) {
    const missing = state.bodies.flatMap((b, i) => (b === null ? [sceneIdOf(i)] : []));
    throw new PlanFailedError(`no usable staging for ${missing.join(', ')} after repair, so there is no storyboard to write (the findings are in report.json)`, errorsOf(diags));
  }
  return finishRun(run, { storyboard: withFinalCost(assessment.storyboard, run), status: errorsOf(diags).length > 0 ? 'needs_attention' : 'ok', diags });
}

export async function plan(opts: PlanOptions): Promise<PlanResult> {
  const run = openRun(opts, 'plan');
  const { ctx, files } = run;
  let state: RepairState | null = null;
  let earlier: PlannerDiag[] = [];
  try {
    writeBrief(files, opts.brief);
    const b = opts.brief;
    ctx.emit({ event: 'plan', stage: 'brief', status: 'done', detail: `${b.targetSeconds} s, ${b.budget.words} words, ${b.budget.sceneCount} scenes, ${b.style}, ${b.tone}` });

    // ---------------------------------------------------------------- S1: the script
    ctx.emit({ event: 'plan', stage: 'script', status: 'start' });
    const scripted = await runScriptStage(ctx);
    announce(run, scripted.diags);
    ctx.emit({ event: 'plan', stage: 'script', status: 'done', detail: scripted.script === null ? 'no usable script' : `${scripted.script.scenes.length} scenes` });
    earlier = scripted.diags;
    if (scripted.script === null) return finishRun(run, { storyboard: null, status: 'failed', diags: scripted.diags });
    writeScript(files, scripted.script);
    if (opts.stopAfter === 'script') return finishRun(run, { storyboard: null, status: 'stopped', diags: scripted.diags });

    // ---------------------------------------------------------------- S2: staging, scene 1 first
    ctx.emit({ event: 'plan', stage: 'stage', status: 'start' });
    const staged = await stageAllScenes(ctx, scripted.script);
    const stageNotes = staged.flatMap((s) => (s.body === null ? [] : s.diags));
    earlier = [...earlier, ...stageNotes];
    announce(run, stageNotes);
    state = {
      script: scripted.script,
      bodies: staged.map((s) => s.body),
      unparsed: new Map(staged.flatMap((s) => (s.body === null ? [[s.index, s.diags] as const] : []))),
      locked: staged.map(() => false),
    };
    ctx.emit({ event: 'plan', stage: 'stage', status: 'done', detail: `${staged.length} scenes` });

    // ---------------------------------------------------------------- S3: assemble, validate, repair
    ctx.emit({ event: 'plan', stage: 'assemble', status: 'start' });
    ctx.emit({ event: 'plan', stage: 'validate', status: 'start' });
    let assessment = assess(ctx, state, provenanceOf(run));
    ctx.emit({ event: 'plan', stage: 'assemble', status: 'done' });
    ctx.emit({ event: 'plan', stage: 'validate', status: 'done', detail: `${errorsOf(assessment.diags).length} errors before repair` });
    announce(run, assessment.diags);
    if (opts.stopAfter === 'stage') {
      const storyboard = assessment.storyboard === null ? null : withFinalCost(assessment.storyboard, run);
      return finishRun(run, { storyboard, status: 'stopped', diags: finalDiags(earlier, assessment) });
    }

    ctx.emit({ event: 'plan', stage: 'repair', status: 'start' });
    assessment = await repairScenes(ctx, state, { provenance: provenanceOf(run) });
    ctx.emit({ event: 'plan', stage: 'repair', status: 'done', detail: `${errorsOf(assessment.diags).length} errors left` });
    return conclude(run, state, assessment, earlier);
  } catch (error) {
    // Once every scene is staged there is a storyboard worth keeping: write the best one so far next to the report, then rethrow.
    if (state !== null && state.bodies.every((b) => b !== null)) {
      const best = assess(ctx, state, provenanceOf(run));
      if (best.storyboard !== null) {
        const aborted: PlannerDiag = { level: 'error', code: 'PLAN_ABORTED', msg: `the repair stopped before it finished: ${error instanceof Error ? error.message : String(error)}` };
        finishRun(run, { storyboard: withFinalCost(best.storyboard, run), status: 'needs_attention', diags: [...finalDiags(earlier, best), aborted] });
        throw error;
      }
    }
    recordAbort(run, error, earlier.filter((d) => d.level !== 'info'));
    throw error;
  }
}

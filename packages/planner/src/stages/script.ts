import { autofixScript, formatRepairErrors, parseScriptJson, validateScript, type PlannerDiag, type ScriptWire } from '../core/index.ts';
import { autofixNotes, countErrors, errorsOf, sceneIndexOf } from '../diags.ts';
import { buildScriptFixTask, buildScriptTask, scriptSystemBlocks } from '../prompts/index.ts';
import { callModel, type PlanContext } from '../runtime.ts';
import { MAX_SCRIPT_ATTEMPTS, MAX_TOKENS } from '../settings.ts';

// Stage 1 (S1): one call writes the whole script and the per-scene plan. The answer is parsed, autofixed and validated; when errors
// remain the model is called once more with the error list and only the failing scenes are adopted by position (docs/design/01
// algorithm E, "S1 repair"), so a fix cannot disturb scenes that were fine.

export interface ScriptOutcome {
  /** The script to stage; null when the model never produced one that parses. */
  script: ScriptWire | null;
  /** The findings of the last validation (or the parse findings when there is no script) plus the autofix notes of every attempt. */
  diags: PlannerDiag[];
  attempts: number;
}

interface Candidate {
  script: ScriptWire | null;
  /** Validation findings of `script`, or the parse findings when it is null. */
  diags: PlannerDiag[];
}

async function requestScript(ctx: PlanContext, attempt: number, previous: Candidate | null, notes: PlannerDiag[]): Promise<Candidate> {
  const task =
    previous === null
      ? buildScriptTask(ctx.brief)
      : buildScriptFixTask(ctx.brief, { attempt, maxAttempts: MAX_SCRIPT_ATTEMPTS, errors: formatRepairErrors(errorsOf(previous.diags)), previous: previous.script });
  const { text } = await callModel(ctx, {
    stage: 'script',
    label: 'script',
    mode: 'SCRIPT',
    attempt,
    system: scriptSystemBlocks(ctx.schemas),
    user: [{ text: task, cache: null }],
    jsonSchema: ctx.schemas.scriptJsonSchema,
    maxTokens: MAX_TOKENS.script,
  });
  const parsed = parseScriptJson(text, ctx.schemas);
  if (parsed.value === null) return { script: null, diags: parsed.diags };
  const fixed = autofixScript(parsed.value, ctx.view);
  notes.push(...parsed.diags.filter((d) => d.level !== 'error'), ...autofixNotes(fixed.fixes));
  return { script: fixed.script, diags: validateScript(fixed.script, ctx.brief, ctx.view) };
}

/**
 * The script after a re-call: the failing scenes of `previous` replaced by the scenes of `next` at the same position. When an error
 * belongs to no scene (cast, totals, scene count) or the scene count changed, the whole new script is adopted instead.
 */
export function mergeScripts(previous: ScriptWire, next: ScriptWire, failing: readonly PlannerDiag[]): ScriptWire {
  const wholeVideo = failing.some((d) => sceneIndexOf(d) === null);
  if (wholeVideo || next.scenes.length !== previous.scenes.length) return next;
  const failedScenes = new Set(failing.map((d) => sceneIndexOf(d)));
  return { ...previous, scenes: previous.scenes.map((scene, i) => (failedScenes.has(i) ? (next.scenes[i] as ScriptWire['scenes'][number]) : scene)) };
}

export async function runScriptStage(ctx: PlanContext): Promise<ScriptOutcome> {
  const notes: PlannerDiag[] = [];
  let best = await requestScript(ctx, 1, null, notes);
  let attempts = 1;
  while (attempts < MAX_SCRIPT_ATTEMPTS && errorsOf(best.diags).length > 0) {
    attempts += 1;
    const next = await requestScript(ctx, attempts, best, notes);
    if (next.script === null) {
      if (best.script === null) best = next; // still nothing usable: report the latest parse findings
      continue; // an unusable re-call never replaces a script that parsed
    }
    if (best.script === null) {
      best = next;
      continue;
    }
    const merged = mergeScripts(best.script, next.script, errorsOf(best.diags));
    const mergedDiags = merged === next.script ? next.diags : validateScript(merged, ctx.brief, ctx.view);
    if (countErrors(mergedDiags) < countErrors(best.diags)) best = { script: merged, diags: mergedDiags };
  }
  return { script: best.script, diags: [...notes, ...best.diags], attempts };
}

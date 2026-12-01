import type { FitReport, Storyboard } from '@ideareel/contracts';
import { buildPlannerSchemas, renderStoryboardMarkdown, type PlannerDiag, type Provenance } from './core/index.ts';
import { CostTracker } from './llm/usage.ts';
import { PROMPT_VERSION } from './prompts/version.ts';
import type { PlanContext } from './runtime.ts';
import { LlmLog } from './store/llm-log.ts';
import { projectFiles, writeMarkdown, writeReport, writeStoryboard, type PlanReport, type ProjectFiles } from './store/project.ts';
import type { PlanOptions, PlanResult, PlanStatus } from './types.ts';

// What every planner entry point (plan, revise, restage, refit) does around its own work: open the run (schemas, cost cap, llm.jsonl),
// announce findings once, and conclude by writing storyboard.json, storyboard.md and report.json atomically.

export type RunKind = PlanReport['stage'];

export interface Run {
  readonly kind: RunKind;
  readonly opts: PlanOptions;
  readonly files: ProjectFiles;
  readonly ctx: PlanContext;
  /** One timestamp per run: every storyboard assembled in the run carries the same createdAt. */
  readonly createdAt: string;
  /** Finding events already sent, so a finding that survives several validation rounds is announced once. */
  readonly announced: Set<string>;
}

export function openRun(opts: PlanOptions, kind: RunKind): Run {
  const files = projectFiles(opts.projectDir);
  const ctx: PlanContext = {
    llm: opts.llm,
    tracker: new CostTracker(opts.maxCostUsd),
    log: LlmLog.open(files.llmLog),
    model: opts.model,
    effort: opts.effort,
    signal: opts.signal,
    emit: opts.onEvent ?? (() => undefined),
    warm: { calls: 0 },
    brief: opts.brief,
    view: opts.view,
    schemas: buildPlannerSchemas(opts.view),
    concurrency: Number.isFinite(opts.concurrency) ? Math.max(1, Math.floor(opts.concurrency)) : 1,
  };
  return { kind, opts, files, ctx, createdAt: (opts.now?.() ?? new Date()).toISOString(), announced: new Set() };
}

/** How this storyboard was made, for Storyboard.meta.provenance; costUsd is the spend of the run so far. */
export function provenanceOf(run: Run): Provenance {
  return {
    promptVersion: PROMPT_VERSION,
    model: run.ctx.model,
    effort: run.ctx.effort,
    catalogHash: run.ctx.view.hash,
    schemaHash: run.ctx.schemas.schemaHash,
    costUsd: run.ctx.tracker.snapshot().usd,
    createdAt: run.createdAt,
  };
}

/** Send a `diag` event for every finding that has not been announced yet. */
export function announce(run: Run, diags: readonly PlannerDiag[]): void {
  for (const d of diags) {
    const key = `${d.level}|${d.code}|${d.scene ?? ''}|${d.path ?? d.ref ?? ''}|${d.msg}`;
    if (run.announced.has(key)) continue;
    run.announced.add(key);
    run.ctx.emit({ event: 'diag', level: d.level, code: d.code, msg: d.msg, ...(d.ref === undefined ? {} : { ref: d.ref }) });
  }
}

export interface Outcome {
  storyboard: Storyboard | null;
  status: PlanStatus;
  diags: PlannerDiag[];
  /** The measurements a refit acted on, shown in storyboard.md. */
  fit?: FitReport;
  /** The storyboard on disk is already right (nothing was changed): only report.json is written. */
  unchanged?: boolean;
}

/** Write what the run produced (storyboard, its markdown, the report) and build the result. */
export function finishRun(run: Run, outcome: Outcome): PlanResult {
  const { storyboard, status, diags } = outcome;
  const spend = run.ctx.tracker.snapshot();
  announce(run, diags);
  if (storyboard !== null && outcome.unchanged !== true) {
    writeStoryboard(run.files, storyboard);
    const shown = diags.filter((d) => d.level !== 'info');
    writeMarkdown(run.files, renderStoryboardMarkdown(storyboard, outcome.fit === undefined ? { diags: shown } : { diags: shown, fit: outcome.fit }));
  }
  writeReport(run.files, { stage: run.kind, status, diags, costUsd: spend.usd, calls: spend.calls });
  return { storyboard, status, diags, costUsd: spend.usd, calls: spend.calls, cachedCalls: spend.cachedCalls };
}

/**
 * A run that ends with an exception (refusal, cost cap, API failure, abort) still leaves a report that says what happened, next to
 * the files it had already written (script.json, llm.jsonl). The caller rethrows.
 */
export function recordAbort(run: Run, error: unknown, diags: readonly PlannerDiag[] = []): void {
  const spend = run.ctx.tracker.snapshot();
  const msg = error instanceof Error ? error.message : String(error);
  const aborted: PlannerDiag = { level: 'error', code: 'PLAN_ABORTED', msg: `the run stopped before it finished: ${msg}` };
  writeReport(run.files, { stage: run.kind, status: 'failed', diags: [...diags, aborted], costUsd: spend.usd, calls: spend.calls });
}

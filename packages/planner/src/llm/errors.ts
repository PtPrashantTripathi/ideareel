import type { Diag } from '@ideareel/contracts';

// The three ways a planner run ends abnormally. The CLI maps them to exit codes (docs/design/04-integration.md):
// RefusalError -> 3, CostCapError -> 5, PlanFailedError -> 1. Each message says what happened and what to try next.

/** The spend reached the hard cap, so no further model call may be issued. Finished calls are kept (replay cache, llm.jsonl). */
export class CostCapError extends Error {
  readonly spentUsd: number;
  readonly capUsd: number;

  constructor(spentUsd: number, capUsd: number, when: 'before' | 'after') {
    const where = when === 'before' ? 'before starting another model call' : 'after the last model call';
    super(
      `cost cap reached ${where}: spent $${spentUsd.toFixed(4)} of the $${capUsd.toFixed(2)} cap. ` +
        'Raise the cap (--max-cost) and run again: calls that already finished are served from the replay cache at no cost.',
    );
    this.name = 'CostCapError';
    this.spentUsd = spentUsd;
    this.capUsd = capUsd;
  }
}

const REFUSAL_HINTS: Record<string, string> = {
  reasoning_extraction:
    'This category means a prompt asked the model to write out its reasoning, which is a bug in the planner prompts, not in your idea. Please report it.',
};
const GENERIC_REFUSAL_HINT =
  'Safety classifiers occasionally decline benign topics (biology and security explainers in particular). ' +
  'Try rewording the idea, enable server-side fallbacks (llm.fallbacks = "default") or pick another model.';

/** The model declined to answer (stop_reason "refusal"). Never swallowed: the scene or script that was refused is named. */
export class RefusalError extends Error {
  readonly category: string;
  /** Scene id ("s3") of the refused staging call, or null when the script call was refused. */
  readonly scene: string | null;

  constructor(category: string, scene: string | null) {
    const what = scene === null ? 'write the script' : `stage scene ${scene}`;
    super(`the model declined to ${what} (refusal category: ${category}). ${REFUSAL_HINTS[category] ?? GENERIC_REFUSAL_HINT}`);
    this.name = 'RefusalError';
    this.category = category;
    this.scene = scene;
  }
}

/** The planner cannot produce a storyboard (truncated output twice, an API error, a stage that stays invalid). */
export class PlanFailedError extends Error {
  /** Findings that explain the failure, when there are any (already written to report.json). */
  readonly diags: Diag[];

  constructor(message: string, diags: Diag[] = [], options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PlanFailedError';
    this.diags = diags;
  }
}

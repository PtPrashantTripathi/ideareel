import type { CatalogView } from '@ideareel/catalog';
import type { Storyboard } from '@ideareel/contracts';
import type { Brief, PlannerDiag } from './core/index.ts';
import type { LlmClient, LlmEffort } from './llm/client.ts';

// The planner's public types (docs/design/m2-interfaces.md section 3).

export interface PlanOptions {
  brief: Brief;
  view: CatalogView;
  llm: LlmClient;
  /** videos/<slug>/: brief.json, script.json, storyboard.json, storyboard.md, report.json and llm.jsonl are written here. */
  projectDir: string;
  model: string;
  effort: LlmEffort;
  /** Hard cap in USD: no call starts at or over it, and the run stops after the call that crosses it (CostCapError). */
  maxCostUsd: number;
  /** Staging fan-out (default 3 or 4). */
  concurrency: number;
  stopAfter?: 'script' | 'stage';
  onEvent?: (event: PlanEvent) => void;
  signal?: AbortSignal;
  /** The clock for provenance.createdAt; tests pass a fixed one. Default: the system clock. */
  now?: () => Date;
}

/**
 * ok: no error-level finding remains. needs_attention: the storyboard is written but errors remain (hand-edit it).
 * stopped: ended on purpose before the work was done (stopAfter, a locked scene, nothing to change).
 * failed: the model's output could not be turned into a storyboard (nothing usable to write).
 */
export type PlanStatus = 'ok' | 'needs_attention' | 'stopped' | 'failed';

export interface PlanResult {
  storyboard: Storyboard | null;
  status: PlanStatus;
  diags: PlannerDiag[];
  costUsd: number;
  /** Model calls made, including those served from the replay cache. */
  calls: number;
  /** Of those calls, how many came from the replay cache. */
  cachedCalls: number;
}

export type PlanEvent =
  | { event: 'plan'; stage: 'brief' | 'script' | 'stage' | 'assemble' | 'validate' | 'repair' | 'fit'; status: 'start' | 'done'; scene?: string; detail?: string }
  | { event: 'cost'; usd: number; calls: number; cacheReadTokens: number }
  | { event: 'diag'; level: 'info' | 'warn' | 'error'; code: string; msg: string; ref?: string };

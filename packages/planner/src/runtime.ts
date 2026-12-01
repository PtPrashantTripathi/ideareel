import type { CatalogView } from '@ideareel/catalog';
import type { Diag } from '@ideareel/contracts';
import type { Brief, PlannerSchemas } from './core/index.ts';
import { CostCapError, PlanFailedError, RefusalError } from './llm/errors.ts';
import type { LlmBlock, LlmClient, LlmEffort, LlmRequest, LlmResponse, LlmStage } from './llm/client.ts';
import type { CostTracker } from './llm/usage.ts';
import type { LlmLog } from './store/llm-log.ts';
import type { PlanEvent } from './types.ts';

// The one place that issues model calls for the planner: cost cap before and after, llm.jsonl, cost events, and the translation of
// every outcome that is not a usable answer into the right error (docs/design/01 section 7):
//   refusal     -> RefusalError naming the scene and the classifier category (never swallowed, never a silent drop);
//   max_tokens  -> one retry with double the limit, then PlanFailedError;
//   any other stop or an API failure -> PlanFailedError.

/** Everything a stage needs to talk to the model; one per planner run. */
export interface Runtime {
  readonly llm: LlmClient;
  readonly tracker: CostTracker;
  readonly log: LlmLog;
  readonly model: string;
  readonly effort: LlmEffort;
  readonly signal: AbortSignal | undefined;
  readonly emit: (event: PlanEvent) => void;
  /** Real (not replayed) staging-type calls made so far: the first one writes the prompt cache, later ones should read it. */
  readonly warm: { calls: number };
}

/** A runtime plus what every stage reads: the brief, the catalog and the schemas generated from it. */
export interface PlanContext extends Runtime {
  readonly brief: Brief;
  readonly view: CatalogView;
  readonly schemas: PlannerSchemas;
  /** Staging and repair fan-out. */
  readonly concurrency: number;
}

export interface ModelCall {
  stage: LlmStage;
  /** "script" or the scene id ("s3"). */
  label: string;
  /** SCRIPT, STAGE, REWRITE or FIX: recorded in llm.jsonl. */
  mode: string;
  /** Which attempt of this stage and label (1 = first). */
  attempt: number;
  system: LlmBlock[];
  user: LlmBlock[];
  jsonSchema: Record<string, unknown>;
  maxTokens: number;
}

export interface ModelAnswer {
  /** The JSON text of the structured output. */
  text: string;
  response: LlmResponse;
}

const what = (label: string): string => (label === 'script' ? 'the script' : `scene ${label}`);

/** Add what the user can do about a failed API call. The key itself is never part of any message. */
function describeApiError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const status = typeof error === 'object' && error !== null && 'status' in error ? (error as { status: unknown }).status : undefined;
  if (status === 400 && /too complex/i.test(message)) return `${message} (the wire schema is too complex for structured outputs: run \`ideareel doctor --schema\`)`;
  if (status === 401 || status === 403) return `${message} (check the API key and that the model is enabled for it: \`ideareel doctor --llm\`)`;
  return message;
}

export async function callModel(rt: Runtime, call: ModelCall, retried = false): Promise<ModelAnswer> {
  rt.signal?.throwIfAborted();
  rt.tracker.assertCanCall();

  const request: LlmRequest = {
    stage: call.stage,
    label: call.label,
    system: call.system,
    user: call.user,
    jsonSchema: call.jsonSchema,
    model: rt.model,
    effort: rt.effort,
    maxTokens: call.maxTokens,
  };
  let response: LlmResponse;
  try {
    response = await rt.llm.call(request, rt.signal);
  } catch (error) {
    if (rt.signal?.aborted || error instanceof PlanFailedError || error instanceof RefusalError || error instanceof CostCapError) throw error;
    throw new PlanFailedError(`the model call for ${what(call.label)} failed: ${describeApiError(error)}`, [], { cause: error });
  }

  // A replayed call never touched the API cache, so only real staging calls count towards "the cache should be warm by now".
  const realStaging = call.stage !== 'script' && !response.cached;
  const { inputTokens, cacheWrite5m, cacheWrite1h, cacheRead } = response.usage;
  const coldCache = realStaging && rt.warm.calls > 0 && cacheRead === 0 && inputTokens + cacheWrite5m + cacheWrite1h > 0;
  if (realStaging) rt.warm.calls += 1;

  rt.log.append({
    stage: call.stage,
    label: call.label,
    mode: call.mode,
    attempt: call.attempt,
    model: request.model,
    effort: request.effort,
    maxTokens: request.maxTokens,
    stopReason: response.stopReason,
    ...(response.refusalCategory === undefined ? {} : { refusalCategory: response.refusalCategory }),
    usage: response.usage,
    usd: response.usd,
    latencyMs: response.latencyMs,
    requestId: response.requestId,
    cached: response.cached,
    fellBack: response.fellBack,
  });
  try {
    rt.tracker.record(response);
  } finally {
    const snapshot = rt.tracker.snapshot();
    rt.emit({ event: 'cost', usd: snapshot.usd, calls: snapshot.calls, cacheReadTokens: snapshot.cacheReadTokens });
  }
  if (coldCache) {
    const diag: Diag = {
      level: 'warn',
      code: 'LLM_CACHE_COLD',
      msg: `${call.label}: no prompt-cache read on a call after the first (cache_read = 0), so the shared prefix was not served from the cache and this run costs more than modelled`,
      ref: call.label,
    };
    rt.emit({ event: 'diag', ...diag });
  }

  switch (response.stopReason) {
    case 'end_turn':
      return { text: response.text, response };
    case 'refusal':
      throw new RefusalError(response.refusalCategory ?? 'unspecified', call.label === 'script' ? null : call.label);
    case 'max_tokens': {
      if (retried) {
        throw new PlanFailedError(
          `${what(call.label)} ran out of output tokens twice (${call.maxTokens / 2}, then ${call.maxTokens}); thinking counts against the limit. ` +
            'Try a lower effort (llm.effort = "medium"), a shorter idea or a shorter target length.',
        );
      }
      return callModel(rt, { ...call, maxTokens: call.maxTokens * 2 }, true);
    }
    case 'error':
      throw new PlanFailedError(`the model stopped ${what(call.label)} unexpectedly (no usable answer; request ${response.requestId ?? 'unknown'})`);
  }
}

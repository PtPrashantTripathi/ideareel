// The LlmClient seam (docs/design/m2-interfaces.md section 3, docs/design/01 "Testability seam").
// The planner talks to a model ONLY through this interface, so the live SDK, the replay cache and the scripted test double are
// interchangeable and every stage can be tested offline. Plain data in, plain data out: no SDK types leak through.

export type LlmStage = 'script' | 'stage' | 'repair' | 'revise' | 'fit';
export type LlmEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type CacheTtl = '1h' | '5m';

/** One text block of a prompt. A cache breakpoint is placed AFTER the block when `cache` is non-null. */
export interface LlmBlock {
  text: string;
  cache: CacheTtl | null;
}

export interface LlmRequest {
  stage: LlmStage;
  /** Stable label for logs and replay matching: the scene id ("s3") or "script". */
  label: string;
  system: LlmBlock[];
  user: LlmBlock[];
  /** output_config.format schema; identical on every call of a route, because a format change invalidates the prompt cache. */
  jsonSchema: Record<string, unknown>;
  model: string;
  effort: LlmEffort;
  maxTokens: number;
}

export interface LlmUsage {
  /** Input tokens that were neither written to nor read from the cache. */
  inputTokens: number;
  outputTokens: number;
  /** Tokens written to the 5-minute cache. */
  cacheWrite5m: number;
  /** Tokens written to the 1-hour cache. */
  cacheWrite1h: number;
  cacheRead: number;
}

/**
 * How the call ended. 'error' means the HTTP call succeeded but produced nothing usable (an unexpected stop reason such as
 * pause_turn or tool_use); transport and API failures are thrown, not returned.
 */
export type LlmStopReason = 'end_turn' | 'max_tokens' | 'refusal' | 'error';

export interface LlmResponse {
  /** The JSON text of the structured output; '' unless stopReason is 'end_turn'. */
  text: string;
  stopReason: LlmStopReason;
  /** Set when stopReason is 'refusal': the classifier category ('cyber', 'bio', 'reasoning_extraction', ...) or 'unspecified'. */
  refusalCategory?: string;
  usage: LlmUsage;
  /** Estimated spend of THIS call in USD; 0 for a response served from the replay cache. */
  usd: number;
  latencyMs: number;
  requestId: string | null;
  /** Served from the replay cache: nothing was sent to the API. */
  cached: boolean;
  /** The client already retried on a fallback model. */
  fellBack: boolean;
}

export interface LlmClient {
  readonly id: string;
  call(req: LlmRequest, signal?: AbortSignal): Promise<LlmResponse>;
}

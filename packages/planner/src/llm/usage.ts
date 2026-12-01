import type { CacheTtl, LlmUsage } from './client.ts';
import { CostCapError } from './errors.ts';

// Token usage helpers and the run's cost tracker (the hard spend cap, docs/design/01 section 7 "Default --max-cost 5 aborts").

export const emptyUsage = (): LlmUsage => ({ inputTokens: 0, outputTokens: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 });

export function addUsage(a: LlmUsage, b: LlmUsage): LlmUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheWrite5m: a.cacheWrite5m + b.cacheWrite5m,
    cacheWrite1h: a.cacheWrite1h + b.cacheWrite1h,
    cacheRead: a.cacheRead + b.cacheRead,
  };
}

/** The slice of the API's `usage` object that matters here (snake_case, exactly as the API names it). */
export interface ApiUsage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens?: number | null; ephemeral_1h_input_tokens?: number | null } | null;
}

const count = (n: number | null | undefined): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);

/**
 * API usage -> LlmUsage. `cache_creation_input_tokens` is the total written to the cache; `cache_creation` splits it by TTL
 * (ephemeral_5m_input_tokens, ephemeral_1h_input_tokens; both are in the SDK typings). The streaming SDK takes the split from the
 * message_start event and the total from the final message_delta, so the two can disagree (a split of zeros at the start, a total at
 * the end): whatever the split does not account for is charged to `writeTtl`, the TTL of the breakpoints the request carried (the
 * caller passes '1h' when any breakpoint asked for it, which is also the dearer price, so the cost cap never under-counts).
 */
export function usageFromApi(usage: ApiUsage, writeTtl: CacheTtl = '5m'): LlmUsage {
  const split5m = count(usage.cache_creation?.ephemeral_5m_input_tokens);
  const split1h = count(usage.cache_creation?.ephemeral_1h_input_tokens);
  const unsplit = Math.max(0, count(usage.cache_creation_input_tokens) - split5m - split1h);
  return {
    inputTokens: count(usage.input_tokens),
    outputTokens: count(usage.output_tokens),
    cacheWrite5m: split5m + (writeTtl === '5m' ? unsplit : 0),
    cacheWrite1h: split1h + (writeTtl === '1h' ? unsplit : 0),
    cacheRead: count(usage.cache_read_input_tokens),
  };
}

export interface CostSnapshot {
  usd: number;
  /** Calls that returned a response, including ones served from the replay cache. */
  calls: number;
  /** Of those, calls served from the replay cache (no API request, no spend). */
  cachedCalls: number;
  /** Prompt-cache read tokens billed by the API in this run (replayed calls do not count). */
  cacheReadTokens: number;
}

/** Accumulates the spend of one run and enforces the hard cap: never start a call at or over the cap, and stop after the call that crosses it. */
export class CostTracker {
  readonly capUsd: number;
  private usd = 0;
  private calls = 0;
  private cachedCalls = 0;
  private cacheReadTokens = 0;

  constructor(capUsd: number) {
    this.capUsd = capUsd;
  }

  /** Throws CostCapError when the spend so far has already reached the cap: no further call may be issued. */
  assertCanCall(): void {
    if (this.usd >= this.capUsd) throw new CostCapError(this.usd, this.capUsd, 'before');
  }

  /** Adds one finished call, then throws CostCapError when the total now exceeds the cap. The call is counted either way. */
  record(response: { usd: number; usage: { cacheRead: number }; cached: boolean }): void {
    this.calls += 1;
    if (response.cached) this.cachedCalls += 1;
    else {
      this.usd = Math.round((this.usd + response.usd) * 1e6) / 1e6;
      this.cacheReadTokens += response.usage.cacheRead;
    }
    if (this.usd > this.capUsd) throw new CostCapError(this.usd, this.capUsd, 'after');
  }

  snapshot(): CostSnapshot {
    return { usd: this.usd, calls: this.calls, cachedCalls: this.cachedCalls, cacheReadTokens: this.cacheReadTokens };
  }
}

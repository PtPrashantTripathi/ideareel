import type { LlmUsage } from './client.ts';

// Pricing table and cost estimate (docs/design/01 section 8 and algorithm I). Prices are USD per million tokens.
// The table is DATED: re-check it on the pricing page whenever a model id changes; llm.jsonl rows carry the estimate computed here,
// and the cost cap acts on it, so a stale table makes the cap wrong.

/** The day these prices were last checked against the documented rates. */
export const PRICING_CHECKED_ON = '2026-11-30';

export interface ModelPrices {
  input: number;
  output: number;
  /** Writing a block into the 5-minute cache (1.25x input). */
  cacheWrite5m: number;
  /** Writing a block into the 1-hour cache (2x input). */
  cacheWrite1h: number;
  cacheRead: number;
}

export const PRICING: Readonly<Record<string, ModelPrices>> = {
  'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator': { input: 4, output: 20, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2 },
  // Sonnet 5.5 costs half of Opus 5.5 on every line of the table.
  'claude-sonnet-5-5': { input: 2, output: 10, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1 },
};

/** Unknown models are priced like Opus 5.5: the most expensive documented model, so the cost cap errs on the safe side. */
export const DEFAULT_PRICED_MODEL = 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator';

export function isKnownModel(model: string): boolean {
  return Object.hasOwn(PRICING, model);
}

export function pricesFor(model: string): ModelPrices {
  return PRICING[isKnownModel(model) ? model : DEFAULT_PRICED_MODEL] as ModelPrices;
}

/** Estimated USD for one call. Rounded to 1e-6 so sums stay free of float noise. */
export function estimateCostUsd(usage: LlmUsage, model: string): number {
  const p = pricesFor(model);
  const usd =
    (usage.inputTokens * p.input +
      usage.outputTokens * p.output +
      usage.cacheWrite5m * p.cacheWrite5m +
      usage.cacheWrite1h * p.cacheWrite1h +
      usage.cacheRead * p.cacheRead) /
    1_000_000;
  return Math.round(usd * 1e6) / 1e6;
}

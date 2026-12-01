import { describe, expect, it } from 'vitest';
import type { LlmUsage } from '../../src/llm/client.ts';
import { CostCapError } from '../../src/llm/errors.ts';
import { DEFAULT_PRICED_MODEL, PRICING, PRICING_CHECKED_ON, estimateCostUsd, isKnownModel, pricesFor } from '../../src/llm/pricing.ts';
import { CostTracker, addUsage, emptyUsage, usageFromApi } from '../../src/llm/usage.ts';

const usage: LlmUsage = { inputTokens: 1000, outputTokens: 500, cacheWrite5m: 2000, cacheWrite1h: 3000, cacheRead: 4000 };

describe('pricing table', () => {
  it('is dated and holds the documented Opus 5.5 rates per million tokens', () => {
    expect(PRICING_CHECKED_ON).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(PRICING['bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator']).toEqual({ input: 4, output: 20, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2 });
  });

  it('prices Sonnet 5.5 at half of Opus 5.5 on every line', () => {
    const opus = pricesFor('bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator');
    const sonnet = pricesFor('claude-sonnet-5-5');
    expect(sonnet).toEqual({ input: 2, output: 10, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1 });
    for (const line of Object.keys(opus) as (keyof typeof opus)[]) expect(sonnet[line]).toBe(opus[line] / 2);
  });

  it('estimates a call from all five token classes', () => {
    // (1000*4 + 500*20 + 2000*5 + 3000*8 + 4000*0.2) / 1e6
    expect(estimateCostUsd(usage, 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator')).toBe(0.0488);
    // (1000*2 + 500*10 + 2000*2.5 + 3000*4 + 4000*0.1) / 1e6
    expect(estimateCostUsd(usage, 'claude-sonnet-5-5')).toBe(0.0244);
    expect(estimateCostUsd(emptyUsage(), 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator')).toBe(0);
  });

  it('prices an unknown model like Opus 5.5, the safe (most expensive) default', () => {
    expect(isKnownModel('bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator')).toBe(true);
    expect(isKnownModel('claude-mystery-9')).toBe(false);
    expect(pricesFor('claude-mystery-9')).toEqual(pricesFor(DEFAULT_PRICED_MODEL));
    expect(estimateCostUsd(usage, 'claude-mystery-9')).toBe(estimateCostUsd(usage, 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator'));
    // not a prototype lookup either
    expect(isKnownModel('constructor')).toBe(false);
  });

  it('models the cache arithmetic of the design: a 10K prefix read from cache costs 5% of writing it uncached', () => {
    const read = estimateCostUsd({ ...emptyUsage(), cacheRead: 10_000 }, 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator');
    const uncached = estimateCostUsd({ ...emptyUsage(), inputTokens: 10_000 }, 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator');
    expect(read / uncached).toBeCloseTo(0.05, 10);
  });
});

describe('usageFromApi', () => {
  it('maps the per-TTL cache write breakdown and the cache read', () => {
    expect(
      usageFromApi({
        input_tokens: 12,
        output_tokens: 34,
        cache_creation_input_tokens: 150,
        cache_read_input_tokens: 56,
        cache_creation: { ephemeral_5m_input_tokens: 50, ephemeral_1h_input_tokens: 100 },
      }),
    ).toEqual({ inputTokens: 12, outputTokens: 34, cacheWrite5m: 50, cacheWrite1h: 100, cacheRead: 56 });
  });

  it('attributes the write total to the TTL of the request when the API gives no per-TTL split (5 minutes by default)', () => {
    const noSplit = { input_tokens: 1, output_tokens: 2, cache_creation_input_tokens: 70 };
    expect(usageFromApi(noSplit)).toEqual({ inputTokens: 1, outputTokens: 2, cacheWrite5m: 70, cacheWrite1h: 0, cacheRead: 0 });
    expect(usageFromApi(noSplit, '5m').cacheWrite5m).toBe(70);
    expect(usageFromApi(noSplit, '1h')).toMatchObject({ cacheWrite5m: 0, cacheWrite1h: 70 });
    expect(usageFromApi({ cache_creation: null, cache_creation_input_tokens: 9 }, '1h').cacheWrite1h).toBe(9);
    // a split the API does send wins over the request's TTL
    expect(usageFromApi({ cache_creation_input_tokens: 9, cache_creation: { ephemeral_5m_input_tokens: 9, ephemeral_1h_input_tokens: 0 } }, '1h')).toMatchObject({ cacheWrite5m: 9, cacheWrite1h: 0 });
  });

  it('charges what the split does not account for to the TTL of the request (the stream takes the split from message_start and the total from message_delta)', () => {
    const zeros = { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 };
    expect(usageFromApi({ cache_creation_input_tokens: 300, cache_creation: zeros }, '1h')).toMatchObject({ cacheWrite5m: 0, cacheWrite1h: 300 });
    expect(usageFromApi({ cache_creation_input_tokens: 300, cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 0 } }, '1h')).toMatchObject({ cacheWrite5m: 100, cacheWrite1h: 200 });
    // a split larger than the total (should not happen) is never charged twice
    expect(usageFromApi({ cache_creation_input_tokens: 10, cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 0 } }, '1h')).toMatchObject({ cacheWrite5m: 100, cacheWrite1h: 0 });
  });

  it('treats missing, null, negative and non-finite counts as zero', () => {
    expect(usageFromApi({})).toEqual(emptyUsage());
    expect(usageFromApi({ input_tokens: null, output_tokens: -5, cache_read_input_tokens: Number.NaN })).toEqual(emptyUsage());
  });

  it('adds usages component-wise', () => {
    expect(addUsage(usage, usage)).toEqual({ inputTokens: 2000, outputTokens: 1000, cacheWrite5m: 4000, cacheWrite1h: 6000, cacheRead: 8000 });
  });
});

describe('CostTracker', () => {
  const answer = (usd: number, cacheRead = 0, cached = false) => ({ usd, usage: { cacheRead }, cached });

  it('refuses to start a call when the spend already reached the cap, before any call is made', () => {
    const tracker = new CostTracker(1);
    tracker.assertCanCall();
    tracker.record(answer(1));
    expect(() => tracker.assertCanCall()).toThrow(CostCapError);
    try {
      tracker.assertCanCall();
    } catch (error) {
      expect((error as CostCapError).spentUsd).toBe(1);
      expect((error as CostCapError).capUsd).toBe(1);
      expect((error as Error).message).toMatch(/before starting another model call/);
    }
  });

  it('checks the cap after each call: the call that crosses it is counted and then throws', () => {
    const tracker = new CostTracker(1);
    tracker.record(answer(0.6));
    expect(() => tracker.record(answer(0.6))).toThrow(/after the last model call/);
    expect(tracker.snapshot()).toMatchObject({ usd: 1.2, calls: 2 });
  });

  it('does not throw while the spend stays at or under the cap, and sums without float noise', () => {
    const tracker = new CostTracker(0.3);
    tracker.record(answer(0.1));
    tracker.record(answer(0.2));
    expect(tracker.snapshot().usd).toBe(0.3);
  });

  it('counts replayed calls but not their cost or cache reads', () => {
    const tracker = new CostTracker(5);
    tracker.record(answer(0.5, 1000));
    tracker.record(answer(0, 9999, true));
    expect(tracker.snapshot()).toEqual({ usd: 0.5, calls: 2, cachedCalls: 1, cacheReadTokens: 1000 });
  });
});

import { describe, expect, it } from 'vitest';
import { estimateCostUsd } from '../../src/llm/pricing.ts';
import {
  DEFAULT_MAX_RETRIES,
  FALLBACK_BETA,
  buildLiveRequestBody,
  createLiveClient,
  loadAnthropicSdk,
  type LiveRequestBody,
  type SdkClient,
  type SdkInit,
  type SdkMessage,
} from '../../src/llm/live.ts';
import { SAMPLE_SCHEMA, sampleRequest } from '../helpers.ts';

// The live client against a fake SDK object: message building, usage mapping and stop_reason branching. The same client against the
// REAL SDK with a canned transport is in live-sdk.test.ts; the real API is only called by test/live (IDEAREEL_LIVE=1).

interface Seen {
  api: 'messages' | 'beta';
  body: LiveRequestBody;
  options: { signal?: AbortSignal } | undefined;
}

function fakeSdk(message: SdkMessage | (() => Promise<SdkMessage>), requestId: string | null | undefined = 'req_fake_1') {
  const seen: Seen[] = [];
  const api = (name: Seen['api']) => ({
    stream(body: LiveRequestBody, options?: { signal?: AbortSignal }) {
      seen.push({ api: name, body, options });
      return { request_id: requestId, finalMessage: async () => (typeof message === 'function' ? message() : message) };
    },
  });
  const sdk: SdkClient = { messages: api('messages'), beta: { messages: api('beta') } };
  return { sdk, seen };
}

const goodMessage = (over: Partial<SdkMessage> = {}): SdkMessage => ({
  id: 'msg_1',
  model: 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator',
  stop_reason: 'end_turn',
  stop_details: null,
  content: [{ type: 'text', text: '{"ok":true}' }],
  usage: {
    input_tokens: 120,
    output_tokens: 3500,
    cache_creation_input_tokens: 600,
    cache_read_input_tokens: 10_000,
    cache_creation: { ephemeral_5m_input_tokens: 200, ephemeral_1h_input_tokens: 400 },
  },
  ...over,
});

const client = (message: SdkMessage, fallbacks: 'off' | 'default' = 'off', requestId?: string | null) => {
  const fake = fakeSdk(message, requestId);
  return { ...fake, make: () => createLiveClient({ apiKey: 'test-key', fallbacks, loadSdk: () => fake.sdk }) };
};

describe('buildLiveRequestBody', () => {
  it('maps blocks to cache_control with an explicit ttl and sets the structured-output format and effort', () => {
    const body = buildLiveRequestBody(sampleRequest(), 'off');
    expect(body.model).toBe('bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator');
    expect(body.max_tokens).toBe(24_000);
    expect(body.system).toEqual([
      { type: 'text', text: 'RULES', cache_control: { type: 'ephemeral', ttl: '1h' } },
      { type: 'text', text: 'CATALOG', cache_control: { type: 'ephemeral', ttl: '1h' } },
    ]);
    expect(body.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'RUN CONTEXT', cache_control: { type: 'ephemeral', ttl: '5m' } },
          { type: 'text', text: 'STAGE s1' },
        ],
      },
    ]);
    expect(body.output_config).toEqual({ effort: 'high', format: { type: 'json_schema', schema: SAMPLE_SCHEMA } });
  });

  it('omits thinking, sampling parameters, betas and fallbacks', () => {
    const body = buildLiveRequestBody(sampleRequest(), 'off') as unknown as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['max_tokens', 'messages', 'model', 'output_config', 'system']);
    for (const key of ['thinking', 'temperature', 'top_p', 'top_k', 'betas', 'fallbacks']) expect(body).not.toHaveProperty(key);
  });

  it('opts in to the server-side fallback with the 2026-07-01 beta', () => {
    const body = buildLiveRequestBody(sampleRequest(), 'default');
    expect(body.betas).toEqual([FALLBACK_BETA]);
    expect(FALLBACK_BETA).toBe('server-side-fallback-2026-07-01');
    expect(body.fallbacks).toBe('default');
  });
});

describe('createLiveClient', () => {
  it('returns the structured output of an end_turn message, read from the text blocks, with usage, cost and ids', async () => {
    const { make, seen } = client(
      goodMessage({ content: [{ type: 'thinking', text: 'ignored' }, { type: 'text', text: '{"ok":' }, { type: 'text', text: 'true}' }] }),
    );
    const response = await (await make()).call(sampleRequest());
    expect(seen).toHaveLength(1);
    expect(seen[0]?.api).toBe('messages');
    expect(response.text).toBe('{"ok":true}');
    expect(response).toMatchObject({ stopReason: 'end_turn', cached: false, fellBack: false, requestId: 'req_fake_1' });
    expect(response.usage).toEqual({ inputTokens: 120, outputTokens: 3500, cacheWrite5m: 200, cacheWrite1h: 400, cacheRead: 10_000 });
    expect(response.usd).toBe(estimateCostUsd(response.usage, 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator'));
    expect(response.latencyMs).toBeGreaterThanOrEqual(0);
    expect(response.refusalCategory).toBeUndefined();
  });

  it('charges cache writes to the TTL of the request when the API sends no per-TTL split', async () => {
    const message = goodMessage({ usage: { input_tokens: 5, output_tokens: 7, cache_creation_input_tokens: 800, cache_read_input_tokens: 0 } });
    const response = await (await client(message).make()).call(sampleRequest());
    // the production layout carries 1h breakpoints, so the 800 written tokens are priced as 1h writes
    expect(response.usage).toEqual({ inputTokens: 5, outputTokens: 7, cacheWrite5m: 0, cacheWrite1h: 800, cacheRead: 0 });
    const onlyShort = sampleRequest({ system: [{ text: 'RULES', cache: null }], user: [{ text: 'TASK', cache: '5m' }] });
    expect((await (await client(message).make()).call(onlyShort)).usage).toMatchObject({ cacheWrite5m: 800, cacheWrite1h: 0 });
  });

  it('falls back to the response header on the message and then the message id when the stream has no request id', async () => {
    expect((await (await client(goodMessage({ _request_id: 'req_header' }), 'off', null).make()).call(sampleRequest())).requestId).toBe('req_header');
    expect((await (await client(goodMessage(), 'off', null).make()).call(sampleRequest())).requestId).toBe('msg_1');
    expect((await (await client(goodMessage({ id: undefined }), 'off', null).make()).call(sampleRequest())).requestId).toBeNull();
  });

  it('branches on stop_reason first: a truncated message has no text', async () => {
    const { make } = client(goodMessage({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"shots":[{"layout":' }] }));
    const response = await (await make()).call(sampleRequest());
    expect(response).toMatchObject({ stopReason: 'max_tokens', text: '' });
    expect(response.usage.outputTokens).toBe(3500);
    expect(response.usd).toBeGreaterThan(0);
  });

  it('reports a refusal with the classifier category, or "unspecified" when there is none', async () => {
    const named = client(goodMessage({ stop_reason: 'refusal', stop_details: { category: 'bio' }, content: [{ type: 'text', text: 'partial' }] }));
    expect(await (await named.make()).call(sampleRequest())).toMatchObject({ stopReason: 'refusal', refusalCategory: 'bio', text: '' });
    const unnamed = client(goodMessage({ stop_reason: 'refusal', stop_details: { category: null }, content: [] }));
    expect((await (await unnamed.make()).call(sampleRequest())).refusalCategory).toBe('unspecified');
    const missing = client(goodMessage({ stop_reason: 'refusal', stop_details: null, content: [] }));
    expect((await (await missing.make()).call(sampleRequest())).refusalCategory).toBe('unspecified');
  });

  it.each(['pause_turn', 'tool_use', 'stop_sequence', null])('treats the unexpected stop reason %s as an error with no text', async (stop) => {
    const { make } = client(goodMessage({ stop_reason: stop }));
    expect(await (await make()).call(sampleRequest())).toMatchObject({ stopReason: 'error', text: '' });
  });

  it('uses the beta namespace for fallbacks and prices a fallback run from usage.iterations', async () => {
    const message = goodMessage({
      model: 'claude-sonnet-5-5',
      usage: {
        input_tokens: 100,
        output_tokens: 1000,
        cache_read_input_tokens: 0,
        iterations: [
          { type: 'message', model: null, input_tokens: 50, output_tokens: 10 },
          { type: 'fallback_message', model: 'claude-sonnet-5-5', input_tokens: 100, output_tokens: 1000 },
        ],
      },
    });
    const { make, seen } = client(message, 'default');
    const live = await make();
    expect(live.id).toBe('live+fallbacks');
    const response = await live.call(sampleRequest());
    expect(seen[0]?.api).toBe('beta');
    expect(seen[0]?.body).toMatchObject({ betas: [FALLBACK_BETA], fallbacks: 'default' });
    expect(response.fellBack).toBe(true);
    expect(response.usage).toMatchObject({ inputTokens: 150, outputTokens: 1010 });
    // each attempt at its own model's rates: the serving one at the fallback model's, the declined one (model null) at the requested model's
    const tokens = (inputTokens: number, outputTokens: number) => ({ inputTokens, outputTokens, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 });
    expect(response.usd).toBeCloseTo(estimateCostUsd(tokens(100, 1000), 'claude-sonnet-5-5') + estimateCostUsd(tokens(50, 10), 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator'), 8);
  });

  it('does not report a fallback when no iteration was served by one', async () => {
    const message = goodMessage({ usage: { input_tokens: 1, output_tokens: 1, iterations: [{ type: 'message', input_tokens: 1, output_tokens: 1 }] } });
    expect((await (await client(message).make()).call(sampleRequest())).fellBack).toBe(false);
  });

  it('forwards the abort signal and lets API errors through unchanged', async () => {
    const controller = new AbortController();
    const { make, seen } = client(goodMessage());
    await (await make()).call(sampleRequest(), controller.signal);
    expect(seen[0]?.options?.signal).toBe(controller.signal);

    const failing = fakeSdk(() => Promise.reject(Object.assign(new Error('529 overloaded'), { status: 529 })));
    const live = await createLiveClient({ apiKey: 'k', fallbacks: 'off', loadSdk: () => failing.sdk });
    await expect(live.call(sampleRequest())).rejects.toMatchObject({ status: 529 });
  });

  it('rejects a request the API would refuse (cache layout) before calling the SDK', async () => {
    const { make, seen } = client(goodMessage());
    const bad = sampleRequest({ user: [{ text: 'A', cache: '5m' }, { text: 'B', cache: '1h' }] });
    await expect((await make()).call(bad)).rejects.toThrow(/refusing to send stage\/s1: .*longer TTL must come first/);
    expect(seen).toHaveLength(0);
  });

  it('hands the key and the retry budget to the SDK loader, 4 retries by default, and never puts the key in an error', async () => {
    const inits: SdkInit[] = [];
    const sdk = fakeSdk(goodMessage()).sdk;
    await createLiveClient({ apiKey: 'sk-test-123', fallbacks: 'off', loadSdk: (init) => (inits.push(init), sdk) });
    await createLiveClient({ apiKey: 'sk-test-123', fallbacks: 'off', maxRetries: 1, loadSdk: (init) => (inits.push(init), sdk) });
    expect(inits).toEqual([
      { apiKey: 'sk-test-123', maxRetries: DEFAULT_MAX_RETRIES },
      { apiKey: 'sk-test-123', maxRetries: 1 },
    ]);
    expect(DEFAULT_MAX_RETRIES).toBe(4);
    const error = (await createLiveClient({ apiKey: '  ', fallbacks: 'off', loadSdk: () => sdk }).catch((e: unknown) => e)) as Error;
    expect(error.message).toMatch(/API key is empty/);
  });
});

describe('loadAnthropicSdk', () => {
  class FakeAnthropic {
    readonly init: SdkInit;
    readonly messages = { stream: () => ({ finalMessage: async () => goodMessage() }) };
    readonly beta = { messages: this.messages };
    constructor(init: SdkInit) {
      this.init = init;
    }
  }

  it('constructs the default export (or the named Anthropic export) with the key and retries', async () => {
    const init = { apiKey: 'k', maxRetries: 2 };
    const viaDefault = (await loadAnthropicSdk(init, async () => ({ default: FakeAnthropic }))) as unknown as FakeAnthropic;
    expect(viaDefault.init).toEqual(init);
    const viaNamed = (await loadAnthropicSdk(init, async () => ({ Anthropic: FakeAnthropic }))) as unknown as FakeAnthropic;
    expect(viaNamed.init).toEqual(init);
  });

  it('explains how to install the SDK when it cannot be loaded, keeping the cause', async () => {
    const cause = new Error("Cannot find package '@anthropic-ai/sdk'");
    const error = (await loadAnthropicSdk({ apiKey: 'k', maxRetries: 1 }, async () => { throw cause; }).catch((e: unknown) => e)) as Error;
    expect(error.message).toMatch(/could not be loaded.*pnpm install.*--llm replay/s);
    expect(error.cause).toBe(cause);
  });

  it('names the problem when the module has no client class', async () => {
    await expect(loadAnthropicSdk({ apiKey: 'k', maxRetries: 1 }, async () => ({ version: '1' }))).rejects.toThrow(/exports no Anthropic client class/);
  });
});

import { describe, expect, it } from 'vitest';
import { estimateCostUsd } from '../../src/llm/pricing.ts';
import { FALLBACK_BETA, createLiveClient } from '../../src/llm/live.ts';
import { SAMPLE_SCHEMA, sampleRequest } from '../helpers.ts';

// The live client running on the REAL @anthropic-ai/sdk, with the network replaced by a canned transport (the SDK's `fetch` option):
// the SDK builds the HTTP request, parses real server-sent events, accumulates the message and raises its own errors, so this checks
// the request we send and the way we read the answer against the SDK itself, with no network and no key. What it cannot check is what
// the server does with the request (schema compilation, caching): that is test/live (IDEAREEL_LIVE=1).

type Json = Record<string, unknown>;

interface Sent {
  url: string;
  headers: Headers;
  body: Json;
}

const sse = (events: { type: string; [key: string]: unknown }[]): string => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');

/** The server-sent events of one streamed message. */
function messageEvents(over: { text?: string; stopReason?: string; stopDetails?: Json | null; startUsage?: Json; deltaUsage?: Json; thinking?: boolean } = {}): string {
  const blocks: { type: string; [key: string]: unknown }[] = [];
  let index = 0;
  if (over.thinking === true) {
    blocks.push(
      { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } },
      { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: 'planning the scene' } },
      { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'sig' } },
      { type: 'content_block_stop', index },
    );
    index += 1;
  }
  if (over.text !== undefined) {
    const half = Math.ceil(over.text.length / 2);
    blocks.push(
      { type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index, delta: { type: 'text_delta', text: over.text.slice(0, half) } },
      { type: 'content_block_delta', index, delta: { type: 'text_delta', text: over.text.slice(half) } },
      { type: 'content_block_stop', index },
    );
  }
  return sse([
    {
      type: 'message_start',
      message: {
        id: 'msg_canned',
        type: 'message',
        role: 'assistant',
        model: 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 120, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 10_000, cache_creation: { ephemeral_5m_input_tokens: 200, ephemeral_1h_input_tokens: 400 }, ...over.startUsage },
      },
    },
    ...blocks,
    {
      type: 'message_delta',
      delta: { stop_reason: over.stopReason ?? 'end_turn', stop_sequence: null, ...(over.stopDetails === undefined ? {} : { stop_details: over.stopDetails }) },
      usage: { output_tokens: 3500, cache_creation_input_tokens: 600, ...over.deltaUsage },
    },
    { type: 'message_stop' },
  ]);
}

/** A fetch that records what the SDK sends and answers each request with the next canned response. */
function cannedFetch(...responses: (string | { status: number; body: Json })[]): { fetch: typeof globalThis.fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(input), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) as Json });
    const next = responses[Math.min(sent.length, responses.length) - 1] as string | { status: number; body: Json };
    if (typeof next === 'string') return new Response(next, { status: 200, headers: { 'content-type': 'text/event-stream', 'request-id': 'req_canned_1' } });
    return new Response(JSON.stringify(next.body), { status: next.status, headers: { 'content-type': 'application/json', 'request-id': 'req_canned_err' } });
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

const live = (transport: ReturnType<typeof cannedFetch>, fallbacks: 'off' | 'default' = 'off') =>
  createLiveClient({ apiKey: 'test-key-not-real', fallbacks, maxRetries: 0, fetch: transport.fetch });

// Loading the SDK can fail for a reason that has nothing to do with the planner: the Claude Code sandbox denies reads of any file named
// "credentials*", and the SDK ships one (resources/beta/vaults/credentials.mjs). That one case skips the suite with a note; any other load
// failure is a real failure.
const loadError = await import('@anthropic-ai/sdk').then(
  () => null,
  (error: unknown) => error as Error,
);
const blockedBySandbox = loadError !== null && /credentials/.test(loadError.message);
if (blockedBySandbox) console.warn(`live-sdk.test.ts skipped: the SDK cannot be read here (${loadError.message.slice(0, 160)}). Run it outside the sandbox.`);

it.skipIf(loadError === null || blockedBySandbox)('loads the SDK', () => {
  throw loadError;
});

describe.skipIf(blockedBySandbox)('the live client on the real SDK (canned transport)', () => {
  it('sends the request the planner builds: format, effort, ttl-marked cache blocks, streaming, no thinking or sampling parameters', async () => {
    const transport = cannedFetch(messageEvents({ text: '{"ok":true}' }));
    await (await live(transport)).call(sampleRequest());
    const [request] = transport.sent;
    expect(request?.url).toMatch(/\/v1\/messages(\?|$)/);
    expect(request?.headers.get('authorization')).toBe('Bearer test-key-not-real'); // this SDK version sends the key as a bearer token
    expect(request?.headers.get('anthropic-version')).toMatch(/^\d{4}-\d\d-\d\d$/);
    expect(request?.headers.get('anthropic-beta')).toBeNull();
    expect(request?.body).toMatchObject({
      model: 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator',
      max_tokens: 24_000,
      stream: true,
      output_config: { effort: 'high', format: { type: 'json_schema', schema: SAMPLE_SCHEMA } },
      system: [
        { type: 'text', text: 'RULES', cache_control: { type: 'ephemeral', ttl: '1h' } },
        { type: 'text', text: 'CATALOG', cache_control: { type: 'ephemeral', ttl: '1h' } },
      ],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'RUN CONTEXT', cache_control: { type: 'ephemeral', ttl: '5m' } }, { type: 'text', text: 'STAGE s1' }] }],
    });
    for (const key of ['thinking', 'temperature', 'top_p', 'top_k', 'fallbacks']) expect(request?.body).not.toHaveProperty(key);
  });

  it('reads the JSON from the text block after a thinking block, with usage, cost and the request id header', async () => {
    const transport = cannedFetch(messageEvents({ thinking: true, text: '{"ok":true}' }));
    const response = await (await live(transport)).call(sampleRequest());
    expect(response.text).toBe('{"ok":true}');
    expect(response).toMatchObject({ stopReason: 'end_turn', cached: false, fellBack: false, requestId: 'req_canned_1' });
    // the split comes from message_start, the total from message_delta: 200 + 400 = 600, nothing left over
    expect(response.usage).toEqual({ inputTokens: 120, outputTokens: 3500, cacheWrite5m: 200, cacheWrite1h: 400, cacheRead: 10_000 });
    expect(response.usd).toBe(estimateCostUsd(response.usage, 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator'));
  });

  it('charges a cache write that only the final delta reports to the 1h TTL of the request', async () => {
    const zeros = { cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 } };
    const transport = cannedFetch(messageEvents({ text: '{}', startUsage: zeros, deltaUsage: { cache_creation_input_tokens: 900 } }));
    const response = await (await live(transport)).call(sampleRequest());
    expect(response.usage).toMatchObject({ cacheWrite5m: 0, cacheWrite1h: 900 });
  });

  it('branches on stop_reason: max_tokens has no text, a refusal carries the classifier category from stop_details', async () => {
    const truncated = await (await live(cannedFetch(messageEvents({ text: '{"shots":[', stopReason: 'max_tokens' })))).call(sampleRequest());
    expect(truncated).toMatchObject({ stopReason: 'max_tokens', text: '' });
    expect(truncated.usage.outputTokens).toBe(3500);

    const refusal = { type: 'refusal', category: 'bio', explanation: 'blocked' };
    const refused = await (await live(cannedFetch(messageEvents({ stopReason: 'refusal', stopDetails: refusal })))).call(sampleRequest());
    expect(refused).toMatchObject({ stopReason: 'refusal', refusalCategory: 'bio', text: '' });

    const unnamed = await (await live(cannedFetch(messageEvents({ stopReason: 'refusal', stopDetails: { type: 'refusal', category: null, explanation: null } })))).call(sampleRequest());
    expect(unnamed).toMatchObject({ stopReason: 'refusal', refusalCategory: 'unspecified' });
  });

  it('opts in to the server-side fallback through the beta namespace and prices a fallback run from usage.iterations', async () => {
    const iterations = [
      { type: 'message', model: 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator', input_tokens: 50, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: null },
      { type: 'fallback_message', model: 'claude-sonnet-5-5', input_tokens: 100, output_tokens: 1000, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0, cache_creation: null },
    ];
    const transport = cannedFetch(messageEvents({ text: '{"ok":true}', startUsage: { cache_read_input_tokens: 0, cache_creation: null }, deltaUsage: { cache_creation_input_tokens: 0, iterations } }));
    const response = await (await live(transport, 'default')).call(sampleRequest());
    const [request] = transport.sent;
    expect(request?.headers.get('anthropic-beta')).toContain(FALLBACK_BETA);
    expect(request?.body).toMatchObject({ fallbacks: 'default' });
    expect(request?.body).not.toHaveProperty('betas'); // the SDK moves them into the anthropic-beta header
    expect(response.fellBack).toBe(true);
    expect(response.usage).toEqual({ inputTokens: 150, outputTokens: 1010, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 5000 });
    const tokens = (inputTokens: number, outputTokens: number, cacheRead: number) => ({ inputTokens, outputTokens, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead });
    expect(response.usd).toBeCloseTo(estimateCostUsd(tokens(50, 10, 0), 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator') + estimateCostUsd(tokens(100, 1000, 5000), 'claude-sonnet-5-5'), 8);
  });

  it('lets the SDK raise API errors with their status, and never puts the key in the message', async () => {
    const transport = cannedFetch({ status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'Schema is too complex for compilation.' } } });
    const error = (await (await live(transport)).call(sampleRequest()).catch((e: unknown) => e)) as Error & { status?: number };
    expect(error.status).toBe(400);
    expect(error.message).toMatch(/Schema is too complex/);
    expect(error.message).not.toMatch(/test-key-not-real/);
  });

  it('stops when the abort signal fires', async () => {
    const controller = new AbortController();
    controller.abort();
    const transport = cannedFetch(messageEvents({ text: '{}' }));
    await expect((await live(transport)).call(sampleRequest(), controller.signal)).rejects.toThrow();
  });
});

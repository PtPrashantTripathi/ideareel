import type { Anthropic } from '@anthropic-ai/sdk';
import type { CacheTtl, LlmClient, LlmEffort, LlmRequest, LlmResponse, LlmStopReason } from './client.ts';
import { estimateCostUsd } from './pricing.ts';
import { cacheLayoutProblems } from './request.ts';
import { addUsage, emptyUsage, usageFromApi, type ApiUsage } from './usage.ts';

// The live client: one streamed Messages API call per LlmRequest (docs/design/01 section 7, docs/design/m2-interfaces.md "Live client").
//
// The SDK is loaded lazily inside createLiveClient (`await import('@anthropic-ai/sdk')`), so the unit tests, which never create a live
// client, never load it; only its TYPES are imported statically (erased at run time). This module talks to the SDK through the small
// structural interface below, and the compiler checks that the real client and the request body fit that interface (see SdkFits and
// BodyFits): an SDK upgrade that breaks the call fails `pnpm typecheck`. Unit tests inject a fake SDK object through `loadSdk`; the
// real API is only exercised by test/live (IDEAREEL_LIVE=1).

/** Beta header of the server-side refusal fallback ('default' routes by refusal category). Off until spike SP4 proves it with structured outputs. */
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/** SDK-level retries (408/429/5xx and connection errors) per call. The SDK's own default is 2; the design (docs/design/01 section 7) asks for 4. */
export const DEFAULT_MAX_RETRIES = 4;
const SDK_PACKAGE = '@anthropic-ai/sdk';

// ---------------------------------------------------------------- the slice of the SDK that is used

interface SdkTextBlock {
  type: 'text';
  text: string;
  cache_control?: { type: 'ephemeral'; ttl: '5m' | '1h' };
}

/** The body of messages.stream(): exactly the fields the planner sets (thinking and sampling parameters are deliberately absent). */
export interface LiveRequestBody {
  model: string;
  max_tokens: number;
  system: SdkTextBlock[];
  messages: { role: 'user'; content: SdkTextBlock[] }[];
  output_config: { effort: LlmEffort; format: { type: 'json_schema'; schema: Record<string, unknown> } };
  betas?: string[];
  fallbacks?: 'default';
}

interface SdkIteration extends ApiUsage {
  type?: string;
  /** The model that ran this attempt (null on a declined attempt of the requested model). */
  model?: string | null;
}

export interface SdkMessage {
  id?: string;
  /** The model that produced the message (differs from the requested one after a server-side fallback). */
  model?: string;
  stop_reason: string | null;
  stop_details?: { category?: string | null } | null;
  /** Thinking and fallback blocks may precede the text block, so content is read by block type. */
  content: readonly { type: string; text?: string }[];
  usage: ApiUsage & { iterations?: readonly SdkIteration[] | null };
  _request_id?: string | null;
}

export interface SdkMessageStream {
  finalMessage(): Promise<SdkMessage>;
  readonly request_id?: string | null;
}

interface SdkMessagesApi {
  stream(body: LiveRequestBody, options?: { signal?: AbortSignal }): SdkMessageStream;
}

export interface SdkClient {
  messages: SdkMessagesApi;
  /** Server-side fallbacks live on the beta namespace. */
  beta: { messages: SdkMessagesApi };
}

export interface SdkInit {
  apiKey: string;
  maxRetries: number;
  /** Replaces the SDK's HTTP transport (offline tests that run the real SDK against canned server-sent events; a proxy). */
  fetch?: typeof globalThis.fetch;
}

// ---------------------------------------------------------------- loading the SDK

type SdkConstructor = new (init: SdkInit) => Anthropic;

/** Compile-time proof that the real client and the request body fit the structural types above (a mismatch fails typecheck). */
type Assert<T extends true> = T;
export type SdkFits = Assert<Anthropic extends SdkClient ? true : false>;
type StreamParams<Api extends { stream: (...args: never[]) => unknown }> = Parameters<Api['stream']>[0];
export type BodyFits = Assert<LiveRequestBody extends StreamParams<Anthropic['messages']> ? (LiveRequestBody extends StreamParams<Anthropic['beta']['messages']> ? true : false) : false>;

/**
 * Load @anthropic-ai/sdk lazily and construct a client. `importModule` exists so the failure path is testable; the default performs the
 * dynamic import, which Node only runs when a live client is actually created.
 */
export async function loadAnthropicSdk(init: SdkInit, importModule: () => Promise<unknown> = () => import('@anthropic-ai/sdk')): Promise<SdkClient> {
  let loaded: { default?: unknown; Anthropic?: unknown };
  try {
    loaded = (await importModule()) as { default?: unknown; Anthropic?: unknown };
  } catch (error) {
    throw new Error(
      `the Anthropic SDK could not be loaded (${(error as Error).message}). Run \`pnpm install\` (it is a dependency of @ideareel/planner), or run with --llm replay or --llm mock.`,
      { cause: error },
    );
  }
  const Client = (loaded.default ?? loaded.Anthropic) as SdkConstructor | undefined;
  if (typeof Client !== 'function') throw new Error(`${SDK_PACKAGE} loaded but exports no Anthropic client class (default or named "Anthropic")`);
  return new Client(init);
}

// ---------------------------------------------------------------- request and response mapping

const toSdkBlock = (block: LlmRequest['system'][number]): SdkTextBlock =>
  block.cache === null ? { type: 'text', text: block.text } : { type: 'text', text: block.text, cache_control: { type: 'ephemeral', ttl: block.cache } };

/** The messages.stream() body for a request. Static prefix first (system), then one user message; format and effort come from the request. */
export function buildLiveRequestBody(req: LlmRequest, fallbacks: 'off' | 'default'): LiveRequestBody {
  const body: LiveRequestBody = {
    model: req.model,
    max_tokens: req.maxTokens,
    system: req.system.map(toSdkBlock),
    messages: [{ role: 'user', content: req.user.map(toSdkBlock) }],
    output_config: { effort: req.effort, format: { type: 'json_schema', schema: req.jsonSchema } },
  };
  if (fallbacks === 'default') {
    body.betas = [FALLBACK_BETA];
    body.fallbacks = 'default';
  }
  return body;
}

/**
 * Branch on stop_reason FIRST: only 'end_turn' carries a usable answer, and the text is read from the text blocks, never from content[0].
 * A refusal is an HTTP 200 whose stop_details (category) the stream delivers on its message_delta event, so it is read from the final message.
 * stop_sequence, tool_use, pause_turn and null are not stops this planner can use: 'error'.
 */
function stopReasonOf(raw: string | null): LlmStopReason {
  if (raw === 'end_turn') return 'end_turn';
  if (raw === 'max_tokens') return 'max_tokens';
  if (raw === 'refusal') return 'refusal';
  return 'error';
}

/** The TTL to charge cache writes to when the API does not split them: the longest one the request asked for (1h is also the dearer price). */
const writeTtlOf = (req: LlmRequest): CacheTtl => ([...req.system, ...req.user].some((b) => b.cache === '1h') ? '1h' : '5m');

function mapMessage(final: SdkMessage, req: LlmRequest, streamRequestId: string | null | undefined, latencyMs: number): LlmResponse {
  const stopReason = stopReasonOf(final.stop_reason);
  const writeTtl = writeTtlOf(req);
  const text = stopReason === 'end_turn' ? final.content.map((b) => (b.type === 'text' ? (b.text ?? '') : '')).join('') : '';

  // Without a fallback the top-level usage is the whole bill. After a server-side fallback the bill is one row per attempt in
  // usage.iterations: the attempts that declined are 'message' entries (the requested model), the attempt that served the answer is
  // the 'fallback_message' entry. The SDK typings do not say whether the top-level fields already add them up, so a fallback run is
  // priced from the rows alone (the one reading that cannot double count), each at its own model's rates.
  const iterations = final.usage.iterations ?? [];
  const fellBack = iterations.some((it) => it.type === 'fallback_message');
  let usage = usageFromApi(final.usage, writeTtl);
  let usd = estimateCostUsd(usage, final.model ?? req.model);
  if (fellBack) {
    usage = emptyUsage();
    usd = 0;
    for (const it of iterations) {
      if (it.type !== 'message' && it.type !== 'fallback_message') continue; // compaction and advisor rows do not occur in a planner call
      const row = usageFromApi(it, writeTtl);
      usage = addUsage(usage, row);
      usd += estimateCostUsd(row, it.model ?? req.model);
    }
  }

  const response: LlmResponse = {
    text,
    stopReason,
    usage,
    usd: Math.round(usd * 1e6) / 1e6,
    latencyMs,
    // The HTTP request-id header when the SDK exposes it, else the message id: either one identifies the call to Anthropic support.
    requestId: streamRequestId ?? final._request_id ?? final.id ?? null,
    cached: false,
    fellBack,
  };
  if (stopReason === 'refusal') response.refusalCategory = final.stop_details?.category ?? 'unspecified';
  return response;
}

// ---------------------------------------------------------------- the client

export interface LiveClientOptions {
  apiKey: string;
  /** 'default' opts in to the server-side refusal fallback (beta). */
  fallbacks: 'off' | 'default';
  /** SDK retries per call (default 4). */
  maxRetries?: number;
  /** HTTP transport handed to the SDK; default: the SDK's own. */
  fetch?: typeof globalThis.fetch;
  /** Supplies the SDK client. Default: load @anthropic-ai/sdk. Tests pass a fake SDK object here. */
  loadSdk?: (init: SdkInit) => Promise<SdkClient> | SdkClient;
}

export async function createLiveClient(opts: LiveClientOptions): Promise<LlmClient> {
  if (opts.apiKey.trim() === '') throw new Error('the API key is empty: set ANTHROPIC_API_KEY (a .env file or the shell) or run with --llm replay or --llm mock');
  const sdk = await (opts.loadSdk ?? loadAnthropicSdk)({ apiKey: opts.apiKey, maxRetries: opts.maxRetries ?? DEFAULT_MAX_RETRIES, ...(opts.fetch === undefined ? {} : { fetch: opts.fetch }) });
  const api = opts.fallbacks === 'default' ? sdk.beta.messages : sdk.messages;

  return {
    id: opts.fallbacks === 'default' ? 'live+fallbacks' : 'live',
    async call(req, signal): Promise<LlmResponse> {
      const problems = cacheLayoutProblems(req);
      if (problems.length > 0) throw new Error(`refusing to send ${req.stage}/${req.label}: ${problems.join('; ')}`);
      const started = Date.now();
      const stream = api.stream(buildLiveRequestBody(req, opts.fallbacks), signal === undefined ? undefined : { signal });
      const final = await stream.finalMessage();
      return mapMessage(final, req, stream.request_id, Date.now() - started);
    },
  };
}

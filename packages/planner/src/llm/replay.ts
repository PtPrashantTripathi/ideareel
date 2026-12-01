import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { writeJsonAtomic } from '../store/files.ts';
import type { LlmClient, LlmRequest, LlmResponse } from './client.ts';
import { describeRequest, requestKey } from './request.ts';

// Replay client: a content-addressed cache of model responses, <cacheDir>/llm/<sha256>.json (docs/design/01 section 7).
//   strict      a miss is an error naming the request hash (CI: the whole planner must run offline from recorded fixtures);
//   recording   a miss calls the wrapped client and stores the answer, so re-running a plan after a failure resumes for free.
// Entries hold a fingerprint of the request (never the prompt text) and the response, so they are small and safe to commit.
// Only answers worth keeping are recorded: a refusal or an unexpected stop is never replayed (a retry with fallbacks or another
// model must reach the API), while a truncated answer (max_tokens) is, so a resumed run does not pay for it twice.

const ENTRY_SCHEMA = 'ideareel.llm-replay/1' as const;

const Tokens = z.number().int().nonnegative();
const EntrySchema = z.object({
  schema: z.literal(ENTRY_SCHEMA),
  key: z.string(),
  /** describeRequest(): which call this was, for humans diffing a miss against a recorded entry. */
  request: z.string(),
  response: z.object({
    text: z.string(),
    stopReason: z.enum(['end_turn', 'max_tokens']),
    usage: z.object({ inputTokens: Tokens, outputTokens: Tokens, cacheWrite5m: Tokens, cacheWrite1h: Tokens, cacheRead: Tokens }),
    /** What the original call cost; a replay itself costs nothing. */
    usd: z.number().nonnegative(),
    latencyMs: z.number().nonnegative(),
    requestId: z.string().nullable(),
    fellBack: z.boolean(),
  }),
});
type Entry = z.infer<typeof EntrySchema>;

export class ReplayMissError extends Error {
  readonly key: string;

  constructor(key: string, req: LlmRequest, file: string, why: { strict: boolean; unusable: string | null }) {
    const mode = why.strict ? 'strict replay mode' : 'a replay client that has no live client to record from';
    super(
      `replay cache miss for request ${key} in ${mode}: ${describeRequest(req)}. Looked for ${file}` +
        `${why.unusable === null ? '' : ` (the entry exists but is unusable: ${why.unusable})`}. ` +
        'Record it with a live run, or check that the prompt, catalog, model or effort did not change since the fixture was recorded.',
    );
    this.name = 'ReplayMissError';
    this.key = key;
  }
}

function readEntry(file: string, key: string): { entry: Entry | null; unusable: string | null } {
  if (!existsSync(file)) return { entry: null, unusable: null };
  try {
    const parsed = EntrySchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (!parsed.success) return { entry: null, unusable: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
    if (parsed.data.key !== key) return { entry: null, unusable: `it is filed under another key (${parsed.data.key})` };
    return { entry: parsed.data, unusable: null };
  } catch (error) {
    return { entry: null, unusable: (error as Error).message };
  }
}

export interface ReplayClientOptions {
  /** The repository's .ideareel/cache directory: entries live in <cacheDir>/llm/<sha256>.json. */
  cacheDir: string;
  strict: boolean;
  /** The client to record from on a miss (ignored in strict mode). */
  inner?: LlmClient;
}

export function createReplayClient(opts: ReplayClientOptions): LlmClient {
  const dir = path.join(opts.cacheDir, 'llm');
  const inner = opts.strict ? undefined : opts.inner;
  return {
    id: inner ? `replay+${inner.id}` : 'replay',
    async call(req, signal): Promise<LlmResponse> {
      const key = requestKey(req);
      const file = path.join(dir, `${key}.json`);
      const started = Date.now();
      const { entry, unusable } = readEntry(file, key);
      if (entry) {
        const r = entry.response;
        return {
          text: r.text,
          stopReason: r.stopReason,
          usage: r.usage,
          usd: 0,
          latencyMs: Date.now() - started,
          requestId: r.requestId,
          cached: true,
          fellBack: r.fellBack,
        };
      }
      if (!inner) throw new ReplayMissError(key, req, file, { strict: opts.strict, unusable });

      const response = await inner.call(req, signal);
      if (!response.cached && (response.stopReason === 'end_turn' || response.stopReason === 'max_tokens')) {
        const recorded: Entry = {
          schema: ENTRY_SCHEMA,
          key,
          request: describeRequest(req),
          response: {
            text: response.text,
            stopReason: response.stopReason,
            usage: response.usage,
            usd: response.usd,
            latencyMs: response.latencyMs,
            requestId: response.requestId,
            fellBack: response.fellBack,
          },
        };
        writeJsonAtomic(file, recorded);
      }
      return response;
    },
  };
}

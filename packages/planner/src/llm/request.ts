import { hashOf } from '@ideareel/contracts/node';
import { PROMPT_VERSION } from '../prompts/version.ts';
import type { LlmBlock, LlmRequest } from './client.ts';

// What identifies a model request: the replay-cache key, a readable fingerprint for cache-miss messages, and the checks that keep a
// request inside the API's prompt-caching rules before anything is sent.

/**
 * sha256 over everything that can change what the model answers: the prompt version, model, effort, the output schema and the whole
 * canonical request (stage, label, every block with its cache marker, max tokens). Canonical JSON sorts object keys, so the key does not
 * depend on property order. Nothing in the key is time- or run-dependent: the same request always maps to the same entry.
 */
export function requestKey(req: LlmRequest): string {
  return hashOf({ promptVersion: PROMPT_VERSION, model: req.model, effort: req.effort, schemaHash: hashOf(req.jsonSchema), request: req });
}

const part = (blocks: readonly LlmBlock[], name: string): string[] => blocks.map((b, i) => `${name}[${i}]=${hashOf(b).slice(0, 8)}`);

/** "stage/s3 model effort schema=ab12cd34 system[0]=... user[1]=...": lets a cache miss be diffed against a recorded entry. */
export function describeRequest(req: LlmRequest): string {
  return [
    `${req.stage}/${req.label}`,
    req.model,
    `effort=${req.effort}`,
    `maxTokens=${req.maxTokens}`,
    `schema=${hashOf(req.jsonSchema).slice(0, 8)}`,
    ...part(req.system, 'system'),
    ...part(req.user, 'user'),
  ].join(' ');
}

/** The API allows at most 4 cache breakpoints per request. */
export const MAX_CACHE_BREAKPOINTS = 4;

/**
 * Problems the API would reject (or silently waste money on) in the cache layout of a request. Render order is system, then user;
 * a longer TTL may not follow a shorter one, and empty text blocks are invalid.
 */
export function cacheLayoutProblems(req: LlmRequest): string[] {
  const problems: string[] = [];
  const blocks = [...req.system.map((b, i) => ({ b, where: `system[${i}]` })), ...req.user.map((b, i) => ({ b, where: `user[${i}]` }))];
  if (req.user.length === 0) problems.push('the request has no user block');
  let breakpoints = 0;
  let seen5m = false;
  for (const { b, where } of blocks) {
    if (b.text.trim() === '') problems.push(`${where} is empty (the API rejects empty text blocks)`);
    if (b.cache === null) continue;
    breakpoints += 1;
    if (b.cache === '5m') seen5m = true;
    else if (seen5m) problems.push(`${where} has a 1h breakpoint after a 5m one (a longer TTL must come first)`);
  }
  if (breakpoints > MAX_CACHE_BREAKPOINTS) problems.push(`${breakpoints} cache breakpoints (at most ${MAX_CACHE_BREAKPOINTS})`);
  return problems;
}

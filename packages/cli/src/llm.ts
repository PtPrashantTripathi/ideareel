import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createLiveClient, createReplayClient, createStoryboardMock, type LlmClient } from '@ideareel/planner';
import { StoryboardSchema } from '@ideareel/contracts';
import type { Context } from './context.ts';
import { hasAnthropicKey } from './env.ts';
import { CliError, EXIT } from './errors.ts';

// Which model client a run talks to. live = the Anthropic API (recorded into the replay cache, so re-running an identical request is free);
// replay = only what the cache already holds (offline, strict); mock = a built-in sample storyboard answers every call, no key and no
// network, to try the whole flow (the video is about the sample, not your idea).

export type LlmMode = 'live' | 'replay' | 'mock';
export const LLM_MODES: readonly LlmMode[] = ['live', 'replay', 'mock'];

/** The storyboard the mock model plays back. */
export const MOCK_FIXTURE = path.join('fixtures', 'demo', 'storyboard.json');
export const MOCK_SECONDS = 80;

export async function makeLlmClient(ctx: Context, mode: LlmMode): Promise<LlmClient> {
  const cacheDir = path.join(ctx.repoRoot, '.ideareel', 'cache');
  if (mode === 'mock') {
    const raw = JSON.parse(readFileSync(path.join(ctx.repoRoot, MOCK_FIXTURE), 'utf8')) as unknown;
    return createStoryboardMock(StoryboardSchema.parse(raw), ctx.view());
  }
  if (mode === 'replay') return createReplayClient({ cacheDir, strict: true });
  const key = process.env.ANTHROPIC_API_KEY;
  if (!hasAnthropicKey() || key === undefined) {
    throw new CliError('ANTHROPIC_API_KEY is not set. Copy env.example to .env and add your key (or export it in your shell), or try the flow with `--llm mock`.', EXIT.environment);
  }
  const live = await createLiveClient({ apiKey: key, fallbacks: ctx.config.llm.fallbacks });
  return createReplayClient({ cacheDir, strict: false, inner: live });
}

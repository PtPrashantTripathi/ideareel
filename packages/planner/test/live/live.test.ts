import { env } from 'node:process';
import { describe, expect, it } from 'vitest';
import { autofixScene, parseSceneJson, validateSceneBody } from '../../src/core/index.ts';
import { createLiveClient } from '../../src/llm/live.ts';
import type { LlmRequest } from '../../src/llm/client.ts';
import { buildRunContext, buildSceneTask, stageSystemBlocks } from '../../src/prompts/index.ts';
import { plannedContext, plannedFacts } from '../../src/stages/scene.ts';
import { fixtureWire, realCatalog } from '../helpers.ts';

// THE ONLY TEST THAT TALKS TO THE REAL API. It spends money (about 20 cents at the prices of docs/DECISIONS.md) and needs the owner's
// approval, so it runs only with IDEAREEL_LIVE=1 (`pnpm test:live`), never in `pnpm verify`. It needs ANTHROPIC_API_KEY in the shell (the planner never reads a .env file; the CLI does). The environment is read here, in a test, and
// nowhere in the planner's own source.
//
// It checks what no offline test can: that the real SDK accepts the request our live client builds (structured output with the
// generated scene schema, effort, 1h and 5m cache breakpoints), that the answer is schema-valid, and that a second identical call
// reads the prefix from the prompt cache (docs/design/01 spike S4).

const enabled = env.IDEAREEL_LIVE === '1';

describe.skipIf(!enabled)('the real Anthropic API (IDEAREEL_LIVE=1)', () => {
  it('stages one scene with the generated schema and reads the cached prefix on the second identical call', { timeout: 300_000 }, async () => {
    const apiKey = env.ANTHROPIC_API_KEY ?? '';
    if (apiKey === '') throw new Error('IDEAREEL_LIVE=1 needs ANTHROPIC_API_KEY in the shell environment');
    const { view, schemas } = realCatalog();
    const wire = fixtureWire('rainbow-60s');
    const client = await createLiveClient({ apiKey, fallbacks: 'off' });

    const request: LlmRequest = {
      stage: 'stage',
      label: 's2',
      system: stageSystemBlocks(schemas),
      user: [
        { text: buildRunContext(wire.brief, wire.script), cache: '5m' },
        { text: buildSceneTask(plannedFacts(wire.script, 1), { mode: 'STAGE' }), cache: null },
      ],
      jsonSchema: schemas.sceneJsonSchema,
      model: 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator',
      effort: 'low',
      maxTokens: 16_000,
    };

    const first = await client.call(request);
    expect(first.stopReason).toBe('end_turn');
    expect(first.cached).toBe(false);
    expect(first.usage.outputTokens).toBeGreaterThan(0);
    expect(first.usd).toBeGreaterThan(0);
    expect(first.usd).toBeLessThan(1);
    expect(first.requestId).not.toBeNull();

    // the answer parses against the schema we sent and is mostly valid (repairs exist for the rest)
    const parsed = parseSceneJson(first.text, schemas);
    expect(parsed.diags.filter((d) => d.level === 'error')).toEqual([]);
    const ctx = plannedContext({ brief: wire.brief } as never, wire.script, 1);
    const fixed = autofixScene(parsed.value!, ctx, view);
    console.log(`live scene call: $${first.usd.toFixed(4)}, ${first.latencyMs} ms, usage ${JSON.stringify(first.usage)}, findings ${validateSceneBody(fixed.body, ctx, view).map((d) => d.code).join(',') || 'none'}`);

    // the static prefix (1h blocks) was written by the first call and is read by the second
    expect(first.usage.cacheWrite1h + first.usage.cacheWrite5m + first.usage.cacheRead).toBeGreaterThan(0);
    const second = await client.call(request);
    expect(second.stopReason).toBe('end_turn');
    expect(second.usage.cacheRead).toBeGreaterThan(0);
  });
});

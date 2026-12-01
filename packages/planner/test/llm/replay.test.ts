import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { hashOf } from '@ideareel/contracts/node';
import { afterAll, describe, expect, it } from 'vitest';
import { cacheLayoutProblems, describeRequest, requestKey } from '../../src/llm/request.ts';
import { ReplayMissError, createReplayClient } from '../../src/llm/replay.ts';
import { createScriptedClient } from '../../src/llm/scripted.ts';
import { PROMPT_VERSION } from '../../src/prompts/version.ts';
import { SAMPLE_SCHEMA, sampleRequest, tempDirs } from '../helpers.ts';

const dirs = tempDirs();
afterAll(() => dirs.cleanup());

const entries = (cacheDir: string): string[] => (existsSync(path.join(cacheDir, 'llm')) ? readdirSync(path.join(cacheDir, 'llm')).sort() : []);

describe('requestKey', () => {
  it('is the same for identical requests, including a deep copy with reordered properties', () => {
    const a = sampleRequest();
    const b: typeof a = JSON.parse(JSON.stringify(a));
    const reordered = Object.fromEntries(Object.entries(b).reverse()) as typeof a;
    expect(requestKey(a)).toBe(requestKey(b));
    expect(requestKey(a)).toBe(requestKey(reordered));
    expect(requestKey(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([
    ['the model', { model: 'claude-sonnet-5-5' }],
    ['the effort', { effort: 'medium' as const }],
    ['the schema', { jsonSchema: { ...SAMPLE_SCHEMA, title: 'other' } }],
    ['the system prompt', { system: [{ text: 'RULES v2', cache: '1h' as const }] }],
    ['the user prompt', { user: [{ text: 'STAGE s2', cache: null }] }],
    ['a cache marker', { user: [{ text: 'RUN CONTEXT', cache: '1h' as const }, { text: 'STAGE s1', cache: null }] }],
    ['the label', { label: 's2' }],
    ['the stage', { stage: 'repair' as const }],
    ['max tokens (so the 2x retry never collides with the first attempt)', { maxTokens: 48_000 }],
  ])('changes when %s changes', (_name, change) => {
    expect(requestKey(sampleRequest(change))).not.toBe(requestKey(sampleRequest()));
  });

  it('is salted with the prompt version: it is not just a hash of the request', () => {
    expect(PROMPT_VERSION).not.toBe('');
    expect(requestKey(sampleRequest())).not.toBe(hashOf(sampleRequest()));
    expect(requestKey(sampleRequest())).toBe(
      hashOf({ promptVersion: PROMPT_VERSION, model: 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator', effort: 'high', schemaHash: hashOf(SAMPLE_SCHEMA), request: sampleRequest() }),
    );
  });

  it('describes a request by stage, label, model, effort and a short hash per prompt part', () => {
    const text = describeRequest(sampleRequest());
    expect(text).toMatch(/^stage\/s1 bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator effort=high maxTokens=24000 schema=[0-9a-f]{8} system\[0\]=[0-9a-f]{8} system\[1\]=[0-9a-f]{8} user\[0\]=[0-9a-f]{8} user\[1\]=[0-9a-f]{8}$/);
  });
});

describe('cacheLayoutProblems', () => {
  it('accepts the production layout: 1h, 1h, 5m, uncached', () => {
    expect(cacheLayoutProblems(sampleRequest())).toEqual([]);
  });

  it('rejects a 1h breakpoint after a 5m one, more than 4 breakpoints, empty blocks and a missing user block', () => {
    expect(cacheLayoutProblems(sampleRequest({ user: [{ text: 'A', cache: '5m' }, { text: 'B', cache: '1h' }] })).join(' ')).toMatch(/longer TTL must come first/);
    const four = Array.from({ length: 4 }, (_, i) => ({ text: `block ${i}`, cache: '5m' as const }));
    // 4 in the system plus the 5m run context in the user message
    expect(cacheLayoutProblems(sampleRequest({ system: four })).join(' ')).toMatch(/5 cache breakpoints \(at most 4\)/);
    expect(cacheLayoutProblems(sampleRequest({ system: [{ text: ' ', cache: null }] })).join(' ')).toMatch(/system\[0\] is empty/);
    expect(cacheLayoutProblems(sampleRequest({ user: [] })).join(' ')).toMatch(/no user block/);
  });
});

describe('createReplayClient', () => {
  const answer = { json: { ok: true }, usage: { inputTokens: 100, outputTokens: 50, cacheWrite5m: 10, cacheWrite1h: 20, cacheRead: 30 }, requestId: 'req_live_1', latencyMs: 1234 };

  it('in strict mode, a miss is an error that names the request hash and how to record it', async () => {
    const cacheDir = dirs.make();
    const client = createReplayClient({ cacheDir, strict: true });
    const req = sampleRequest();
    const error = (await client.call(req).catch((e: unknown) => e)) as ReplayMissError;
    expect(error).toBeInstanceOf(ReplayMissError);
    expect(error.key).toBe(requestKey(req));
    expect(error.message).toContain(requestKey(req));
    expect(error.message).toMatch(/strict replay mode/);
    expect(error.message).toContain(describeRequest(req));
    expect(entries(cacheDir)).toEqual([]);
  });

  it('records a live answer, then replays it without touching the inner client', async () => {
    const cacheDir = dirs.make();
    const inner = createScriptedClient([{ respond: answer }]);
    const recording = createReplayClient({ cacheDir, strict: false, inner });
    expect(recording.id).toBe('replay+scripted');
    const req = sampleRequest();

    const first = await recording.call(req);
    expect(first.cached).toBe(false);
    expect(first.usd).toBeGreaterThan(0);
    expect(entries(cacheDir)).toEqual([`${requestKey(req)}.json`]);

    // a strict client over the same directory (a fresh process in CI) serves it
    const replaying = createReplayClient({ cacheDir, strict: true });
    const second = await replaying.call(req);
    expect(second).toMatchObject({ text: first.text, stopReason: 'end_turn', cached: true, usd: 0, requestId: 'req_live_1', fellBack: false });
    expect(second.usage).toEqual(answer.usage);
    // the recording client also replays now
    expect((await recording.call(req)).cached).toBe(true);
    expect(inner.calls).toHaveLength(1);
  });

  it('shares one entry between identical requests and separates any change of model, effort, schema or prompt', async () => {
    const cacheDir = dirs.make();
    const inner = createScriptedClient([{ respond: answer }]);
    const client = createReplayClient({ cacheDir, strict: false, inner });
    await client.call(sampleRequest());
    await client.call(sampleRequest());
    expect(entries(cacheDir)).toHaveLength(1);
    expect(inner.calls).toHaveLength(1);

    await client.call(sampleRequest({ model: 'claude-sonnet-5-5' }));
    await client.call(sampleRequest({ effort: 'medium' }));
    await client.call(sampleRequest({ jsonSchema: { ...SAMPLE_SCHEMA, title: 'v2' } }));
    await client.call(sampleRequest({ user: [{ text: 'changed', cache: null }] }));
    expect(entries(cacheDir)).toHaveLength(5);
    expect(inner.calls).toHaveLength(5);
  });

  it('stores a fingerprint of the request, never the prompt text', async () => {
    const cacheDir = dirs.make();
    const client = createReplayClient({ cacheDir, strict: false, inner: createScriptedClient([{ respond: answer }]) });
    const req = sampleRequest({ user: [{ text: 'SECRET IDEA TEXT', cache: null }] });
    await client.call(req);
    const raw = readFileSync(path.join(cacheDir, 'llm', `${requestKey(req)}.json`), 'utf8');
    expect(raw).not.toContain('SECRET IDEA TEXT');
    expect(JSON.parse(raw)).toMatchObject({ schema: 'ideareel.llm-replay/1', key: requestKey(req), response: { stopReason: 'end_turn' } });
  });

  it('never records a refusal or an unexpected stop, so a retry reaches the API; a truncated answer is recorded', async () => {
    const cacheDir = dirs.make();
    const inner = createScriptedClient([
      { label: 'refused', respond: { stopReason: 'refusal', refusalCategory: 'bio' } },
      { label: 'odd', respond: { stopReason: 'error' } },
      { label: 'long', respond: { stopReason: 'max_tokens', usage: { outputTokens: 24_000 } } },
    ]);
    const client = createReplayClient({ cacheDir, strict: false, inner });
    expect((await client.call(sampleRequest({ label: 'refused' }))).refusalCategory).toBe('bio');
    expect((await client.call(sampleRequest({ label: 'odd' }))).stopReason).toBe('error');
    expect(entries(cacheDir)).toEqual([]);

    const truncated = await client.call(sampleRequest({ label: 'long' }));
    expect(truncated.stopReason).toBe('max_tokens');
    expect(entries(cacheDir)).toHaveLength(1);
    const replayed = await client.call(sampleRequest({ label: 'long' }));
    expect(replayed).toMatchObject({ stopReason: 'max_tokens', text: '', cached: true });
    expect(inner.calls).toHaveLength(3);
  });

  it('without a live client to record from, a miss is an error even when not strict', async () => {
    const client = createReplayClient({ cacheDir: dirs.make(), strict: false });
    await expect(client.call(sampleRequest())).rejects.toThrow(/no live client to record from/);
  });

  it('ignores the inner client in strict mode', async () => {
    const inner = createScriptedClient([{ respond: answer }]);
    const client = createReplayClient({ cacheDir: dirs.make(), strict: true, inner });
    expect(client.id).toBe('replay');
    await expect(client.call(sampleRequest())).rejects.toBeInstanceOf(ReplayMissError);
    expect(inner.calls).toHaveLength(0);
  });

  it('treats a corrupt entry as a miss: strict says why, recording overwrites it', async () => {
    const cacheDir = dirs.make();
    const req = sampleRequest();
    const file = path.join(cacheDir, 'llm', `${requestKey(req)}.json`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '{"schema": "ideareel.llm-replay/1", "key": ');

    await expect(createReplayClient({ cacheDir, strict: true }).call(req)).rejects.toThrow(/entry exists but is unusable/);
    const inner = createScriptedClient([{ respond: answer }]);
    expect((await createReplayClient({ cacheDir, strict: false, inner }).call(req)).cached).toBe(false);
    expect((await createReplayClient({ cacheDir, strict: true }).call(req)).cached).toBe(true);
  });

  it('leaves no temp files behind', async () => {
    const cacheDir = dirs.make();
    const client = createReplayClient({ cacheDir, strict: false, inner: createScriptedClient([{ respond: answer }]) });
    await Promise.all(['s1', 's2', 's3'].map((label) => client.call(sampleRequest({ label }))));
    expect(entries(cacheDir)).toHaveLength(3);
    expect(entries(cacheDir).every((name) => /^[0-9a-f]{64}\.json$/.test(name))).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { createScriptedClient } from '../../src/llm/scripted.ts';
import { deferred, sampleRequest, settle } from '../helpers.ts';

describe('createScriptedClient', () => {
  it('answers by stage, label (string or RegExp) and predicate, first matching handler wins', async () => {
    const client = createScriptedClient([
      { stage: 'script', respond: 'S' },
      { stage: ['repair', 'fit'], respond: 'R' },
      { label: 's7', respond: 'L7' },
      { label: /^s[12]$/, respond: 'L12' },
      { when: (req) => req.maxTokens > 30_000, respond: 'BIG' },
      { respond: 'ANY' },
    ]);
    const text = async (over: Parameters<typeof sampleRequest>[0]): Promise<string> => (await client.call(sampleRequest(over))).text;
    expect(await text({ stage: 'script', label: 'script' })).toBe('S');
    expect(await text({ stage: 'fit', label: 's3' })).toBe('R');
    expect(await text({ label: 's7' })).toBe('L7');
    expect(await text({ label: 's2' })).toBe('L12');
    expect(await text({ label: 's9', maxTokens: 48_000 })).toBe('BIG');
    expect(await text({ label: 's9' })).toBe('ANY');
  });

  it('serves a queue in order and falls through to the next handler once the queue is exhausted', async () => {
    const client = createScriptedClient([{ label: 's3', respond: ['first', 'second'] }, { respond: 'fallthrough' }]);
    const texts: string[] = [];
    for (let i = 0; i < 4; i += 1) texts.push((await client.call(sampleRequest({ label: 's3' }))).text);
    expect(texts).toEqual(['first', 'second', 'fallthrough', 'fallthrough']);
  });

  it('gives a function responder the request and the call context, and records a thrown error', async () => {
    const seen: string[] = [];
    const client = createScriptedClient([
      {
        label: 's1',
        respond: (req, ctx) => {
          seen.push(`${req.label}#${ctx.call}/${ctx.nth}`);
          if (ctx.nth === 2) throw new Error('simulated 529 overloaded');
          return { json: { n: ctx.nth } };
        },
      },
    ]);
    expect((await client.call(sampleRequest())).text).toBe('{"n":1}');
    await expect(client.call(sampleRequest())).rejects.toThrow('simulated 529');
    expect(seen).toEqual(['s1#1/1', 's1#2/2']);
    expect(client.calls.map((c) => [c.seq, c.response === null, c.error instanceof Error])).toEqual([
      [1, false, false],
      [2, true, true],
    ]);
  });

  it('records every request with a logical clock and the highest overlap', async () => {
    const gate = deferred();
    const client = createScriptedClient([
      { label: 's1', respond: 'one' },
      {
        respond: async () => {
          await gate.promise;
          return 'later';
        },
      },
    ]);
    await client.call(sampleRequest({ label: 's1' }));
    const open = ['s2', 's3', 's4'].map((label) => client.call(sampleRequest({ label })));
    await settle();
    expect(client.maxInFlight).toBe(3);
    expect(client.calls.filter((c) => c.endTick === null).map((c) => c.request.label)).toEqual(['s2', 's3', 's4']);
    gate.resolve();
    await Promise.all(open);

    const [first, ...rest] = client.calls;
    expect(first?.endTick).toBeLessThan(Math.min(...rest.map((c) => c.startTick)));
    expect(client.calls.map((c) => c.seq)).toEqual([1, 2, 3, 4]);
    expect(client.maxInFlight).toBe(3);
  });

  it('turns json into text, and returns empty text with a category for a refusal or a truncation', async () => {
    const client = createScriptedClient([
      { label: 'ok', respond: { json: { a: [1, 2] } } },
      { label: 'refused', respond: { stopReason: 'refusal', refusalCategory: 'cyber', text: 'ignored' } },
      { label: 'unnamed', respond: { stopReason: 'refusal' } },
      { label: 'cut', respond: { stopReason: 'max_tokens', text: '{"shots":[' } },
    ]);
    expect((await client.call(sampleRequest({ label: 'ok' }))).text).toBe('{"a":[1,2]}');
    expect(await client.call(sampleRequest({ label: 'refused' }))).toMatchObject({ stopReason: 'refusal', refusalCategory: 'cyber', text: '' });
    expect((await client.call(sampleRequest({ label: 'unnamed' }))).refusalCategory).toBe('unspecified');
    expect(await client.call(sampleRequest({ label: 'cut' }))).toMatchObject({ stopReason: 'max_tokens', text: '' });
  });

  it('prices a reply from its usage unless usd is given, and defaults to realistic metadata', async () => {
    const client = createScriptedClient([
      { label: 'a', respond: { usage: { inputTokens: 1_000_000 } } },
      { label: 'b', respond: { usage: { inputTokens: 1_000_000 }, usd: 0.5, requestId: null, fellBack: true, latencyMs: 12 } },
    ]);
    const a = await client.call(sampleRequest({ label: 'a' }));
    expect(a).toMatchObject({ usd: 4, cached: false, fellBack: false, latencyMs: 0 });
    expect(a.requestId).toBe('req_scripted_1');
    expect(a.usage).toEqual({ inputTokens: 1_000_000, outputTokens: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 });
    expect(await client.call(sampleRequest({ label: 'b' }))).toMatchObject({ usd: 0.5, requestId: null, fellBack: true, latencyMs: 12 });
  });

  it('fails loudly when no handler matches, naming the stage and label', async () => {
    const client = createScriptedClient([{ label: 's1', respond: 'x' }]);
    await expect(client.call(sampleRequest({ stage: 'repair', label: 's5' }))).rejects.toThrow(/no handler answers stage "repair" label "s5" \(call #1/);
    expect(client.calls[0]?.endTick).not.toBeNull();
  });

  it('honours an abort signal before and while a call is open', async () => {
    const client = createScriptedClient([{ respond: 'x' }]);
    const early = new AbortController();
    early.abort(new Error('stop now'));
    await expect(client.call(sampleRequest(), early.signal)).rejects.toThrow('stop now');
    expect(client.calls).toHaveLength(0);

    const gate = deferred();
    const slow = createScriptedClient([{ respond: async () => { await gate.promise; return 'late'; } }]);
    const late = new AbortController();
    const pending = slow.call(sampleRequest(), late.signal);
    late.abort(new Error('user pressed ctrl-c'));
    gate.resolve();
    await expect(pending).rejects.toThrow('ctrl-c');
  });
});

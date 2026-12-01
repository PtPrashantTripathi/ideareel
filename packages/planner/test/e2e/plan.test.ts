import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { validateStoryboard } from '@ideareel/contracts/validate';
import { storyboardToWire, validatePlan, type PlannerDiag, type SceneBodyWire } from '../../src/core/index.ts';
import { CostCapError, PlanFailedError, RefusalError } from '../../src/llm/errors.ts';
import { cacheLayoutProblems } from '../../src/llm/request.ts';
import { ReplayMissError, createReplayClient } from '../../src/llm/replay.ts';
import { createScriptedClient, type ScriptedHandler } from '../../src/llm/scripted.ts';
import { plan } from '../../src/plan.ts';
import { PROMPT_VERSION } from '../../src/prompts/version.ts';
import type { LlmLogRow } from '../../src/store/index.ts';
import type { PlanEvent, PlanOptions } from '../../src/types.ts';
import { deferred, fixtureWire, goldenStoryboard, perfectHandlers, planOptions, realCatalog, tempDirs, withoutProvenance, wireOf, type WireFixture } from '../helpers.ts';

// plan() end to end against a scripted model: the whole pipeline (script, staging, assemble, validate, repair, files, events, cost)
// with no network. "A perfect model" answers every call with the fixture's own script and scene stagings.

const dirs = tempDirs();
afterAll(() => dirs.cleanup());
const { view, schemas } = realCatalog();

interface Started {
  client: ReturnType<typeof createScriptedClient>;
  dir: string;
  events: PlanEvent[];
  done: ReturnType<typeof plan>;
}

/** Start a plan against a scripted client (overrides first, then a perfect model); `done` is the promise of the result. */
function start(wire: WireFixture, overrides: ScriptedHandler[] = [], over: Partial<PlanOptions> = {}): Started {
  const dir = dirs.make();
  const client = createScriptedClient([...overrides, ...perfectHandlers(wire)]);
  const events: PlanEvent[] = [];
  const done = plan(planOptions({ brief: wire.brief, llm: client, projectDir: dir, onEvent: (e) => events.push(e), ...over }));
  return { client, dir, events, done };
}

async function run(wire: WireFixture, overrides: ScriptedHandler[] = [], over: Partial<PlanOptions> = {}) {
  const started = start(wire, overrides, over);
  return { ...started, result: await started.done };
}

const readJson = <T = unknown>(dir: string, file: string): T => JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as T;
const logRows = (dir: string): LlmLogRow[] => readFileSync(path.join(dir, 'llm.jsonl'), 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l) as LlmLogRow);
const callsOf = (client: Started['client'], label: string) => client.calls.filter((c) => c.request.label === label);
const stages = (client: Started['client']) => client.calls.map((c) => `${c.request.stage}/${c.request.label}`);
const nonInfo = (diags: readonly PlannerDiag[]): PlannerDiag[] => diags.filter((d) => d.level !== 'info');

/** A scene body with its first shot changed by `edit` (a deep copy: the fixture stays untouched). */
function faulty(body: SceneBodyWire, edit: (shot: SceneBodyWire['shots'][number]) => void): SceneBodyWire {
  const copy = structuredClone(body);
  edit(copy.shots[0] as SceneBodyWire['shots'][number]);
  return copy;
}

describe('plan() with a perfect model', () => {
  const wire = fixtureWire('rainbow-60s');

  it('writes the six project files and returns the fixture storyboard, ok, with nothing to report', async () => {
    const { result, client, dir } = await run(wire);
    expect(result.status).toBe('ok');
    expect(nonInfo(result.diags)).toEqual([]);
    expect(result).toMatchObject({ calls: 7, cachedCalls: 0, costUsd: 0 });
    expect(stages(client).slice(0, 2)).toEqual(['script/script', 'stage/s1']);
    expect(stages(client).sort()).toEqual(['script/script', 'stage/s1', 'stage/s2', 'stage/s3', 'stage/s4', 'stage/s5', 'stage/s6']);

    for (const file of ['brief.json', 'script.json', 'storyboard.json', 'storyboard.md', 'report.json', 'llm.jsonl']) expect(existsSync(path.join(dir, file))).toBe(true);
    expect(readJson(dir, 'brief.json')).toEqual(wire.brief);
    expect(readJson(dir, 'script.json')).toEqual(wire.script);
    expect(readJson(dir, 'storyboard.json')).toEqual(result.storyboard);
    expect(readFileSync(path.join(dir, 'storyboard.md'), 'utf8')).toContain('How Rainbows Form');
    expect(readJson(dir, 'report.json')).toMatchObject({ stage: 'plan', status: 'ok', calls: 7, costUsd: 0 });

    // the result is the fixture storyboard, assembled and validated by Node
    expect(result.storyboard).not.toBeNull();
    const storyboard = result.storyboard!;
    expect(withoutProvenance(storyboard)).toEqual(withoutProvenance(wire.storyboard));
    expect(validateStoryboard(storyboard, view).ok).toBe(true);
    expect(validatePlan(storyboard, wire.brief, view).filter((d) => d.level === 'error')).toEqual([]);
    expect(storyboard.meta.provenance).toEqual({
      promptVersion: PROMPT_VERSION,
      model: 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator',
      effort: 'high',
      catalogHash: view.hash,
      schemaHash: schemas.schemaHash,
      costUsd: 0,
      createdAt: '2026-11-30T12:00:00.000Z',
    });
    expect(storyboard.scenes.every((s) => !s.locked && /^[0-9a-f]{64}$/.test(s.hash))).toBe(true);
  });

  it('is deterministic: two runs write byte-identical storyboard.json and storyboard.md', async () => {
    const a = await run(wire);
    const b = await run(wire);
    for (const file of ['storyboard.json', 'storyboard.md', 'script.json', 'brief.json']) {
      expect(readFileSync(path.join(a.dir, file), 'utf8')).toBe(readFileSync(path.join(b.dir, file), 'utf8'));
    }
  });

  it('logs one llm.jsonl row per call with stage, label, mode, attempt, usage, usd, stop reason, latency and ids', async () => {
    const usage = { inputTokens: 1000, outputTokens: 500, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 9000 };
    const { dir } = await run(wire, [{ respond: (req) => ({ json: req.stage === 'script' ? wire.script : wire.scenes[Number(req.label.slice(1)) - 1], usage, latencyMs: 25, requestId: `req_${req.label}` }) }]);
    const rows = logRows(dir);
    expect(rows).toHaveLength(7);
    expect(rows[0]).toMatchObject({ stage: 'script', label: 'script', mode: 'SCRIPT', attempt: 1, model: 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator', effort: 'high', maxTokens: 32_000, stopReason: 'end_turn', latencyMs: 25, requestId: 'req_script', cached: false, fellBack: false });
    expect(rows[1]).toMatchObject({ stage: 'stage', label: 's1', mode: 'STAGE', attempt: 1, maxTokens: 24_000, usage });
    expect(rows[1]?.usd).toBeCloseTo(0.004 + 0.01 + 0.0018, 8);
    expect(rows.map((r) => r.label).sort()).toEqual(['s1', 's2', 's3', 's4', 's5', 's6', 'script']);
  });

  it('announces the stages, every call cost and the findings as events', async () => {
    const usage = { inputTokens: 100, outputTokens: 100, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 };
    const { events, result } = await run(wire, [{ stage: 'stage', respond: (req) => ({ json: wire.scenes[Number(req.label.slice(1)) - 1], usage, usd: 0.01 }) }]);
    const plans = events.filter((e): e is Extract<PlanEvent, { event: 'plan' }> => e.event === 'plan');
    expect(plans[0]).toMatchObject({ stage: 'brief', status: 'done' });
    expect(plans.filter((e) => e.stage === 'script').map((e) => e.status)).toEqual(['start', 'done']);
    const staged = plans.filter((e) => e.stage === 'stage' && e.scene !== undefined);
    expect(staged.map((e) => `${e.scene}:${e.status}`)).toContain('s1:start');
    expect(staged.filter((e) => e.status === 'done').map((e) => e.scene).sort()).toEqual(['s1', 's2', 's3', 's4', 's5', 's6']);
    expect(plans.map((e) => e.stage)).toEqual(expect.arrayContaining(['assemble', 'validate', 'repair']));
    const order = (stage: string, status: string) => plans.findIndex((e) => e.stage === stage && e.status === status && e.scene === undefined);
    expect(order('script', 'done')).toBeLessThan(order('stage', 'start'));
    expect(order('stage', 'done')).toBeLessThan(order('assemble', 'start'));
    expect(order('assemble', 'done')).toBeLessThan(order('repair', 'start'));

    const costs = events.filter((e): e is Extract<PlanEvent, { event: 'cost' }> => e.event === 'cost');
    expect(costs).toHaveLength(7);
    expect(costs.map((c) => c.calls)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(costs.at(-1)?.usd).toBeCloseTo(0.06, 6);
    expect(result.costUsd).toBeCloseTo(0.06, 6);
    expect(result.storyboard?.meta.provenance.costUsd).toBeCloseTo(0.06, 6);
  });
});

describe('plan() ordering and concurrency', () => {
  const wire = fixtureWire('rainbow-60s');

  it.each([1, 2, 3])('calls the script, then scene 1 alone, then the other scenes at concurrency %i', async (concurrency) => {
    let arrived = 0;
    const barrier = deferred();
    // every scene after the first waits until `concurrency` of them are open at once: it only finishes if the pool really fans out that wide
    const hold: ScriptedHandler = {
      stage: 'stage',
      when: (req) => req.label !== 's1',
      respond: async (req) => {
        arrived += 1;
        if (arrived >= concurrency) barrier.resolve();
        await barrier.promise;
        return { json: wire.scenes[Number(req.label.slice(1)) - 1] };
      },
    };
    const { client, result } = await run(wire, [hold], { concurrency });
    expect(result.status).toBe('ok');
    const script = client.calls[0]!;
    const first = callsOf(client, 's1')[0]!;
    const others = client.calls.filter((c) => c.request.stage === 'stage' && c.request.label !== 's1');
    expect(script.request.stage).toBe('script');
    expect(script.endTick).toBeLessThan(first.startTick);
    expect(others).toHaveLength(5);
    expect(first.endTick).toBeLessThan(Math.min(...others.map((c) => c.startTick))); // scene 1 ran alone, to completion
    expect(client.maxInFlight).toBe(concurrency);
  });

  it('runs a 7-scene golden at concurrency 4 with scene 1 first', async () => {
    const { client } = await run(wireOf(goldenStoryboard('gallery')), [], { concurrency: 4 });
    const staging = client.calls.filter((c) => c.request.stage === 'stage');
    expect(staging.map((c) => c.request.label).sort()).toEqual(['s1', 's2', 's3', 's4', 's5', 's6', 's7']);
    expect(staging[0]?.request.label).toBe('s1');
    expect(staging[0]?.endTick).toBeLessThan(Math.min(...staging.slice(1).map((c) => c.startTick)));
    expect(client.maxInFlight).toBeLessThanOrEqual(4);
  });
});

describe('plan() with the golden storyboards', () => {
  it.each(['explainer-90s', 'gallery', 'cartoon'] as const)('rebuilds %s from a model that answers with its own script and scenes', async (name) => {
    const golden = goldenStoryboard(name);
    const wire = wireOf(golden);
    const { result, client } = await run(wire);
    expect(result.storyboard).not.toBeNull();
    const storyboard = result.storyboard!;
    expect(validateStoryboard(storyboard, view).ok).toBe(true);
    // structurally the golden: the same script and the same staging of every scene (Node ids, hashes and hints aside)
    expect(storyboardToWire(storyboard, view)).toEqual(storyboardToWire(golden, view));
    expect(storyboard.meta).toMatchObject({ title: golden.meta.title, idea: golden.meta.idea, target_seconds: golden.meta.target_seconds, style: golden.meta.style });
    expect(storyboard.scenes.map((s) => s.id)).toEqual(golden.scenes.map((s) => s.id));
    expect(storyboard.cast).toEqual(golden.cast);
    // scene 1 first, the other scenes after it
    const staging = client.calls.filter((c) => c.request.stage === 'stage');
    expect(staging).toHaveLength(golden.scenes.length);
    expect(staging[0]?.request.label).toBe('s1');
  });
});

describe('plan() repairs faults with scoped FIX calls', () => {
  const wire = fixtureWire('rainbow-60s');
  const clean = wire.scenes[2] as SceneBodyWire; // s3: tpl.big_number

  const FAULTS: [string, (shot: SceneBodyWire['shots'][number]) => void, RegExp][] = [
    ['an undefined anchor', (shot) => void (shot.beats[1] = { ...shot.beats[1]!, at: 'a7' } as never), /a7/],
    ['an oversize slot', (shot) => void ((shot.layout.slots as Record<string, string>).label = 'degrees away from the sun, measured along the line of sight to the drop'), /L3|label/],
    ['a script-lock violation (the wording was changed)', (shot) => void (shot.lines[1]!.text = 'That {#a2}angle never changes, so nobody ever reaches the end.'), /script/i],
  ];

  it.each(FAULTS)('fixes %s with one FIX call to that scene only', async (_name, edit, mention) => {
    const { client, result, dir } = await run(wire, [{ stage: 'stage', label: 's3', respond: { json: faulty(clean, edit) } }]);
    expect(result.status).toBe('ok');
    expect(withoutProvenance(result.storyboard!)).toEqual(withoutProvenance(wire.storyboard));
    const repairs = client.calls.filter((c) => c.request.stage === 'repair');
    expect(repairs.map((c) => c.request.label)).toEqual(['s3']);
    expect(result.calls).toBe(8);
    for (const id of ['s1', 's2', 's4', 's5', 's6']) expect(callsOf(client, id)).toHaveLength(1); // no other scene was touched
    // the FIX task is the last, uncached block; it carries this scene's errors and its current JSON, never another scene's
    const task = repairs[0]!.request.user.at(-1)!;
    expect(task.cache).toBeNull();
    expect(task.text).toMatch(/^FIX s3 of 6 \(attempt 1 of 2\)\n/);
    expect(task.text).toMatch(mention);
    expect(task.text).toContain('ERRORS in your last answer for this scene:');
    expect(task.text).not.toContain('FIX s2');
    expect(logRows(dir).filter((r) => r.stage === 'repair')).toMatchObject([{ label: 's3', mode: 'FIX', attempt: 1 }]);
  });

  it('repairs an id written in the wrong case without any model call', async () => {
    const shout = faulty(clean, (shot) => {
      shot.layout.template = 'TPL.Big_Number';
      shot.camera.move = 'CAM.HOLD';
    });
    const { client, result } = await run(wire, [{ stage: 'stage', label: 's3', respond: { json: shout } }]);
    expect(result.status).toBe('ok');
    expect(client.calls.filter((c) => c.request.stage === 'repair')).toHaveLength(0);
    expect(result.calls).toBe(7);
    expect(withoutProvenance(result.storyboard!)).toEqual(withoutProvenance(wire.storyboard));
    expect(result.diags.some((d) => d.level === 'info' && /TPL\.Big_Number|CAM\.HOLD|tpl\.big_number|cam\.hold/i.test(d.msg))).toBe(true);
  });

  it('discards a repair that does not lower the scene error count and tries again, at most twice', async () => {
    const broken = faulty(clean, (shot) => void (shot.beats[1] = { ...shot.beats[1]!, at: 'a7' } as never));
    const worse = faulty(clean, (shot) => {
      shot.beats[0] = { ...shot.beats[0]!, at: 'a6' } as never;
      shot.beats[1] = { ...shot.beats[1]!, at: 'a7' } as never;
    });
    const { client, result } = await run(wire, [
      { stage: 'stage', label: 's3', respond: { json: broken } },
      { stage: 'repair', label: 's3', respond: [{ json: worse }, { json: clean }] },
    ]);
    expect(result.status).toBe('ok');
    expect(withoutProvenance(result.storyboard!)).toEqual(withoutProvenance(wire.storyboard));
    const repairs = callsOf(client, 's3').filter((c) => c.request.stage === 'repair');
    expect(repairs).toHaveLength(2);
    expect(repairs[0]!.request.user.at(-1)!.text).toMatch(/\(attempt 1 of 2\)/);
    const second = repairs[1]!.request.user.at(-1)!.text;
    expect(second).toMatch(/\(attempt 2 of 2\)/);
    // attempt 1 was rejected (it was worse), so attempt 2 still shows the ORIGINAL answer and its single error
    expect(second).toContain('"at":"a7"');
    expect(second).not.toContain('"at":"a6"');
    expect(second.match(/^\[E4 /gm)).toHaveLength(1);
  });

  it('keeps a scene that stays broken after two attempts, reports needs_attention and still writes every file', async () => {
    const broken = faulty(clean, (shot) => void (shot.beats[1] = { ...shot.beats[1]!, at: 'a7' } as never));
    const { client, result, dir } = await run(wire, [
      { stage: ['stage', 'repair'], label: 's3', respond: { json: broken } },
    ]);
    expect(result.status).toBe('needs_attention');
    expect(callsOf(client, 's3').filter((c) => c.request.stage === 'repair')).toHaveLength(2);
    expect(result.storyboard).not.toBeNull();
    expect(result.diags.filter((d) => d.level === 'error').map((d) => d.code)).toEqual(['L4_BEAT_ANCHOR_MISSING']);
    for (const file of ['script.json', 'storyboard.json', 'storyboard.md', 'report.json', 'llm.jsonl']) expect(existsSync(path.join(dir, file))).toBe(true);
    // the broken scene is in the file so the user can hand-edit it; every other scene is as the model made it
    const written = readJson<NonNullable<typeof result.storyboard>>(dir, 'storyboard.json');
    expect(written.scenes[2]!.shots[0]!.beats[1]).toMatchObject({ at: 'a7' });
    expect(written.scenes.filter((_, i) => i !== 2)).toEqual(wire.storyboard.scenes.filter((_, i) => i !== 2));
    expect(readJson<{ status: string; diags: PlannerDiag[] }>(dir, 'report.json')).toMatchObject({ stage: 'plan', status: 'needs_attention' });
    expect(readFileSync(path.join(dir, 'storyboard.md'), 'utf8')).toMatch(/a7/);
  });

  it('turns a variety error that survives the repair passes into a warning', async () => {
    // s3 uses tpl.callout like s2: a template twice in a row is an error charged to the later scene
    const callout = wire.scenes[1]!.shots[0]!;
    const repeated = faulty(clean, (shot) => {
      shot.layout = { ...callout.layout };
      shot.beats = callout.beats.map((b) => ({ ...b })) as typeof shot.beats;
    });
    const { client, result } = await run(wire, [{ stage: ['stage', 'repair'], label: 's3', respond: { json: repeated } }]);
    expect(callsOf(client, 's3').filter((c) => c.request.stage === 'repair')).toHaveLength(2);
    const repeat = result.diags.filter((d) => d.code === 'L6_TEMPLATE_REPEAT');
    expect(repeat.length).toBeGreaterThan(0);
    expect(repeat.every((d) => d.level !== 'error')).toBe(true);
    expect(result.diags.filter((d) => d.level === 'error').map((d) => d.code)).not.toContain('L6_TEMPLATE_REPEAT');
  });

  it('never sends a scene that has no error to the model again, and repairs several failing scenes at the concurrency limit', async () => {
    const broken = (index: number) => faulty(wire.scenes[index] as SceneBodyWire, (shot) => void (shot.beats[0] = { ...shot.beats[0]!, at: 'a8' } as never));
    const overrides: ScriptedHandler[] = [1, 2, 3, 4].map((i) => ({ stage: 'stage', label: `s${i + 1}`, respond: { json: broken(i) } }));
    const { client, result } = await run(wire, overrides, { concurrency: 2 });
    expect(result.status).toBe('ok');
    const repairs = client.calls.filter((c) => c.request.stage === 'repair').map((c) => c.request.label).sort();
    expect(repairs).toEqual(['s2', 's3', 's4', 's5']);
    expect(callsOf(client, 's1')).toHaveLength(1);
    expect(callsOf(client, 's6')).toHaveLength(1);
  });
});

describe('plan() when the model fails', () => {
  const wire = fixtureWire('rainbow-60s');

  it('reports a refusal at scene 4 with its scene and category, after the other scenes finished and were logged', async () => {
    const { client, dir, done, events } = start(wire, [{ stage: 'stage', label: 's4', respond: { stopReason: 'refusal', refusalCategory: 'bio' } }]);
    const error = (await done.catch((e: unknown) => e)) as RefusalError;
    expect(error).toBeInstanceOf(RefusalError);
    expect(error).toMatchObject({ category: 'bio', scene: 's4' });
    expect(error.message).toMatch(/declined to stage scene s4 \(refusal category: bio\)/);
    // the work already paid for is kept: every other scene was staged to completion and logged, nothing was dropped silently
    for (const id of ['s1', 's2', 's3', 's5', 's6']) expect(callsOf(client, id)[0]?.response?.stopReason).toBe('end_turn');
    expect(client.calls.filter((c) => c.request.stage === 'repair')).toHaveLength(0);
    expect(logRows(dir).map((r) => r.label).sort()).toEqual(['s1', 's2', 's3', 's4', 's5', 's6', 'script']);
    expect(logRows(dir).find((r) => r.label === 's4')).toMatchObject({ stopReason: 'refusal', refusalCategory: 'bio' });
    expect(existsSync(path.join(dir, 'script.json'))).toBe(true);
    expect(existsSync(path.join(dir, 'storyboard.json'))).toBe(false);
    expect(readJson<{ status: string; diags: PlannerDiag[] }>(dir, 'report.json')).toMatchObject({ stage: 'plan', status: 'failed', diags: [{ level: 'error', code: 'PLAN_ABORTED' }] });
    expect(events.some((e) => e.event === 'cost')).toBe(true);
  });

  it('resumes after a refusal for free: the replay cache holds every finished call, so only the refused scene is asked again', async () => {
    const cacheDir = dirs.make();
    const dir = dirs.make();
    const first = createScriptedClient([{ stage: 'stage', label: 's4', respond: { stopReason: 'refusal', refusalCategory: 'cyber' } }, ...perfectHandlers(wire)]);
    await expect(plan(planOptions({ brief: wire.brief, llm: createReplayClient({ cacheDir, strict: false, inner: first }), projectDir: dir }))).rejects.toBeInstanceOf(RefusalError);

    const second = createScriptedClient(perfectHandlers(wire));
    const result = await plan(planOptions({ brief: wire.brief, llm: createReplayClient({ cacheDir, strict: false, inner: second }), projectDir: dir }));
    expect(result.status).toBe('ok');
    expect(second.calls.map((c) => `${c.request.stage}/${c.request.label}`)).toEqual(['stage/s4']);
    expect(result).toMatchObject({ calls: 7, cachedCalls: 6 });
  });

  it('stops at scene 1 without staging the rest when scene 1 is refused (nothing is warm, the cause is probably the topic)', async () => {
    const { client, done } = start(wire, [{ stage: 'stage', label: 's1', respond: { stopReason: 'refusal', refusalCategory: 'reasoning_extraction' } }]);
    const error = (await done.catch((e: unknown) => e)) as RefusalError;
    expect(error).toMatchObject({ category: 'reasoning_extraction', scene: 's1' });
    expect(error.message).toMatch(/bug in the planner prompts/);
    expect(stages(client)).toEqual(['script/script', 'stage/s1']);
  });

  it('names no scene when the script itself is refused', async () => {
    const { client, done, dir } = start(wire, [{ stage: 'script', respond: { stopReason: 'refusal' } }]);
    const error = (await done.catch((e: unknown) => e)) as RefusalError;
    expect(error).toBeInstanceOf(RefusalError);
    expect(error.scene).toBeNull();
    expect(error.category).toBe('unspecified');
    expect(stages(client)).toEqual(['script/script']);
    expect(existsSync(path.join(dir, 'script.json'))).toBe(false);
    expect(existsSync(path.join(dir, 'report.json'))).toBe(true);
  });

  it('retries a truncated answer once with double max_tokens, and logs both calls', async () => {
    const cut = { stopReason: 'max_tokens' as const, usage: { outputTokens: 24_000 } };
    const { client, result, dir } = await run(wire, [{ stage: 'stage', label: 's3', respond: [cut] }]);
    expect(result.status).toBe('ok');
    expect(callsOf(client, 's3').map((c) => [c.request.maxTokens, c.response?.stopReason])).toEqual([
      [24_000, 'max_tokens'],
      [48_000, 'end_turn'],
    ]);
    expect(result.calls).toBe(8);
    expect(logRows(dir).filter((r) => r.label === 's3').map((r) => [r.attempt, r.maxTokens, r.stopReason])).toEqual([
      [1, 24_000, 'max_tokens'],
      [1, 48_000, 'end_turn'],
    ]);
  });

  it('doubles the script limit too, and fails when the retry is cut off as well, after the other scenes finished', async () => {
    const cut = { stopReason: 'max_tokens' as const };
    const script = await run(wire, [{ stage: 'script', respond: [cut] }]);
    expect(script.client.calls.filter((c) => c.request.stage === 'script').map((c) => c.request.maxTokens)).toEqual([32_000, 64_000]);

    const { client, done, dir } = start(wire, [{ stage: 'stage', label: 's3', respond: [cut, cut] }]);
    const error = (await done.catch((e: unknown) => e)) as PlanFailedError;
    expect(error).toBeInstanceOf(PlanFailedError);
    expect(error.message).toMatch(/scene s3 ran out of output tokens twice \(24000, then 48000\)/);
    expect(callsOf(client, 's3').map((c) => c.request.maxTokens)).toEqual([24_000, 48_000]);
    for (const id of ['s1', 's2', 's4', 's5', 's6']) expect(callsOf(client, id)[0]?.response?.stopReason).toBe('end_turn');
    expect(readJson<{ status: string }>(dir, 'report.json').status).toBe('failed');
  });

  it('stops before the next call once the spend reaches the cap', async () => {
    // $0.10 per call and a $0.20 cap: the script and scene 1 are paid for, then nothing else may start
    const { client, done, dir } = start(wire, [{ respond: (req) => ({ json: req.stage === 'script' ? wire.script : wire.scenes[Number(req.label.slice(1)) - 1], usd: 0.1 }) }], { maxCostUsd: 0.2 });
    const error = (await done.catch((e: unknown) => e)) as CostCapError;
    expect(error).toBeInstanceOf(CostCapError);
    expect(error.message).toMatch(/before starting another model call: spent \$0\.1000|before starting another model call: spent \$0\.2000/);
    expect(error.spentUsd).toBeCloseTo(0.2, 6);
    expect(stages(client)).toEqual(['script/script', 'stage/s1']);
    expect(logRows(dir)).toHaveLength(2);
    expect(readJson<{ status: string }>(dir, 'report.json').status).toBe('failed');
  });

  it('stops after the call that crosses the cap and keeps the calls that were already open', async () => {
    const { client, done } = start(wire, [{ respond: (req) => ({ json: req.stage === 'script' ? wire.script : wire.scenes[Number(req.label.slice(1)) - 1], usd: 0.1 }) }], { maxCostUsd: 0.25, concurrency: 3 });
    const error = (await done.catch((e: unknown) => e)) as CostCapError;
    expect(error).toBeInstanceOf(CostCapError);
    // script (0.10), s1 (0.20), then s2, s3 and s4 open together: the first to finish crosses 0.25 and no scene after those three starts
    expect(client.calls.map((c) => c.request.label).slice(0, 2)).toEqual(['script', 's1']);
    expect(client.calls.length).toBeLessThanOrEqual(5);
    expect(client.calls.every((c) => c.endTick !== null)).toBe(true);
  });

  it('wraps an API failure in a PlanFailedError that keeps the cause and says what to do about an overly complex schema', async () => {
    const failure = Object.assign(new Error('400 invalid_request_error: Schema is too complex for compilation'), { status: 400 });
    const { done, dir } = start(wire, [{ stage: 'script', respond: () => { throw failure; } }]);
    const error = (await done.catch((e: unknown) => e)) as PlanFailedError;
    expect(error).toBeInstanceOf(PlanFailedError);
    expect(error.message).toMatch(/the model call for the script failed: .*too complex.*ideareel doctor --schema/);
    expect(error.cause).toBe(failure);
    expect(readJson<{ status: string }>(dir, 'report.json').status).toBe('failed');
  });

  it('ends with the abort reason, and starts no further call, when the signal fires', async () => {
    const controller = new AbortController();
    const { client, done } = start(
      wire,
      [{ stage: 'stage', label: 's1', respond: () => { controller.abort(new Error('stopped by the user')); return { json: wire.scenes[0] }; } }],
      { signal: controller.signal },
    );
    await expect(done).rejects.toThrow('stopped by the user');
    expect(stages(client)).toEqual(['script/script', 'stage/s1']);
  });

  it('fails without a storyboard when the model never produces a script that parses', async () => {
    const { result, client, dir } = await run(wire, [{ stage: 'script', respond: { text: 'this is not json' } }]);
    expect(result.status).toBe('failed');
    expect(result.storyboard).toBeNull();
    expect(result.diags.some((d) => d.level === 'error')).toBe(true);
    expect(client.calls.filter((c) => c.request.stage === 'script')).toHaveLength(2);
    expect(client.calls.filter((c) => c.request.stage === 'stage')).toHaveLength(0);
    expect(existsSync(path.join(dir, 'storyboard.json'))).toBe(false);
    expect(readJson<{ status: string }>(dir, 'report.json').status).toBe('failed');
  });

  it('repairs a scene whose answer could not be parsed by asking again with the parse error', async () => {
    const { client, result } = await run(wire, [{ stage: 'stage', label: 's2', respond: { text: '{"shots": [' } }]);
    expect(result.status).toBe('ok');
    const repair = callsOf(client, 's2').filter((c) => c.request.stage === 'repair');
    expect(repair).toHaveLength(1);
    expect(repair[0]!.request.user.at(-1)!.text).toMatch(/could not be used at all\. Stage the scene again/);
  });

  it('throws when a scene never gets a usable staging, after writing the report', async () => {
    const { done, dir } = start(wire, [{ stage: ['stage', 'repair'], label: 's2', respond: { text: 'garbage' } }]);
    const error = (await done.catch((e: unknown) => e)) as PlanFailedError;
    expect(error).toBeInstanceOf(PlanFailedError);
    expect(error.message).toMatch(/no usable staging for s2/);
    expect(readJson<{ status: string }>(dir, 'report.json').status).toBe('failed');
  });
});

describe('plan() stopAfter', () => {
  const wire = fixtureWire('rainbow-60s');

  it("'script' writes the script and stops before any staging call", async () => {
    const { result, client, dir } = await run(wire, [], { stopAfter: 'script' });
    expect(result).toMatchObject({ status: 'stopped', storyboard: null, calls: 1 });
    expect(stages(client)).toEqual(['script/script']);
    expect(readJson(dir, 'script.json')).toEqual(wire.script);
    expect(existsSync(path.join(dir, 'storyboard.json'))).toBe(false);
    expect(readJson<{ status: string }>(dir, 'report.json').status).toBe('stopped');
  });

  it("'stage' stages every scene and writes the storyboard as staged, with no repair call", async () => {
    const broken = faulty(wire.scenes[2] as SceneBodyWire, (shot) => void (shot.beats[1] = { ...shot.beats[1]!, at: 'a7' } as never));
    const { result, client, dir } = await run(wire, [{ stage: 'stage', label: 's3', respond: { json: broken } }], { stopAfter: 'stage' });
    expect(result.status).toBe('stopped');
    expect(client.calls.filter((c) => c.request.stage === 'repair')).toHaveLength(0);
    expect(result.storyboard?.scenes).toHaveLength(6);
    expect(result.diags.some((d) => d.code === 'L4_BEAT_ANCHOR_MISSING')).toBe(true);
    expect(existsSync(path.join(dir, 'storyboard.json'))).toBe(true);
  });
});

describe('plan() script stage', () => {
  const wire = fixtureWire('rainbow-60s');

  it('re-calls the model with the error list and adopts only the failing scene of the new script', async () => {
    // attempt 1: scene 3 has a 21-word sentence (an error); attempt 2 fixes scene 3 but also (wrongly) rewrites scene 2's takeaway
    const long = structuredClone(wire.script);
    long.scenes[2]!.lines[1]!.text = 'That fixed angle is the reason why nobody can ever reach the end of a rainbow because it keeps on moving away.';
    const redo = structuredClone(wire.script);
    redo.scenes[1]!.takeaway = 'A takeaway the model changed although nothing was wrong with scene 2.';
    const { client, result } = await run(wire, [{ stage: 'script', respond: [{ json: long }, { json: redo }] }]);
    const scriptCalls = client.calls.filter((c) => c.request.stage === 'script');
    expect(scriptCalls).toHaveLength(2);
    const task = scriptCalls[1]!.request.user[0]!.text;
    expect(task).toMatch(/^SCRIPT TASK \(attempt 2 of 2\): your previous answer had errors\./);
    expect(task).toContain('ERRORS:\n[E5 script.scenes[2].lines[1].text]');
    expect(task).toContain('PREVIOUS SCRIPT (JSON):');
    expect(result.status).toBe('ok');
    expect(result.storyboard?.scenes[1]?.takeaway).toBe(wire.script.scenes[1]!.takeaway); // scene 2 was fine: the new takeaway was not adopted
    expect(result.storyboard?.scenes[2]?.shots[0]?.lines[1]?.text).toContain('fixed angle');
  });

  it('carries on with a script that still has errors after two attempts, and reports them', async () => {
    const long = structuredClone(wire.script);
    long.scenes[2]!.lines[1]!.text = 'That fixed angle is the reason why nobody can ever reach the end of a rainbow because it keeps on moving away.';
    const { client, result } = await run(wire, [{ stage: 'script', respond: { json: long } }]);
    expect(client.calls.filter((c) => c.request.stage === 'script')).toHaveLength(2);
    expect(result.storyboard).not.toBeNull();
    expect(result.diags.some((d) => d.code === 'L5_WORDS_SENTENCE' && d.level === 'error')).toBe(true);
    expect(result.status).toBe('needs_attention');
  });
});

describe('plan() prompt prefix and caching', () => {
  const wire = fixtureWire('rainbow-60s');

  it('sends every scene call the same cached system and run context, and only the last block differs', async () => {
    const broken = faulty(wire.scenes[2] as SceneBodyWire, (shot) => void (shot.beats[1] = { ...shot.beats[1]!, at: 'a7' } as never));
    const { client } = await run(wire, [{ stage: 'stage', label: 's3', respond: { json: broken } }]);
    const scene = client.calls.map((c) => c.request).filter((r) => r.stage !== 'script');
    expect(scene.map((r) => r.stage)).toContain('repair');
    const [first, ...rest] = scene as [(typeof scene)[number], ...typeof scene];
    expect(first.system.map((b) => b.cache)).toEqual(['1h', '1h']);
    expect(first.user.map((b) => b.cache)).toEqual(['5m', null]);
    expect(cacheLayoutProblems(first)).toEqual([]);
    for (const request of rest) {
      expect(JSON.stringify(request.system)).toBe(JSON.stringify(first.system));
      expect(request.user[0]).toEqual(first.user[0]);
      expect(request.user[1]?.cache).toBeNull();
      expect(request.user[1]?.text).not.toBe(first.user[1]?.text);
      expect(JSON.stringify(request.jsonSchema)).toBe(JSON.stringify(first.jsonSchema));
      expect([request.model, request.effort]).toEqual([first.model, first.effort]);
    }
    // the script call has its own route: its own schema and its own (light) prefix
    const script = client.calls[0]!.request;
    expect(script.jsonSchema).toEqual(schemas.scriptJsonSchema);
    expect(first.jsonSchema).toEqual(schemas.sceneJsonSchema);
    expect(script.system[1]?.text).toBe(schemas.digest.light);
    expect(first.system[1]?.text).toBe(schemas.digest.full);
  });

  it('builds a byte-identical prefix on every run: nothing in it depends on the clock, a counter or an unsorted key', async () => {
    const a = await run(wire);
    const b = await run(wire, [], { now: () => new Date('2031-05-06T07:08:09.000Z') });
    const prefix = (c: Started['client']) => c.calls.filter((x) => x.request.stage === 'stage').map((x) => JSON.stringify([x.request.system, x.request.user[0], x.request.jsonSchema]));
    expect(prefix(a.client).every((p) => p === prefix(a.client)[0])).toBe(true);
    expect(prefix(a.client)[0]).toBe(prefix(b.client)[0]);
    expect(prefix(a.client)[0]).not.toMatch(/20\d\d-\d\d-\d\dT\d\d:\d\d/);
    expect(JSON.stringify(a.client.calls[0]!.request.system)).toBe(JSON.stringify(b.client.calls[0]!.request.system));
  });

  it('warns once per call that read nothing from the cache after the first real staging call', async () => {
    const cold = { inputTokens: 9000, outputTokens: 500, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 };
    const warm = { ...cold, cacheRead: 9000, inputTokens: 100 };
    const answer = (req: { stage: string; label: string }, usage: typeof cold) => ({ json: req.stage === 'script' ? wire.script : wire.scenes[Number(req.label.slice(1)) - 1], usage });
    const { events } = await run(wire, [{ respond: (req) => answer(req, req.label === 's4' || req.label === 'script' || req.label === 's1' ? cold : warm) }]);
    const cacheWarnings = events.filter((e) => e.event === 'diag' && e.code === 'LLM_CACHE_COLD');
    // s1 (the first staging call) writes the cache; s4 is the only later call without a read
    expect(cacheWarnings).toMatchObject([{ level: 'warn', ref: 's4' }]);
    // mocks without any usage never warn
    const quiet = await run(wire);
    expect(quiet.events.filter((e) => e.event === 'diag' && e.code === 'LLM_CACHE_COLD')).toEqual([]);
  });
});

describe('plan() with the replay cache', () => {
  const wire = fixtureWire('rainbow-60s');

  it('records a live run, then replays it offline: same files, no spend, and a strict miss names the request hash', async () => {
    const cacheDir = dirs.make();
    const recording = createScriptedClient([{ respond: (req) => ({ json: req.stage === 'script' ? wire.script : wire.scenes[Number(req.label.slice(1)) - 1], usage: { inputTokens: 1000, outputTokens: 400, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 5000 } }) }]);
    const dirA = dirs.make();
    const live = await plan(planOptions({ brief: wire.brief, llm: createReplayClient({ cacheDir, strict: false, inner: recording }), projectDir: dirA }));
    expect(live).toMatchObject({ status: 'ok', calls: 7, cachedCalls: 0 });
    expect(live.costUsd).toBeGreaterThan(0);

    const dirB = dirs.make();
    const offline = await plan(planOptions({ brief: wire.brief, llm: createReplayClient({ cacheDir, strict: true }), projectDir: dirB }));
    expect(offline).toMatchObject({ status: 'ok', calls: 7, cachedCalls: 7, costUsd: 0 });
    for (const file of ['storyboard.json', 'storyboard.md', 'script.json']) {
      // the replayed run spends nothing, so the only difference is the cost written into the provenance
      const strip = (text: string): string => text.replace(/"costUsd": [0-9.]+/g, '"costUsd": 0');
      expect(strip(readFileSync(path.join(dirB, file), 'utf8'))).toBe(strip(readFileSync(path.join(dirA, file), 'utf8')));
    }
    expect(logRows(dirB).every((r) => r.cached && r.usd === 0)).toBe(true);

    // a changed model is a different request: strict replay refuses it and names the hash
    const error = (await plan(planOptions({ brief: wire.brief, llm: createReplayClient({ cacheDir, strict: true }), projectDir: dirs.make(), model: 'claude-sonnet-5-5' })).catch((e: unknown) => e)) as PlanFailedError;
    expect(error).toBeInstanceOf(PlanFailedError);
    expect(error.message).toMatch(/replay cache miss for request [0-9a-f]{64} in strict replay mode/);
    expect(error.cause).toBeInstanceOf(ReplayMissError);
  });
});

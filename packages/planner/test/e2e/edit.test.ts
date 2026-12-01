import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { FitReport, Storyboard } from '@ideareel/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlannerDiag, SceneBodyWire, ScriptWire } from '../../src/core/index.ts';
import { PlanFailedError } from '../../src/llm/errors.ts';
import { createScriptedClient, type ScriptedHandler } from '../../src/llm/scripted.ts';
import { plan } from '../../src/plan.ts';
import { refit } from '../../src/fit.ts';
import { restage, revise } from '../../src/revise.ts';
import type { LlmLogRow } from '../../src/store/index.ts';
import type { PlanOptions } from '../../src/types.ts';
import { fixtureWire, perfectHandlers, planOptions, tempDirs, type WireFixture } from '../helpers.ts';

// revise, restage and refit against a project that plan() wrote: only the named scenes are sent to the model and replaced in
// storyboard.json; every other scene, hand edits included, is written back exactly as it was.

const dirs = tempDirs();
afterAll(() => dirs.cleanup());

const wire: WireFixture = fixtureWire('rainbow-60s');
let baseline: string; // a planned project directory, copied for every test

const read = (dir: string, file: string): string => readFileSync(path.join(dir, file), 'utf8');
const readJson = <T = unknown>(dir: string, file: string): T => JSON.parse(read(dir, file)) as T;
const logRows = (dir: string): LlmLogRow[] => read(dir, 'llm.jsonl').trimEnd().split('\n').map((l) => JSON.parse(l) as LlmLogRow);

/** A fresh planned project: the perfect plan of the rainbow fixture, written into a new directory. */
async function planned(): Promise<string> {
  const dir = dirs.make();
  const result = await plan(planOptions({ brief: wire.brief, llm: createScriptedClient(perfectHandlers(wire)), projectDir: dir }));
  expect(result.status).toBe('ok');
  return dir;
}

function edit(dir: string, handlers: ScriptedHandler[], over: Partial<PlanOptions> = {}) {
  const llm = createScriptedClient(handlers);
  return { llm, options: planOptions({ brief: wire.brief, llm, projectDir: dir, ...over }) };
}

const sceneBody = (index: number): SceneBodyWire => structuredClone(wire.scenes[index] as SceneBodyWire);

/** s3 rewritten for "make it funnier": other words, same layout. */
function funnierS3(): SceneBodyWire {
  const body = sceneBody(2);
  const shot = body.shots[0]!;
  shot.lines = [
    { speaker: 'narr', text: '{#a1}Forty two degrees: the rainbow is very picky about its angle.', pause_after_ms: 250 },
    { speaker: 'narr', text: 'Move an inch and {#a2}it runs away from you.', pause_after_ms: 800 },
  ];
  return body;
}

beforeAll(async () => {
  baseline = await planned();
});

describe('revise', () => {
  it('rewrites only the named scene: its hash changes, every other scene is byte-identical', async () => {
    const dir = await planned();
    const before = readJson<Storyboard>(dir, 'storyboard.json');
    // a hand edit of another scene must survive: storyboard.json is the user's file
    const edited = structuredClone(before);
    edited.scenes[4]!.takeaway = 'Millions of drops make one bright arc (edited by hand).';
    writeFileSync(path.join(dir, 'storyboard.json'), `${JSON.stringify(edited, null, 2)}\n`);

    const { llm, options } = edit(dir, [{ stage: 'revise', label: 's3', respond: { json: funnierS3() } }]);
    const result = await revise({ ...options, instruction: 'make it funnier', scene: 's3' });

    expect(result.status).toBe('ok');
    expect(result).toMatchObject({ calls: 1, cachedCalls: 0 });
    expect(llm.calls).toHaveLength(1);
    const after = readJson<Storyboard>(dir, 'storyboard.json');
    expect(result.storyboard).toEqual(after);
    expect(after.scenes[2]!.hash).not.toBe(before.scenes[2]!.hash);
    expect(after.scenes[2]!.shots[0]!.lines[0]!.text).toContain('rainbow is very picky');
    expect(after.scenes[2]!.id).toBe('s3');
    expect(after.scenes[2]!.shots[0]!.lines.map((l) => l.id)).toEqual(['s3.1.1', 's3.1.2']);
    expect(after.scenes.filter((_, i) => i !== 2)).toEqual(edited.scenes.filter((_, i) => i !== 2));
    expect(after.cast).toEqual(before.cast);
    expect({ ...after.meta, provenance: undefined }).toEqual({ ...before.meta, provenance: undefined });
    expect(after.meta.provenance).toMatchObject({ model: before.meta.provenance.model, createdAt: before.meta.provenance.createdAt, costUsd: 0 });
  });

  it('sends the model the instruction, the current staging of that scene and its neighbours as read-only context', async () => {
    const dir = await planned();
    const { llm, options } = edit(dir, [{ stage: 'revise', label: 's3', respond: { json: funnierS3() } }]);
    await revise({ ...options, instruction: 'make it funnier', scene: '3' }); // "3" is a position and means the same scene as "s3"

    const request = llm.calls[0]!.request;
    expect(request).toMatchObject({ stage: 'revise', label: 's3', maxTokens: 24_000 });
    const task = request.user.at(-1)!.text;
    expect(task).toMatch(/^REWRITE s3 of 6 - instruction: "make it funnier"\n/);
    expect(task).toContain('Current staging of this scene (20 spoken words), JSON:');
    expect(task).toContain(JSON.stringify(wire.scenes[2]));
    expect(task).toContain('- previous s2 (explain, last template tpl.callout):');
    expect(task).toContain('- next s4 (explain, first template tpl.bullets):');
    // same cached prefix as the planning calls: only the scene task differs
    expect(request.user).toHaveLength(2);
    expect(request.user[0]!.cache).toBe('5m');
    expect(request.system.map((b) => b.cache)).toEqual(['1h', '1h']);
  });

  it('follows the new wording in script.json, report.json, storyboard.md and llm.jsonl', async () => {
    const dir = await planned();
    const scriptBefore = readJson<ScriptWire>(dir, 'script.json');
    const { options } = edit(dir, [{ stage: 'revise', label: 's3', respond: { json: funnierS3() } }]);
    await revise({ ...options, instruction: 'make it funnier', scene: 's3' });

    const script = readJson<ScriptWire>(dir, 'script.json');
    expect(script.scenes[2]!.lines.map((l) => l.text)).toEqual(['Forty two degrees: the rainbow is very picky about its angle.', 'Move an inch and it runs away from you.']);
    expect(script.scenes[2]!.word_target).toBe(20);
    expect(script.scenes.filter((_, i) => i !== 2)).toEqual(scriptBefore.scenes.filter((_, i) => i !== 2)); // visual ideas and the other scenes stay
    expect(script.scenes[2]!.visual_idea).toBe(scriptBefore.scenes[2]!.visual_idea);
    expect(readJson<{ stage: string; status: string }>(dir, 'report.json')).toMatchObject({ stage: 'revise', status: 'ok' });
    expect(read(dir, 'storyboard.md')).toContain('rainbow is very picky');
    expect(logRows(dir).slice(-1)).toMatchObject([{ stage: 'revise', label: 's3', mode: 'REWRITE', attempt: 1 }]);
    expect(logRows(dir)).toHaveLength(8); // the 7 calls of the plan, then the revise
  });

  it('repairs the rewritten scene when the rewrite breaks a rule, and still touches no other scene', async () => {
    const dir = await planned();
    const broken = funnierS3();
    (broken.shots[0]!.layout.slots as Record<string, string>).label = 'degrees away from the sun, measured along the line of sight to the drop';
    const { llm, options } = edit(dir, [
      { stage: 'revise', label: 's3', respond: { json: broken } },
      { stage: 'repair', label: 's3', respond: { json: funnierS3() } },
    ]);
    const result = await revise({ ...options, instruction: 'make it funnier', scene: 's3' });
    expect(result.status).toBe('ok');
    expect(llm.calls.map((c) => `${c.request.stage}/${c.request.label}`)).toEqual(['revise/s3', 'repair/s3']);
    const fix = llm.calls[1]!.request.user.at(-1)!.text;
    expect(fix).toMatch(/^FIX s3 of 6 \(attempt 1 of 2\)/);
    // the wording the user asked for is now the script of this scene, so the repair is told to keep it
    expect(fix).toContain('rainbow is very picky about its angle');
  });

  it('reports a clash with a neighbour without rewriting the neighbour', async () => {
    const dir = await planned();
    // s2 becomes a big number like the next scene (s3): the repeat is charged to the LATER scene, which was not asked for
    const asBigNumber = sceneBody(2);
    asBigNumber.shots[0]!.lines = sceneBody(1).shots[0]!.lines;
    asBigNumber.shots[0]!.beats = [
      { at: 'a1', sync: 'lead', act: 'reveal', target: 'value' },
      { at: 'a2', sync: 'lead', act: 'reveal', target: 'label' },
    ];
    const { llm, options } = edit(dir, [{ stage: 'revise', label: 's2', respond: { json: asBigNumber } }]);
    const result = await revise({ ...options, instruction: 'show it as a number', scene: 's2' });
    expect(llm.calls).toHaveLength(1); // no repair call for s2 (it has no error) and none for s3 (not asked for)
    expect(result.diags.some((d) => d.code === 'L6_TEMPLATE_REPEAT' && d.scene === 's3')).toBe(true);
    const after = readJson<Storyboard>(dir, 'storyboard.json');
    expect(after.scenes[2]).toEqual(readJson<Storyboard>(baseline, 'storyboard.json').scenes[2]);
  });

  it('skips a locked scene unless forced; a forced rewrite keeps the lock', async () => {
    const dir = await planned();
    const locked = readJson<Storyboard>(dir, 'storyboard.json');
    locked.scenes[1]!.locked = true;
    writeFileSync(path.join(dir, 'storyboard.json'), `${JSON.stringify(locked, null, 2)}\n`);
    const bytes = read(dir, 'storyboard.json');
    const rewritten = sceneBody(1);
    rewritten.shots[0]!.lines[1]!.text = 'Each color {#a2}bends a slightly different amount, and that is the whole trick.';

    const skipped = edit(dir, [{ stage: 'revise', respond: { json: rewritten } }]);
    const result = await revise({ ...skipped.options, instruction: 'add a punchline', scene: 's2' });
    expect(result.status).toBe('stopped');
    expect(result.diags).toMatchObject([{ level: 'warn', code: 'SCENE_LOCKED', scene: 's2' }]);
    expect(result.storyboard?.scenes[1]?.locked).toBe(true);
    expect(skipped.llm.calls).toHaveLength(0);
    expect(read(dir, 'storyboard.json')).toBe(bytes);

    const forced = edit(dir, [{ stage: 'revise', respond: { json: rewritten } }]);
    const done = await revise({ ...forced.options, instruction: 'add a punchline', scene: 's2', force: true });
    expect(done.status).toBe('ok');
    expect(forced.llm.calls).toHaveLength(1);
    const after = readJson<Storyboard>(dir, 'storyboard.json');
    expect(after.scenes[1]!.shots[0]!.lines[1]!.text).toContain('whole trick');
    expect(after.scenes[1]!.locked).toBe(true);
  });

  it('is an error without a scene, with an unknown scene, with an empty instruction or without a storyboard', async () => {
    const dir = await planned();
    const { options } = edit(dir, [{ respond: { json: funnierS3() } }]);
    await expect(revise({ ...options, instruction: 'funnier', scene: '' })).rejects.toThrow(/name the scene to change/);
    await expect(revise({ ...options, instruction: 'funnier', scene: 's9' })).rejects.toThrow(/no scene "s9" in the storyboard \(scenes: s1, s2, s3, s4, s5, s6/);
    await expect(revise({ ...options, instruction: 'funnier', scene: '0' })).rejects.toThrow(/no scene "0"/);
    await expect(revise({ ...options, instruction: '   ', scene: 's3' })).rejects.toThrow(/instruction is empty/);
    await expect(revise({ ...options, projectDir: dirs.make(), instruction: 'funnier', scene: 's3' })).rejects.toThrow(/no storyboard at .*run the plan first/);
  });

  it('leaves storyboard.json untouched when the model answer cannot be used', async () => {
    const dir = await planned();
    const bytes = read(dir, 'storyboard.json');
    const { options } = edit(dir, [{ stage: 'revise', respond: { text: 'not json' } }]);
    const error = (await revise({ ...options, instruction: 'funnier', scene: 's3' }).catch((e: unknown) => e)) as PlanFailedError;
    expect(error).toBeInstanceOf(PlanFailedError);
    expect(error.message).toMatch(/answer for s3 could not be used/);
    expect(read(dir, 'storyboard.json')).toBe(bytes);
  });

  it('refuses a storyboard whose scene ids are not s1..sN in order', async () => {
    const dir = await planned();
    const crooked = readJson<Storyboard>(dir, 'storyboard.json');
    crooked.scenes[1]!.id = 's7';
    writeFileSync(path.join(dir, 'storyboard.json'), `${JSON.stringify(crooked)}\n`);
    const { options } = edit(dir, [{ respond: { json: funnierS3() } }]);
    await expect(revise({ ...options, instruction: 'funnier', scene: 's3' })).rejects.toThrow(/the scene at position 2 is "s7"/);
  });
});

describe('restage', () => {
  /** s2 laid out as a list instead of a callout: the same two lines, a new layout, camera and beats. */
  function asList(): SceneBodyWire {
    const body = sceneBody(1);
    body.shots[0] = {
      layout: {
        template: 'tpl.bullets',
        slots: {
          title: 'White light hides every color',
          items: [
            { text: 'Sunlight mixes every color', icon: 'icon.lucide.sun' },
            { text: 'Each color bends differently', icon: 'icon.lucide.droplets' },
          ],
        },
      },
      camera: { move: 'cam.drift', focus: 'full' },
      lines: body.shots[0]!.lines,
      beats: [
        { at: 'a1', sync: 'lead', act: 'reveal', target: 'item1' },
        { at: 'a2', sync: 'lead', act: 'reveal', target: 'item2' },
      ],
      hold_ms: 0,
    };
    return body;
  }

  it('stages one scene again with its wording unchanged and replaces only that scene', async () => {
    const dir = await planned();
    const before = readJson<Storyboard>(dir, 'storyboard.json');
    const { llm, options } = edit(dir, [{ stage: 'stage', label: 's2', respond: { json: asList() } }]);
    const result = await restage({ ...options, scene: 's2' });
    expect(result.status).toBe('ok');
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]!.request.stage).toBe('stage');
    expect(llm.calls[0]!.request.user.at(-1)!.text).toMatch(/^STAGE s2 of 6\n/);
    const after = readJson<Storyboard>(dir, 'storyboard.json');
    expect(after.scenes[1]!.shots[0]!.layout.template).toBe('tpl.bullets');
    expect(after.scenes[1]!.shots[0]!.lines.map((l) => l.text)).toEqual(before.scenes[1]!.shots[0]!.lines.map((l) => l.text));
    expect(after.scenes[1]!.hash).not.toBe(before.scenes[1]!.hash);
    expect(after.scenes.filter((_, i) => i !== 1)).toEqual(before.scenes.filter((_, i) => i !== 1));
    expect(readJson<{ stage: string }>(dir, 'report.json').stage).toBe('restage');
    expect(logRows(dir).slice(-1)).toMatchObject([{ stage: 'stage', label: 's2', mode: 'STAGE' }]);
  });

  it('fixes a restaging that changed the wording (the script lock) with one FIX call', async () => {
    const dir = await planned();
    const wrong = asList();
    wrong.shots[0]!.lines[0]!.text = 'Sunlight only {#a1}looks white to us.';
    const { llm, options } = edit(dir, [
      { stage: 'stage', label: 's2', respond: { json: wrong } },
      { stage: 'repair', label: 's2', respond: { json: asList() } },
    ]);
    const result = await restage({ ...options, scene: '2' });
    expect(result.status).toBe('ok');
    expect(llm.calls.map((c) => `${c.request.stage}/${c.request.label}`)).toEqual(['stage/s2', 'repair/s2']);
    expect(llm.calls[1]!.request.user.at(-1)!.text).toContain('changes the script wording');
  });

  it('skips a locked scene without force', async () => {
    const dir = await planned();
    const locked = readJson<Storyboard>(dir, 'storyboard.json');
    locked.scenes[1]!.locked = true;
    writeFileSync(path.join(dir, 'storyboard.json'), `${JSON.stringify(locked, null, 2)}\n`);
    const { llm, options } = edit(dir, [{ respond: { json: asList() } }]);
    const result = await restage({ ...options, scene: 's2' });
    expect(result).toMatchObject({ status: 'stopped', calls: 0 });
    expect(llm.calls).toHaveLength(0);
  });
});

describe('refit', () => {
  /** A FitReport for the rainbow storyboard: every scene is spoken at `wps` words per second and 4 s of pauses are added. */
  function report(wps: number, targetS = 60, words = [16, 20, 20, 22, 20, 14]): FitReport {
    const scenes = words.map((w, i) => ({ id: `s${i + 1}`, frames: Math.round((w / wps) * 30), words: w, voiceSeconds: w / wps }));
    const actualS = scenes.reduce((sum, s) => sum + s.voiceSeconds, 0) + 4;
    const devPct = ((actualS - targetS) / targetS) * 100;
    return { targetS, actualS, devPct, status: devPct > 15 ? 'trim' : 'ok', scenes, wpsByVoice: { 'voice.narrator_f': wps } };
  }

  /** The trimmed stagings the model returns for s2, s3 and s4; any other scene comes back as it was. */
  function trimmed(index: number): SceneBodyWire {
    const body = sceneBody(index);
    const lines = ({
      1: ['Sunlight looks {#a1}white but mixes every color.', 'Each color {#a2}bends a little differently.'],
      2: ["A rainbow sits {#a1}forty two degrees from the sun's shadow.", '{#a2}It never changes, so nobody reaches it.'],
      3: ['Light {#a1}bends as it enters the drop.', 'Then it {#a2}bounces off the back.', '{#a3}Bends again.'],
    } as Record<number, string[] | undefined>)[index];
    if (lines === undefined) return body;
    body.shots[0]!.lines = body.shots[0]!.lines.map((line, i) => ({ ...line, text: lines[i] as string }));
    return body;
  }

  it('trims only the scenes the fit decision picks, with the words to aim for, and leaves the rest of the file alone', async () => {
    const dir = await planned();
    const before = readJson<Storyboard>(dir, 'storyboard.json');
    const fit = report(1.65); // 112 words at 1.65 words/s = 68 s of voice + 4 s: 20% over a 60 s target
    expect(fit.status).toBe('trim');
    const { llm, options } = edit(dir, [{ stage: 'fit', respond: (req) => ({ json: trimmed(Number(req.label.slice(1)) - 1) }) }]);
    const result = await refit({ ...options, fit });

    // 17 words are needed: the longest scene first (s4, 22 words, gives its 7), then the 20-word scenes in order (s2 gives 7, s3 the last 3)
    expect(llm.calls.map((c) => c.request.label).sort()).toEqual(['s2', 's3', 's4']);
    expect(llm.calls.every((c) => c.request.stage === 'fit')).toBe(true);
    const tasks = Object.fromEntries(llm.calls.map((c) => [c.request.label, c.request.user.at(-1)!.text]));
    expect(tasks.s4).toMatch(/^REWRITE s4 of 6 - instruction: "Trim this scene to about 15 words \(it has 22 now\)\. Keep the key facts and the visual intent; cut filler, not meaning\."/);
    expect(tasks.s2).toContain('Trim this scene to about 13 words (it has 20 now)');
    expect(tasks.s3).toContain('Trim this scene to about 17 words (it has 20 now)');

    expect(result.status).toBe('ok');
    expect(result.diags.filter((d) => d.level === 'error')).toEqual([]);
    // the word total is judged against the budget of the MEASURED voice (82 words for 60 s at 1.65 words/s), not the default 116
    expect(result.diags.find((d) => d.code === 'L5_WORDS_TOTAL')?.msg).toMatch(/the budget is 82 \(/);
    expect(result.diags.filter((d) => d.code === 'FIT_EDIT').map((d) => d.msg)).toEqual(['s4: trim from 22 to about 15 words', 's2: trim from 20 to about 13 words', 's3: trim from 20 to about 17 words']);
    const after = readJson<Storyboard>(dir, 'storyboard.json');
    expect(after.scenes.filter((_, i) => ![1, 2, 3].includes(i))).toEqual(before.scenes.filter((_, i) => ![1, 2, 3].includes(i)));
    expect([1, 2, 3].map((i) => after.scenes[i]!.hash !== before.scenes[i]!.hash)).toEqual([true, true, true]);
    expect(after.scenes[3]!.shots[0]!.lines.map((l) => l.text)).toEqual(['Light {#a1}bends as it enters the drop.', 'Then it {#a2}bounces off the back.', '{#a3}Bends again.']);
    expect(read(dir, 'storyboard.md')).toMatch(/\*\*\[a3 Bends\]\*\* again/);
    expect(readJson<{ stage: string }>(dir, 'report.json').stage).toBe('fit');
    expect(logRows(dir).slice(-3).map((r) => [r.stage, r.mode])).toEqual([['fit', 'REWRITE'], ['fit', 'REWRITE'], ['fit', 'REWRITE']]);
  });

  it('skips locked scenes and takes the words from the others', async () => {
    const dir = await planned();
    const locked = readJson<Storyboard>(dir, 'storyboard.json');
    locked.scenes[3]!.locked = true; // s4, the longest scene
    writeFileSync(path.join(dir, 'storyboard.json'), `${JSON.stringify(locked, null, 2)}\n`);
    const { llm, options } = edit(dir, [{ stage: 'fit', respond: (req) => ({ json: trimmed(Number(req.label.slice(1)) - 1) }) }]);
    await refit({ ...options, fit: report(1.65) });
    expect(llm.calls.map((c) => c.request.label).sort()).toEqual(['s2', 's3', 's5']);
  });

  it('does nothing, and calls no model, when the video is already within 15% and inside 60-180 s', async () => {
    const dir = await planned();
    const bytes = read(dir, 'storyboard.json');
    const { llm, options } = edit(dir, [{ respond: { json: trimmed(1) } }]);
    // 112 words at 1.9 words/s = 59 s of voice + 4 s = 63 s against a 60 s target: +5%
    const result = await refit({ ...options, fit: report(1.9) });
    expect(result.status).toBe('ok');
    expect(result.diags).toMatchObject([{ level: 'info', code: 'FIT_OK' }]);
    // 68 s is +13%: still inside the 15% tolerance
    expect((await refit({ ...options, fit: report(1.75) })).status).toBe('ok');
    expect(llm.calls).toHaveLength(0);
    expect(read(dir, 'storyboard.json')).toBe(bytes);

    // 57 s is inside the tolerance but under the 60 s the product delivers: that is not OK
    const short = await refit({ ...options, fit: report(2.1) });
    expect(llm.calls.length).toBeGreaterThan(0);
    expect(short.diags.some((d) => d.code === 'FIT_OK')).toBe(false);
  });

  it('stops with a finding, changing nothing, when every scene that could give words is locked', async () => {
    const dir = await planned();
    const locked = readJson<Storyboard>(dir, 'storyboard.json');
    for (const scene of locked.scenes) scene.locked = true;
    writeFileSync(path.join(dir, 'storyboard.json'), `${JSON.stringify(locked, null, 2)}\n`);
    const bytes = read(dir, 'storyboard.json');
    const { llm, options } = edit(dir, [{ respond: { json: trimmed(1) } }]);
    const result = await refit({ ...options, fit: report(1.65) });
    expect(result.status).toBe('stopped');
    expect(result.diags).toMatchObject([{ level: 'warn', code: 'FIT_STUCK' }]);
    expect((result.diags[0] as PlannerDiag).msg).toMatch(/6 of 6 scenes are locked/);
    expect(llm.calls).toHaveLength(0);
    expect(read(dir, 'storyboard.json')).toBe(bytes);
  });
});

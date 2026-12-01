import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { validateStoryboard } from '@ideareel/contracts/validate';
import { storyboardToWire } from '../../src/core/index.ts';
import { createStoryboardMock } from '../../src/llm/mock.ts';
import { plan } from '../../src/plan.ts';
import { revise } from '../../src/revise.ts';
import { briefFor, fixtureWire, goldenStoryboard, planOptions, realCatalog, tempDirs, withoutProvenance } from '../helpers.ts';

// The mock model (the CLI's `--llm mock`): a scripted client made from an existing storyboard, so a whole plan runs with no key, no
// network and no cost, and ends with the storyboard the mock was made from.

const dirs = tempDirs();
afterAll(() => dirs.cleanup());
const { view } = realCatalog();
const FILES = ['brief.json', 'script.json', 'storyboard.json', 'storyboard.md', 'report.json', 'llm.jsonl'];

describe('createStoryboardMock', () => {
  it('lets plan() rebuild a clean storyboard at no cost: one script call, one call per scene, all six project files', async () => {
    const wire = fixtureWire('rainbow-60s');
    const llm = createStoryboardMock(wire.storyboard, view);
    const dir = dirs.make();
    const result = await plan(planOptions({ brief: wire.brief, llm, projectDir: dir }));

    expect(result).toMatchObject({ status: 'ok', costUsd: 0, calls: 1 + wire.storyboard.scenes.length, cachedCalls: 0 });
    expect(withoutProvenance(result.storyboard!)).toEqual(withoutProvenance(wire.storyboard));
    expect(llm.calls.map((c) => c.request.stage)).toEqual(['script', ...wire.storyboard.scenes.map(() => 'stage')]);
    for (const file of FILES) expect(readFileSync(path.join(dir, file), 'utf8').length).toBeGreaterThan(0);
  });

  it.each(['explainer-90s', 'gallery', 'cartoon'] as const)('rebuilds the %s golden storyboard structurally, whatever the validators say about its hand-authored wording', async (name) => {
    const golden = goldenStoryboard(name);
    const dir = dirs.make();
    const result = await plan(planOptions({ brief: briefFor(golden), llm: createStoryboardMock(golden, view), projectDir: dir }));
    expect(result.costUsd).toBe(0);
    expect(validateStoryboard(result.storyboard!, view).ok).toBe(true);
    expect(storyboardToWire(result.storyboard!, view)).toEqual(storyboardToWire(golden, view));
    for (const file of FILES) expect(readFileSync(path.join(dir, file), 'utf8').length).toBeGreaterThan(0);
  });

  it('answers a revise of one scene with that scene as it is (the mock cannot change wording), leaving every other scene alone', async () => {
    const wire = fixtureWire('rainbow-60s');
    const dir = dirs.make();
    const llm = createStoryboardMock(wire.storyboard, view);
    await plan(planOptions({ brief: wire.brief, llm, projectDir: dir }));
    const original = JSON.parse(readFileSync(path.join(dir, 'storyboard.json'), 'utf8')) as { scenes: unknown[] };
    const result = await revise({ ...planOptions({ brief: wire.brief, llm, projectDir: dir }), instruction: 'make it funnier', scene: 's3' });
    expect(result.status).toBe('ok');
    expect(llm.calls.at(-1)?.request).toMatchObject({ stage: 'revise', label: 's3' });
    const after = JSON.parse(readFileSync(path.join(dir, 'storyboard.json'), 'utf8')) as { scenes: unknown[] };
    expect(after.scenes.filter((_, i) => i !== 2)).toEqual(original.scenes.filter((_, i) => i !== 2));
  });

  it('names the scene it cannot answer, so a mock made from a shorter storyboard fails loudly', async () => {
    const golden = goldenStoryboard('explainer-90s');
    const llm = createStoryboardMock({ ...golden, scenes: golden.scenes.slice(0, 2) }, view);
    await expect(
      llm.call({ stage: 'stage', label: 's5', system: [{ text: 'a', cache: null }], user: [{ text: 'b', cache: null }], jsonSchema: {}, model: 'm', effort: 'low', maxTokens: 1 }),
    ).rejects.toThrow(/no scene "s5".*2 scenes/);
  });
});

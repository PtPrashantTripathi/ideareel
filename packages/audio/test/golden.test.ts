import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { SR, UtteranceFactsSchema, parseAnchors } from '@ideareel/contracts';
import { FakeTts, prepareSpeech, synthesizeLineDetailed } from '../src/index.ts';
import { CountingEngine, narratorVoice, tempDirs } from './helpers.ts';

// The golden explainer storyboard (fixtures/golden/explainer-90s) is the shared input of every package; the audio stage must handle
// every one of its narrated lines: text prep, FakeTts synthesis, facts that satisfy the contract, and a fully cached second run.

interface GoldenLine {
  id: string;
  speaker: string;
  text: string;
}
interface Golden {
  scenes: { shots: { lines: GoldenLine[] }[] }[];
}

const goldenFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures', 'golden', 'explainer-90s', 'storyboard.json');
const golden = JSON.parse(readFileSync(goldenFile, 'utf8')) as Golden;
const lines = golden.scenes.flatMap((scene) => scene.shots.flatMap((shot) => shot.lines));

const dirs = tempDirs();
afterAll(() => dirs.cleanup());

describe('golden explainer storyboard', () => {
  it('has a realistic amount of narration', () => {
    const words = lines.reduce((n, line) => n + parseAnchors(line.text).words.length, 0);
    expect(lines.length).toBeGreaterThan(10);
    expect(words).toBeGreaterThan(150);
    expect(words).toBeLessThan(260);
  });

  it('prepares every line: clean text without markers, a spoken form, and the same words', () => {
    for (const line of lines) {
      const prepared = prepareSpeech(line.text);
      expect(prepared.clean, line.id).not.toContain('{#');
      expect(prepared.clean, line.id).toBe(parseAnchors(line.text).clean);
      expect(prepared.words, line.id).toEqual(parseAnchors(line.text).words);
      expect(prepared.spoken, line.id).not.toBe('');
      expect(prepared.spoken, line.id).not.toMatch(/\s{2,}|^\s|\s$/);
    }
  });

  it('synthesizes every line with FakeTts into valid facts, then serves a second run entirely from the cache', async () => {
    const cacheDir = dirs.make();
    const engine = new CountingEngine(new FakeTts());
    const voice = narratorVoice();
    const run = (): Promise<{ facts: Awaited<ReturnType<typeof synthesizeLineDetailed>>['facts']; cacheHit: boolean }[]> =>
      Promise.all(lines.map((line) => synthesizeLineDetailed({ engine, text: line.text, voice, seed: line.id, cacheDir })));

    const first = await run();
    expect(engine.calls).toBe(lines.length);
    expect(first.every((r) => !r.cacheHit)).toBe(true);
    let seconds = 0;
    first.forEach(({ facts }, i) => {
      const line = lines[i] as GoldenLine;
      expect(UtteranceFactsSchema.safeParse(facts).success, line.id).toBe(true);
      expect(facts.words.map((w) => w.i), line.id).toEqual(parseAnchors(line.text).words.map((_, k) => k));
      facts.words.forEach((w, k) => {
        expect(w.t1, line.id).toBeGreaterThanOrEqual(w.t0);
        expect(w.t1, line.id).toBeLessThanOrEqual(facts.samples);
        if (k > 0) expect(w.t0, line.id).toBeGreaterThanOrEqual((facts.words[k - 1] as { t1: number }).t1);
      });
      seconds += facts.samples / SR;
    });
    expect(seconds).toBeGreaterThan(40);
    expect(seconds).toBeLessThan(120);

    const second = await run();
    expect(engine.calls).toBe(lines.length); // no new engine calls
    expect(second.every((r) => r.cacheHit)).toBe(true);
    expect(second.map((r) => r.facts)).toEqual(first.map((r) => r.facts));
  });
});

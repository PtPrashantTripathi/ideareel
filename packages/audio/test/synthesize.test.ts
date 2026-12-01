import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SR, UtteranceFactsSchema, splitDisplayWords } from '@ideareel/contracts';
import {
  FakeTts,
  KokoroTts,
  PROCESSING_VERSION,
  peakDb,
  prepareSpeech,
  proportionalWordTimes,
  readF32,
  rmsDb,
  synthesizeLine,
  synthesizeLineDetailed,
  utteranceKey,
  type SynthRequest,
  type SynthResult,
  type TtsEngine,
} from '../src/index.ts';
import { writeFileAtomic, produceAtomic } from '../src/fsx.ts';
import { CountingEngine, narratorVoice, tempDirs } from './helpers.ts';

const dirs = tempDirs();
afterAll(() => dirs.cleanup());

const TEXT = 'The {#a1}bill goes to the {#a2}House, then the Senate.';
const voice = narratorVoice();

function listAll(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).sort() : [];
}

describe('FakeTts', () => {
  const req = (text: string, seed = 's1'): SynthRequest => ({ text, spoken: text, voice, seed });

  it('is deterministic: same request, identical samples and times', async () => {
    const fake = new FakeTts();
    const a = await fake.synthesize(req('The bill goes to the House.'));
    const b = await fake.synthesize(req('The bill goes to the House.'));
    expect(Array.from(a.pcm.subarray(0, 5000))).toEqual(Array.from(b.pcm.subarray(0, 5000)));
    expect(a.pcm).toEqual(b.pcm);
    expect(a.words).toEqual(b.words);
  });

  it('sounds different for a different seed or voice (so a stale cache hit would be audible in tests)', async () => {
    const fake = new FakeTts();
    const base = await fake.synthesize(req('hello world'));
    expect((await fake.synthesize(req('hello world', 's2'))).pcm).not.toEqual(base.pcm);
    const other = { ...voice, say: { voice: 'Daniel', rate: 175 } };
    expect((await fake.synthesize({ ...req('hello world'), voice: other })).pcm).not.toEqual(base.pcm);
  });

  it('times every display word proportionally to its characters, inside the pcm', async () => {
    const text = 'a considerably longer word, then short ones.';
    const { pcm, words, timing } = await new FakeTts().synthesize(req(text));
    expect(timing).toBe('proportional');
    expect(words).toHaveLength(splitDisplayWords(text).length);
    words.forEach((w, k) => {
      expect(w.i).toBe(k);
      expect(w.est).toBe(true);
      expect(w.t1).toBeGreaterThan(w.t0);
      expect(w.t1).toBeLessThanOrEqual(pcm.length);
      if (k > 0) expect(w.t0).toBeGreaterThanOrEqual((words[k - 1] as { t1: number }).t1);
    });
    const length = (k: number): number => (words[k] as { t1: number; t0: number }).t1 - (words[k] as { t0: number }).t0;
    expect(length(1)).toBeGreaterThan(length(0) * 5); // "considerably" (12) vs "a" (1)
  });

  it('puts a tone burst exactly where each word is, and silence before the first word', async () => {
    const { pcm, words } = await new FakeTts({ leadMs: 100, tailMs: 100 }).synthesize(req('one two'));
    const first = words[0] as { t0: number; t1: number };
    expect(first.t0).toBe(Math.round(0.1 * SR));
    expect(peakDb(pcm.subarray(0, first.t0))).toBe(-120);
    const mid = Math.round((first.t0 + first.t1) / 2);
    expect(peakDb(pcm.subarray(mid - 200, mid + 200))).toBeGreaterThan(-20);
  });

  it('has a fingerprint that changes with its options', () => {
    expect(new FakeTts().fingerprint()).toBe(new FakeTts().fingerprint());
    expect(new FakeTts({ msPerChar: 80 }).fingerprint()).not.toBe(new FakeTts().fingerprint());
  });
});

describe('proportionalWordTimes', () => {
  it('splits an interval by characters, carving pauses after punctuation', () => {
    const words = ['aa', 'bbbb,', 'cc.'];
    const times = proportionalWordTimes(words, 1000, 1000 + 1200);
    // weights: aa 2, bbbb 4 (+2 comma pause), cc 2 -> total 10 over 1200 samples = 120 each
    expect(times).toEqual([
      { i: 0, t0: 1000, t1: 1240, est: true },
      { i: 1, t0: 1240, t1: 1720, est: true },
      { i: 2, t0: 1960, t1: 2200, est: true },
    ]);
  });

  it('handles no words', () => {
    expect(proportionalWordTimes([], 0, 100)).toEqual([]);
  });
});

describe('synthesizeLine and the content-addressed cache', () => {
  it('returns schema-valid facts with a cached f32le file and trimmed, re-based word times', async () => {
    const cacheDir = dirs.make();
    const engine = new FakeTts();
    const facts = await synthesizeLine({ engine, text: TEXT, voice, seed: 'line-1', cacheDir });

    expect(UtteranceFactsSchema.safeParse(facts).success).toBe(true);
    expect(facts.timing).toBe('proportional');
    expect(path.isAbsolute(facts.pcm)).toBe(true);
    expect(facts.pcm).toBe(path.join(path.resolve(cacheDir), 'pcm', `${facts.key}.f32`));
    expect(statSync(facts.pcm).size).toBe(facts.samples * 4);
    const pcm = readF32(facts.pcm);
    expect(pcm).toHaveLength(facts.samples);

    // words: one per display word (markers stripped), monotone, inside the trimmed pcm
    const display = splitDisplayWords(prepareSpeech(TEXT).clean);
    expect(facts.words).toHaveLength(display.length);
    let previous = 0;
    for (const w of facts.words) {
      expect(w.t0).toBeGreaterThanOrEqual(previous);
      expect(w.t1).toBeGreaterThanOrEqual(w.t0);
      expect(w.t1).toBeLessThanOrEqual(facts.samples);
      previous = w.t0;
    }

    // the lead/tail silence of the raw synthesis is gone (keeping 10 ms each side), and the numbers are measurements of the trimmed file
    const raw = await engine.synthesize({ ...prepareSpeech(TEXT), text: prepareSpeech(TEXT).clean, voice, seed: 'line-1' });
    expect(facts.samples).toBeLessThan(raw.pcm.length - Math.round(0.2 * SR));
    expect(facts.peakDb).toBeCloseTo(peakDb(pcm), 2);
    expect(facts.rmsDb).toBeCloseTo(rmsDb(pcm, { gateDb: -50 }), 2);
    expect(facts.peakDb).toBeGreaterThan(-20);
    expect(facts.peakDb).toBeLessThan(-12);
    expect(facts.rmsDb).toBeLessThan(facts.peakDb);
    // trimmed audio starts and ends within 10 ms of the first/last loud sample
    expect(Math.abs(pcm[0] as number)).toBeLessThan(0.01);
    expect(facts.words[0]?.t0).toBeLessThan(Math.round(0.011 * SR) + 1);
  });

  it('a cache hit returns identical facts and never calls the engine', async () => {
    const cacheDir = dirs.make();
    const engine = new CountingEngine(new FakeTts());
    const first = await synthesizeLineDetailed({ engine, text: TEXT, voice, seed: 'line-1', cacheDir });
    expect(first.cacheHit).toBe(false);
    expect(engine.calls).toBe(1);

    const second = await synthesizeLineDetailed({ engine, text: TEXT, voice, seed: 'line-1', cacheDir });
    expect(second.cacheHit).toBe(true);
    expect(engine.calls).toBe(1); // still 1: the engine was not touched
    expect(second.facts).toEqual(first.facts);

    // synthesizeLine is the same call without the flag
    expect(await synthesizeLine({ engine, text: TEXT, voice, seed: 'line-1', cacheDir })).toEqual(first.facts);
    expect(engine.calls).toBe(1);
  });

  it('survives a new engine instance and a relative cacheDir spelling (same key, same file)', async () => {
    const cacheDir = dirs.make();
    const a = await synthesizeLine({ engine: new FakeTts(), text: TEXT, voice, seed: 'x', cacheDir });
    const counting = new CountingEngine(new FakeTts());
    const b = await synthesizeLine({ engine: counting, text: TEXT, voice, seed: 'x', cacheDir: path.join(cacheDir, '.', 'sub', '..') });
    expect(counting.calls).toBe(0);
    expect(b).toEqual(a);
  });

  it('anchor markers never reach the key: moving or removing {#aN} is a cache hit', async () => {
    const cacheDir = dirs.make();
    const engine = new CountingEngine(new FakeTts());
    const a = await synthesizeLine({ engine, text: 'The {#a1}bill goes {#a2}home.', voice, seed: 's', cacheDir });
    const b = await synthesizeLine({ engine, text: 'The bill {#a1}goes home.{#a2}', voice, seed: 's', cacheDir });
    expect(engine.calls).toBe(1);
    expect(b.key).toBe(a.key);
  });

  it('a different seed, voice preset, text, engine setting or lexicon is a different key (and re-synthesizes)', async () => {
    const cacheDir = dirs.make();
    const engine = new CountingEngine(new FakeTts());
    const base = { engine, text: 'We use SQL daily.', voice, seed: 's1', cacheDir };
    const keys = new Set<string>();
    const run = async (override: Partial<typeof base> & { lexicon?: Record<string, string> }): Promise<void> => {
      keys.add((await synthesizeLine({ ...base, ...override })).key);
    };
    await run({});
    await run({ seed: 's2' });
    await run({ voice: { ...voice, say: { voice: 'Daniel', rate: 175 } } });
    await run({ voice: { ...voice, say: { voice: 'Samantha', rate: 190 } } });
    await run({ voice: { ...voice, kokoro: { voice: 'af_sky', speed: 1 } } });
    await run({ text: 'We use SQL nightly.' });
    await run({ lexicon: { SQL: 'ess queue ell' } }); // changes what is spoken
    await run({ engine: new CountingEngine(new FakeTts({ msPerChar: 75 })) });
    expect(keys.size).toBe(8);
    expect(engine.calls).toBe(7); // the 8th variant used its own engine
  });

  it('a different display text with identical spoken text is still a different key (word indices differ)', () => {
    const base = { fingerprint: 'f', voice, seed: 's' };
    // "AI" and "A I" are both spoken "A I" but are one display word versus two
    expect(prepareSpeech('AI').spoken).toBe(prepareSpeech('A I').spoken);
    expect(utteranceKey({ ...base, text: 'AI', spoken: 'A I' })).not.toBe(utteranceKey({ ...base, text: 'A I', spoken: 'A I' }));
  });

  it('editing the voice gainDb alone keeps the key (gain is applied at mix time)', async () => {
    const cacheDir = dirs.make();
    const engine = new CountingEngine(new FakeTts());
    const a = await synthesizeLine({ engine, text: TEXT, voice, seed: 's', cacheDir });
    const b = await synthesizeLine({ engine, text: TEXT, voice: { ...voice, gainDb: 3 }, seed: 's', cacheDir });
    expect(b.key).toBe(a.key);
    expect(engine.calls).toBe(1);
  });

  it('the key follows the documented inputs and the processing version', () => {
    const k = utteranceKey({ fingerprint: 'f', voice, text: 'hi', spoken: 'hi', seed: 's' });
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(PROCESSING_VERSION).toBe('pcm/1');
    expect(utteranceKey({ fingerprint: 'g', voice, text: 'hi', spoken: 'hi', seed: 's' })).not.toBe(k);
  });

  it('editing one line of many re-synthesizes exactly that line', async () => {
    const cacheDir = dirs.make();
    const engine = new CountingEngine(new FakeTts());
    const lines = ['First line here.', 'Second line goes on.', 'Third and final line.'];
    const synthAll = (texts: string[]): Promise<unknown[]> => Promise.all(texts.map((text, i) => synthesizeLine({ engine, text, voice, seed: `l${i}`, cacheDir })));
    await synthAll(lines);
    expect(engine.calls).toBe(3);
    await synthAll(lines);
    expect(engine.calls).toBe(3);
    await synthAll([lines[0] as string, 'Second line was edited.', lines[2] as string]);
    expect(engine.calls).toBe(4);
  });

  it('writes atomically: no temp files left behind, only the .f32 and .json of the key', async () => {
    const cacheDir = dirs.make();
    const facts = await synthesizeLine({ engine: new FakeTts(), text: TEXT, voice, seed: 's', cacheDir });
    expect(listAll(cacheDir)).toEqual(['pcm', `pcm/${facts.key}.f32`, `pcm/${facts.key}.json`]);
  });

  it('an engine failure leaves nothing in the cache', async () => {
    const cacheDir = dirs.make();
    const broken: TtsEngine = { id: 'broken', fingerprint: () => 'broken/1', synthesize: () => Promise.reject(new Error('boom')) };
    await expect(synthesizeLine({ engine: broken, text: TEXT, voice, seed: 's', cacheDir })).rejects.toThrow('boom');
    expect(listAll(cacheDir)).toEqual([]);
  });

  it('treats a corrupt or truncated entry as a miss and repairs it', async () => {
    const cacheDir = dirs.make();
    const engine = new CountingEngine(new FakeTts());
    const first = await synthesizeLine({ engine, text: TEXT, voice, seed: 's', cacheDir });
    const jsonFile = first.pcm.replace(/\.f32$/, '.json');

    writeFileSync(first.pcm, readFileSync(first.pcm).subarray(0, 1000)); // truncated audio
    const second = await synthesizeLineDetailed({ engine, text: TEXT, voice, seed: 's', cacheDir });
    expect(second.cacheHit).toBe(false);
    expect(second.facts).toEqual(first);
    expect(statSync(first.pcm).size).toBe(first.samples * 4);

    writeFileSync(jsonFile, '{not json');
    expect((await synthesizeLineDetailed({ engine, text: TEXT, voice, seed: 's', cacheDir })).cacheHit).toBe(false);
    expect((await synthesizeLineDetailed({ engine, text: TEXT, voice, seed: 's', cacheDir })).cacheHit).toBe(true);
    expect(engine.calls).toBe(3);
  });

  it('parallel calls for one key all succeed and leave one valid entry', async () => {
    const cacheDir = dirs.make();
    const engine = new FakeTts();
    const results = await Promise.all(Array.from({ length: 6 }, () => synthesizeLine({ engine, text: TEXT, voice, seed: 's', cacheDir })));
    for (const r of results) expect(r).toEqual(results[0]);
    expect(listAll(cacheDir)).toEqual(['pcm', `pcm/${results[0]?.key}.f32`, `pcm/${results[0]?.key}.json`]);
    expect(statSync((results[0] as { pcm: string }).pcm).size).toBe((results[0] as { samples: number }).samples * 4);
  });

  it('rejects empty text and engines that return broken results', async () => {
    const cacheDir = dirs.make();
    const make = (result: SynthResult): TtsEngine => ({ id: 'bad', fingerprint: () => 'bad/1', synthesize: () => Promise.resolve(result) });
    const good = { words: [{ i: 0, t0: 0, t1: 10 }], timing: 'native' as const };
    await expect(synthesizeLine({ engine: new FakeTts(), text: '  {#a1} ', voice, seed: 's', cacheDir })).rejects.toThrow(/empty line/);
    await expect(synthesizeLine({ engine: make({ ...good, pcm: Float32Array.from([0.5, Number.NaN]) }), text: 'hi', voice, seed: 's', cacheDir })).rejects.toThrow(/NaN/);
    await expect(synthesizeLine({ engine: make({ ...good, pcm: new Float32Array(4800) }), text: 'hi', voice, seed: 's', cacheDir })).rejects.toThrow(/silence/);
    const loud = new Float32Array(4800).fill(0.3);
    await expect(synthesizeLine({ engine: make({ pcm: loud, timing: 'native', words: [{ i: 5, t0: 0, t1: 10 }] }), text: 'hi', voice, seed: 's', cacheDir })).rejects.toThrow(/invalid word time/);
    await expect(synthesizeLine({ engine: make({ pcm: loud, timing: 'native', words: [{ i: 0, t0: 10, t1: 5 }] }), text: 'hi', voice, seed: 's', cacheDir })).rejects.toThrow(/invalid word time/);
    expect(listAll(cacheDir)).toEqual([]);
  });

  it('keeps native timing and est flags from the engine and clamps times into the trimmed clip', async () => {
    const cacheDir = dirs.make();
    const pcm = new Float32Array(48_000);
    pcm.fill(0.3, 4800, 14_400); // speech from 100 ms to 300 ms
    const engine: TtsEngine = {
      id: 'native',
      fingerprint: () => 'native/1',
      synthesize: () =>
        Promise.resolve({
          pcm,
          timing: 'native',
          words: [
            { i: 0, t0: 100, t1: 6000 }, // starts before the speech
            { i: 1, t0: 6000, t1: 14_400, est: true },
          ],
        }),
    };
    const facts = await synthesizeLine({ engine, text: 'two words', voice, seed: 's', cacheDir });
    expect(facts.timing).toBe('native');
    expect(facts.samples).toBe(9600 + 2 * 480);
    // the trimmed clip starts 4320 samples into the original (speech at 4800, minus 480 kept)
    expect(facts.words).toEqual([
      { i: 0, t0: 0, t1: 1680 },
      { i: 1, t0: 1680, t1: 10_080, est: true },
    ]);
  });
});

describe('atomic writes', () => {
  it('writeFileAtomic creates directories and leaves no temp file', () => {
    const dir = dirs.make();
    const file = path.join(dir, 'a', 'b', 'out.bin');
    writeFileAtomic(file, 'hello');
    expect(readFileSync(file, 'utf8')).toBe('hello');
    expect(listAll(dir)).toEqual(['a', 'a/b', 'a/b/out.bin']);
  });

  it('a failed write does not leave a partial or temp file, and does not touch an existing target', async () => {
    const dir = dirs.make();
    const file = path.join(dir, 'master.wav');
    writeFileAtomic(file, 'old');
    await expect(
      produceAtomic(file, async (temp) => {
        writeFileSync(temp, 'half-written');
        throw new Error('encoder crashed');
      }),
    ).rejects.toThrow('encoder crashed');
    expect(readFileSync(file, 'utf8')).toBe('old');
    expect(listAll(dir)).toEqual(['master.wav']);
  });

  it('cannot be observed half-written: the target appears fully formed (rename failure cleans the temp)', async () => {
    const dir = dirs.make();
    const target = path.join(dir, 'blocked');
    mkdirSync(path.join(target, 'inside'), { recursive: true }); // a non-empty directory cannot be replaced by rename
    expect(() => writeFileAtomic(target, 'data')).toThrow();
    expect(listAll(dir)).toEqual(['blocked', 'blocked/inside']);
  });
});

describe('KokoroTts without a voice setup', () => {
  it('fails clearly until the voice setup exists', async () => {
    const kokoro = new KokoroTts({ home: dirs.make() }); // an empty home: no venv, so the engine must say how to set it up
    expect(kokoro.id).toBe('kokoro');
    await expect(kokoro.synthesize({ text: 'hi', spoken: 'hi', voice, seed: 's' })).rejects.toThrow(/ideareel setup voice/);
    await expect(synthesizeLine({ engine: kokoro, text: 'hi there', voice, seed: 's', cacheDir: dirs.make() })).rejects.toThrow(/ideareel setup voice/);
  });
});

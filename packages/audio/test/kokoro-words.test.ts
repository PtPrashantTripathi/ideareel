import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SR, splitDisplayWords, type WordTiming } from '@ideareel/contracts';
import {
  NATIVE_SHARE_MIN,
  alignSpokenToDisplay,
  locateTokens,
  mapKokoroWords,
  prepareSpeech,
  type KokoroWords,
  type WorkerSuccess,
  type WorkerToken,
} from '../src/index.ts';

// Golden tests of the Kokoro token -> display-word mapping, from recorded-style worker JSON (fixtures/audio/kokoro/*.json: built by
// make-fixtures.ts from the documented structure of Kokoro 0.9.4, to be replaced by real recordings after `ideareel setup voice`).

const FIXTURES = fileURLToPath(new URL('../../../fixtures/audio/kokoro/', import.meta.url));

interface Recorded {
  name: string;
  description: string;
  text: string;
  spoken: string;
  response: WorkerSuccess;
  expected: { timing: 'native' | 'proportional'; words: WordTiming[]; notes: string[] };
}

const recorded: Recorded[] = readdirSync(FIXTURES)
  .filter((file) => file.endsWith('.json'))
  .sort()
  .map((file) => ({ name: path.basename(file, '.json'), ...(JSON.parse(readFileSync(path.join(FIXTURES, file), 'utf8')) as Omit<Recorded, 'name'>) }));

const fixture = (name: string): Recorded => {
  const found = recorded.find((r) => r.name === name);
  if (!found) throw new Error(`missing fixture ${name}`);
  return found;
};

/** 48 kHz audio of the recorded length, loud everywhere (the whole file is speech). */
const pcmOf = (response: WorkerSuccess): Float32Array => new Float32Array(Math.round((response.samples / response.sr) * SR)).fill(0.3);

const run = (r: Recorded): KokoroWords => mapKokoroWords({ text: r.text, spoken: r.spoken, response: r.response, pcm: pcmOf(r.response) });
const samples = (seconds: number): number => Math.round(seconds * SR);
const token = (r: Recorded, text: string, nth = 0): WorkerToken => {
  const found = r.response.tokens.filter((t) => t.text === text)[nth];
  if (!found || found.start_ts === null || found.end_ts === null) throw new Error(`no timed token "${text}" in ${r.name}`);
  return found;
};
/** The word time a token alone would give. */
const spanOf = (first: WorkerToken, last: WorkerToken = first): { t0: number; t1: number } => ({
  t0: samples(first.start_ts as number),
  t1: samples(last.end_ts as number),
});

describe('recorded worker responses (golden)', () => {
  it('has the fixtures the design asks for', () => {
    expect(recorded.map((r) => r.name)).toEqual(
      expect.arrayContaining(['acronym', 'bad-durations', 'contractions', 'digits', 'hyphen', 'multi-chunk', 'short', 'simple', 'symbols', 'trailing-symbol', 'untimed-tail']),
    );
  });

  for (const r of recorded) {
    describe(r.name, () => {
      it('maps to exactly the recorded golden answer', () => {
        const result = run(r);
        expect({ timing: result.timing, words: result.words, notes: result.notes }).toEqual(r.expected);
      });

      it('gives every display word one time: integer, ordered, non-overlapping, inside the audio', () => {
        const { words } = run(r);
        const display = splitDisplayWords(r.text);
        expect(words.map((w) => w.i)).toEqual(display.map((_, i) => i));
        const length = pcmOf(r.response).length;
        let previousEnd = 0;
        for (const w of words) {
          expect(Number.isInteger(w.t0) && Number.isInteger(w.t1)).toBe(true);
          expect(w.t0).toBeGreaterThanOrEqual(previousEnd);
          expect(w.t1).toBeGreaterThanOrEqual(w.t0);
          expect(w.t1).toBeLessThanOrEqual(length);
          previousEnd = w.t1;
        }
      });
    });
  }
});

describe('token -> display word mapping', () => {
  it('times a plain line from its token spans; punctuation tokens do not stretch words', () => {
    const r = fixture('simple');
    const { words, timing, notes } = run(r);
    expect(timing).toBe('native');
    expect(notes).toEqual([]);
    expect(words).toHaveLength(6);
    expect(words[0]).toEqual({ i: 0, ...spanOf(token(r, 'The')) });
    // "House." ends where the word "House" ends, not where the "." token ends
    expect(words[5]).toEqual({ i: 5, ...spanOf(token(r, 'House')) });
    expect(words.every((w) => w.est === undefined)).toBe(true);
  });

  it('keeps a contraction as one word and does not let the comma token end "so,"', () => {
    const r = fixture('contractions');
    const { words } = run(r);
    expect(words[1]).toEqual({ i: 1, ...spanOf(token(r, "don't")) });
    expect(words[3]).toEqual({ i: 3, ...spanOf(token(r, 'so')) });
    expect(words[4]).toEqual({ i: 4, ...spanOf(token(r, "it's")) });
  });

  it('keeps a hyphenated word as one word', () => {
    const r = fixture('hyphen');
    expect(run(r).words[1]).toEqual({ i: 1, ...spanOf(token(r, 'state-of-the-art')) });
  });

  it('times digits and currency: the "$" token has no time, the word is the number', () => {
    const r = fixture('digits');
    const { words, timing } = run(r);
    expect(timing).toBe('native');
    expect(words[2]).toEqual({ i: 2, ...spanOf(token(r, '2026')) });
    expect(words[5]).toEqual({ i: 5, ...spanOf(token(r, '4.5')) }); // display word "$4.5"
    expect(words.every((w) => w.est === undefined)).toBe(true);
  });

  it('maps spelled-out acronyms (several spoken words) onto the one display word', () => {
    const r = fixture('acronym');
    const { words, timing } = run(r);
    expect(timing).toBe('native');
    expect(words).toHaveLength(5);
    expect(words[2]).toEqual({ i: 2, ...spanOf(token(r, 'S'), token(r, 'L')) }); // SQL
    expect(words[3]).toEqual({ i: 3, ...spanOf(token(r, 'A'), token(r, 'I')) }); // API
    expect(words[4]).toEqual({ i: 4, ...spanOf(token(r, 'now')) });
  });

  it('maps "50%" (spoken "50 percent") and estimates a symbol-only word between its neighbours', () => {
    const r = fixture('symbols');
    const { words } = run(r);
    expect(words[2]).toEqual({ i: 2, ...spanOf(token(r, '50'), token(r, 'percent')) });
    const dash = words[3] as WordTiming;
    expect(dash.est).toBe(true);
    expect(dash.t0).toBe(words[2]?.t1);
    expect(dash.t1).toBe(words[4]?.t0);
    expect(words[4]).toEqual({ i: 4, ...spanOf(token(r, 'fast')) });
  });

  it('estimates a symbol-only word at the end of the line inside the audio', () => {
    const r = fixture('trailing-symbol');
    const { words, timing } = run(r);
    expect(timing).toBe('native');
    const dash = words[3] as WordTiming;
    expect(dash.est).toBe(true);
    expect(dash.t0).toBe(words[2]?.t1);
    expect(dash.t1).toBeGreaterThan(dash.t0);
    expect(dash.t1).toBeLessThanOrEqual(pcmOf(r.response).length);
  });

  it('times a line shorter than three words natively', () => {
    const r = fixture('short');
    const { words, timing } = run(r);
    expect(timing).toBe('native');
    expect(words).toEqual([
      { i: 0, ...spanOf(token(r, 'Hello')) },
      { i: 1, ...spanOf(token(r, 'there')) },
    ]);
    const one = mapKokoroWords({
      text: 'Stop.',
      spoken: 'Stop.',
      response: {
        ...r.response,
        tokens: [
          { text: 'Stop', ws: '', start_ts: 0.05, end_ts: 0.4, phonemes: 'stˈɑp' },
          { text: '.', ws: '', start_ts: 0.4, end_ts: 0.6, phonemes: '.' },
        ],
      },
      pcm: pcmOf(r.response),
    });
    expect(one.timing).toBe('native');
    expect(one.words).toEqual([{ i: 0, t0: samples(0.05), t1: samples(0.4) }]);
  });

  it('continues token times across chunks (chunk offsets are already applied by the worker)', () => {
    const r = fixture('multi-chunk');
    const { words, timing } = run(r);
    expect(timing).toBe('native');
    expect(r.response.chunks).toHaveLength(2);
    expect(words[6]).toEqual({ i: 6, ...spanOf(token(r, 'Then')) });
    expect(words[6]?.t0).toBeGreaterThan((r.response.chunks[0] as { samples: number }).samples * (SR / r.response.sr));
  });
});

describe('fallback to proportional times', () => {
  it('uses proportional times when pred_dur does not match the phonemes, and says why', () => {
    const r = fixture('bad-durations');
    const { words, timing, notes } = run(r);
    expect(timing).toBe('proportional');
    expect(words.every((w) => w.est === true)).toBe(true);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/pred_dur has 25 entries for 24 phonemes, expected 26/);
    expect(words[0]?.t0).toBe(0);
    expect(words[words.length - 1]?.t1).toBe(pcmOf(r.response).length);
  });

  it('spreads proportional times over the speech interval, not the silence around it', () => {
    const r = fixture('bad-durations');
    const pcm = pcmOf(r.response);
    pcm.fill(0, 0, SR / 2); // half a second of leading silence
    const { words } = mapKokoroWords({ text: r.text, spoken: r.spoken, response: r.response, pcm });
    expect(words[0]?.t0).toBeGreaterThanOrEqual(SR / 2 - 1);
  });

  it('uses proportional times when too few words got token times', () => {
    const { timing, notes } = run(fixture('untimed-tail'));
    expect(timing).toBe('proportional');
    expect(notes[0]).toMatch(/only 3 of 6 words/);
  });

  it('uses proportional times when no token has a time, or the worker reported no chunks', () => {
    const r = fixture('simple');
    const untimed = r.response.tokens.map((t) => ({ ...t, start_ts: null, end_ts: null }));
    expect(mapKokoroWords({ text: r.text, spoken: r.spoken, response: { ...r.response, tokens: untimed }, pcm: pcmOf(r.response) }).notes[0]).toMatch(/no token has/);
    expect(mapKokoroWords({ text: r.text, spoken: r.spoken, response: { ...r.response, chunks: [] }, pcm: pcmOf(r.response) }).timing).toBe('proportional');
  });

  it('uses proportional times when token times run well past the end of the audio', () => {
    const r = fixture('simple');
    const long = { ...r.response, tokens: r.response.tokens.map((t) => ({ ...t, end_ts: t.end_ts === null ? null : t.end_ts + 3 })) };
    const result = mapKokoroWords({ text: r.text, spoken: r.spoken, response: long, pcm: pcmOf(r.response) });
    expect(result.timing).toBe('proportional');
    expect(result.notes[0]).toMatch(/run to/);
  });

  it('uses proportional times when fewer words were spoken than are displayed', () => {
    const r = fixture('simple');
    const result = mapKokoroWords({ text: r.text, spoken: 'The bill goes', response: r.response, pcm: pcmOf(r.response) });
    expect(result.timing).toBe('proportional');
    expect(result.notes[0]).toMatch(/3 spoken words cannot cover 6 display words/);
  });

  // 20 words, the last token untimed: exactly NATIVE_SHARE_MIN of the words are native, which is enough; two untimed is not.
  const twenty = (untimed: number): { text: string; response: WorkerSuccess } => {
    const text = Array.from({ length: 20 }, (_, i) => `word${i}`).join(' ');
    const tokens: WorkerToken[] = text.split(' ').map((w, i) => ({
      text: w,
      ws: i < 19 ? ' ' : '',
      start_ts: i >= 20 - untimed ? null : 0.05 + 0.25 * i,
      end_ts: i >= 20 - untimed ? null : 0.25 + 0.25 * i,
      phonemes: 'xxxx',
    }));
    const nPs = 20 * 4 + 19;
    return {
      text,
      response: {
        id: 'r1', ok: true, sr: 24000, samples: 24000 * 5.5, phonemes: '', pred_dur: Array.from({ length: nPs + 2 }, (_, i) => (i < 22 ? 3 : 2)), tokens, graphemes: text,
        chunks: [{ start: 0, samples: 24000 * 5.5, n_ps: nPs, n_dur: nPs + 2 }], rtf: 0.2,
      },
    };
  };

  it(`stays native at exactly ${NATIVE_SHARE_MIN * 100}% and interpolates the one untimed word`, () => {
    const { text, response } = twenty(1);
    const result = mapKokoroWords({ text, spoken: text, response, pcm: new Float32Array(5.5 * SR).fill(0.3) });
    expect(result.timing).toBe('native');
    const last = result.words[19] as WordTiming;
    expect(last.est).toBe(true);
    expect(last.t0).toBe(result.words[18]?.t1);
    expect(result.notes[0]).toMatch(/no Kokoro token for "word19"/);
    expect(result.words.slice(0, 19).every((w) => w.est === undefined)).toBe(true);
  });

  it('turns proportional below that', () => {
    const { text, response } = twenty(2);
    const result = mapKokoroWords({ text, spoken: text, response, pcm: new Float32Array(5.5 * SR).fill(0.3) });
    expect(result.timing).toBe('proportional');
    expect(result.words.every((w) => w.est === true)).toBe(true);
  });
});

describe('locateTokens', () => {
  const tokens = (...texts: string[]): WorkerToken[] => texts.map((text) => ({ text, ws: '', start_ts: null, end_ts: null, phonemes: null }));

  it('finds tokens in order, across spaces', () => {
    expect(locateTokens('The bill, then', tokens('The', 'bill', ',', 'then'))).toEqual([0, 4, 8, 10]);
  });

  it('matches through the typographic quotes and dashes misaki normalises', () => {
    expect(locateTokens('It’s “fine” — ok', tokens("It's", '"', 'fine', '"', '-', 'ok'))).toEqual([0, 5, 6, 10, 12, 14]);
  });

  it('skips a token that is not in the text and keeps locating the rest', () => {
    expect(locateTokens('one two three', tokens('one', 'zzz', 'three'))).toEqual([0, -1, 8]);
  });

  it('does not match inside a longer word when looking ahead', () => {
    // "a" occurs inside "banana" but must not be taken for the token "a" that follows the missing word
    expect(locateTokens('big banana x', tokens('big', 'gone', 'a'))).toEqual([0, -1, -1]);
  });
});

describe('alignSpokenToDisplay', () => {
  const split = (text: string): string[] => text.split(/\s+/);

  it('is the identity when counts match', () => {
    expect(alignSpokenToDisplay(split('a b c'), split('x y z'))).toEqual([0, 1, 2, 3]);
  });

  it('gives a spelled-out acronym all of its letters', () => {
    expect(alignSpokenToDisplay(split('Use the SQL now'), split('Use the S Q L now'))).toEqual([0, 1, 2, 5, 6]);
  });

  it('gives "50%" both "50" and "percent", and a lexicon respelling its extra word', () => {
    expect(alignSpokenToDisplay(split('rose 50% fast'), split('rose 50 percent fast'))).toEqual([0, 1, 3, 4]);
    expect(alignSpokenToDisplay(split('run Nginx today'), split('run engine x today'))).toEqual([0, 1, 3, 4]);
  });

  it('returns undefined when fewer words were spoken than displayed, or nothing is displayed', () => {
    expect(alignSpokenToDisplay(split('a b c'), split('a b'))).toBeUndefined();
    expect(alignSpokenToDisplay([], split('a'))).toBeUndefined();
  });

  it('aligns what prepareSpeech really produces for acronyms, symbols and plurals', () => {
    const { words, spoken } = prepareSpeech('Run ZXQ & APIs: 50% faster -> done');
    const groups = alignSpokenToDisplay(words, split(spoken));
    expect(groups).toBeDefined();
    const g = groups as number[];
    expect(g).toHaveLength(words.length + 1);
    expect(g[0]).toBe(0);
    expect(g[words.length]).toBe(split(spoken).length);
    for (let i = 0; i < words.length; i++) expect(g[i + 1]).toBeGreaterThan(g[i] as number);
    const spokenWords = split(spoken);
    const group = (display: string): string => {
      const i = words.indexOf(display);
      return spokenWords.slice(g[i] as number, g[i + 1] as number).join(' ');
    };
    expect(group('ZXQ')).toBe('Z X Q');
    expect(group('&')).toBe('and');
    expect(group('50%')).toBe('50 percent');
    expect(group('->')).toBe('to');
  });
});

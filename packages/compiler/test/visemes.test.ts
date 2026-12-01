import { ShapeSchema, type Cast, type Frame, type Shape } from '@ideareel/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildVisemes, unitsOfWord, type SpokenLine } from '../src/index.ts';

// The viseme builder: letters of the spoken words -> mouth shapes. Examples first (what a word looks like), then the properties every
// track must keep whatever the speech: first key [0, 'X'], strictly increasing frames, no repeated neighbours, a mouth that moves only
// while its own character speaks, the same answer every time.

const cast = (...ids: string[]): Cast[] => ids.map((id) => ({ id, name: id, role: 'actor', char: id === 'narr' ? 'none' : 'char.juno', variant: 'default', voice: 'voice.narrator_f' }));
const shapesOf = (text: string): Shape[] => unitsOfWord(text).map((u) => u.shape);
/** One line whose words sit one after the other, `gap` frames apart. */
const line = (speaker: string, from: number, words: [string, number][], gap = 1): SpokenLine => {
  let at = from;
  return {
    cast: speaker,
    from,
    words: words.map(([text, frames]) => {
      const start = at + gap;
      at = start + frames;
      return { text, from: start, to: at };
    }),
  };
};
const track = (lines: SpokenLine[], id = 'juno', lead = 1) => buildVisemes(cast(id), lines, lead)[id] as [Frame, Shape][];

describe('the mouth units of a word (letters as a cheap phoneme heuristic)', () => {
  it('opens wide for a, rounds for o and u, narrows for e and i', () => {
    expect(shapesOf('hat')).toEqual(['D']);
    expect(shapesOf('dog')).toEqual(['E']);
    expect(shapesOf('cup')).toEqual(['F', 'A']);
    expect(shapesOf('sit')).toEqual(['B']);
    expect(shapesOf('net')).toEqual(['B']);
  });

  it('presses the lips for m, b and p, tucks the lip for f and v, puckers for w', () => {
    expect(shapesOf('map')).toEqual(['A', 'D', 'A']);
    expect(shapesOf('bob')).toEqual(['A', 'E', 'A']);
    expect(shapesOf('five')).toEqual(['G', 'B', 'G']);
    expect(shapesOf('phone')).toEqual(['G', 'E']);
    expect(shapesOf('win')).toEqual(['F', 'B']);
  });

  it('reads vowel pairs as one shape: oo, ou and ow round, ee spreads, ai and ay open', () => {
    expect(shapesOf('moon')).toEqual(['A', 'F']);
    expect(shapesOf('seen')).toEqual(['B']);
    expect(shapesOf('play')).toEqual(['A', 'D']);
    expect(shapesOf('coat')).toEqual(['E']);
  });

  it('does not sound a silent final e', () => {
    expect(shapesOf('time')).toEqual(['B', 'A']);
    expect(shapesOf('the')).toEqual(['B']);
    expect(shapesOf('me')).toEqual(['A', 'B']); // the e of a one-syllable word is its vowel
  });

  it('dips the mouth between two syllables that open the same way, so a long word has a rhythm', () => {
    expect(shapesOf('banana')).toEqual(['A', 'D', 'B', 'D', 'B', 'D']);
    expect(shapesOf('papa')).toEqual(['A', 'D', 'A', 'D']);
  });

  it('is case, accent and punctuation blind; a digit opens the mouth like the vowel of its name; a symbol alone still moves it', () => {
    expect(shapesOf('Paradox!')).toEqual(shapesOf('paradox'));
    expect(shapesOf('café')).toEqual(shapesOf('cafe'));
    expect(shapesOf("don't")).toEqual(shapesOf('dont'));
    expect(shapesOf('75')).toEqual(['C', 'D']);
    expect(shapesOf('&')).toEqual(['C']);
    expect(shapesOf('hmm')).toEqual(['A']);
    expect(shapesOf('st')).toEqual(['B']);
  });
});

describe('buildVisemes: examples', () => {
  it('gives a track only to cast members with a character, starting closed', () => {
    const tracks = buildVisemes(cast('narr', 'juno'), []);
    expect(tracks).toEqual({ juno: [[0, 'X']] });
  });

  it('opens one frame before the word, rhythmically inside it, and closes when it ends', () => {
    // "map" sounds during frames 30-35: lips press (A), open wide (D), press again (A), then the mouth closes
    const keys = track([line('juno', 30, [['map', 6]], 0)]);
    expect(keys).toEqual([
      [0, 'X'],
      [29, 'A'], // the lead: the word starts at 30, the lips press at 29
      [30, 'D'],
      [34, 'A'],
      [35, 'X'], // the word ends at 36, the mouth is closed one frame earlier
    ]);
  });

  it('dips the mouth between the syllables of a longer word', () => {
    expect(track([line('juno', 30, [['paradox', 12]], 0)])).toEqual([
      [0, 'X'],
      [29, 'A'],
      [30, 'D'],
      [33, 'B'],
      [34, 'D'],
      [38, 'E'],
      [41, 'X'],
    ]);
  });

  it('closes between words that have a gap and stays open across words that touch', () => {
    const word = (text: string, from: number, to: number) => ({ text, from, to });
    const touching = track([{ cast: 'juno', from: 10, words: [word('big', 10, 14), word('dog', 14, 18)] }]);
    expect(touching).toEqual([[0, 'X'], [9, 'A'], [10, 'B'], [13, 'E'], [17, 'X']]);
    const apart = track([{ cast: 'juno', from: 10, words: [word('big', 10, 14), word('dog', 15, 19)] }]);
    expect(apart).toEqual([[0, 'X'], [9, 'A'], [10, 'B'], [13, 'X'], [14, 'E'], [18, 'X']]);
  });

  it('only reads the lines of its own speaker', () => {
    const tracks = buildVisemes(cast('juno', 'kai'), [line('juno', 20, [['hello', 8]]), line('kai', 60, [['world', 8]])]);
    const lastJuno = tracks.juno?.at(-1) as [Frame, Shape];
    expect(tracks.juno?.every(([f]) => f < 40)).toBe(true);
    expect(tracks.kai?.slice(1).every(([f]) => f >= 59)).toBe(true);
    expect(lastJuno[1]).toBe('X');
  });

  it('shifts every key by the lead, and a lead longer than the speech has been going leaves the mouth shut', () => {
    const lines = [line('juno', 2, [['hat', 4]], 0)];
    expect(track(lines, 'juno', 0)).toEqual([[0, 'X'], [2, 'D'], [6, 'X']]);
    expect(track(lines, 'juno', 1)).toEqual([[0, 'X'], [1, 'D'], [5, 'X']]);
    expect(track(lines, 'juno', 5)).toEqual([[0, 'X']]);
  });

  it('keeps one unit for a one-frame word and none for a word that the next one pushes out', () => {
    const one = track([line('juno', 20, [['a', 1]], 0)]);
    expect(one).toEqual([[0, 'X'], [19, 'D'], [20, 'X']]);
    const squeezed = track([{ cast: 'juno', from: 20, words: [{ text: 'big', from: 20, to: 21 }, { text: 'dog', from: 20, to: 24 }] }]);
    expect(squeezed).toEqual([[0, 'X'], [19, 'E'], [23, 'X']]);
  });

  it('is unchanged by the order of the cast or of the lines', () => {
    const lines = [line('kai', 90, [['bye', 6]]), line('juno', 20, [['hello', 8]]), line('kai', 50, [['yes', 5]])];
    const a = buildVisemes(cast('juno', 'kai'), lines);
    const b = buildVisemes(cast('kai', 'juno'), [...lines].reverse());
    expect(JSON.stringify(Object.entries(a).sort())).toBe(JSON.stringify(Object.entries(b).sort()));
  });
});

// ---------------------------------------------------------------- properties

const wordArb = fc
  .tuple(fc.array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')), { minLength: 1, maxLength: 9 }), fc.constantFrom('', '', ',', '.', '!', "'s"))
  .map(([letters, tail]) => letters.join('') + tail);

/** Lines in time order for two speakers: words of 2-14 frames, gaps of 0-6 frames inside a line, pauses of 1-40 frames between lines. */
const linesArb: fc.Arbitrary<SpokenLine[]> = fc
  .array(fc.record({ speaker: fc.constantFrom('juno', 'kai', 'narr'), words: fc.array(fc.tuple(wordArb, fc.integer({ min: 2, max: 14 }), fc.integer({ min: 0, max: 6 })), { minLength: 1, maxLength: 10 }), pause: fc.integer({ min: 1, max: 40 }) }), { maxLength: 12 })
  .map((specs) => {
    let at = 6;
    return specs.map((spec): SpokenLine => {
      const from = at;
      const words = spec.words.map(([text, frames, gap]) => {
        const start = at + gap;
        at = start + frames;
        return { text, from: start, to: at };
      });
      at += spec.pause;
      return { cast: spec.speaker, from, words };
    });
  });

const members = cast('narr', 'juno', 'kai');
const RUNS = { numRuns: 300 };

describe('buildVisemes: properties', () => {
  it('starts closed, with strictly increasing frames, only allowed shapes and no repeated neighbour', () => {
    fc.assert(
      fc.property(linesArb, fc.integer({ min: 0, max: 3 }), (lines, lead) => {
        for (const keys of Object.values(buildVisemes(members, lines, lead))) {
          expect(keys[0]).toEqual([0, 'X']);
          keys.forEach(([frame, shape], i) => {
            expect(Number.isInteger(frame) && frame >= 0).toBe(true);
            expect(ShapeSchema.safeParse(shape).success).toBe(true);
            if (i > 0) {
              expect(frame).toBeGreaterThan((keys[i - 1] as [Frame, Shape])[0]);
              expect(shape).not.toBe((keys[i - 1] as [Frame, Shape])[1]);
            }
          });
        }
      }),
      RUNS,
    );
  });

  it('gives tracks to the members with a character, and to nobody else', () => {
    fc.assert(
      fc.property(linesArb, (lines) => {
        expect(Object.keys(buildVisemes(members, lines)).sort()).toEqual(['juno', 'kai']);
      }),
      RUNS,
    );
  });

  it('moves a mouth only while its own character speaks: every non-X key sits inside one of their words, lead included', () => {
    fc.assert(
      fc.property(linesArb, fc.integer({ min: 0, max: 3 }), (lines, lead) => {
        const tracks = buildVisemes(members, lines, lead);
        for (const id of ['juno', 'kai']) {
          const words = lines.filter((l) => l.cast === id).flatMap((l) => l.words);
          for (const [frame, shape] of tracks[id] as [Frame, Shape][]) {
            if (shape === 'X') continue;
            expect(words.some((w) => frame >= w.from - lead && frame < w.to - lead), `${id} ${frame}${shape}`).toBe(true);
          }
        }
      }),
      RUNS,
    );
  });

  it('is closed when the character is silent: nothing but X before their first word, between their lines and after their last', () => {
    fc.assert(
      fc.property(linesArb, (lines) => {
        const tracks = buildVisemes(members, lines, 1);
        for (const id of ['juno', 'kai']) {
          const mine = lines.filter((l) => l.cast === id).flatMap((l) => l.words);
          const keys = tracks[id] as [Frame, Shape][];
          const shapeAt = (frame: Frame): Shape => (keys.filter(([f]) => f <= frame).at(-1) as [Frame, Shape])[1];
          const end = Math.max(0, ...lines.flatMap((l) => l.words.map((w) => w.to))) + 5;
          for (let frame = 0; frame < end; frame++) {
            const speaking = mine.some((w) => frame >= w.from - 1 && frame < w.to - 1);
            if (!speaking) expect(shapeAt(frame), `${id} frame ${frame}`).toBe('X');
          }
        }
      }),
      RUNS,
    );
  });

  it('opens the mouth during every word of two or more frames, so a speaking character is never frozen shut', () => {
    fc.assert(
      fc.property(linesArb, (lines) => {
        const tracks = buildVisemes(members, lines, 1);
        for (const id of ['juno', 'kai']) {
          const keys = tracks[id] as [Frame, Shape][];
          const shapeAt = (frame: Frame): Shape => (keys.filter(([f]) => f <= frame).at(-1) as [Frame, Shape])[1];
          for (const w of lines.filter((l) => l.cast === id).flatMap((l) => l.words)) {
            const open = Array.from({ length: w.to - w.from }, (_, k) => w.from - 1 + k).some((frame) => shapeAt(frame) !== 'X');
            expect(open, `${id} ${w.text} ${w.from}`).toBe(true);
          }
        }
      }),
      RUNS,
    );
  });

  it('keeps every open or round shape for at least two frames; only a closure (A, G) or a dip between syllables (B) may flash for one', () => {
    fc.assert(
      fc.property(linesArb, (lines) => {
        for (const keys of Object.values(buildVisemes(members, lines, 1))) {
          keys.forEach(([frame, shape], i) => {
            const next = keys[i + 1];
            if (!next || ['X', 'A', 'G', 'B'].includes(shape)) return;
            expect(next[0] - frame, `${frame}${shape}`).toBeGreaterThanOrEqual(2);
          });
        }
      }),
      RUNS,
    );
  });

  it('is deterministic and does not depend on the order of the lines or the cast', () => {
    fc.assert(
      fc.property(linesArb, (lines) => {
        const a = buildVisemes(members, lines, 1);
        expect(buildVisemes(members, structuredClone(lines), 1)).toEqual(a);
        const shuffled = [...lines].reverse();
        expect(buildVisemes([...members].reverse(), shuffled, 1)).toEqual(a);
      }),
      RUNS,
    );
  });
});

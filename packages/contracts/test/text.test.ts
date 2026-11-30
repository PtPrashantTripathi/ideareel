import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseAnchors, parseShotAnchors, splitDisplayWords } from '../src/index.ts';

describe('parseAnchors', () => {
  it('strips markers and records the word each one precedes', () => {
    const r = parseAnchors('The {#a1}bill goes to the {#a2}House');
    expect(r.errors).toEqual([]);
    expect(r.clean).toBe('The bill goes to the House');
    expect(r.words).toEqual(['The', 'bill', 'goes', 'to', 'the', 'House']);
    expect(r.anchors).toEqual([
      { id: 'a1', wordIndex: 1 },
      { id: 'a2', wordIndex: 5 },
    ]);
  });

  it('anchors a marker at the very start', () => {
    const r = parseAnchors('{#a1}Hello world');
    expect(r.anchors).toEqual([{ id: 'a1', wordIndex: 0 }]);
    expect(r.clean).toBe('Hello world');
  });

  it('treats a trailing marker as the end of the line', () => {
    const r = parseAnchors('All done {#a1}');
    expect(r.errors).toEqual([]);
    expect(r.words).toEqual(['All', 'done']);
    expect(r.anchors).toEqual([{ id: 'a1', wordIndex: 2 }]);
  });

  it('lets a marker stand alone before its word', () => {
    const r = parseAnchors('Look {#a1} here');
    expect(r.errors).toEqual([]);
    expect(r.anchors).toEqual([{ id: 'a1', wordIndex: 1 }]);
    expect(r.clean).toBe('Look here');
  });

  it('attaches stacked markers to the same word', () => {
    const r = parseAnchors('Wow {#a1}{#a2}this is big');
    expect(r.errors).toEqual([]);
    expect(r.anchors).toEqual([
      { id: 'a1', wordIndex: 1 },
      { id: 'a2', wordIndex: 1 },
    ]);
  });

  it('collapses whitespace so word indices are stable', () => {
    const r = parseAnchors('  one   {#a1}two \n three  ');
    expect(r.clean).toBe('one two three');
    expect(r.anchors).toEqual([{ id: 'a1', wordIndex: 1 }]);
  });

  it('handles empty and marker-only input', () => {
    expect(parseAnchors('')).toEqual({ clean: '', words: [], anchors: [], errors: [] });
    expect(parseAnchors('   ').words).toEqual([]);
    expect(parseAnchors('{#a1}').anchors).toEqual([{ id: 'a1', wordIndex: 0 }]);
  });

  it('keeps punctuation and unicode inside words', () => {
    const r = parseAnchors('Café, {#a1}naïve — right?');
    expect(r.words).toEqual(['Café,', 'naïve', '—', 'right?']);
    expect(r.anchors).toEqual([{ id: 'a1', wordIndex: 1 }]);
  });

  it('reports invalid, reserved and duplicate markers', () => {
    expect(parseAnchors('a {#a9}b').errors[0]).toMatch(/invalid anchor marker/);
    expect(parseAnchors('a {#start}b').errors[0]).toMatch(/invalid anchor marker/);
    expect(parseAnchors('a {#a1}b {#a1}c').errors[0]).toMatch(/duplicate anchor/);
  });

  it('reports a marker that is not immediately before a word', () => {
    const r = parseAnchors('foo{#a1}bar');
    expect(r.errors[0]).toMatch(/immediately before a word/);
    expect(r.clean).toBe('foobar');
    expect(parseAnchors('oops}').errors[0]).toMatch(/malformed/);
  });
});

describe('splitDisplayWords', () => {
  it('matches the words parseAnchors returns', () => {
    for (const text of ['one two  three', ' lead and trail ', '', 'single']) {
      expect(splitDisplayWords(parseAnchors(text).clean)).toEqual(parseAnchors(text).words);
    }
  });
});

describe('parseShotAnchors', () => {
  it('accepts anchors in reading order across lines', () => {
    const r = parseShotAnchors(['First {#a1}line', 'Second {#a2}line {#a3}ends']);
    expect(r.errors).toEqual([]);
    expect(r.lines).toHaveLength(2);
  });

  it('flags duplicates across lines and out-of-order ids', () => {
    expect(parseShotAnchors(['x {#a1}y', 'z {#a1}w']).errors[0]).toMatch(/more than once/);
    expect(parseShotAnchors(['x {#a2}y', 'z {#a1}w']).errors[0]).toMatch(/reading order/);
  });
});

describe('properties', () => {
  const word = fc.stringMatching(/^[A-Za-z0-9,.!?'-]{1,8}$/);
  const marker = fc.constantFrom('{#a1}', '{#a2}', '{#a3}', '{#a4}', '');
  const piece = fc.tuple(marker, word).map(([m, w]) => `${m}${w}`);

  it('never throws, and anchors always point inside [0, words.length]', () => {
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 12 }), fc.constantFrom(' ', '  ', ' \n '), (pieces, sep) => {
        const parsed = parseAnchors(pieces.join(sep));
        for (const a of parsed.anchors) {
          expect(a.wordIndex).toBeGreaterThanOrEqual(0);
          expect(a.wordIndex).toBeLessThanOrEqual(parsed.words.length);
        }
        expect(splitDisplayWords(parsed.clean)).toEqual(parsed.words);
      }),
    );
  });

  it('removing markers never changes the word list', () => {
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 12 }), (pieces) => {
        const withMarkers = parseAnchors(pieces.join(' '));
        const stripped = parseAnchors(pieces.map((p) => p.replace(/^\{#a\d\}/, '')).join(' '));
        expect(withMarkers.words).toEqual(stripped.words);
      }),
    );
  });
});

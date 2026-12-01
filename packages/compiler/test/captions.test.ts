import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_COMPILER_CONFIG, segmentCaptions, wrapBalanced, type CaptionWordIn } from '../src/index.ts';

const LANDSCAPE = { maxLines: 2, maxChars: 42 };
const PORTRAIT = { maxLines: 3, maxChars: 26 };
const cfg = DEFAULT_COMPILER_CONFIG.captions;

/** Words of `text` spread over frames: `per` frames each, starting at `start`, `gap` frames of silence between words. */
function words(text: string, start = 0, per = 6, cast = 'narr', line = 'l1', firstIndex = 0, gap = 0): CaptionWordIn[] {
  return text.split(' ').map((t, k) => ({ i: firstIndex + k, line, text: t, from: start + k * (per + gap), to: start + k * (per + gap) + per, cast }));
}

describe('wrapBalanced', () => {
  it('returns no lines for no words and one line for a short phrase', () => {
    expect(wrapBalanced([], 42)).toEqual([]);
    expect(wrapBalanced(['hello', 'world'], 42)).toEqual(['hello world']);
  });

  it('wraps greedily, then rebalances to the narrowest width that keeps the line count', () => {
    const w = 'I am going to the store today'.split(' ');
    // greedy at 20 would give "I am going to the" / "store today"
    expect(wrapBalanced(w, 20)).toEqual(['I am going to', 'the store today']);
  });

  it('never exceeds maxChars unless a single word is longer than it', () => {
    expect(wrapBalanced('aaaa bbbb cccc dddd'.split(' '), 9)).toEqual(['aaaa bbbb', 'cccc dddd']);
    expect(wrapBalanced(['short', 'extraordinarilylongword', 'x'], 10)).toEqual(['short', 'extraordinarilylongword', 'x']);
  });

  it('property: line count equals the greedy count and no line is wider than maxChars (words fit)', () => {
    const wordArb = fc.array(fc.constantFrom(...'abcdefgh'.split('')), { minLength: 1, maxLength: 10 }).map((c) => c.join(''));
    fc.assert(
      fc.property(fc.array(wordArb, { minLength: 1, maxLength: 30 }), fc.integer({ min: 10, max: 50 }), (ws, maxChars) => {
        const lines = wrapBalanced(ws, maxChars);
        expect(lines.join(' ')).toBe(ws.join(' '));
        for (const line of lines) expect(line.length).toBeLessThanOrEqual(maxChars);
        // greedy line count
        let count = 1;
        let cur = 0;
        for (const w of ws) {
          if (cur === 0) cur = w.length;
          else if (cur + 1 + w.length <= maxChars) cur += 1 + w.length;
          else {
            count++;
            cur = w.length;
          }
        }
        expect(lines.length).toBe(count);
      }),
      { numRuns: 100 },
    );
  });
});

describe('segmentCaptions', () => {
  it('puts a short sentence in one cue with pre-roll and post-roll', () => {
    const { cues } = segmentCaptions(words('Hello there my friend.', 30), LANDSCAPE, { endFrame: 500 });
    expect(cues).toHaveLength(1);
    expect(cues[0]).toMatchObject({ n: 1, from: 28, lines: ['Hello there my friend.'], w: [0, 3], cast: 'narr' });
    // 4 words x 6 frames from frame 30: the last word ends at 54 (+6 post-roll = 60), but 22 characters need
    // ceil(22 * 30 / 20) = 33 frames to read, so the cue is held until 28 + 33
    expect(cues[0]?.to).toBe(61);
  });

  it('breaks at a sentence end once the cue has two or more words', () => {
    const w = [...words('One two three.', 0), ...words('Four five six.', 18, 6, 'narr', 'l1', 3)];
    const { cues } = segmentCaptions(w, LANDSCAPE);
    expect(cues.map((c) => c.w)).toEqual([
      [0, 2],
      [3, 5],
    ]);
  });

  it('does not strand a one-word sentence in its own cue', () => {
    const w = [...words('Wow.', 0), ...words('That is great news.', 6, 6, 'narr', 'l1', 1)];
    const { cues } = segmentCaptions(w, LANDSCAPE);
    expect(cues).toHaveLength(1);
    expect(cues[0]?.w).toEqual([0, 4]);
  });

  it('never merges words of different speakers', () => {
    const w = [...words('Hello there', 0, 6, 'ann', 'a1'), ...words('Hi back', 12, 6, 'bob', 'b1', 2)];
    const { cues } = segmentCaptions(w, LANDSCAPE);
    expect(cues.map((c) => [c.w, c.cast])).toEqual([
      [[0, 1], 'ann'],
      [[2, 3], 'bob'],
    ]);
  });

  it('starts a new cue after a silence of 9 frames or more, and not after 8', () => {
    const a = words('one two', 0, 6);
    const b = words('three four', 12 + 9, 6, 'narr', 'l1', 2); // gap of exactly 9
    expect(segmentCaptions([...a, ...b], LANDSCAPE).cues.map((c) => c.w)).toEqual([
      [0, 1],
      [2, 3],
    ]);
    const close = words('three four', 12 + 8, 6, 'narr', 'l1', 2); // gap of 8
    expect(segmentCaptions([...a, ...close], LANDSCAPE).cues.map((c) => c.w)).toEqual([[0, 3]]);
  });

  it('splits an over-long sentence into the fewest cues, preferring a comma and never leaving an orphan', () => {
    const text = 'When the committee finishes its work, the bill moves to the full chamber for a vote by all members present.';
    const { cues } = segmentCaptions(words(text, 0, 5), LANDSCAPE);
    // 106 characters cannot fit 2 lines x 42: two cues, split at the comma (closest balanced break after , ; :)
    expect(cues).toHaveLength(2);
    expect(cues[0]?.lines.join(' ').endsWith('work,')).toBe(true);
    for (const cue of cues) expect(cue.w[1] - cue.w[0] + 1).toBeGreaterThan(1);
    expect(cues.map((c) => c.lines.join(' ')).join(' ')).toBe(text);
  });

  it('splits near the middle when there is no punctuation to prefer', () => {
    const text = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi';
    const { cues } = segmentCaptions(words(text, 0, 4), LANDSCAPE);
    const sizes = cues.map((c) => c.lines.join(' ').length);
    expect(cues.length).toBe(2);
    expect(Math.abs((sizes[0] as number) - (sizes[1] as number))).toBeLessThan(20);
  });

  it('segments for portrait with 3 lines of 26 characters', () => {
    const text = 'The idea itself can come from voters and advocacy groups or even the White House.';
    const { cues } = segmentCaptions(words(text, 0, 5), PORTRAIT);
    for (const cue of cues) {
      expect(cue.lines.length).toBeLessThanOrEqual(3);
      for (const line of cue.lines) expect(line.length).toBeLessThanOrEqual(26);
    }
    expect(cues.map((c) => c.lines.join(' ')).join(' ')).toBe(text);
  });

  it('starts a new cue when the words would span more than maxFrames', () => {
    const slow = words('one two three four five six', 0, 40); // 6 words over 240 frames, maxFrames 180
    const { cues } = segmentCaptions(slow, LANDSCAPE);
    expect(cues.length).toBeGreaterThan(1);
    for (const cue of cues) {
      const covered = slow.slice(cue.w[0], cue.w[1] + 1);
      expect((covered.at(-1) as CaptionWordIn).to - (covered[0] as CaptionWordIn).from).toBeLessThanOrEqual(cfg.maxFrames);
    }
  });

  it('keeps cues ordered and non-overlapping where padding would collide, and caps the last at endFrame', () => {
    const w = [...words('first cue here.', 0, 3, 'narr', 'a', 0), ...words('second cue now.', 10, 3, 'narr', 'a', 3)];
    const { cues } = segmentCaptions(w, LANDSCAPE, { endFrame: 25 });
    expect(cues).toHaveLength(2);
    expect(cues[0]?.to).toBeLessThanOrEqual(cues[1]?.from ?? 0);
    expect(cues[0]?.from).toBeLessThan(cues[0]?.to ?? 0);
    expect(cues[1]?.to).toBeLessThanOrEqual(25);
  });

  it('holds a cue long enough to read (20 characters per second) when there is room, else warns', () => {
    const roomy = segmentCaptions(words('abcdefgh abcdefgh abcdefgh abcdefgh', 0, 2), LANDSCAPE, { endFrame: 1000 });
    // 35 characters need ceil(35 * 30 / 20) = 53 frames
    expect(roomy.cues[0] ? roomy.cues[0].to - roomy.cues[0].from : 0).toBeGreaterThanOrEqual(53);
    expect(roomy.diags).toEqual([]);

    const tight = [...words('abcdefgh abcdefgh abcdefgh abcdefgh.', 0, 2, 'narr', 'a', 0), ...words('next words follow right away', 9, 1, 'narr', 'a', 4)];
    const r = segmentCaptions(tight, LANDSCAPE, { endFrame: 40, format: 'landscape' });
    expect(r.diags.some((d) => d.code === 'CAPTION_CPS' && d.ref?.startsWith('landscape.'))).toBe(true);
  });

  it('warns about a word wider than the caption line', () => {
    const r = segmentCaptions(words('supercalifragilisticexpialidocious', 0, 6), PORTRAIT, { endFrame: 200 });
    expect(r.cues).toHaveLength(1);
    expect(r.diags.map((d) => d.code)).toContain('CAPTION_WORD_TOO_LONG');
  });

  it('returns nothing for no words', () => {
    expect(segmentCaptions([], LANDSCAPE)).toEqual({ cues: [], diags: [] });
  });

  it('property: contiguous word coverage, ordered non-overlapping cues, limits respected', () => {
    const wordArb = fc.tuple(fc.array(fc.constantFrom(...'abcdefghij'.split('')), { minLength: 1, maxLength: 9 }), fc.constantFrom('', '', ',', '.', '?')).map(([c, p]) => c.join('') + p);
    const itemArb = fc.record({ text: wordArb, per: fc.integer({ min: 1, max: 12 }), gap: fc.integer({ min: 0, max: 14 }), cast: fc.constantFrom('a', 'a', 'b') });
    fc.assert(
      fc.property(fc.array(itemArb, { minLength: 1, maxLength: 60 }), fc.constantFrom(LANDSCAPE, PORTRAIT), (items, profile) => {
        let t = 3;
        const ws: CaptionWordIn[] = items.map((it, i) => {
          t += it.gap;
          const w: CaptionWordIn = { i, line: `l${it.cast}`, text: it.text, from: t, to: t + it.per, cast: it.cast };
          t += it.per;
          return w;
        });
        const { cues } = segmentCaptions(ws, profile, { endFrame: t + 40 });
        let next = 0;
        cues.forEach((cue, k) => {
          expect(cue.w[0]).toBe(next);
          next = cue.w[1] + 1;
          expect(cue.from).toBeLessThan(cue.to);
          expect(cue.to).toBeLessThanOrEqual(t + 40);
          if (cues[k + 1]) expect(cue.to).toBeLessThanOrEqual((cues[k + 1] as (typeof cues)[number]).from);
          expect(cue.lines.length).toBeLessThanOrEqual(profile.maxLines);
          for (const line of cue.lines) expect(line.length).toBeLessThanOrEqual(profile.maxChars);
          const covered = ws.slice(cue.w[0], cue.w[1] + 1);
          expect(new Set(covered.map((w) => w.cast)).size).toBe(1);
          expect(cue.lines.join(' ')).toBe(covered.map((w) => w.text).join(' '));
        });
        expect(next).toBe(ws.length);
      }),
      { numRuns: 120 },
    );
  });
});

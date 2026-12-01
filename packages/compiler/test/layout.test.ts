import type { ResolvedBeat } from '@ideareel/contracts';
import { describe, expect, it } from 'vitest';
import { DEFAULT_COMPILER_CONFIG, lineFramesOf, msToFramesCeil, prepareLine, sequenceShots, shotBounds, type PreparedLine, type ShotInput } from '../src/index.ts';
import { fakeFacts } from './helpers.ts';

const cfg = DEFAULT_COMPILER_CONFIG;

const TIMING = { leadIn: 9, min: 60, tail: 15, beatTail: 24 };

/** A line of exactly `frames` frames with no words (word timing is not needed for sequencing). */
const lineOf = (id: string, frames: number, pauseAfterMs: number): PreparedLine => ({ id, cast: 'narr', text: 'x', words: [], anchors: [], frames, samples: frames * 1600, pauseAfterMs });

const shot = (id: string, lines: PreparedLine[], extra: Partial<ShotInput> = {}): ShotInput => ({ id, lines, timing: TIMING, holdFrames: 0, dIn: 0, dOut: 0, sceneEnd: false, ...extra });

const noBeats = (): ResolvedBeat[] => [];

describe('frame helpers', () => {
  it('rounds pauses UP to whole frames and line lengths up to whole frames', () => {
    expect([0, 250, 500, 800, 1200].map(msToFramesCeil)).toEqual([0, 8, 15, 24, 36]);
    expect(msToFramesCeil(1)).toBe(1);
    expect(lineFramesOf(1600)).toBe(1);
    expect(lineFramesOf(1601)).toBe(2);
    expect(lineFramesOf(0)).toBe(1); // a line always has a visible extent
  });

  it('derives hold margins from the larger of cfg and the catalog template', () => {
    expect(shotBounds({ leadIn: 9, min: 120, tail: 15, beatTail: 24 }, 0, cfg)).toEqual({ holdIn: 9, holdOut: 15, minFrames: 120 });
    expect(shotBounds({ leadIn: 2, min: 20, tail: 3, beatTail: 0 }, 90, cfg)).toEqual({ holdIn: 6, holdOut: 6, minFrames: 90 }); // hold_ms is a minimum length
  });
});

describe('sequenceShots: lines inside a shot', () => {
  it('starts speech after the hold-in and lays lines back to back (pause 0) or after ceil(pause)', () => {
    const r = sequenceShots([shot('a', [lineOf('l1', 30, 0), lineOf('l2', 30, 500), lineOf('l3', 30, 800)])], cfg, noBeats);
    const p = r.shots[0]!;
    expect(p.lines.map((l) => [l.from, l.to])).toEqual([
      [9, 39], // leadIn 9
      [39, 69], // pause 0: continuous
      [84, 114], // 500 ms = 15 frames
    ]);
    expect([p.contentFrom, p.contentTo]).toEqual([9, 114]);
  });

  it('ends the last shot after its tail, or after the final tail if that is longer', () => {
    const r = sequenceShots([shot('a', [lineOf('l1', 100, 0)])], cfg, noBeats);
    expect(r.shots[0]?.end).toBe(9 + 100 + 30); // finalTailFrames 30 > template tail 15
  });

  it('grows a short shot to the template minimum', () => {
    const r = sequenceShots([shot('a', [lineOf('l1', 5, 0)])], cfg, noBeats);
    expect(r.shots[0]?.end).toBe(60);
  });

  it('grows a shot to hold_ms', () => {
    const r = sequenceShots([shot('a', [lineOf('l1', 5, 0)], { holdFrames: 90 })], cfg, noBeats);
    expect(r.shots[0]?.end).toBe(90);
  });

  it('holds beatTail frames after the last beat', () => {
    const late: ResolvedBeat = { frame: 70, act: 'reveal', target: 'item1', src: 'word' };
    const r = sequenceShots([shot('a', [lineOf('l1', 70, 0)])], cfg, () => [late]);
    expect(r.shots[0]?.end).toBe(Math.max(9 + 70 + 30, 70 + 24));
    const r2 = sequenceShots([shot('a', [lineOf('l1', 20, 0)], { timing: { ...TIMING, beatTail: 100 } })], cfg, () => [{ ...late, frame: 25 }]);
    expect(r2.shots[0]?.end).toBe(125);
  });
});

describe('sequenceShots: boundaries', () => {
  it('enforces holdOut + holdIn at a hard cut even when the authored pause is 0, and reports GAP_EXTENDED', () => {
    const r = sequenceShots([shot('a', [lineOf('a1', 40, 0)]), shot('b', [lineOf('b1', 40, 0)])], cfg, noBeats);
    const [a, b] = r.shots as [(typeof r.shots)[number], (typeof r.shots)[number]];
    // need = holdOut 15 + holdIn 9 = 24; the cut sits holdOut after the last word (no slack to centre)
    expect(a.end).toBe(a.contentTo + 15);
    expect(b.from).toBe(a.end);
    expect(b.lines[0]?.from).toBe(a.contentTo + 24);
    expect(r.diags).toEqual([expect.objectContaining({ level: 'info', code: 'GAP_EXTENDED', ref: 'a1' })]);
  });

  it('centres the cut in a longer silence and does not touch an authored gap that is already long enough', () => {
    const r = sequenceShots([shot('a', [lineOf('a1', 40, 1200)]), shot('b', [lineOf('b1', 40, 0)])], cfg, noBeats);
    const [a, b] = r.shots as [(typeof r.shots)[number], (typeof r.shots)[number]];
    // authored 36 frames, need 24: slack 12, half of it on each side of the cut
    expect(a.end).toBe(a.contentTo + 15 + 6);
    expect(b.lines[0]?.from).toBe(a.contentTo + 36);
    expect(b.lines[0]!.from - b.from).toBe(36 - 21);
    expect(r.diags).toEqual([]);
  });

  it('centres a transition window in the gap and keeps speech out of it', () => {
    const r = sequenceShots([shot('a', [lineOf('a1', 40, 800)], { dOut: 10 }), shot('b', [lineOf('b1', 40, 0)], { dIn: 10 })], cfg, noBeats);
    const [a, b] = r.shots as [(typeof r.shots)[number], (typeof r.shots)[number]];
    // need = holdOut 15 + d 10 + holdIn 9 = 34 > authored 24
    expect(a.end).toBe(a.contentTo + 15 + 10);
    expect(b.from).toBe(a.end - 10); // the next shot starts d frames before this one ends
    expect(b.lines[0]?.from).toBe(a.contentTo + 34);
    expect(b.contentFrom - (b.from + 10)).toBe(9);
    expect(r.diags.map((d) => d.code)).toEqual(['GAP_EXTENDED']);
  });

  it('splits the leftover silence evenly around the transition window', () => {
    const r = sequenceShots([shot('a', [lineOf('a1', 40, 1200)], { dOut: 10 }), shot('b', [lineOf('b1', 40, 0)], { dIn: 10 })], cfg, noBeats);
    const [a, b] = r.shots as [(typeof r.shots)[number], (typeof r.shots)[number]];
    // authored 36 frames, need 15 + 10 + 9 = 34: 2 frames of slack, 1 before the window and 1 after
    expect(b.from - a.contentTo).toBe(15 + 1); // hold-out plus half the slack, then the window starts
    expect(b.lines[0]!.from - a.end).toBe(9 + 1); // the window ends, then hold-in plus the other half
    expect(b.lines[0]!.from - a.contentTo).toBe(36);
    expect(r.diags).toEqual([]);
  });

  it('uses the default shot or scene gap for a shot without lines, silently', () => {
    const silent = shot('a', [], { holdFrames: 0 });
    const next = shot('b', [lineOf('b1', 40, 0)]);
    const inScene = sequenceShots([silent, next], cfg, noBeats);
    const crossScene = sequenceShots([{ ...silent, sceneEnd: true }, next], cfg, noBeats);
    // default gaps: 450 ms = 14 frames (shot), 700 ms = 21 frames (scene); both are below the 24 frames needed
    expect(inScene.diags).toEqual([]);
    expect(crossScene.diags).toEqual([]);
    expect(inScene.shots[0]?.contentTo).toBe(9 + (60 - 9 - 15)); // min 60 - holdIn - holdOut
  });

  it('makes a shot long enough for both of its overlaps', () => {
    const tinyTiming = { leadIn: 0, min: 1, tail: 0, beatTail: 0 };
    const r = sequenceShots(
      [shot('a', [lineOf('a1', 10, 0)], { timing: tinyTiming, dOut: 0 }), shot('b', [lineOf('b1', 2, 0)], { timing: tinyTiming, dIn: 14, dOut: 14 }), shot('c', [lineOf('c1', 10, 0)], { timing: tinyTiming, dIn: 14 })],
      cfg,
      noBeats,
    );
    const b = r.shots[1]!;
    expect(b.end - b.from).toBeGreaterThanOrEqual(14 + 14 + 1);
    expect(r.shots[2]?.from).toBe(b.end - 14);
  });

  it('never lets the next speech start before the previous shot has really ended (min length wins over the pause)', () => {
    const r = sequenceShots([shot('a', [lineOf('a1', 5, 0)]), shot('b', [lineOf('b1', 40, 0)])], cfg, noBeats);
    const [a, b] = r.shots as [(typeof r.shots)[number], (typeof r.shots)[number]];
    expect(a.end).toBe(60); // template minimum
    expect(b.lines[0]?.from).toBe(a.end + 9);
    expect(r.diags.map((d) => d.code)).toEqual(['GAP_EXTENDED']);
  });
});

describe('prepareLine', () => {
  const line = (text: string, pause = 250) => ({ id: 's1.1.1', speaker: 'narr', text, pause_after_ms: pause as 250 });

  it('times words from the facts: from = floor(t0/1600), to = max(from+1, ceil(t1/1600))', () => {
    const facts = { ...fakeFacts('ab cd'), words: [{ i: 0, t0: 1700, t1: 3300 }, { i: 1, t0: 3300, t1: 4000, est: true }], samples: 4000 };
    const diags: never[] = [];
    const p = prepareLine(line('ab cd'), facts, cfg, diags);
    expect(p.frames).toBe(3); // ceil(4000/1600)
    expect(p.words).toEqual([
      { text: 'ab', from: 1, to: 3, est: false },
      { text: 'cd', from: 2, to: 3, est: true },
    ]);
    expect(diags).toEqual([]);
  });

  it('keeps words inside the line even when the facts run past the audio', () => {
    const facts = { ...fakeFacts('ab cd'), words: [{ i: 0, t0: 0, t1: 5000 }, { i: 1, t0: 9000, t1: 99000 }], samples: 3200 };
    const p = prepareLine(line('ab cd'), facts, cfg, []);
    expect(p.frames).toBe(2);
    expect(p.words.every((w) => w.from >= 0 && w.to <= 2 && w.to > w.from)).toBe(true);
  });

  it('flags missing facts and estimates a length from the text', () => {
    const diags: { code: string }[] = [];
    const p = prepareLine(line('one two three'), undefined, cfg, diags as never);
    expect(diags.map((d) => d.code)).toEqual(['MISSING_FACTS']);
    expect(p.facts).toBeUndefined();
    expect(p.frames).toBe(lineFramesOf(Math.round(13 * cfg.missingFactsMsPerChar * 48)));
    expect(p.words.every((w) => w.est)).toBe(true);
  });

  it('flags facts that do not match the words and times them proportionally', () => {
    const diags: { code: string }[] = [];
    const facts = fakeFacts('only two');
    const p = prepareLine(line('now there are four words'), facts, cfg, diags as never);
    expect(diags.map((d) => d.code)).toEqual(['FACT_WORD_MISMATCH']);
    expect(p.words).toHaveLength(5);
    expect(p.words.every((w) => w.est)).toBe(true);
    expect(p.facts).toBe(facts); // the audio itself is fine, so the clip is still played
    expect(p.samples).toBe(facts.samples);
  });

  it('parses anchors out of the text and reports malformed markers', () => {
    const diags: { code: string }[] = [];
    const p = prepareLine(line('The {#a1}bill {#a1}goes'), fakeFacts('The bill goes'), cfg, diags as never);
    expect(p.text).toBe('The bill goes');
    expect(diags.map((d) => d.code)).toEqual(['ANCHOR_SYNTAX']);
  });
});

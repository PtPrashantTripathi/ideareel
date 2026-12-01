import { parseAnchors, type Beat, type ResolvedBeat } from '@ideareel/contracts';
import { describe, expect, it } from 'vitest';
import { resolveBeats, sortBeats, synthesizeReveals, type BeatLine } from '../src/index.ts';

/** One placed line: `perWord` frames per word from `from`, markers parsed from the text exactly like the compiler does. */
function line(id: string, text: string, from: number, perWord = 10): BeatLine {
  const parsed = parseAnchors(text);
  const words = parsed.words.map((_, k) => ({ from: from + k * perWord, to: from + (k + 1) * perWord }));
  return { id, from, to: from + parsed.words.length * perWord, words, anchors: parsed.anchors };
}

const LEAD: Record<string, number> = { reveal: 3, emphasize: 2, pose: 3, sfx: 0, camera: 0 };
const leadFrames = (act: string): number => LEAD[act] ?? 0;
const reveal = (at: Beat['at'], sync: 'lead' | 'on' | 'after', target = 'item1'): Beat => ({ at, sync, act: 'reveal', target });

const resolve = (beats: Beat[], lines: BeatLine[], contentFrom = 100, contentTo = 200) => resolveBeats({ shotId: 's1.1', beats, lines, contentFrom, contentTo, leadFrames });

describe('resolveBeats: word anchors', () => {
  // words: "The"(100-110) "bill"(110-120) "goes"(120-130) "to"(130-140) "the"(140-150) "House"(150-160)
  const lines = [line('s1.1.1', 'The {#a1}bill goes {#a2}to the {#a3}House', 100)];

  it('on = word start, lead = word start minus the catalog lead, after = word end', () => {
    const r = resolve([reveal('a1', 'on'), reveal('a1', 'lead', 'item2'), reveal('a1', 'after', 'item3')], lines);
    expect(r.diags).toEqual([]);
    expect(r.beats.map((b) => [b.target, b.frame, b.src])).toEqual([
      ['item2', 107, 'word'], // 110 - 3
      ['item1', 110, 'word'],
      ['item3', 120, 'word'],
    ]);
  });

  it('applies each act its own lead exactly once', () => {
    const r = resolve(
      [
        { at: 'a2', sync: 'lead', act: 'emphasize', target: 'title', style: 'pulse' },
        { at: 'a2', sync: 'lead', act: 'reveal', target: 'item1' },
        { at: 'a2', sync: 'lead', act: 'sfx', ref: 'sfx.pop' },
      ],
      lines,
    );
    expect(r.beats.map((b) => [b.act, b.frame])).toEqual([
      ['reveal', 127], // 130 - 3
      ['emphasize', 128], // 130 - 2
      ['sfx', 130], // lead 0
    ]);
  });

  it('records which line and word an anchor came from', () => {
    const r = resolve([reveal('a3', 'on')], lines);
    expect(r.beats[0]?.anchor).toEqual({ line: 's1.1.1', word: 5 });
  });

  it('ignores the est flag of the facts: an estimated word still resolves from its frames', () => {
    const est = line('s1.1.1', 'The {#a1}bill', 100);
    expect(resolve([reveal('a1', 'on')], [est]).beats[0]?.frame).toBe(110);
  });

  it('finds an anchor on any line of the shot', () => {
    const two = [line('s1.1.1', 'First line here', 100), line('s1.1.2', 'Second {#a1}line', 140)];
    const r = resolve([reveal('a1', 'on')], two, 100, 200);
    expect(r.beats[0]).toMatchObject({ frame: 150, anchor: { line: 's1.1.2', word: 1 } });
  });
});

describe('resolveBeats: trailing marker', () => {
  const lines = [line('s1.1.1', 'All done {#a1}', 100)]; // two words, line ends at 120

  it('means the end of the line for on and after', () => {
    expect(resolve([reveal('a1', 'on'), reveal('a1', 'after', 'item2')], lines, 100, 200).beats.map((b) => b.frame)).toEqual([120, 120]);
  });

  it('still subtracts the lead for sync: lead', () => {
    expect(resolve([reveal('a1', 'lead')], lines, 100, 200).beats[0]?.frame).toBe(117);
  });

  it('is clamped to the last spoken frame when the line ends the shot', () => {
    const r = resolve([reveal('a1', 'on')], lines, 100, 120);
    expect(r.beats[0]?.frame).toBe(119);
    expect(r.diags.map((d) => d.code)).toEqual(['ANCHOR_CLAMPED']);
  });
});

describe('resolveBeats: start, end and clamping', () => {
  const lines = [line('s1.1.1', '{#a1}Alpha beta {#a2}gamma', 100)]; // 100-130

  it('places start on the first spoken frame and end on the last, whatever the sync', () => {
    const r = resolve([reveal('start', 'lead'), reveal('end', 'after', 'item2')], lines, 100, 130);
    expect(r.diags).toEqual([]);
    expect(r.beats.map((b) => [b.frame, b.src, b.anchor])).toEqual([
      [100, 'start', undefined],
      [129, 'end', undefined],
    ]);
  });

  it('clamps a lead that would fire before the shot speaks, and says so', () => {
    const r = resolve([reveal('a1', 'lead')], lines, 100, 130); // 100 - 3 = 97 -> 100
    expect(r.beats[0]?.frame).toBe(100);
    expect(r.diags).toHaveLength(1);
    expect(r.diags[0]).toMatchObject({ level: 'info', code: 'ANCHOR_CLAMPED', ref: 's1.1.beats[0]' });
  });

  it('clamps a late anchor to contentTo - 1 (the window is half-open)', () => {
    const r = resolve([reveal('a2', 'after')], lines, 100, 125); // gamma ends at 130
    expect(r.beats[0]?.frame).toBe(124);
    expect(r.diags.map((d) => d.code)).toEqual(['ANCHOR_CLAMPED']);
  });

  it('does not report a clamp when the frame was already inside the window', () => {
    expect(resolve([reveal('a2', 'lead')], lines, 100, 130).diags).toEqual([]);
  });

  it('degrades a one-frame window to that frame', () => {
    const r = resolve([reveal('start', 'on'), reveal('end', 'on', 'item2')], lines, 100, 101);
    expect(r.beats.map((b) => b.frame)).toEqual([100, 100]);
  });
});

describe('resolveBeats: missing anchors and ordering', () => {
  const lines = [line('s1.1.1', 'Only {#a1}one marker here', 100)];

  it('puts a beat whose marker is not in the text at the shot start, with a warning', () => {
    const r = resolve([reveal('a5', 'on')], lines, 100, 200);
    expect(r.beats[0]).toMatchObject({ frame: 100, src: 'start' });
    expect(r.diags).toEqual([expect.objectContaining({ level: 'warn', code: 'ANCHOR_MISSING' })]);
  });

  it('keeps authored order for beats that land on the same frame, and sorts the rest by frame', () => {
    const r = resolve(
      [
        reveal('a1', 'on', 'item3'),
        reveal('start', 'on', 'item1'),
        reveal('a1', 'on', 'item2'),
        reveal('end', 'on', 'item4'),
      ],
      lines,
      100,
      200,
    );
    expect(r.beats.map((b) => [b.frame, b.target])).toEqual([
      [100, 'item1'],
      [110, 'item3'],
      [110, 'item2'],
      [199, 'item4'],
    ]);
  });

  it('maps every act onto the ResolvedBeat fields', () => {
    const l = [line('s1.1.1', '{#a1}Hello there', 100)];
    const beats: Beat[] = [
      { at: 'a1', sync: 'on', act: 'emphasize', target: 'title', style: 'shake' },
      { at: 'a1', sync: 'on', act: 'pose', who: 'juno', value: 'wave' },
      { at: 'a1', sync: 'on', act: 'expr', who: 'juno', value: 'happy' },
      { at: 'a1', sync: 'on', act: 'look', who: 'juno', value: 'left' },
      { at: 'a1', sync: 'on', act: 'emote', who: 'juno', value: 'laugh' },
      { at: 'a1', sync: 'on', act: 'point', who: 'juno', target: 'item2' },
      { at: 'a1', sync: 'on', act: 'sfx', ref: 'sfx.ding' },
      { at: 'a1', sync: 'on', act: 'camera', move: 'cam.drift', focus: 'item1' },
    ];
    const picked = resolve(beats, l).beats.map(({ frame, src, anchor, ...rest }) => ({ ...rest, frame, src, anchor }));
    expect(picked.map((b) => [b.act, b.target, b.who, b.value, b.style, b.ref])).toEqual([
      ['emphasize', 'title', undefined, undefined, 'shake', undefined],
      ['pose', undefined, 'juno', 'wave', undefined, undefined],
      ['expr', undefined, 'juno', 'happy', undefined, undefined],
      ['look', undefined, 'juno', 'left', undefined, undefined],
      ['emote', undefined, 'juno', 'laugh', undefined, undefined],
      ['point', 'item2', 'juno', undefined, undefined, undefined],
      ['sfx', undefined, undefined, undefined, undefined, 'sfx.ding'],
      ['camera', 'item1', undefined, undefined, undefined, 'cam.drift'], // the move id travels in `ref`, the focus in `target`
    ]);
  });
});

describe('sortBeats', () => {
  it('is stable', () => {
    const beats = [
      { frame: 5, id: 'a' },
      { frame: 3, id: 'b' },
      { frame: 5, id: 'c' },
      { frame: 3, id: 'd' },
    ];
    expect(sortBeats(beats).map((b) => b.id)).toEqual(['b', 'd', 'a', 'c']);
  });
});

describe('synthesizeReveals', () => {
  const base = { shotId: 's2.1', contentFrom: 100, contentTo: 220, minSpacing: 6 };
  const authored = (target: string, frame: number): ResolvedBeat => ({ frame, act: 'reveal', target, src: 'word' });

  it('spreads reveals for every ordinal target evenly over the spoken span, in ordinal order', () => {
    const r = synthesizeReveals({ ...base, groups: [['item1', 'item2', 'item3']], beats: [] });
    expect(r.beats).toEqual([
      { frame: 100, act: 'reveal', target: 'item1', src: 'spread' },
      { frame: 140, act: 'reveal', target: 'item2', src: 'spread' },
      { frame: 180, act: 'reveal', target: 'item3', src: 'spread' },
    ]);
    expect(r.diags.map((d) => d.code)).toEqual(['BEAT_SYNTHESIZED', 'BEAT_SYNTHESIZED', 'BEAT_SYNTHESIZED']);
    expect(r.diags.every((d) => d.level === 'info' && d.ref === 's2.1')).toBe(true);
  });

  it('only adds what is missing and never moves an authored reveal', () => {
    const r = synthesizeReveals({ ...base, groups: [['item1', 'item2', 'item3']], beats: [authored('item1', 130), authored('item3', 210)] });
    expect(r.beats).toEqual([{ frame: 140, act: 'reveal', target: 'item2', src: 'spread' }]);
  });

  it('treats a non-reveal beat on an item as no reveal', () => {
    const emphasis: ResolvedBeat = { frame: 150, act: 'emphasize', target: 'item1', style: 'pulse', src: 'word' };
    const r = synthesizeReveals({ ...base, groups: [['item1']], beats: [emphasis] });
    expect(r.beats).toHaveLength(1);
  });

  it('keeps synthesized reveals at least minSpacing apart even in a short span', () => {
    const r = synthesizeReveals({ ...base, contentTo: 125, groups: [['item1', 'item2', 'item3', 'item4', 'item5']], beats: [] });
    // an even spread would be 5 apart (100, 105, 110, 115, 120); bumped to 6 apart it just fits before the last spoken frame, 124
    expect(r.beats.map((b) => b.frame)).toEqual([100, 106, 112, 118, 124]);
    expect(r.diags.some((d) => d.code === 'BEAT_SPACING')).toBe(false);
  });

  it('warns when the speech is too short to keep the spacing', () => {
    const r = synthesizeReveals({ ...base, contentTo: 110, groups: [['item1', 'item2', 'item3']], beats: [] });
    expect(r.beats.map((b) => b.frame)).toEqual([100, 106, 109]);
    expect(r.diags.filter((d) => d.code === 'BEAT_SPACING')).toHaveLength(1);
  });

  it('handles several groups independently', () => {
    const r = synthesizeReveals({
      ...base,
      groups: [
        ['left1', 'left2'],
        ['right1', 'right2'],
      ],
      beats: [],
    });
    expect(r.beats.map((b) => [b.target, b.frame])).toEqual([
      ['left1', 100],
      ['left2', 160],
      ['right1', 100],
      ['right2', 160],
    ]);
  });

  it('returns nothing when every ordinal is revealed or there are none', () => {
    expect(synthesizeReveals({ ...base, groups: [], beats: [] })).toEqual({ beats: [], diags: [] });
    expect(synthesizeReveals({ ...base, groups: [['item1']], beats: [authored('item1', 120)] })).toEqual({ beats: [], diags: [] });
  });
});

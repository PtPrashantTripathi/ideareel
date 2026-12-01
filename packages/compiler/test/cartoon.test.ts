import { canonicalJson, ResolvedTimelineSchema, type Frame, type Shape } from '@ideareel/contracts';
import { describe, expect, it } from 'vitest';
import { compileTimeline } from '../src/index.ts';
import { catalog, factsFor, loadCartoon } from './helpers.ts';

// The cartoon golden (Alex and Sam arguing about the grandfather paradox) through the whole compiler: talking-head templates with
// actors, actor beats, and one viseme track per character.

const storyboard = loadCartoon();
const facts = factsFor(storyboard);
const { timeline, diags } = compileTimeline({ storyboard, facts, catalog });
const shots = timeline.scenes.flatMap((s) => s.shots);
const shotOf = (id: string) => shots.find((s) => s.id === id)!;

/** The shape on show at `frame`: the last key at or before it. */
const shapeAt = (keys: readonly [Frame, Shape][], frame: Frame): Shape => (keys.filter(([f]) => f <= frame).at(-1) as [Frame, Shape])[1];

describe('the cartoon golden', () => {
  it('compiles without errors into a timeline that parses, and recompiles byte for byte', () => {
    expect(diags.filter((d) => d.level === 'error')).toEqual([]);
    expect(ResolvedTimelineSchema.safeParse(JSON.parse(JSON.stringify(timeline))).success).toBe(true);
    expect(canonicalJson(compileTimeline({ storyboard: structuredClone(storyboard), facts, catalog }).timeline)).toBe(canonicalJson(timeline));
  });

  it('resolves every actor: slots, facing toward the middle, the pose and expression the storyboard states, the viewer as the gaze', () => {
    expect(shotOf('s2.1').actors).toEqual([
      { ref: 'alex', slot: 'left', view: 'front', facing: 'right', pose: 'pose.talk', expr: 'expr.happy', look: 'viewer' },
      { ref: 'sam', slot: 'right', view: 'front', facing: 'left', pose: 'pose.idle', expr: 'expr.neutral', look: 'viewer' },
    ]);
    expect(shotOf('s2.2').actors.map((a) => [a.ref, a.slot])).toEqual([['sam', 'center']]);
    expect(shotOf('s6.1').actors.map((a) => [a.ref, a.slot])).toEqual([['alex', 'host']]);
    expect(shots.filter((s) => s.actors.length === 0).map((s) => s.template)).toEqual(['tpl.title', 'tpl.callout', 'tpl.bullets', 'tpl.outro']);
  });

  it('keeps the actor beats with who and value, led by the catalog\'s lead frames, inside the spoken span', () => {
    const shot = shotOf('s2.1');
    const beats = shot.beats.filter((b) => b.who !== undefined);
    expect(beats.map((b) => [b.act, b.who, b.value])).toEqual([
      ['look', 'sam', 'left'],
      ['expr', 'alex', 'expr.thinking'],
      ['expr', 'sam', 'expr.smug'],
      ['emote', 'alex', 'emote.exclaim'],
    ]);
    for (const b of beats) {
      expect(b.frame).toBeGreaterThanOrEqual(shot.contentFrom);
      expect(b.frame).toBeLessThan(shot.contentTo);
    }
    const point = shotOf('s4.1').beats.find((b) => b.act === 'point');
    expect(point).toMatchObject({ who: 'alex', target: 'right' });
  });

  it('gives Alex and Sam a viseme track each and the voice-only narrator none', () => {
    expect(Object.keys(timeline.visemes).sort()).toEqual(['alex', 'sam']);
    for (const keys of Object.values(timeline.visemes)) {
      expect(keys[0]).toEqual([0, 'X']);
      expect(keys.length).toBeGreaterThan(40);
    }
  });

  it('moves a mouth only while its owner speaks: Alex\'s mouth is shut during Sam\'s lines and the narrator\'s', () => {
    const lines = shots.flatMap((s) => s.lines);
    for (const id of ['alex', 'sam'] as const) {
      const keys = timeline.visemes[id] as [Frame, Shape][];
      for (const line of lines.filter((l) => l.cast !== id)) {
        // the mouth of someone else's line: closed from its second frame on (the first may still hold the end of an earlier word)
        for (let frame = line.from + 2; frame < line.to - 1; frame++) expect(shapeAt(keys, frame), `${id} during ${line.id} at ${frame}`).toBe('X');
      }
      for (const line of lines.filter((l) => l.cast === id)) {
        expect(Array.from({ length: line.to - line.from }, (_, k) => shapeAt(keys, line.from + k)).some((s) => s !== 'X'), line.id).toBe(true);
      }
    }
  });

  it('puts the keys one frame ahead of the first word of a line', () => {
    const first = shotOf('s2.1').lines[0]!; // Alex: "Go back and stop your grandparents meeting."
    const keys = timeline.visemes.alex as [Frame, Shape][];
    const opening = keys.find(([f, s]) => f >= first.from - 3 && s !== 'X') as [Frame, Shape];
    expect(opening[0]).toBe(first.words[0]!.from - 1);
  });
});

describe('the narrator as a mascot', () => {
  it('gets a track too when the cast gives them a character', () => {
    const sb = structuredClone(storyboard);
    sb.cast[0]!.char = 'char.alex';
    const keys = compileTimeline({ storyboard: sb, facts: factsFor(sb), catalog }).timeline.visemes.narr as [Frame, Shape][];
    expect(keys.length).toBeGreaterThan(20);
    expect(timeline.visemes.narr).toBeUndefined(); // while the golden's narrator is voice only
  });
});

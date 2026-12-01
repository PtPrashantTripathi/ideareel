import type { ResolvedBeat, Shape } from '@ideareel/contracts';
import { describe, expect, it } from 'vitest';
import { BOIL_FRAMES, EXPRESSIONS, POSES, POSE_BLEND_FRAMES, RIG_H, RIG_W, blendPose, boilBucket, emotePrimitives, figureAt, figurePrimitives, jointsOf, mouthAt, noise, pencilEllipse, pencilPath, seedOf } from '../src/engine/rig.ts';

const actor = { ref: 'juno', pose: 'pose.idle', expr: 'expr.neutral', look: 'viewer', shades: false };
const beat = (b: Partial<ResolvedBeat> & Pick<ResolvedBeat, 'frame' | 'act'>): ResolvedBeat => ({ src: 'word', ...b });
const shot = (beats: ResolvedBeat[] = [], lines: { cast: string; from: number; to: number }[] = []) => ({ from: 100, beats, lines: lines.map((l, i) => ({ id: `l${i}`, text: '', words: [], ...l })) });

describe('the pencil line', () => {
  it('is a pure function: same inputs, same path; a new boil bucket, a new wobble', () => {
    const pts = [{ x: 0, y: 0 }, { x: 100, y: 40 }, { x: 160, y: 140 }];
    expect(pencilPath(pts, 3, 5)).toBe(pencilPath(pts, 3, 5));
    expect(pencilPath(pts, 3, 5)).not.toBe(pencilPath(pts, 3, 6));
    expect(pencilEllipse(50, 50, 20, 30, 1, 2)).toBe(pencilEllipse(50, 50, 20, 30, 1, 2));
    expect(pencilEllipse(50, 50, 20, 30, 1, 2)).toMatch(/^M.*Z$/);
  });

  it('holds a drawing for BOIL_FRAMES frames', () => {
    expect(boilBucket(0)).toBe(boilBucket(BOIL_FRAMES - 1));
    expect(boilBucket(BOIL_FRAMES)).toBe(boilBucket(0) + 1);
  });

  it('noise stays in [-1, 1)', () => {
    for (let i = 0; i < 500; i++) {
      const v = noise(i * 0.77, i % 9, i % 5);
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThan(1);
    }
  });

  it('draws nothing for a single point', () => {
    expect(pencilPath([{ x: 1, y: 1 }], 1, 1)).toBe('');
  });
});

describe('poses', () => {
  it('every pose and expression the catalog lists exists in the rig', () => {
    for (const id of ['pose.idle', 'pose.talk', 'pose.wave', 'pose.arms_up', 'pose.hips', 'pose.point', 'pose.think', 'pose.shrug']) expect(POSES[id], id).toBeDefined();
    for (const id of ['expr.neutral', 'expr.happy', 'expr.surprised', 'expr.sad', 'expr.thinking', 'expr.angry', 'expr.smug', 'expr.confused']) expect(EXPRESSIONS[id], id).toBeDefined();
  });

  it('blends linearly between two poses', () => {
    const a = POSES['pose.idle']!;
    const b = POSES['pose.arms_up']!;
    expect(blendPose(a, b, 0)).toEqual(a);
    expect(blendPose(a, b, 1)).toEqual(b);
    expect(blendPose(a, b, 0.5).right.upper).toBeCloseTo((a.right.upper + b.right.upper) / 2);
  });

  it('a pose beat changes the pose after a short blend, and the earlier pose is the one before it', () => {
    const s = shot([beat({ frame: 130, act: 'pose', who: 'juno', value: 'pose.arms_up' })]);
    const before = figureAt(actor, s, {}, 20); // abs 120: before the beat
    const mid = figureAt(actor, s, {}, 30 + 4); // 4 frames into the blend
    const after = figureAt(actor, s, {}, 30 + POSE_BLEND_FRAMES + 5);
    expect(before.pose.left.upper).toBeCloseTo(POSES['pose.idle']!.left.upper);
    expect(mid.pose.left.upper).toBeGreaterThan(before.pose.left.upper);
    expect(mid.pose.left.upper).toBeLessThan(POSES['pose.arms_up']!.left.upper);
    expect(after.pose.left.upper).toBeCloseTo(POSES['pose.arms_up']!.left.upper);
  });

  it('ignores beats about other actors', () => {
    const s = shot([beat({ frame: 110, act: 'pose', who: 'kai', value: 'pose.arms_up' })]);
    expect(figureAt(actor, s, {}, 50).pose.left.upper).toBeCloseTo(POSES['pose.idle']!.left.upper);
  });
});

describe('faces and mouths', () => {
  const keys: [number, Shape][] = [[0, 'X'], [120, 'C'], [124, 'A'], [130, 'X']];

  it('mouthAt holds each key until the next, X without a track', () => {
    expect(mouthAt(keys, 119)).toBe('X');
    expect(mouthAt(keys, 120)).toBe('C');
    expect(mouthAt(keys, 123)).toBe('C');
    expect(mouthAt(keys, 124)).toBe('A');
    expect(mouthAt(keys, 500)).toBe('X');
    expect(mouthAt(undefined, 10)).toBe('X');
    expect(mouthAt([], 10)).toBe('X');
  });

  it('only the speaker moves their mouth, and only while their line plays', () => {
    const s = shot([], [{ cast: 'juno', from: 110, to: 140 }]);
    const tracks = { juno: keys, kai: keys };
    expect(figureAt(actor, s, tracks, 21).mouth).toBe('C'); // abs 121
    expect(figureAt(actor, s, tracks, 25).mouth).toBe('A'); // abs 125
    expect(figureAt({ ...actor, ref: 'kai' }, s, tracks, 21).mouth).toBe('X'); // kai is not speaking
    expect(figureAt(actor, s, tracks, 45).mouth).toBe('X'); // the line is over
  });

  it('expression and look beats apply from their frame on', () => {
    const s = shot([beat({ frame: 120, act: 'expr', who: 'juno', value: 'expr.surprised' }), beat({ frame: 120, act: 'look', who: 'juno', value: 'left' })]);
    expect(figureAt(actor, s, {}, 10).expr).toBe(EXPRESSIONS['expr.neutral']);
    expect(figureAt(actor, s, {}, 25).expr).toBe(EXPRESSIONS['expr.surprised']);
    expect(figureAt(actor, s, {}, 25).look.x).toBeLessThan(0);
  });

  it('an emote shows for about two seconds then goes away', () => {
    const s = shot([beat({ frame: 120, act: 'emote', who: 'juno', value: 'emote.idea' })]);
    expect(figureAt(actor, s, {}, 19).emote).toBeNull();
    expect(figureAt(actor, s, {}, 30).emote).toBe('emote.idea');
    expect(figureAt(actor, s, {}, 90).emote).toBeNull();
  });
});

describe('geometry', () => {
  it('a full figure is a handful of paths, deterministic, inside the drawing box (emotes may poke above)', () => {
    const f = figureAt({ ...actor, shades: true }, shot(), {}, 12);
    const a = figurePrimitives(f);
    expect(a.length).toBeGreaterThan(15);
    expect(a.map((p) => p.d)).toEqual(figurePrimitives(f).map((p) => p.d));
    for (const p of a) {
      expect(p.d).toMatch(/^M/);
      const numbers = [...p.d.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
      expect(numbers.every(Number.isFinite)).toBe(true);
    }
    const j = jointsOf(f);
    for (const pt of [j.footL, j.footR, j.handL, j.handR, j.head]) {
      expect(pt.x).toBeGreaterThan(-40);
      expect(pt.x).toBeLessThan(RIG_W + 40);
      expect(pt.y).toBeLessThan(RIG_H);
    }
  });

  it('two actors never share a wobble', () => {
    expect(seedOf('juno')).not.toBe(seedOf('kai'));
  });

  it('shades add drawings; emotes draw only when active', () => {
    const plain = figurePrimitives(figureAt(actor, shot(), {}, 5)).length;
    expect(figurePrimitives(figureAt({ ...actor, shades: true }, shot(), {}, 5)).length).toBeGreaterThan(plain);
    expect(emotePrimitives(figureAt(actor, shot(), {}, 5))).toEqual([]);
    const s = shot([beat({ frame: 100, act: 'emote', who: 'juno', value: 'emote.question' })]);
    expect(emotePrimitives(figureAt(actor, s, {}, 12)).length).toBeGreaterThan(0);
  });
});

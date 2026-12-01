import { ResolvedTimelineSchema, type CaptionCue } from '@ideareel/contracts';
import { describe, expect, it } from 'vitest';
import { cameraAt, easeInOut } from '../src/engine/camera.ts';
import { activeCue, spokenWordIndex } from '../src/engine/captions.ts';
import { EMPHASIS_FRAMES, NO_FX, emphasisFx } from '../src/engine/fx.ts';
import { buildShotPlan } from '../src/engine/plan.ts';
import { assertSceneArithmetic, expectedSceneStarts, expectedTotalFrames, sceneArithmeticIssues } from '../src/engine/scenes.ts';
import { parseLayoutLine, reportLayout } from '../src/layout/report.ts';
import { sampleTimeline } from '../src/sample.ts';

const bulletsShot = () => sampleTimeline().scenes[1]!.shots[0]!;

describe('the sample timeline (Studio default props and renderer fixture)', () => {
  it('is a valid ResolvedTimeline with consistent scene arithmetic', () => {
    const t = sampleTimeline();
    expect(ResolvedTimelineSchema.safeParse(t).success).toBe(true);
    expect(() => assertSceneArithmetic(t)).not.toThrow();
    expect(t.totalFrames).toBe(240);
  });
});

describe('buildShotPlan', () => {
  it('turns absolute beat frames into shot-relative reveal frames, and records emphasis', () => {
    const shot = bulletsShot(); // starts at timeline frame 90
    const plan = buildShotPlan(shot);
    expect(plan.revealAt).toEqual({ item1: 34, item2: 70, item3: 108 });
    expect(plan.emphasis.item3).toEqual([{ frame: 116, style: 'pulse' }]);
  });

  it('does not hide non-ordinal targets that have no reveal beat (the title shows from the start)', () => {
    const plan = buildShotPlan(bulletsShot());
    expect(plan.revealAt.title).toBeUndefined();
  });

  it('never hides an ordinal target forever: a missing reveal shows it from frame 0', () => {
    const shot = structuredClone(bulletsShot());
    shot.beats = shot.beats.filter((b) => b.target !== 'item2');
    expect(buildShotPlan(shot).revealAt.item2).toBe(0);
  });

  it('keeps the earliest reveal if a target is revealed twice', () => {
    const shot = structuredClone(bulletsShot());
    shot.beats.push({ frame: 100, act: 'reveal', target: 'item1', src: 'word' });
    expect(buildShotPlan(shot).revealAt.item1).toBe(10);
  });

  it('is independent of the output format (it never sees one)', () => {
    expect(buildShotPlan(bulletsShot())).toEqual(buildShotPlan(structuredClone(bulletsShot())));
  });
});

describe('emphasisFx', () => {
  const plan = buildShotPlan(bulletsShot());
  it('is neutral before the emphasis starts and after a pulse has finished', () => {
    expect(emphasisFx(plan, 'item3', 100)).toEqual(NO_FX);
    expect(emphasisFx(plan, 'item3', 116 + EMPHASIS_FRAMES.pulse! + 1)).toEqual(NO_FX);
  });

  it('pulses up and back: scale peaks mid-way', () => {
    const mid = emphasisFx(plan, 'item3', 116 + 7);
    expect(mid.scale).toBeGreaterThan(1.05);
    expect(emphasisFx(plan, 'item3', 116).scale).toBeCloseTo(1, 5);
  });

  it('highlight fades in and out; underline stays once drawn; shake decays', () => {
    const mk = (style: string) => buildShotPlan({ ...bulletsShot(), beats: [{ frame: 100, act: 'emphasize', target: 'title', style, src: 'word' }] });
    const hl = mk('highlight');
    const length = EMPHASIS_FRAMES.highlight!;
    expect(emphasisFx(hl, 'title', 10 + length / 2).highlight).toBe(1);
    expect(emphasisFx(hl, 'title', 10 + length + 1).highlight).toBe(0);
    const ul = mk('underline');
    expect(emphasisFx(ul, 'title', 10 + 500).underline).toBe(1);
    const sh = mk('shake');
    expect(Math.abs(emphasisFx(sh, 'title', 10 + 2).shakeX)).toBeGreaterThan(0);
    expect(emphasisFx(sh, 'title', 10 + EMPHASIS_FRAMES.shake!).shakeX).toBe(0);
  });
});

describe('camera', () => {
  it('holds still for cam.hold and pushes in by the manifest zoom for cam.drift', () => {
    const hold = cameraAt({ zoom: 0, pan: 0 }, 1, 1920);
    expect(hold).toEqual({ scale: 1, translateX: -0 });
    const drift = cameraAt({ zoom: 0.03, pan: 0 }, 1, 1920);
    expect(drift.scale).toBeCloseTo(1.03, 6);
    expect(cameraAt({ zoom: 0.03, pan: 0 }, 0, 1920).scale).toBe(1);
  });

  it('eases in and out, monotonically, and clamps progress', () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
    let prev = -1;
    for (let i = 0; i <= 20; i++) {
      const v = easeInOut(i / 20);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
    expect(cameraAt({ zoom: 0.1, pan: 0.05 }, 5, 1000).scale).toBeCloseTo(1.1, 6);
    expect(cameraAt({ zoom: 0.1, pan: 0.05 }, -3, 1000).translateX).toBeCloseTo(0, 6);
  });
});

describe('captions', () => {
  const cues: CaptionCue[] = [
    { n: 1, from: 10, to: 20, lines: ['a b'], w: [0, 1], cast: 'narr' },
    { n: 2, from: 25, to: 40, lines: ['c d e'], w: [2, 4], cast: 'narr' },
  ];
  const words = [
    { i: 0, from: 10, to: 14 },
    { i: 1, from: 15, to: 19 },
    { i: 2, from: 25, to: 29 },
    { i: 3, from: 30, to: 34 },
    { i: 4, from: 35, to: 39 },
  ];

  it('finds the active cue with from inclusive and to exclusive', () => {
    expect(activeCue(cues, 9)).toBeNull();
    expect(activeCue(cues, 10)?.n).toBe(1);
    expect(activeCue(cues, 19)?.n).toBe(1);
    expect(activeCue(cues, 20)).toBeNull();
    expect(activeCue(cues, 22)).toBeNull();
    expect(activeCue(cues, 25)?.n).toBe(2);
    expect(activeCue(cues, 40)).toBeNull();
    expect(activeCue([], 5)).toBeNull();
  });

  it('tracks the word being spoken inside a cue', () => {
    const cue = cues[1]!;
    expect(spokenWordIndex(words, cue, 24)).toBe(-1); // before the cue's first word
    expect(spokenWordIndex(words, cue, 25)).toBe(2);
    expect(spokenWordIndex(words, cue, 31)).toBe(3);
    expect(spokenWordIndex(words, cue, 39)).toBe(4);
    expect(spokenWordIndex(words, cues[0]!, 16)).toBe(1); // stays inside its own cue's word range
  });
});

describe('scene arithmetic', () => {
  it('computes expected starts and total from durations and transitions', () => {
    const t = sampleTimeline();
    expect(expectedSceneStarts(t)).toEqual([0, 90]);
    expect(expectedTotalFrames(t)).toBe(240);
    expect(sceneArithmeticIssues(t)).toEqual([]);
  });

  it('rejects a wrong scene start, a wrong total, a shot outside its scene and an oversized transition', () => {
    const wrongStart = sampleTimeline();
    wrongStart.scenes[1]!.from = 100;
    expect(sceneArithmeticIssues(wrongStart).map((i) => i.message).join()).toContain('transition arithmetic says 90');

    const wrongTotal = sampleTimeline();
    wrongTotal.totalFrames = 250;
    expect(() => assertSceneArithmetic(wrongTotal)).toThrow(/totalFrames is 250/);

    const outside = sampleTimeline();
    outside.scenes[0]!.shots[0]!.frames = 400;
    expect(sceneArithmeticIssues(outside).map((i) => i.message).join()).toContain('outside its scene');

    const big = sampleTimeline();
    big.scenes[1]!.transitionIn = { id: 'tr.fade', frames: 140 };
    expect(sceneArithmeticIssues(big).map((i) => i.message).join()).toContain('longer than a neighbouring scene');

    const first = sampleTimeline();
    first.scenes[0]!.transitionIn = { id: 'tr.fade', frames: 10 };
    expect(sceneArithmeticIssues(first).map((i) => i.message).join()).toContain('first scene cannot have a transition');
  });
});

describe('layout reports', () => {
  it('round-trips an issue through the console line format', () => {
    const lines: string[] = [];
    const original = console.log;
    console.log = (line: string) => void lines.push(line);
    try {
      reportLayout({ code: 'overflow', shotId: 's1.1', format: 'portrait', slot: 'title', detail: 'too long' });
    } finally {
      console.log = original;
    }
    expect(parseLayoutLine(lines[0] ?? '')).toEqual({ code: 'overflow', shotId: 's1.1', format: 'portrait', slot: 'title', detail: 'too long' });
    expect(parseLayoutLine('some other log')).toBeNull();
    expect(parseLayoutLine('IDEAREEL_LAYOUT {not json')).toBeNull();
  });
});

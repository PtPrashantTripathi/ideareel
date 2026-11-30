import { describe, expect, it } from 'vitest';
import {
  BeatSchema,
  ResolvedTimelineSchema,
  StoryboardSchema,
  UtteranceFactsSchema,
  type ResolvedTimeline,
  type Storyboard,
} from '../src/index.ts';

const storyboard: Storyboard = {
  schema: 'ideareel.storyboard/1',
  meta: {
    title: 'How a bill becomes law',
    logline: 'From idea to statute in four steps.',
    style: 'explainer',
    music_mood: 'calm',
    palette: 'pal.paper',
    idea: 'how a bill becomes law',
    ask: 'how a bill becomes law, 90 seconds',
    target_seconds: 90,
    provenance: {
      promptVersion: 'test',
      model: 'mock',
      effort: 'high',
      catalogHash: 'x',
      schemaHash: 'y',
      costUsd: 0,
      createdAt: '2026-01-01T00:00:00Z',
    },
  },
  cast: [{ id: 'narr', name: 'Narrator', role: 'narrator', char: 'none', variant: 'default', voice: 'voice.narrator_f' }],
  scenes: [
    {
      id: 's1',
      kind: 'hook',
      takeaway: 'Laws start as ideas.',
      bg: 'bg.paper',
      energy: 'mid',
      transition_in: 'tr.cut',
      hint: { words: 40, seconds: 15 },
      locked: false,
      hash: 'h',
      shots: [
        {
          id: 's1.1',
          layout: { template: 'tpl.title', slots: { title: 'How a bill becomes law', subtitle: '' }, actors: [] },
          camera: { move: 'cam.hold', focus: 'full' },
          lines: [{ id: 's1.1.1', speaker: 'narr', text: 'Every law starts as {#a1}an idea.', pause_after_ms: 500 }],
          beats: [{ at: 'a1', sync: 'lead', act: 'reveal', target: 'title' }],
          hold_ms: 0,
        },
      ],
    },
  ],
};

describe('StoryboardSchema (skeleton)', () => {
  it('accepts a minimal valid storyboard', () => {
    expect(StoryboardSchema.safeParse(storyboard).success).toBe(true);
  });

  it('rejects malformed ids and out-of-vocabulary values', () => {
    const bad = structuredClone(storyboard);
    bad.scenes[0]!.bg = 'Bg Paper';
    expect(StoryboardSchema.safeParse(bad).success).toBe(false);

    const badPause = structuredClone(storyboard) as unknown as { scenes: { shots: { lines: { pause_after_ms: number }[] }[] }[] };
    badPause.scenes[0]!.shots[0]!.lines[0]!.pause_after_ms = 123;
    expect(StoryboardSchema.safeParse(badPause).success).toBe(false);
  });

  it('only allows anchors a1..a8, start and end in beats', () => {
    const ok = { at: 'end', sync: 'on', act: 'sfx', ref: 'sfx.pop' };
    expect(BeatSchema.safeParse(ok).success).toBe(true);
    expect(BeatSchema.safeParse({ ...ok, at: 'a9' }).success).toBe(false);
    expect(BeatSchema.safeParse({ ...ok, act: 'explode' }).success).toBe(false);
  });
});

describe('UtteranceFactsSchema', () => {
  it('accepts measured and proportional timing', () => {
    const facts = {
      key: 'k',
      pcm: '.ideareel/cache/pcm/k.f32',
      samples: 48_000,
      rmsDb: -20,
      peakDb: -3,
      words: [{ i: 0, t0: 0, t1: 24_000 }],
      timing: 'native',
    };
    expect(UtteranceFactsSchema.safeParse(facts).success).toBe(true);
    expect(UtteranceFactsSchema.safeParse({ ...facts, timing: 'guess' }).success).toBe(false);
  });
});

describe('ResolvedTimelineSchema (skeleton)', () => {
  const timeline: ResolvedTimeline = {
    schema: 'ideareel.timeline/1',
    key: 'k',
    seed: 'k',
    fps: 30,
    sr: 48000,
    totalFrames: 90,
    meta: { title: 't', palette: 'pal.paper', musicMood: 'calm' },
    cast: [{ id: 'narr', name: 'Narrator', char: 'none', variant: 'default', role: 'narrator' }],
    scenes: [
      {
        id: 's1',
        from: 0,
        frames: 90,
        bg: 'bg.paper',
        shots: [
          {
            id: 's1.1',
            from: 0,
            frames: 90,
            contentFrom: 6,
            contentTo: 84,
            template: 'tpl.title',
            text: { title: 'Hello' },
            data: {},
            actors: [],
            props: [],
            camera: { move: 'cam.hold', focus: 'full' },
            lines: [],
            beats: [{ frame: 12, act: 'reveal', target: 'title', src: 'word' }],
          },
        ],
      },
    ],
    visemes: { narr: [[0, 'X']] },
    captions: { words: [], cues: { landscape: [], portrait: [] } },
    audio: { totalSamples: 144_000, narration: [], music: [], duck: [[0, 0]], sfx: [], master: { lufs: -14, tp: -1.5 } },
    fit: { targetS: 3, actualS: 3, devPct: 0, status: 'ok', scenes: [], wpsByVoice: {} },
    diagnostics: [],
  };

  it('accepts a minimal valid timeline', () => {
    expect(ResolvedTimelineSchema.safeParse(timeline).success).toBe(true);
  });

  it('rejects fractional frames and a wrong frame rate', () => {
    const fractional = structuredClone(timeline);
    fractional.scenes[0]!.frames = 90.5;
    expect(ResolvedTimelineSchema.safeParse(fractional).success).toBe(false);
    expect(ResolvedTimelineSchema.safeParse({ ...timeline, fps: 24 }).success).toBe(false);
  });

  it('rejects a duck envelope above 0 dB', () => {
    const loud = structuredClone(timeline);
    loud.audio.duck = [[0, 3]];
    expect(ResolvedTimelineSchema.safeParse(loud).success).toBe(false);
  });
});

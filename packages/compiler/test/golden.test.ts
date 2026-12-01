import { canonicalJson, ResolvedTimelineSchema } from '@ideareel/contracts';
import { sha256 } from '@ideareel/contracts/node';
import { describe, expect, it } from 'vitest';
import { compileTimeline } from '../src/index.ts';
import { catalog, factsFor, loadGolden } from './helpers.ts';

const storyboard = loadGolden();
const facts = factsFor(storyboard);
const { timeline, diags } = compileTimeline({ storyboard, facts, catalog });

describe('golden explainer (6 scenes, fabricated facts, real catalog)', () => {
  it('produces a timeline that parses with ResolvedTimelineSchema', () => {
    const parsed = ResolvedTimelineSchema.safeParse(JSON.parse(JSON.stringify(timeline)));
    expect(parsed.error?.issues ?? []).toEqual([]);
    expect(parsed.success).toBe(true);
  });

  it('lasts between 60 and 180 seconds and reports its own fit', () => {
    const seconds = timeline.totalFrames / 30;
    expect(seconds).toBeGreaterThanOrEqual(60);
    expect(seconds).toBeLessThanOrEqual(180);
    expect(timeline.fit.actualS).toBe(seconds);
    expect(timeline.fit.targetS).toBe(90);
    expect(timeline.fit.scenes.map((s) => s.id)).toEqual(['s1', 's2', 's3', 's4', 's5', 's6']);
    expect(timeline.fit.scenes.reduce((n, s) => n + s.words, 0)).toBe(timeline.captions.words.length);
  });

  it('has no error diagnostics, and its diagnostics are the returned diags', () => {
    expect(diags.filter((d) => d.level === 'error')).toEqual([]);
    expect(timeline.diagnostics).toEqual(diags);
  });

  it('keeps the scene arithmetic the renderer asserts', () => {
    const transitions = timeline.scenes.map((s) => s.transitionIn?.frames ?? 0);
    expect(timeline.totalFrames).toBe(timeline.scenes.reduce((n, s) => n + s.frames, 0) - transitions.reduce((n, f) => n + f, 0));
    expect(timeline.scenes.map((s) => s.transitionIn?.id)).toEqual([undefined, 'tr.fade', undefined, 'tr.fade', undefined, 'tr.fade']);
    expect(timeline.audio.totalSamples).toBe(timeline.totalFrames * 1600);
  });

  it('plays the calm bed under the whole video, looping it, and ducks under speech', () => {
    expect(timeline.audio.music).toHaveLength(1);
    expect(timeline.audio.music[0]).toMatchObject({ asset: 'music.calm_1', file: 'audio/music.calm_1.wav', from: 0, to: timeline.totalFrames, loop: 'seamless', duck: true, fadeInFrames: 15 });
    expect(timeline.audio.duck[0]?.[0]).toBe(0);
    expect(timeline.audio.duck.at(-1)?.[0]).toBe(timeline.totalFrames);
    expect(timeline.audio.master).toEqual({ lufs: -14, tp: -1.5 });
  });

  it('reveals every bullet item and places a pop sfx under each reveal', () => {
    const reveals = timeline.scenes.flatMap((s) => s.shots.flatMap((sh) => sh.beats.filter((b) => b.act === 'reveal')));
    expect(reveals.length).toBeGreaterThanOrEqual(13);
    expect(timeline.audio.sfx.length).toBe(reveals.length);
    expect(new Set(timeline.audio.sfx.map((s) => s.asset))).toEqual(new Set(['sfx.pop']));
    expect(timeline.audio.sfx.every((s) => s.src === 'default' && s.file === 'audio/sfx.pop.wav')).toBe(true);
  });

  it('segments captions for both formats from one word list', () => {
    expect(timeline.captions.words.map((w) => w.i)).toEqual(timeline.captions.words.map((_, i) => i));
    expect(timeline.captions.cues.landscape.length).toBeGreaterThan(0);
    expect(timeline.captions.cues.portrait.length).toBeGreaterThan(timeline.captions.cues.landscape.length - 1);
  });

  it('is byte-identical when compiled again', () => {
    const again = compileTimeline({ storyboard: structuredClone(storyboard), facts: structuredClone(facts), catalog });
    expect(canonicalJson(again.timeline)).toBe(canonicalJson(timeline));
  });

  it('matches the golden snapshot', () => {
    const { key, seed, ...rest } = timeline;
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(seed).toBe(key.slice(0, 12));
    // everything except the key (which folds in the catalog hash and so moves whenever any asset does)
    const digest = sha256(canonicalJson(rest));
    const summary = {
      totalFrames: timeline.totalFrames,
      fit: timeline.fit,
      scenes: timeline.scenes.map((s) => ({
        id: s.id,
        from: s.from,
        frames: s.frames,
        transitionIn: s.transitionIn ?? null,
        shots: s.shots.map((sh) => ({
          id: sh.id,
          from: sh.from,
          frames: sh.frames,
          contentFrom: sh.contentFrom,
          contentTo: sh.contentTo,
          lines: sh.lines.map((l) => [l.id, l.from, l.to]),
          beats: sh.beats.map((b) => [b.frame, b.act, b.target ?? b.ref ?? '', b.src]),
        })),
      })),
      narrationOffsets: timeline.audio.narration.map((n) => [n.line, n.offset, n.length, n.gainDb]),
      duck: timeline.audio.duck,
      sfx: timeline.audio.sfx.map((s) => [s.asset, s.offset]),
      music: timeline.audio.music,
      cueCounts: { landscape: timeline.captions.cues.landscape.length, portrait: timeline.captions.cues.portrait.length },
      landscapeCues: timeline.captions.cues.landscape.slice(0, 6),
      portraitCues: timeline.captions.cues.portrait.slice(0, 6),
      diagnosticCodes: Object.entries(
        timeline.diagnostics.reduce<Record<string, number>>((acc, d) => ({ ...acc, [d.code]: (acc[d.code] ?? 0) + 1 }), {}),
      ),
      digest,
    };
    expect(summary).toMatchSnapshot();
  });
});

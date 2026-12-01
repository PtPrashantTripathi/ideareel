import { canonicalJson, parseAnchors, parseShotAnchors, ResolvedTimelineSchema, SPF, type ResolvedShot, type ResolvedTimeline, type Storyboard } from '@ideareel/contracts';
import { hasErrors, validateStoryboard } from '@ideareel/contracts/validate';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { compileTimeline, DEFAULT_COMPILER_CONFIG, duckAt, msToFramesCeil } from '../src/index.ts';
import { factsOptionsArb, storyboardArb } from './generators.ts';
import { allLines, catalog, factsFor, type FakeFactsOptions } from './helpers.ts';

// Properties over random valid storyboards compiled with FakeTts-style facts (docs/design/04 "COMPILER PROPERTIES").

const RUNS = { numRuns: 80 };
const cfg = DEFAULT_COMPILER_CONFIG;

interface Compiled {
  sb: Storyboard;
  tl: ResolvedTimeline;
  diags: ReturnType<typeof compileTimeline>['diags'];
  options: FakeFactsOptions;
}
const compile = (sb: Storyboard, options: FakeFactsOptions = {}): Compiled => {
  const { timeline, diags } = compileTimeline({ storyboard: sb, facts: factsFor(sb, options), catalog });
  return { sb, tl: timeline, diags, options };
};

/** Runs `check` for every random storyboard (with random fact levels). */
const forAll = (check: (c: Compiled) => void): void =>
  fc.assert(
    fc.property(storyboardArb, factsOptionsArb, (sb, options) => {
      check(compile(sb, options));
    }),
    RUNS,
  );

const shotsOf = (tl: ResolvedTimeline): ResolvedShot[] => tl.scenes.flatMap((s) => s.shots);
const linesOf = (tl: ResolvedTimeline) => shotsOf(tl).flatMap((s) => s.lines);

describe('generator sanity', () => {
  it('produces storyboards that pass every validator layer without errors', () => {
    fc.assert(
      fc.property(storyboardArb, (sb) => {
        const r = validateStoryboard(sb, catalog);
        expect(r.diags.filter((d) => d.level === 'error')).toEqual([]);
        expect(hasErrors(r.diags)).toBe(false);
      }),
      RUNS,
    );
  });
});

describe('compileTimeline properties', () => {
  it('parses with ResolvedTimelineSchema and has no error diagnostics', () => {
    forAll(({ tl, diags }) => {
      const parsed = ResolvedTimelineSchema.safeParse(JSON.parse(JSON.stringify(tl)));
      expect(parsed.error?.issues ?? []).toEqual([]);
      expect(diags.filter((d) => d.level === 'error')).toEqual([]);
      expect(tl.diagnostics).toEqual(diags);
    });
  });

  it('uses integers for every frame and sample, and 1600-aligned narration', () => {
    forAll(({ tl }) => {
      const ints: number[] = [tl.totalFrames, tl.audio.totalSamples];
      for (const scene of tl.scenes) {
        ints.push(scene.from, scene.frames, scene.transitionIn?.frames ?? 0);
        for (const shot of scene.shots) {
          ints.push(shot.from, shot.frames, shot.contentFrom, shot.contentTo, ...shot.beats.map((b) => b.frame));
          for (const line of shot.lines) ints.push(line.from, line.to, ...line.words.flatMap((w) => [w.i, w.from, w.to]));
        }
      }
      for (const n of tl.audio.narration) ints.push(n.offset, n.length);
      for (const s of tl.audio.sfx) ints.push(s.offset);
      for (const [f] of tl.audio.duck) ints.push(f);
      for (const cue of [...tl.captions.cues.landscape, ...tl.captions.cues.portrait]) ints.push(cue.n, cue.from, cue.to, ...cue.w);
      for (const w of tl.captions.words) ints.push(w.i, w.from, w.to);
      expect(ints.every((n) => Number.isInteger(n) && n >= 0)).toBe(true);
      expect(tl.audio.narration.every((n) => n.offset % SPF === 0)).toBe(true);
      expect(tl.audio.totalSamples).toBe(tl.totalFrames * SPF);
    });
  });

  it('starts at frame 0 and tiles shots and scenes; totalFrames = sum(scene.frames) - sum(transition frames)', () => {
    forAll(({ tl }) => {
      expect(tl.scenes[0]?.shots[0]?.from).toBe(0);
      let sceneEnd = 0;
      tl.scenes.forEach((scene, k) => {
        const d = scene.transitionIn?.frames ?? 0;
        expect(scene.from).toBe(k === 0 ? 0 : sceneEnd - d);
        expect(scene.shots[0]?.from).toBe(scene.from);
        scene.shots.forEach((shot, i) => {
          const prev = scene.shots[i - 1];
          if (prev) expect(shot.from).toBe(prev.from + prev.frames); // shots inside a scene are hard cuts
        });
        const last = scene.shots[scene.shots.length - 1] as ResolvedShot;
        expect(scene.frames).toBe(last.from + last.frames - scene.from);
        sceneEnd = scene.from + scene.frames;
      });
      expect(tl.totalFrames).toBe(sceneEnd);
      const transitions = tl.scenes.reduce((n, s) => n + (s.transitionIn?.frames ?? 0), 0);
      expect(tl.totalFrames).toBe(tl.scenes.reduce((n, s) => n + s.frames, 0) - transitions);
      // scene i starts at sum(prior frames) - sum(transitions up to and including i)
      let acc = 0;
      let tr = 0;
      for (const scene of tl.scenes) {
        tr += scene.transitionIn?.frames ?? 0;
        expect(scene.from).toBe(acc - tr);
        acc += scene.frames;
      }
    });
  });

  it('gives every shot at least max(template min, hold_ms, d_in + d_out + 1) frames', () => {
    forAll(({ sb, tl }) => {
      const source = sb.scenes.flatMap((scene) => scene.shots);
      tl.scenes.forEach((scene, k) => {
        scene.shots.forEach((shot, i) => {
          const src = source.find((s) => s.id === shot.id) as (typeof source)[number];
          const dIn = i === 0 ? (scene.transitionIn?.frames ?? 0) : 0;
          const dOut = i === scene.shots.length - 1 ? (tl.scenes[k + 1]?.transitionIn?.frames ?? 0) : 0;
          const min = Math.max(catalog.timing(src.layout.template).min, msToFramesCeil(src.hold_ms), dIn + dOut + 1);
          expect(shot.frames).toBeGreaterThanOrEqual(min);
        });
      });
    });
  });

  it('never lets a transition be longer than its neighbouring shots', () => {
    forAll(({ tl }) => {
      tl.scenes.forEach((scene, k) => {
        const d = scene.transitionIn?.frames;
        if (d === undefined) return;
        const prev = tl.scenes[k - 1]?.shots.at(-1) as ResolvedShot;
        const first = scene.shots[0] as ResolvedShot;
        expect(d).toBeGreaterThan(0);
        expect(d).toBeLessThanOrEqual(prev.frames);
        expect(d).toBeLessThanOrEqual(first.frames);
        // the two overlaps of one shot never touch
        const out = tl.scenes[k + 1]?.transitionIn?.frames ?? 0;
        if (scene.shots.length === 1) expect(d + out).toBeLessThan(first.frames);
      });
    });
  });

  it('keeps narration clips apart by at least the authored pause, and records GAP_EXTENDED when a shot boundary stretched one', () => {
    forAll(({ sb, tl, diags }) => {
      const authored = allLines(sb);
      const placed = linesOf(tl);
      expect(placed.map((l) => l.id)).toEqual(authored.map((l) => l.id));
      const shotOrder = shotsOf(tl).map((s) => s.id);
      const clips = tl.audio.narration;
      expect(clips.map((c) => c.line)).toEqual(authored.map((l) => l.id));
      for (let i = 0; i + 1 < clips.length; i++) {
        const a = clips[i] as (typeof clips)[number];
        const b = clips[i + 1] as (typeof clips)[number];
        expect(a.offset + a.length).toBeLessThanOrEqual(b.offset); // never overlap, to the sample
        const lineA = placed[i] as (typeof placed)[number];
        const lineB = placed[i + 1] as (typeof placed)[number];
        const srcA = authored[i] as (typeof authored)[number];
        const srcB = authored[i + 1] as (typeof authored)[number];
        const pause = msToFramesCeil(srcA.pause);
        const gap = lineB.from - lineA.to;
        expect(gap).toBeGreaterThanOrEqual(pause);
        if (srcA.shotId === srcB.shotId) expect(gap).toBe(pause); // inside a shot the authored pause is honoured exactly (0 = back to back)
        else if (shotOrder.indexOf(srcB.shotId) - shotOrder.indexOf(srcA.shotId) === 1 && gap > pause) {
          expect(diags.some((d) => d.code === 'GAP_EXTENDED' && d.ref === lineA.id)).toBe(true);
        }
      }
    });
  });

  it('puts all speech inside its shot, outside every transition window, with the hold margins', () => {
    forAll(({ tl }) => {
      const windows = tl.scenes.filter((s) => s.transitionIn).map((s) => [s.from * SPF, (s.from + (s.transitionIn?.frames ?? 0)) * SPF] as const);
      for (const n of tl.audio.narration) {
        for (const [a, b] of windows) expect(n.offset + n.length <= a || n.offset >= b).toBe(true);
      }
      tl.scenes.forEach((scene, k) => {
        scene.shots.forEach((shot, i) => {
          const dIn = i === 0 ? (scene.transitionIn?.frames ?? 0) : 0;
          const dOut = i === scene.shots.length - 1 ? (tl.scenes[k + 1]?.transitionIn?.frames ?? 0) : 0;
          const timing = catalog.timing(shot.template);
          expect(shot.contentFrom - (shot.from + dIn)).toBeGreaterThanOrEqual(Math.max(cfg.holdInFrames, timing.leadIn));
          expect(shot.from + shot.frames - dOut - shot.contentTo).toBeGreaterThanOrEqual(Math.max(cfg.holdOutFrames, timing.tail));
          expect(shot.contentFrom).toBeLessThan(shot.contentTo);
          for (const line of shot.lines) {
            expect(line.from).toBeGreaterThanOrEqual(shot.contentFrom);
            expect(line.to).toBeLessThanOrEqual(shot.contentTo);
          }
          if (shot.lines.length > 0) {
            expect(shot.lines[0]?.from).toBe(shot.contentFrom);
            expect(shot.lines.at(-1)?.to).toBe(shot.contentTo);
          }
        });
      });
    });
  });

  it('times words monotonically inside their line, one per display word', () => {
    forAll(({ sb, tl }) => {
      const texts = new Map(allLines(sb).map((l) => [l.id, parseAnchors(l.text).words]));
      for (const line of linesOf(tl)) {
        const words = texts.get(line.id) as string[];
        expect(line.words.map((w) => w.text)).toEqual(words);
        expect(line.words.map((w) => w.i)).toEqual(words.map((_, i) => i));
        let prev = line.from;
        for (const w of line.words) {
          expect(w.from).toBeGreaterThanOrEqual(prev);
          expect(w.to).toBeGreaterThan(w.from);
          expect(w.from).toBeGreaterThanOrEqual(line.from);
          expect(w.to).toBeLessThanOrEqual(line.to);
          prev = w.from;
        }
      }
    });
  });

  it('anchors beats to word frames minus the catalog lead, inside the spoken span', () => {
    forAll(({ sb, tl }) => {
      for (const src of sb.scenes.flatMap((s) => s.shots)) {
        const shot = shotsOf(tl).find((s) => s.id === src.id) as ResolvedShot;
        const report = parseShotAnchors(src.lines.map((l) => l.text));
        const where = new Map<string, { line: number; word: number }>();
        report.lines.forEach((l, line) => l.anchors.forEach((a) => where.set(a.id, { line, word: a.wordIndex })));
        const lo = shot.contentFrom;
        const hi = shot.contentTo - 1;

        const expected: string[] = [];
        for (const beat of src.beats) {
          let frame: number;
          if (beat.at === 'start') frame = lo;
          else if (beat.at === 'end') frame = hi;
          else {
            const hit = where.get(beat.at) as { line: number; word: number };
            const line = shot.lines[hit.line] as ResolvedShot['lines'][number];
            const word = line.words[hit.word];
            const base = word ? (beat.sync === 'after' ? word.to : word.from) : line.to;
            frame = base - (beat.sync === 'lead' ? catalog.beatAct(beat.act).leadFrames : 0);
          }
          expected.push(`${beat.act}@${Math.min(hi, Math.max(lo, frame))}`);
        }
        const actual = shot.beats.filter((b) => b.src !== 'spread').map((b) => `${b.act}@${b.frame}`);
        expect([...actual].sort()).toEqual([...expected].sort());

        for (const b of shot.beats) {
          expect(b.frame).toBeGreaterThanOrEqual(shot.contentFrom);
          expect(b.frame).toBeLessThan(shot.contentTo);
        }
        expect(shot.beats.map((b) => b.frame)).toEqual([...shot.beats.map((b) => b.frame)].sort((a, b) => a - b));
      }
    });
  });

  it('gives every ordinal target a reveal beat; synthesized ones are in ordinal order and 6+ frames apart when the speech allows', () => {
    forAll(({ tl, diags }) => {
      for (const shot of shotsOf(tl)) {
        const items = Object.keys(shot.text).filter((k) => /^item\d+$/.test(k));
        for (const name of items) expect(shot.beats.some((b) => b.act === 'reveal' && b.target === name)).toBe(true);
        const spread = shot.beats.filter((b) => b.src === 'spread');
        for (const b of spread) {
          expect(b.act).toBe('reveal');
          expect(diags.some((d) => d.code === 'BEAT_SYNTHESIZED' && d.ref === shot.id && d.msg.includes(`for ${b.target};`))).toBe(true);
        }
        const order = spread.map((b) => Number((b.target as string).slice(4)));
        expect(order).toEqual([...order].sort((a, b) => a - b));
        if (shot.contentTo - shot.contentFrom >= 6 * items.length) {
          for (let i = 1; i < spread.length; i++) expect((spread[i] as (typeof spread)[number]).frame - (spread[i - 1] as (typeof spread)[number]).frame).toBeGreaterThanOrEqual(6);
        }
      }
    });
  });

  it('ducks the music: dB within [-8, 0], exactly -8 under narration, 0 away from it', () => {
    forAll(({ tl }) => {
      const duck = tl.audio.duck;
      expect(duck[0]?.[0]).toBe(0);
      expect(duck.at(-1)?.[0]).toBe(tl.totalFrames);
      for (let i = 0; i < duck.length; i++) {
        expect(duck[i]?.[1]).toBeLessThanOrEqual(0);
        expect(duck[i]?.[1]).toBeGreaterThanOrEqual(-8);
        if (i > 0) expect((duck[i] as [number, number])[0]).toBeGreaterThan((duck[i - 1] as [number, number])[0]);
      }
      const spans = tl.audio.narration.map((n) => [n.offset / SPF, n.offset / SPF + Math.ceil(n.length / SPF)] as const);
      for (const [a, b] of spans) for (let f = a; f < b; f++) expect(duckAt(duck, f)).toBeCloseTo(-8, 6);
      // spans closer than 24 frames are ducked as one stretch; ramps are 5 frames in and 12 frames out, so clear of every stretch the music is at full level
      const merged: [number, number][] = [];
      for (const [a, b] of spans) {
        const last = merged.at(-1);
        if (last && a - last[1] < cfg.duck.mergeFrames) last[1] = Math.max(last[1], b);
        else merged.push([a, b]);
      }
      for (let f = 0; f < tl.totalFrames; f++) {
        if (merged.every(([a, b]) => f <= a - cfg.duck.preFrames || f >= b + cfg.duck.releaseFrames)) expect(duckAt(duck, f)).toBeCloseTo(0, 6);
      }
    });
  });

  it('levels each narration clip to -20 dB RMS within +-8 dB, adds the voice gain, and keeps the peak at or below -1 dB', () => {
    forAll(({ sb, tl, options }) => {
      const rms = options.rmsDb as number;
      const peak = options.peakDb as number;
      const speaker = new Map(allLines(sb).map((l) => [l.id, l.speaker]));
      for (const clip of tl.audio.narration) {
        const voice = sb.cast.find((c) => c.id === speaker.get(clip.line))?.voice as string;
        const wanted = Math.min(Math.min(8, Math.max(-8, -20 - rms)) + catalog.voice(voice).gainDb, -1 - peak);
        expect(clip.gainDb).toBeCloseTo(wanted, 9);
        expect(peak + clip.gainDb).toBeLessThanOrEqual(-1 + 1e-9);
      }
    });
  });

  it('is byte-identical across compiles, whatever order the facts or clones come in', () => {
    fc.assert(
      fc.property(storyboardArb, factsOptionsArb, (sb, options) => {
        const facts = factsFor(sb, options);
        const a = compileTimeline({ storyboard: sb, facts, catalog });
        const reversed = Object.fromEntries(Object.entries(facts).reverse());
        const b = compileTimeline({ storyboard: structuredClone(sb), facts: structuredClone(reversed), catalog });
        expect(canonicalJson(b.timeline)).toBe(canonicalJson(a.timeline));
        expect(JSON.stringify(b.timeline)).toBe(JSON.stringify(a.timeline));
      }),
      RUNS,
    );
  });

  it('keeps everything except captions.cues independent of the output format', () => {
    forAll(({ tl }) => {
      const { captions, ...rest } = tl;
      const json = JSON.stringify({ ...rest, captions: { words: captions.words } });
      expect(json).not.toMatch(/"(landscape|portrait)"\s*:/);
      expect(Object.keys(captions.cues).sort()).toEqual(['landscape', 'portrait']);
      // same words, same frames: only the grouping differs
      for (const format of ['landscape', 'portrait'] as const) {
        const covered = captions.cues[format].flatMap((c) => Array.from({ length: c.w[1] - c.w[0] + 1 }, (_, i) => c.w[0] + i));
        expect(covered).toEqual(captions.words.map((w) => w.i));
      }
    });
  });

  it('segments caption cues in order, without overlap, within the format limits, never across speakers', () => {
    forAll(({ tl }) => {
      const words = tl.captions.words;
      const speaker = new Map(linesOf(tl).map((l) => [l.id, l.cast]));
      for (const format of ['landscape', 'portrait'] as const) {
        const profile = catalog.captionProfile(format);
        const cues = tl.captions.cues[format];
        expect(cues.map((c) => c.n)).toEqual(cues.map((_, i) => i + 1));
        let expectedNext = 0;
        cues.forEach((cue, k) => {
          expect(cue.w[0]).toBe(expectedNext);
          expect(cue.w[1]).toBeGreaterThanOrEqual(cue.w[0]);
          expectedNext = cue.w[1] + 1;
          expect(cue.from).toBeLessThan(cue.to);
          expect(cue.to).toBeLessThanOrEqual(tl.totalFrames);
          const next = cues[k + 1];
          if (next) expect(cue.to).toBeLessThanOrEqual(next.from);
          expect(cue.lines.length).toBeGreaterThanOrEqual(1);
          expect(cue.lines.length).toBeLessThanOrEqual(profile.maxLines);
          for (const line of cue.lines) expect(line.length).toBeLessThanOrEqual(profile.maxChars);
          const covered = words.slice(cue.w[0], cue.w[1] + 1);
          const first = covered[0] as (typeof covered)[number];
          expect(cue.lines.join(' ')).toBe(covered.map((w) => w.text).join(' '));
          expect(new Set(covered.map((w) => speaker.get(w.line))).size).toBe(1);
          expect(cue.cast).toBe(speaker.get(first.line));
          expect(cue.from).toBeLessThanOrEqual(first.from + 1); // on screen no later than its first word (one frame of clamp slack)
        });
        expect(expectedNext).toBe(words.length);
      }
    });
  });

  it('reports a fit that follows from totalFrames, and the per-scene words add up', () => {
    forAll(({ sb, tl }) => {
      expect(tl.fit.actualS).toBe(tl.totalFrames / 30);
      expect(tl.fit.targetS).toBe(sb.meta.target_seconds);
      expect(tl.fit.devPct).toBeCloseTo(((tl.fit.actualS - tl.fit.targetS) / tl.fit.targetS) * 100, 9);
      if (tl.fit.actualS < 60 || tl.fit.actualS > 180) expect(tl.fit.status).toBe('out_of_range');
      else if (Math.abs(tl.fit.devPct) > 15) expect(tl.fit.status).toBe(tl.fit.devPct > 0 ? 'trim' : 'expand');
      else expect(tl.fit.status).toBe('ok');
      expect(tl.fit.scenes.map((s) => s.id)).toEqual(sb.scenes.map((s) => s.id));
      expect(tl.fit.scenes.map((s) => s.frames)).toEqual(tl.scenes.map((s) => s.frames));
      expect(tl.fit.scenes.reduce((n, s) => n + s.words, 0)).toBe(tl.captions.words.length);
    });
  });

  it('never makes the video shorter when an authored pause gets longer', () => {
    fc.assert(
      fc.property(storyboardArb, fc.nat(), (sb, pick) => {
        const lines = sb.scenes.flatMap((s) => s.shots.flatMap((sh) => sh.lines));
        fc.pre(lines.length > 0);
        const line = lines[pick % lines.length] as (typeof lines)[number];
        const steps = [0, 250, 500, 800, 1200] as const;
        const idx = steps.indexOf(line.pause_after_ms);
        fc.pre(idx < steps.length - 1);
        const before = compile(sb).tl.totalFrames;
        const longer = structuredClone(sb);
        const target = longer.scenes.flatMap((s) => s.shots.flatMap((sh) => sh.lines)).find((l) => l.id === line.id) as typeof line;
        target.pause_after_ms = steps[idx + 1] as (typeof steps)[number];
        expect(compile(longer).tl.totalFrames).toBeGreaterThanOrEqual(before);
      }),
      RUNS,
    );
  });

  it('emits visemes only for cast members that have a character (the generated storyboards have none)', () => {
    forAll(({ tl }) => {
      expect(tl.visemes).toEqual({});
    });
  });
});

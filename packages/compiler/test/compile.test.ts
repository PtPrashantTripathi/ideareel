import { canonicalJson, ResolvedTimelineSchema, SPF, type Beat, type ResolvedTimeline, type Storyboard } from '@ideareel/contracts';
import type { CatalogView, MusicManifest } from '@ideareel/catalog';
import { describe, expect, it } from 'vitest';
import { buildFitReport, buildSfxCues, COMPILER_VERSION, compileTimeline, DEFAULT_COMPILER_CONFIG, narrationGainDb, resolveActors, resolveConfig, resolveProps } from '../src/index.ts';
import { catalog, fakeFacts, factsFor, loadGolden } from './helpers.ts';

const golden = loadGolden();
const fresh = (): Storyboard => structuredClone(golden);
const run = (sb: Storyboard, facts = factsFor(sb), cat: CatalogView = catalog, extra: Partial<Parameters<typeof compileTimeline>[0]> = {}) => compileTimeline({ storyboard: sb, facts, catalog: cat, ...extra });
const codes = (diags: { code: string }[]): string[] => diags.map((d) => d.code);
const parses = (tl: ResolvedTimeline): boolean => ResolvedTimelineSchema.safeParse(JSON.parse(JSON.stringify(tl))).success;
const shotOf = (tl: ResolvedTimeline, id: string) => tl.scenes.flatMap((s) => s.shots).find((s) => s.id === id)!;
const storyShot = (sb: Storyboard, id: string) => sb.scenes.flatMap((s) => s.shots).find((s) => s.id === id)!;

/** A catalog view with some methods replaced. */
const patched = (patch: Partial<CatalogView>): CatalogView => ({ ...catalog, ...patch });

describe('input hygiene: bad data never throws', () => {
  it('reports MISSING_FACTS, keeps the rest, and plays nothing for the line without audio', () => {
    const sb = fresh();
    const facts = factsFor(sb);
    delete facts['s2.1.2'];
    const { timeline, diags } = run(sb, facts);
    expect(diags).toEqual(expect.arrayContaining([expect.objectContaining({ level: 'error', code: 'MISSING_FACTS', ref: 's2.1.2' })]));
    expect(parses(timeline)).toBe(true);
    expect(timeline.audio.narration.map((n) => n.line)).not.toContain('s2.1.2');
    expect(timeline.audio.narration).toHaveLength(Object.keys(facts).length);
    const line = shotOf(timeline, 's2.1').lines.find((l) => l.id === 's2.1.2')!;
    expect(line.words.length).toBeGreaterThan(0);
    expect(line.words.every((w) => w.est === true)).toBe(true);
    expect(line.to).toBeGreaterThan(line.from);
    // the compile key notes the hole
    expect(timeline.key).not.toBe(run(sb).timeline.key);
  });

  it('reports FACT_WORD_MISMATCH, estimates the word times and still plays the audio', () => {
    const sb = fresh();
    const facts = factsFor(sb);
    facts['s1.1.1'] = fakeFacts('far too short');
    const { timeline, diags } = run(sb, facts);
    expect(diags).toEqual(expect.arrayContaining([expect.objectContaining({ level: 'error', code: 'FACT_WORD_MISMATCH', ref: 's1.1.1' })]));
    expect(parses(timeline)).toBe(true);
    const line = shotOf(timeline, 's1.1').lines[0]!;
    expect(line.words).toHaveLength(9); // the text's display words ("Every law you live under started as an idea."), not the facts' 3
    expect(line.words.every((w) => w.est === true && w.to > w.from && w.to <= line.to)).toBe(true);
    expect(timeline.audio.narration.find((n) => n.line === 's1.1.1')?.length).toBe(facts['s1.1.1']!.samples);
  });

  it('survives unknown catalog ids, unknown speakers and an empty facts record', () => {
    const sb = fresh();
    sb.scenes[1]!.transition_in = 'tr.teleport';
    storyShot(sb, 's3.1').layout.template = 'tpl.nonexistent';
    sb.scenes[3]!.shots[0]!.lines[0]!.speaker = 'ghost';
    sb.cast[0]!.voice = 'voice.nobody';
    sb.meta.music_mood = 'nostalgic';
    sb.scenes[0]!.shots[0]!.beats.push({ at: 'start', sync: 'on', act: 'sfx', ref: 'sfx.nope' });
    const { timeline, diags } = run(sb, {});
    expect(codes(diags)).toEqual(expect.arrayContaining(['UNKNOWN_TRANSITION', 'UNKNOWN_TEMPLATE', 'UNKNOWN_VOICE', 'UNKNOWN_SPEAKER', 'MISSING_FACTS', 'MUSIC_MOOD_FALLBACK', 'SFX_UNKNOWN']));
    expect(parses(timeline)).toBe(true);
    expect(timeline.totalFrames).toBeGreaterThan(0);
    expect(timeline.audio.narration).toEqual([]);
    expect(timeline.audio.duck).toEqual([
      [0, 0],
      [timeline.totalFrames, 0],
    ]);
  });

  it('survives a storyboard with nothing in it', () => {
    const sb = fresh();
    sb.scenes = [];
    const { timeline, diags } = run(sb);
    expect(codes(diags)).toContain('EMPTY_STORYBOARD');
    expect(timeline.totalFrames).toBe(0);
    expect(timeline.scenes).toEqual([]);
    sb.scenes = fresh().scenes;
    sb.scenes[2]!.shots = [];
    const partial = run(sb);
    expect(codes(partial.diags)).toContain('EMPTY_SCENE');
    expect(partial.timeline.scenes.map((s) => s.id)).toEqual(['s1', 's2', 's4', 's5', 's6']);
  });

  it('throws only for programmer errors (a nonsensical config)', () => {
    expect(() => run(fresh(), undefined, catalog, { cfg: { holdInFrames: -1 } })).toThrow(/holdInFrames/);
  });
});

describe('transitions', () => {
  it('keeps the golden fades as scene.transitionIn and leaves cuts out', () => {
    const { timeline } = run(fresh());
    expect(timeline.scenes.map((s) => s.transitionIn)).toEqual([undefined, { id: 'tr.fade', frames: 10 }, undefined, { id: 'tr.fade', frames: 10 }, undefined, { id: 'tr.fade', frames: 10 }]);
  });

  it('shortens a transition that is longer than its neighbours allow, with a warning', () => {
    const long = patched({ transition: (id) => ({ ...catalog.transition(id), frames: id === 'tr.cut' ? 0 : 500 }) });
    const { timeline, diags } = run(fresh(), undefined, long);
    const shortened = diags.filter((d) => d.code === 'TRANSITION_SHORTENED');
    expect(shortened.map((d) => d.ref)).toEqual(['s2', 's4', 's6']);
    expect(shortened.every((d) => d.level === 'warn')).toBe(true);
    // s1 -> s2: title (min 90) next to bullets (min 120): at most 89 frames
    expect(timeline.scenes[1]?.transitionIn).toEqual({ id: 'tr.fade', frames: 89 });
    expect(parses(timeline)).toBe(true);
    const total = timeline.scenes.reduce((n, s) => n + s.frames, 0) - timeline.scenes.reduce((n, s) => n + (s.transitionIn?.frames ?? 0), 0);
    expect(timeline.totalFrames).toBe(total);
  });

  it('ignores a transition on the first scene', () => {
    const sb = fresh();
    sb.scenes[0]!.transition_in = 'tr.fade';
    const { timeline, diags } = run(sb);
    expect(timeline.scenes[0]?.transitionIn).toBeUndefined();
    expect(diags).toEqual(expect.arrayContaining([expect.objectContaining({ level: 'info', code: 'FIRST_TRANSITION_IGNORED', ref: 's1' })]));
  });

  it('keeps shots inside a scene as hard cuts', () => {
    const sb = fresh();
    const second = structuredClone(storyShot(sb, 's2.1'));
    second.id = 's2.2';
    second.lines.forEach((l, i) => (l.id = `s2.2.${i + 1}`));
    sb.scenes[1]!.shots.push(second);
    const { timeline } = run(sb);
    const [a, b] = timeline.scenes[1]!.shots as [ResolvedTimeline['scenes'][number]['shots'][number], ResolvedTimeline['scenes'][number]['shots'][number]];
    expect(b.from).toBe(a.from + a.frames);
    expect(timeline.scenes[1]?.frames).toBe(a.frames + b.frames);
    expect(timeline.scenes[1]?.transitionIn).toEqual({ id: 'tr.fade', frames: 10 });
  });
});

describe('beats', () => {
  it('applies the catalog lead exactly once: item1 fires 3 frames before the word', () => {
    const { timeline } = run(fresh());
    const shot = shotOf(timeline, 's2.1');
    const word = shot.lines[0]!.words[5]!; // "member" follows {#a1}
    expect(word.text).toBe('member');
    expect(shot.beats[0]).toMatchObject({ frame: word.from - 3, act: 'reveal', target: 'item1', src: 'word', anchor: { line: 's2.1.1', word: 5 } });
  });

  it('follows a changed lead in the catalog by exactly that change', () => {
    const lead5 = patched({ beatAct: (act) => ({ ...catalog.beatAct(act), leadFrames: act === 'reveal' ? 5 : catalog.beatAct(act).leadFrames }) });
    const base = shotOf(run(fresh()).timeline, 's2.1').beats.map((b) => b.frame);
    const moved = shotOf(run(fresh(), undefined, lead5).timeline, 's2.1').beats.map((b) => b.frame);
    expect(moved.map((f, i) => (base[i] as number) - f)).toEqual([2, 2, 2]);
  });

  it('reports a lead that has to be clamped to the first spoken frame', () => {
    const sb = fresh();
    storyShot(sb, 's2.1').lines[0]!.text = '{#a1}A bill starts when a member of Congress sponsors it.';
    const { timeline, diags } = run(sb);
    const shot = shotOf(timeline, 's2.1');
    expect(shot.beats[0]?.frame).toBe(shot.contentFrom);
    expect(diags).toEqual(expect.arrayContaining([expect.objectContaining({ level: 'info', code: 'ANCHOR_CLAMPED', ref: 's2.1.beats[0]' })]));
  });

  it('still resolves a beat whose word timing is only an estimate, and passes the flag on', () => {
    const sb = fresh();
    const facts = factsFor(sb);
    const exact = shotOf(run(sb, facts).timeline, 's2.1').beats[0]!;
    facts['s2.1.1'] = { ...facts['s2.1.1']!, timing: 'proportional', words: facts['s2.1.1']!.words.map((w) => ({ ...w, est: true })) };
    const shot = shotOf(run(sb, facts).timeline, 's2.1');
    expect(shot.beats[0]?.frame).toBe(exact.frame);
    expect(shot.lines[0]!.words.every((w) => w.est === true)).toBe(true);
    expect(shot.lines[1]!.words.some((w) => 'est' in w)).toBe(false);
  });

  it('anchors to the first of two identical markers and warns about the second', () => {
    const sb = fresh();
    storyShot(sb, 's2.1').lines[0]!.text = 'A bill starts when a {#a1}member of {#a1}Congress sponsors it.';
    const { timeline, diags } = run(sb);
    expect(diags).toEqual(expect.arrayContaining([expect.objectContaining({ level: 'warn', code: 'ANCHOR_SYNTAX', ref: 's2.1.1' })]));
    const shot = shotOf(timeline, 's2.1');
    expect(shot.beats[0]).toMatchObject({ target: 'item1', anchor: { line: 's2.1.1', word: 5 } });
  });

  it('treats facts with non-finite times as a mismatch instead of producing NaN frames', () => {
    const sb = fresh();
    const facts = factsFor(sb);
    facts['s1.1.1'] = { ...facts['s1.1.1']!, words: facts['s1.1.1']!.words.map((w, i) => (i === 2 ? { ...w, t0: Number.NaN } : w)) };
    const { timeline, diags } = run(sb, facts);
    expect(codes(diags)).toContain('FACT_WORD_MISMATCH');
    expect(() => canonicalJson(timeline)).not.toThrow();
  });

  it('puts a trailing marker at the end of its line', () => {
    const sb = fresh();
    const shot = storyShot(sb, 's2.1');
    shot.lines[0]!.text = 'A bill starts when a member of Congress sponsors it. {#a1}';
    shot.beats = [{ at: 'a1', sync: 'on', act: 'reveal', target: 'item1' }];
    const line = shotOf(run(sb).timeline, 's2.1').lines[0]!;
    const beat = shotOf(run(sb).timeline, 's2.1').beats.find((b) => b.target === 'item1')!;
    expect(beat.frame).toBe(line.to);
    expect(beat.anchor).toEqual({ line: 's2.1.1', word: line.words.length });
  });

  it('synthesizes reveals for ordinal targets without one: spread over the speech, in order, 6+ frames apart', () => {
    const sb = fresh();
    storyShot(sb, 's2.1').beats = [];
    const { timeline, diags } = run(sb);
    const shot = shotOf(timeline, 's2.1');
    const beats = shot.beats.filter((b) => b.act === 'reveal');
    expect(beats.map((b) => [b.target, b.src])).toEqual([
      ['item1', 'spread'],
      ['item2', 'spread'],
      ['item3', 'spread'],
    ]);
    expect(beats[0]?.frame).toBe(shot.contentFrom);
    const gaps = beats.slice(1).map((b, i) => b.frame - (beats[i] as (typeof beats)[number]).frame);
    expect(gaps.every((g) => g >= 6)).toBe(true);
    expect(diags.filter((d) => d.code === 'BEAT_SYNTHESIZED').map((d) => d.ref)).toEqual(['s2.1', 's2.1', 's2.1']);
    // non-ordinal slots stay visible from the start: nothing is synthesized for the title
    expect(shot.beats.some((b) => b.target === 'title')).toBe(false);
  });

  it('spreads reveals over a silent shot too', () => {
    const sb = fresh();
    const shot = storyShot(sb, 's2.1');
    shot.lines = [];
    shot.beats = [];
    shot.hold_ms = 3000;
    const { timeline } = run(sb);
    const resolved = shotOf(timeline, 's2.1');
    expect(resolved.frames).toBeGreaterThanOrEqual(120);
    expect(resolved.lines).toEqual([]);
    expect(resolved.beats.filter((b) => b.src === 'spread')).toHaveLength(3);
    expect(resolved.beats.every((b) => b.frame >= resolved.contentFrom && b.frame < resolved.contentTo)).toBe(true);
  });

  it('lets an authored reveal stand and fills only the gaps', () => {
    const sb = fresh();
    storyShot(sb, 's2.1').beats = (storyShot(sb, 's2.1').beats as Beat[]).filter((b) => !(b.act === 'reveal' && b.target === 'item2'));
    const shot = shotOf(run(sb).timeline, 's2.1');
    expect(shot.beats.map((b) => [b.target, b.src])).toEqual([
      ['item1', 'word'],
      ['item2', 'spread'],
      ['item3', 'word'],
    ]);
  });
});

describe('gaps', () => {
  it('records GAP_EXTENDED where holdOut + transition + holdIn stretched an authored pause', () => {
    const { diags } = run(fresh());
    const gaps = diags.filter((d) => d.code === 'GAP_EXTENDED');
    expect(gaps.map((d) => d.ref)).toEqual(['s1.1.3', 's3.1.4', 's5.1.4']);
    expect(gaps[0]?.msg).toMatch(/extended from 800 ms to/);
  });

  it('does not extend a pause that already clears the margins, and leaves speech where the authors put it', () => {
    const sb = fresh();
    storyShot(sb, 's2.1').lines.at(-1)!.pause_after_ms = 1200;
    const { timeline, diags } = run(sb);
    expect(diags.some((d) => d.code === 'GAP_EXTENDED' && d.ref === 's2.1.3')).toBe(false);
    const s2 = shotOf(timeline, 's2.1');
    const s3 = shotOf(timeline, 's3.1');
    expect(s3.lines[0]!.from - s2.lines.at(-1)!.to).toBe(36); // exactly the authored 1200 ms
  });
});

describe('audio plan', () => {
  it('levels narration to -20 dB RMS (clamped to +-8 dB), adds the voice gain and guards the peak', () => {
    expect(narrationGainDb({ rmsDb: -20, peakDb: -10 }, 0, DEFAULT_COMPILER_CONFIG.narration)).toBe(0);
    expect(narrationGainDb({ rmsDb: -26, peakDb: -20 }, 0, DEFAULT_COMPILER_CONFIG.narration)).toBe(6);
    expect(narrationGainDb({ rmsDb: -40, peakDb: -30 }, 0, DEFAULT_COMPILER_CONFIG.narration)).toBe(8); // clamped
    expect(narrationGainDb({ rmsDb: -5, peakDb: -2 }, 0, DEFAULT_COMPILER_CONFIG.narration)).toBe(-1 - -2 < -8 ? -8 : -8); // clamped to -8
    expect(narrationGainDb({ rmsDb: -20, peakDb: -10 }, 3, DEFAULT_COMPILER_CONFIG.narration)).toBe(3);
    expect(narrationGainDb({ rmsDb: -26, peakDb: -4 }, 0, DEFAULT_COMPILER_CONFIG.narration)).toBe(3); // peak guard: -4 + 3 = -1
    expect(narrationGainDb({ rmsDb: Number.NEGATIVE_INFINITY, peakDb: Number.NEGATIVE_INFINITY }, 2, DEFAULT_COMPILER_CONFIG.narration)).toBe(2);
  });

  it('writes the plan for every narration clip: file, 1600-aligned offset, length, gain', () => {
    const sb = fresh();
    const facts = factsFor(sb, { rmsDb: -26, peakDb: -4 });
    const voiceGain = patched({ voice: (id) => ({ ...catalog.voice(id), gainDb: 1 }) });
    const { timeline } = run(sb, facts, voiceGain);
    const clip = timeline.audio.narration[0]!;
    const line = shotOf(timeline, 's1.1').lines[0]!;
    expect(clip).toEqual({ line: 's1.1.1', cast: 'narr', file: facts['s1.1.1']!.pcm, offset: line.from * SPF, length: facts['s1.1.1']!.samples, gainDb: 3 });
    expect(clip.offset % SPF).toBe(0);
  });

  it('chooses the lexicographically first music bed of the mood and falls back with a diagnostic', () => {
    const beds: Record<string, MusicManifest> = {};
    const add = (id: string, mood: MusicManifest['mood'], loopSeconds = 24) => (beds[id] = { ...catalog.music('music.calm_1'), id, mood, file: `audio/${id}.wav`, loopSeconds });
    add('music.z_calm', 'calm');
    add('music.b_calm', 'calm');
    add('music.a_dramatic', 'dramatic');
    const cat = patched({ ids: (kind) => (kind === 'music' ? Object.keys(beds) : catalog.ids(kind)), music: (id) => beds[id]! });

    const sb = fresh();
    const calm = run(sb, undefined, cat);
    expect(calm.timeline.audio.music[0]).toMatchObject({ asset: 'music.b_calm', file: 'audio/music.b_calm.wav' });
    expect(calm.timeline.meta.musicMood).toBe('calm');
    expect(codes(calm.diags)).not.toContain('MUSIC_MOOD_FALLBACK');

    sb.meta.music_mood = 'playful';
    const fallback = run(sb, undefined, cat);
    expect(fallback.timeline.audio.music[0]?.asset).toBe('music.a_dramatic');
    expect(fallback.diags).toEqual(expect.arrayContaining([expect.objectContaining({ level: 'warn', code: 'MUSIC_MOOD_FALLBACK' })]));
    expect(fallback.timeline.meta.musicMood).toBe('dramatic');

    const none = run(sb, undefined, patched({ ids: (kind) => (kind === 'music' ? [] : catalog.ids(kind)) }));
    expect(none.timeline.audio.music).toEqual([]);
    expect(codes(none.diags)).toContain('MUSIC_NONE');
  });

  it('plans one bed over the whole video: loops when the file is shorter, fades in 15 and out over the last shot tail (min 30)', () => {
    const { timeline } = run(fresh());
    expect(timeline.audio.music).toEqual([
      { asset: 'music.calm_1', file: 'audio/music.calm_1.wav', from: 0, to: timeline.totalFrames, gainDb: 0, loop: 'seamless', xfadeFrames: 0, fadeInFrames: 15, fadeOutFrames: 30, duck: true },
    ]);
    const longFile = patched({ music: (id) => ({ ...catalog.music(id), loopSeconds: 10_000 }) });
    expect(run(fresh(), undefined, longFile).timeline.audio.music[0]?.loop).toBe('none');
  });

  it('places sfx so the sound lands on the beat: offset = frame*1600 - onset', () => {
    const sb = fresh();
    storyShot(sb, 's1.1').beats.push({ at: 'a1', sync: 'on', act: 'sfx', ref: 'sfx.whoosh' });
    const { timeline } = run(sb);
    const whoosh = timeline.audio.sfx.find((s) => s.asset === 'sfx.whoosh')!;
    const beat = shotOf(timeline, 's1.1').beats.find((b) => b.act === 'sfx')!;
    expect(whoosh).toMatchObject({ file: 'audio/sfx.whoosh.wav', src: 'beat', offset: beat.frame * SPF - Math.round(60 * 48), gainDb: 0 });
    const pop = timeline.audio.sfx.find((s) => s.asset === 'sfx.pop')!;
    expect(pop).toMatchObject({ file: 'audio/sfx.pop.wav', src: 'default' });
    expect(timeline.audio.sfx.map((s) => s.offset)).toEqual([...timeline.audio.sfx.map((s) => s.offset)].sort((a, b) => a - b));
  });

  it('collapses the same sfx within 2 frames (an authored beat wins over the default) and clamps negative offsets to 0', () => {
    const cues = buildSfxCues(
      [
        { frame: 100, asset: 'sfx.pop', src: 'default' },
        { frame: 102, asset: 'sfx.pop', src: 'beat' },
        { frame: 103, asset: 'sfx.pop', src: 'default' },
        { frame: 110, asset: 'sfx.pop', src: 'default' },
        { frame: 101, asset: 'sfx.ding', src: 'default' },
        { frame: 1, asset: 'sfx.whoosh', src: 'beat' },
      ],
      catalog,
      resolveConfig(),
      [],
    );
    expect(cues.map((c) => [c.asset, c.src, c.offset])).toEqual([
      ['sfx.whoosh', 'beat', 0], // 1 * 1600 - 2880 < 0
      ['sfx.pop', 'beat', 102 * SPF - 192],
      ['sfx.ding', 'default', 101 * SPF - 144],
      ['sfx.pop', 'default', 110 * SPF - 192],
    ].sort((a, b) => (a[2] as number) - (b[2] as number)));
    // 103 is within 2 frames of the kept 102 and is dropped; 110 is not
  });
});

describe('visemes, actors and props', () => {
  it('emits no visemes unless a cast member has a character; a character who never speaks keeps a closed mouth', () => {
    expect(run(fresh()).timeline.visemes).toEqual({});
    const sb = fresh();
    sb.cast.push({ id: 'juno', name: 'Juno', role: 'actor', char: 'char.juno', variant: 'default', voice: 'voice.narrator_f' });
    expect(run(sb).timeline.visemes).toEqual({ juno: [[0, 'X']] });
  });

  it('moves the mouth of a character who speaks, only while a line of theirs is played', () => {
    const sb = fresh();
    sb.cast[0]!.char = 'char.juno'; // the narrator becomes a mascot
    const { timeline } = run(sb);
    const track = timeline.visemes.narr!;
    expect(track[0]).toEqual([0, 'X']);
    expect(track.length).toBeGreaterThan(100);
    expect(new Set(track.map(([, shape]) => shape)).size).toBeGreaterThan(3);
    const missing = factsFor(sb);
    delete missing['s1.1.1'];
    const first = shotOf(run(sb, missing).timeline, 's1.1').lines[0]!;
    // a line without audio (MISSING_FACTS) plays nothing, so its mouth does not move either
    expect(run(sb, missing).timeline.visemes.narr!.filter(([f]) => f >= first.from && f < first.to)).toEqual([]);
  });

  it('resolves facing:auto from the slot and defaults the gaze to the viewer', () => {
    const actors = resolveActors({
      actors: [
        { who: 'ann', slot: 'left', pose: 'talk', expr: 'happy', facing: 'auto' },
        { who: 'bob', slot: 'right', pose: 'idle', expr: 'neutral', facing: 'auto' },
        { who: 'cat', slot: 'center', pose: 'idle', expr: 'neutral', facing: 'left' },
        { who: 'dan', slot: 'right', pose: 'idle', expr: 'neutral', facing: 'front' },
        { nonsense: true },
      ],
    });
    expect(actors).toEqual([
      { ref: 'ann', slot: 'left', view: 'front', facing: 'right', pose: 'talk', expr: 'happy', look: 'viewer' },
      { ref: 'bob', slot: 'right', view: 'front', facing: 'left', pose: 'idle', expr: 'neutral', look: 'viewer' },
      { ref: 'cat', slot: 'center', view: 'front', facing: 'left', pose: 'idle', expr: 'neutral', look: 'viewer' },
      { ref: 'dan', slot: 'right', view: 'front', facing: 'left', pose: 'idle', expr: 'neutral', look: 'viewer' },
    ]);
    expect(resolveActors({})).toEqual([]);
  });

  it('gives an actor without a pose or expression the character\'s rest: pose.idle, expr.neutral, and a gaze at the viewer', () => {
    const actors = resolveActors({ actors: [{ who: 'juno', slot: 'left', pose: '', expr: '' }, { who: 'kai', slot: 'right' }, { who: 'host', slot: 'host', pose: 'pose.talk', expr: 'expr.happy', facing: 'auto' }] });
    expect(actors).toEqual([
      { ref: 'juno', slot: 'left', view: 'front', facing: 'right', pose: 'pose.idle', expr: 'expr.neutral', look: 'viewer' },
      { ref: 'kai', slot: 'right', view: 'front', facing: 'left', pose: 'pose.idle', expr: 'expr.neutral', look: 'viewer' },
      { ref: 'host', slot: 'host', view: 'front', facing: 'right', pose: 'pose.talk', expr: 'expr.happy', look: 'viewer' },
    ]);
  });

  it('maps props, keeping heldBy only when someone holds it', () => {
    expect(resolveProps({ props: [{ ref: 'prop.laptop', slot: 'table', held_by: '' }, { ref: 'prop.mug', slot: 'hand', held_by: 'ann' }, 7] })).toEqual([
      { ref: 'prop.laptop', slot: 'table' },
      { ref: 'prop.mug', slot: 'hand', heldBy: 'ann' },
    ]);
  });

  it('carries actors and props through to the shot', () => {
    const sb = fresh();
    storyShot(sb, 's1.1').layout.actors = [{ who: 'narr', slot: 'right', pose: 'talk', expr: 'happy', facing: 'auto' }];
    storyShot(sb, 's2.1').layout.props = [{ ref: 'prop.laptop', slot: 'table', held_by: 'narr' }];
    const { timeline } = run(sb);
    expect(shotOf(timeline, 's1.1').actors).toEqual([{ ref: 'narr', slot: 'right', view: 'front', facing: 'left', pose: 'talk', expr: 'happy', look: 'viewer' }]);
    expect(shotOf(timeline, 's2.1').props).toEqual([{ ref: 'prop.laptop', slot: 'table', heldBy: 'narr' }]);
  });
});

describe('fit report', () => {
  const sceneStats = [{ id: 's1', frames: 100, words: 10, voiceSeconds: 3.33333 }];
  const fit = (totalFrames: number, targetS: number) => buildFitReport({ totalFrames, targetS, scenes: sceneStats, voices: { 'voice.a': { words: 100, seconds: 40 } }, cfg: DEFAULT_COMPILER_CONFIG.fit });

  it('says ok within 15% of the target', () => {
    expect(fit(90 * 30, 90)).toMatchObject({ status: 'ok', actualS: 90, devPct: 0 });
    expect(fit(100 * 30, 90).status).toBe('ok'); // +11%
  });

  it('says trim when too long and expand when too short, beyond 15%', () => {
    expect(fit(110 * 30, 90).status).toBe('trim'); // +22%
    expect(fit(70 * 30, 90).status).toBe('expand'); // -22%
    expect(fit(110 * 30, 90).devPct).toBeCloseTo(22.222, 2);
  });

  it('says out_of_range outside 60-180 s whatever the target', () => {
    expect(fit(59 * 30, 59).status).toBe('out_of_range');
    expect(fit(181 * 30, 181).status).toBe('out_of_range');
    expect(fit(60 * 30, 60).status).toBe('ok');
    expect(fit(180 * 30, 180).status).toBe('ok');
  });

  it('measures words per second per voice and rounds voice seconds', () => {
    const r = fit(90 * 30, 90);
    expect(r.wpsByVoice).toEqual({ 'voice.a': 2.5 });
    expect(r.scenes).toEqual([{ id: 's1', frames: 100, words: 10, voiceSeconds: 3.333 }]);
    expect(Object.keys(r).sort()).toEqual(['actualS', 'devPct', 'scenes', 'status', 'targetS', 'wpsByVoice']); // measurements only
  });

  it('uses storyboard.meta.target_seconds unless targetS is given', () => {
    expect(run(fresh()).timeline.fit.targetS).toBe(90);
    const { timeline } = run(fresh(), undefined, catalog, { targetS: 60 });
    expect(timeline.fit.targetS).toBe(60);
    expect(timeline.fit.status).toBe('trim'); // about 92 s against 60 s
    expect(timeline.fit.devPct).toBeCloseTo(((timeline.totalFrames / 30 - 60) / 60) * 100, 2);
  });

  it('splits words per voice across the cast', () => {
    const sb = fresh();
    sb.cast.push({ id: 'bob', name: 'Bob', role: 'actor', char: 'none', variant: 'default', voice: 'voice.narrator_m' });
    storyShot(sb, 's2.1').lines[1]!.speaker = 'bob';
    const { timeline } = run(sb);
    expect(Object.keys(timeline.fit.wpsByVoice).sort()).toEqual(['voice.narrator_f', 'voice.narrator_m']);
  });
});

describe('key and determinism', () => {
  const base = run(fresh()).timeline;

  it('is a sha256 and the seed is its first 12 characters', () => {
    expect(base.key).toMatch(/^[0-9a-f]{64}$/);
    expect(base.seed).toBe(base.key.slice(0, 12));
    expect(base.schema).toBe('ideareel.timeline/1');
    expect([base.fps, base.sr]).toEqual([30, 48000]);
  });

  it('is stable for the same inputs and changes when any input changes', () => {
    expect(run(fresh()).timeline.key).toBe(base.key);
    const sb = fresh();
    storyShot(sb, 's1.1').lines[0]!.text += ' really';
    expect(run(sb).timeline.key).not.toBe(base.key);

    const facts = factsFor(fresh());
    facts['s1.1.1'] = { ...facts['s1.1.1']!, key: 'fake-different' };
    expect(run(fresh(), facts).timeline.key).not.toBe(base.key);

    expect(run(fresh(), undefined, patched({ hash: 'other-catalog' })).timeline.key).not.toBe(base.key);
    expect(run(fresh(), undefined, catalog, { cfg: { holdInFrames: 7 } }).timeline.key).not.toBe(base.key);
    expect(run(fresh(), undefined, catalog, { compilerVersion: 'compiler/999' }).timeline.key).not.toBe(base.key);
    expect(run(fresh(), undefined, catalog, { targetS: 120 }).timeline.key).not.toBe(base.key);
    expect(run(fresh(), undefined, catalog, { targetS: 90 }).timeline.key).toBe(base.key); // the storyboard already says 90
  });

  it('does not depend on the cast, meta or title beyond what it copies', () => {
    expect(base.meta).toEqual({ title: 'How a Bill Becomes Law', palette: 'pal.paper', musicMood: 'calm' });
    expect(base.cast).toEqual([{ id: 'narr', name: 'Narrator', char: 'none', variant: 'default', role: 'narrator' }]);
    expect(COMPILER_VERSION).toBe('compiler/2');
  });

  it('flattens layouts: text, data and the template id', () => {
    const shot = shotOf(base, 's2.1');
    expect(shot.template).toBe('tpl.bullets');
    expect(shot.text).toEqual({
      title: 'Where bills begin',
      item1: 'A member of Congress sponsors it',
      item2: 'Voters and groups pitch ideas',
      item3: 'It gets a number and a committee',
    });
    expect(shot.data).toEqual({ icons: { item1: 'icon.lucide.landmark', item2: 'icon.lucide.users', item3: 'icon.lucide.file_text' } });
    expect(shot.camera).toEqual({ move: 'cam.drift', focus: 'full' });
    expect(shotOf(base, 's1.1').text).toEqual({ title: 'How a Bill Becomes Law', subtitle: 'From idea to the statute books' });
  });

  it('does not mutate its inputs', () => {
    const sb = fresh();
    const facts = factsFor(sb);
    const before = canonicalJson({ sb, facts });
    run(sb, facts);
    expect(canonicalJson({ sb, facts })).toBe(before);
  });
});

describe('resolveConfig', () => {
  it('returns the defaults, merges nested groups one level deep, and never mutates the defaults', () => {
    expect(resolveConfig()).toEqual(DEFAULT_COMPILER_CONFIG);
    const merged = resolveConfig({ duck: { depthDb: -6 } as never, finalTailFrames: 12 });
    expect(merged.duck).toEqual({ ...DEFAULT_COMPILER_CONFIG.duck, depthDb: -6 });
    expect(merged.finalTailFrames).toBe(12);
    expect(DEFAULT_COMPILER_CONFIG.duck.depthDb).toBe(-8);
  });

  it('rejects unknown keys, negative or fractional frame counts, and non-finite numbers', () => {
    expect(() => resolveConfig({ nope: 1 } as never)).toThrow(/unknown compiler config key/);
    expect(() => resolveConfig({ holdOutFrames: -2 })).toThrow(/>= 0/);
    expect(() => resolveConfig({ finalTailFrames: 1.5 })).toThrow(/integer/);
    expect(() => resolveConfig({ missingFactsMsPerChar: Number.NaN })).toThrow(/finite/);
    expect(resolveConfig({ duck: { depthDb: -3 } as never }).duck.depthDb).toBe(-3); // dB may be negative
  });

  it('puts only algorithm constants in the config: nothing the catalog owns', () => {
    const text = JSON.stringify(DEFAULT_COMPILER_CONFIG);
    for (const catalogOwned of ['leadIn', 'beatTail', 'maxChars', 'maxLines', 'leadFrames', 'transition']) expect(text).not.toContain(catalogOwned);
  });
});

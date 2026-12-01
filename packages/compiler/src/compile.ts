import { FPS, SPF, SR, flattenLayout, type AudioPlan, type Diag, type FitReport, type FlatLayout, type Frame, type ResolvedBeat, type ResolvedScene, type ResolvedShot, type ResolvedTimeline, type Scene, type Shot, type Storyboard, type UtteranceFacts } from '@ideareel/contracts';
import { hashOf } from '@ideareel/contracts/node';
import type { CatalogView, TemplateManifest, TemplateTiming } from '@ideareel/catalog';
import { resolveActors, resolveProps } from './actors.ts';
import { buildSfxCues, chooseMusic, narrationGainDb, planMusic, type SfxRequest } from './audio-plan.ts';
import { resolveBeats, sortBeats, synthesizeReveals } from './beats.ts';
import { segmentCaptions, type CaptionWordIn } from './captions.ts';
import { COMPILER_VERSION, resolveConfig, type CompilerConfig } from './config.ts';
import { buildDuck } from './duck.ts';
import { buildFitReport } from './fit-report.ts';
import { sequenceShots, shotBounds, type PlacedLine, type ShotInput } from './layout.ts';
import { msToFramesCeil, prepareLine, type PreparedLine } from './lines.ts';
import { buildVisemes, type SpokenLine } from './visemes.ts';

export interface CompileInput {
  storyboard: Storyboard;
  /** Audio facts per line, keyed by line id. */
  facts: Record<string, UtteranceFacts>;
  catalog: CatalogView;
  cfg?: Partial<CompilerConfig>;
  /** Target length for the fit report. Default: storyboard.meta.target_seconds. */
  targetS?: number;
  compilerVersion?: string;
}

export interface CompileOutput {
  timeline: ResolvedTimeline;
  /** Everything the compiler noticed; the same list is stored in timeline.diagnostics. */
  diags: Diag[];
}

/** Used for a shot whose template the catalog does not know (an error diag is emitted): no leadIn/tail, one frame minimum. */
const NO_TIMING: TemplateTiming = { leadIn: 0, min: 1, tail: 0, beatTail: 0 };

interface ShotCtx {
  scene: Scene;
  shot: Shot;
  flat: FlatLayout;
  timing: TemplateTiming;
  /** Ordinal targets (item1..itemN ...) grouped by items slot: hidden until revealed. */
  groups: string[][];
  lines: PreparedLine[];
  firstInScene: boolean;
  lastInScene: boolean;
}

/** Names generated from `items` slots, in ordinal order. */
function ordinalGroups(template: TemplateManifest | undefined, flat: FlatLayout): string[][] {
  const groups: string[][] = [];
  for (const spec of Object.values(template?.slots ?? {})) {
    if (spec.kind !== 'items') continue;
    const number = (name: string): number => Number(name.slice(spec.ordinal.length));
    const names = flat.targets.filter((t) => t.startsWith(spec.ordinal) && /^\d+$/.test(t.slice(spec.ordinal.length))).sort((a, b) => number(a) - number(b));
    if (names.length > 0) groups.push(names);
  }
  return groups;
}

export function compileTimeline(input: CompileInput): CompileOutput {
  const cfg = resolveConfig(input.cfg);
  const { storyboard, catalog } = input;
  const targetS = input.targetS ?? storyboard.meta.target_seconds;
  const compilerVersion = input.compilerVersion ?? COMPILER_VERSION;
  const diags: Diag[] = [];

  // ---------------------------------------------------------------- 1. per-shot context: template, flat layout, prepared lines
  const ctxs: ShotCtx[] = [];
  // a scene without shots cannot be timed; report it and carry on with the rest (a valid storyboard never has one)
  const sceneList = storyboard.scenes.filter((scene) => {
    if (scene.shots.length === 0) diags.push({ level: 'error', code: 'EMPTY_SCENE', msg: `scene ${scene.id} has no shots; skipped`, ref: scene.id });
    return scene.shots.length > 0;
  });
  if (sceneList.length === 0) diags.push({ level: 'error', code: 'EMPTY_STORYBOARD', msg: 'the storyboard has no scenes with shots; the timeline is empty' });
  for (const scene of sceneList) {
    scene.shots.forEach((shot, shotIndex) => {
      let template: TemplateManifest | undefined;
      try {
        template = catalog.template(String(shot.layout.template));
      } catch {
        diags.push({ level: 'error', code: 'UNKNOWN_TEMPLATE', msg: `unknown template "${String(shot.layout.template)}"`, ref: shot.id });
      }
      let flat: FlatLayout = { text: {}, data: {}, targets: [] };
      if (template) {
        const flattened = flattenLayout(shot.layout, template);
        flat = flattened.flat;
        for (const problem of flattened.problems) diags.push({ level: 'warn', code: 'LAYOUT_PROBLEM', msg: problem, ref: shot.id });
      }
      const lines = shot.lines.map((line) => prepareLine(line, Object.hasOwn(input.facts, line.id) ? input.facts[line.id] : undefined, cfg, diags));
      ctxs.push({
        scene,
        shot,
        flat,
        timing: template?.timing ?? NO_TIMING,
        groups: ordinalGroups(template, flat),
        lines,
        firstInScene: shotIndex === 0,
        lastInScene: shotIndex === scene.shots.length - 1,
      });
    });
  }

  // ---------------------------------------------------------------- 2. transitions (scene boundaries only), shortened to fit their neighbours
  const holdFramesOf = (ctx: ShotCtx): number => msToFramesCeil(ctx.shot.hold_ms);
  const minFramesOf = (i: number): number => {
    const ctx = ctxs[i] as ShotCtx;
    return shotBounds(ctx.timing, holdFramesOf(ctx), cfg).minFrames;
  };
  const dIn: number[] = ctxs.map(() => 0);
  const transitionIn = new Map<number, { id: string; frames: number }>();
  ctxs.forEach((ctx, i) => {
    if (!ctx.firstInScene) return;
    const id = ctx.scene.transition_in;
    if (i === 0) {
      if (id !== 'tr.cut') diags.push({ level: 'info', code: 'FIRST_TRANSITION_IGNORED', msg: `the first scene has nothing to transition from; ${id} ignored`, ref: ctx.scene.id });
      return;
    }
    let frames = 0;
    try {
      frames = catalog.transition(id).frames;
    } catch {
      diags.push({ level: 'error', code: 'UNKNOWN_TRANSITION', msg: `unknown transition "${id}"; using a hard cut`, ref: ctx.scene.id });
    }
    // Remotion's rule: a transition may not be longer than the shorter neighbour (and must leave one frame of each shot untouched)
    const room = Math.max(0, Math.min(minFramesOf(i - 1), minFramesOf(i)) - 1);
    if (frames > room) {
      diags.push({ level: 'warn', code: 'TRANSITION_SHORTENED', msg: `${id} (${frames} frames) shortened to ${room}: the neighbouring shots are only ${room + 1} frames long at minimum`, ref: ctx.scene.id });
      frames = room;
    }
    if (frames > 0) {
      dIn[i] = frames;
      transitionIn.set(i, { id, frames });
    }
  });

  // ---------------------------------------------------------------- 3. sequence the shots (lines, gaps, overlaps) and resolve their beats
  const inputs: ShotInput[] = ctxs.map((ctx, i) => ({
    id: ctx.shot.id,
    lines: ctx.lines,
    timing: ctx.timing,
    holdFrames: holdFramesOf(ctx),
    dIn: dIn[i] as number,
    dOut: dIn[i + 1] ?? 0,
    sceneEnd: ctx.lastInScene,
  }));

  const leadCache = new Map<string, number>();
  const leadFrames = (act: string): number => {
    const hit = leadCache.get(act);
    if (hit !== undefined) return hit;
    let lead = 0;
    try {
      lead = catalog.beatAct(act).leadFrames;
    } catch {
      diags.push({ level: 'warn', code: 'UNKNOWN_BEAT_ACT', msg: `unknown beat act "${act}"; no visual lead applied`, ref: act });
    }
    leadCache.set(act, lead);
    return lead;
  };

  const sequenced = sequenceShots(inputs, cfg, (i, placed: readonly PlacedLine[], contentFrom, contentTo): ResolvedBeat[] => {
    const ctx = ctxs[i] as ShotCtx;
    const authored = resolveBeats({
      shotId: ctx.shot.id,
      beats: ctx.shot.beats,
      lines: placed.map((p) => ({
        id: p.line.id,
        from: p.from,
        to: p.to,
        words: p.line.words.map((w) => ({ from: p.from + w.from, to: p.from + w.to })),
        anchors: p.line.anchors,
      })),
      contentFrom,
      contentTo,
      leadFrames,
    });
    const synthesized = synthesizeReveals({ shotId: ctx.shot.id, groups: ctx.groups, beats: authored.beats, contentFrom, contentTo, minSpacing: cfg.minRevealSpacingFrames });
    diags.push(...authored.diags, ...synthesized.diags);
    return sortBeats([...authored.beats, ...synthesized.beats]);
  });
  diags.push(...sequenced.diags);
  const placedShots = sequenced.shots;
  const totalFrames: Frame = placedShots[placedShots.length - 1]?.end ?? 0;

  // ---------------------------------------------------------------- 4. assemble scenes and shots
  let shotCursor = 0;
  const scenes: ResolvedScene[] = sceneList.map((scene) => {
    const firstIndex = shotCursor;
    const shots = scene.shots.map((): ResolvedShot => {
      const i = shotCursor++;
      const ctx = ctxs[i] as ShotCtx;
      const p = placedShots[i] as (typeof placedShots)[number];
      return {
        id: ctx.shot.id,
        from: p.from,
        frames: p.end - p.from,
        contentFrom: p.contentFrom,
        contentTo: p.contentTo,
        template: String(ctx.shot.layout.template),
        text: ctx.flat.text,
        data: ctx.flat.data,
        actors: resolveActors(ctx.shot.layout),
        props: resolveProps(ctx.shot.layout),
        camera: { move: ctx.shot.camera.move, focus: ctx.shot.camera.focus },
        lines: p.lines.map((pl) => ({
          id: pl.line.id,
          cast: pl.line.cast,
          text: pl.line.text,
          from: pl.from,
          to: pl.to,
          words: pl.line.words.map((w, k) => ({ i: k, text: w.text, from: pl.from + w.from, to: pl.from + w.to, ...(w.est ? { est: true as const } : {}) })),
        })),
        beats: p.beats,
      };
    });
    const first = placedShots[firstIndex] as (typeof placedShots)[number];
    const last = placedShots[shotCursor - 1] as (typeof placedShots)[number];
    const tr = transitionIn.get(firstIndex);
    return { id: scene.id, from: first.from, frames: last.end - first.from, bg: scene.bg, ...(tr ? { transitionIn: tr } : {}), shots };
  });

  // ---------------------------------------------------------------- 5. audio plan
  const allLines = placedShots.flatMap((p) => p.lines);
  const voiceOf = new Map(storyboard.cast.map((c) => [c.id, c.voice]));
  const voiceGain = new Map<string, number>();
  const gainOf = (voiceId: string | undefined, ref: string): number => {
    if (voiceId === undefined) {
      diags.push({ level: 'error', code: 'UNKNOWN_SPEAKER', msg: `line ${ref} has a speaker who is not in the cast; no voice gain applied`, ref });
      return 0;
    }
    const hit = voiceGain.get(voiceId);
    if (hit !== undefined) return hit;
    let gain = 0;
    try {
      gain = catalog.voice(voiceId).gainDb;
    } catch {
      diags.push({ level: 'error', code: 'UNKNOWN_VOICE', msg: `unknown voice "${voiceId}"; no voice gain applied`, ref: voiceId });
    }
    voiceGain.set(voiceId, gain);
    return gain;
  };

  const narration: AudioPlan['narration'] = [];
  for (const pl of allLines) {
    const voiceGainDb = gainOf(voiceOf.get(pl.line.cast), pl.line.id); // also reports an unknown speaker or voice
    const facts = pl.line.facts;
    if (!facts) continue; // MISSING_FACTS: nothing to play
    narration.push({
      line: pl.line.id,
      cast: pl.line.cast,
      file: facts.pcm,
      offset: pl.from * SPF,
      length: facts.samples,
      gainDb: narrationGainDb(facts, voiceGainDb, cfg.narration),
    });
  }

  const lastCtx = ctxs[ctxs.length - 1];
  const lastTail = lastCtx ? shotBounds(lastCtx.timing, holdFramesOf(lastCtx), cfg).holdOut : cfg.holdOutFrames;
  const musicManifest = chooseMusic(catalog, storyboard.meta.music_mood, diags);
  const music: AudioPlan['music'] = musicManifest ? [planMusic({ manifest: musicManifest, totalFrames, lastTailFrames: lastTail, cfg: cfg.music })] : [];

  const requests: SfxRequest[] = [];
  for (const p of placedShots) {
    for (const beat of p.beats) {
      if (beat.act === 'sfx' && beat.ref !== undefined) requests.push({ frame: beat.frame, asset: beat.ref, src: 'beat' });
      let defaultSfx: string | undefined;
      try {
        defaultSfx = catalog.beatAct(beat.act).defaultSfx;
      } catch {
        // an unknown act was already reported by leadFrames()
      }
      if (defaultSfx !== undefined) requests.push({ frame: beat.frame, asset: defaultSfx, src: 'default' });
    }
  }

  const audio: AudioPlan = {
    totalSamples: totalFrames * SPF,
    narration,
    music,
    duck: buildDuck(
      narration.map((n) => ({ from: n.offset / SPF, to: n.offset / SPF + Math.max(1, Math.ceil(n.length / SPF)) })),
      totalFrames,
      cfg.duck,
    ),
    sfx: buildSfxCues(requests, catalog, cfg, diags),
    master: { lufs: -14, tp: -1.5 },
  };

  // ---------------------------------------------------------------- 6. captions (one segmentation per format)
  const captionWords: CaptionWordIn[] = [];
  for (const pl of allLines) {
    pl.line.words.forEach((w) => captionWords.push({ i: captionWords.length, line: pl.line.id, text: w.text, from: pl.from + w.from, to: pl.from + w.to, cast: pl.line.cast }));
  }
  const landscape = segmentCaptions(captionWords, catalog.captionProfile('landscape'), { cfg: cfg.captions, endFrame: totalFrames, format: 'landscape' });
  const portrait = segmentCaptions(captionWords, catalog.captionProfile('portrait'), { cfg: cfg.captions, endFrame: totalFrames, format: 'portrait' });
  diags.push(...landscape.diags, ...portrait.diags);

  // ---------------------------------------------------------------- 7. visemes: only lines that are actually played move a mouth
  const spokenLines: SpokenLine[] = allLines
    .filter((pl) => pl.line.facts !== undefined)
    .map((pl) => ({ cast: pl.line.cast, from: pl.from, words: pl.line.words.map((w) => ({ text: w.text, from: pl.from + w.from, to: pl.from + w.to })) }));

  // ---------------------------------------------------------------- 8. fit report
  const voices: Record<string, { words: number; seconds: number }> = {};
  const fitScenes: FitReport['scenes'] = scenes.map((scene, k) => {
    let words = 0;
    let voiceSamples = 0;
    for (const line of ctxs.filter((c) => c.scene === sceneList[k]).flatMap((c) => c.lines)) {
      words += line.words.length;
      if (!line.facts) continue;
      voiceSamples += line.samples;
      const voice = voiceOf.get(line.cast);
      if (voice !== undefined) {
        const v = voices[voice] ?? { words: 0, seconds: 0 };
        v.words += line.words.length;
        v.seconds += line.samples / SR;
        voices[voice] = v;
      }
    }
    return { id: scene.id, frames: scene.frames, words, voiceSeconds: voiceSamples / SR };
  });
  const fit = buildFitReport({ totalFrames, targetS, scenes: fitScenes, voices, cfg: cfg.fit });

  // ---------------------------------------------------------------- 9. key and result
  const factKeys: Record<string, string | null> = {};
  for (const ctx of ctxs) for (const line of ctx.lines) factKeys[line.id] = line.facts?.key ?? null;
  const key = hashOf({
    storyboard,
    catalogHash: catalog.hash,
    factKeys,
    cfg,
    compilerVersion,
    // the target only changes the fit report; fold it in only when it is not already part of the storyboard
    ...(targetS !== storyboard.meta.target_seconds ? { targetS } : {}),
  });

  const timeline: ResolvedTimeline = {
    schema: 'ideareel.timeline/1',
    key,
    seed: key.slice(0, 12),
    fps: FPS,
    sr: SR,
    totalFrames,
    meta: { title: storyboard.meta.title, palette: storyboard.meta.palette, musicMood: musicManifest?.mood ?? storyboard.meta.music_mood, ...(storyboard.meta.captions === 'pop' ? { captions: 'pop' as const } : {}) },
    cast: storyboard.cast.map((c) => ({ id: c.id, name: c.name, char: c.char, variant: c.variant, role: c.role })),
    scenes,
    visemes: buildVisemes(storyboard.cast, spokenLines, cfg.visemeLeadFrames),
    captions: {
      words: captionWords.map((w) => ({ i: w.i, line: w.line, text: w.text, from: w.from, to: w.to })),
      cues: { landscape: landscape.cues, portrait: portrait.cues },
    },
    audio,
    fit,
    diagnostics: [...diags],
  };
  return { timeline, diags };
}

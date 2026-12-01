import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  FakeTts,
  KokoroTts,
  KokoroUnavailableError,
  SayTts,
  buildStems,
  defaultGeneratedDir,
  masterAudio,
  muxFinal,
  synthesizeLineDetailed,
  toSrt,
  toVtt,
  type MasterResult,
  type TtsEngine,
} from '@ideareel/audio';
import { creditsText } from '@ideareel/catalog';
import { compileTimeline } from '@ideareel/compiler';
import { ResolvedTimelineSchema, UtteranceFactsSchema, formatLabel, type FormatId, type ResolvedTimeline, type Storyboard, type UtteranceFacts } from '@ideareel/contracts';
import { hasErrors, validateStoryboard } from '@ideareel/contracts/validate';
import { assertBrowserAvailable, browserChoice, spawnWorker, type CheckResult, type WorkerEvent } from '@ideareel/renderer/node';
import { formatDiags, type Context } from '../context.ts';
import { sourcesText, usedAssetIds } from '../credits.ts';
import { CliError, EXIT } from '../errors.ts';
import { readJson, writeJsonAtomic, type ProjectPaths } from '../project.ts';
import { runQa } from '../qa/run.ts';
import type { GateResult } from '../qa/gates.ts';
import { projectStatus } from './project-commands.ts';

// The pipeline stages that run after the storyboard exists: voice -> compile -> check -> render -> qa.
// Each stage reads the previous stage's file from the project directory and writes its own, so any stage can be re-run alone.

/** Engines the CLI can build. The config only offers kokoro and say; `fake` (deterministic tones) is for tests and demos. */
export const ENGINE_IDS = ['say', 'kokoro', 'fake'] as const;
/** The seed is part of every utterance's cache key; one constant keeps identical lines shared between projects. */
const VOICE_SEED = 'ideareel';

const cacheDir = (ctx: Context): string => path.join(ctx.repoRoot, '.ideareel', 'cache');
const formatTag = (format: FormatId): string => (formatLabel(format) === '16:9' ? '16x9' : '9x16');
const baseName = (project: ProjectPaths): string => project.slug.replace(/^\d{8}-/, '');
const outFile = (project: ProjectPaths, format: FormatId, ext: string): string => path.join(project.out, `${baseName(project)}.${formatTag(format)}.${ext}`);

function loadStoryboard(ctx: Context, project: ProjectPaths): Storyboard {
  const result = validateStoryboard(readJson<unknown>(project.storyboard), ctx.view());
  if (!result.storyboard || hasErrors(result.diags)) {
    for (const line of formatDiags(result.diags)) ctx.say(line);
    throw new CliError(`${project.slug}: storyboard.json has errors; fix them (see \`ideareel validate\`) and re-run`, EXIT.storyboard);
  }
  return result.storyboard;
}

function requireFresh(project: ProjectPaths, stagePrefix: string, command: string): void {
  const row = projectStatus(project).find((r) => r.stage.startsWith(stagePrefix));
  if (!row || row.state === 'fresh') return;
  const why = row.state === 'missing' ? 'does not exist yet' : 'is older than its input';
  throw new CliError(`${row.file} ${why}: run \`ideareel ${command} -p ${project.slug}\` first`, EXIT.environment);
}

function loadTimeline(project: ProjectPaths): ResolvedTimeline {
  requireFresh(project, 'voice', 'voice');
  requireFresh(project, 'compile', 'compile');
  return ResolvedTimelineSchema.parse(readJson<unknown>(project.timeline));
}

/** One line per progress step instead of one per frame: every 10% on a terminal, every 5% as JSON events. */
function progressReporter(ctx: Context, label: string): (e: WorkerEvent) => void {
  const step = ctx.json ? 5 : 10;
  let next = step;
  return (e) => {
    if (e.event !== 'progress') return;
    const total = Number(e.totalFrames);
    const done = Number(e.encodedFrames);
    if (!(total > 0)) return;
    const pct = Math.floor((done / total) * 100);
    if (pct < next) return;
    next = pct - (pct % step) + step;
    ctx.say(`  ${label}: ${pct}%`);
    ctx.event({ event: 'progress', label, pct });
  };
}

function checkBrowser(ctx: Context): void {
  try {
    assertBrowserAvailable(ctx.repoRoot, browserChoice(ctx.config.render.browserExecutable));
  } catch (e) {
    throw new CliError(e instanceof Error ? e.message : String(e), EXIT.environment);
  }
}

// ---------------------------------------------------------------- voice

export function makeEngine(id: string, ctx: Context): TtsEngine {
  switch (id) {
    case 'say':
      return new SayTts();
    case 'kokoro':
      return new KokoroTts({ home: ctx.home, device: ctx.config.voice.device, onNote: (note) => ctx.say(`  voice note: ${note}`) });
    case 'fake':
      return new FakeTts();
    default:
      throw new CliError(`unknown voice engine "${id}" (expected ${ENGINE_IDS.join(', ')})`, EXIT.environment);
  }
}

/** voice.json: how facts.json was produced. render reads it to refuse development voices in final videos. */
export interface VoiceRecord {
  schema: 'ideareel.voice/1';
  engine: string;
  fingerprint: string;
  seed: string;
  voices: string[];
  lines: Record<string, { key: string; voice: string; cached: boolean }>;
  synthesized: number;
  cached: number;
}

export interface VoiceOutcome {
  synthesized: number;
  cached: number;
  lines: number;
}

/** Synthesize every line (cache hits cost nothing) and write facts.json + voice.json. Editing one line synthesizes exactly one. */
export async function runVoice(ctx: Context, project: ProjectPaths, opts: { engine?: string | undefined }): Promise<VoiceOutcome> {
  const storyboard = loadStoryboard(ctx, project);
  const view = ctx.view();
  const engine = makeEngine(opts.engine ?? ctx.config.voice.engine, ctx);
  const voiceOf = new Map(storyboard.cast.map((c) => [c.id, c.voice]));

  const facts: Record<string, UtteranceFacts> = {};
  const lines: VoiceRecord['lines'] = {};
  let synthesized = 0;
  let cached = 0;
  try {
    for (const scene of storyboard.scenes) {
      for (const shot of scene.shots) {
        for (const line of shot.lines) {
          const voiceId = voiceOf.get(line.speaker);
          if (!voiceId) throw new CliError(`line ${line.id}: speaker "${line.speaker}" is not in the cast`, EXIT.storyboard);
          try {
            const result = await synthesizeLineDetailed({ engine, text: line.text, voice: view.voice(voiceId), seed: VOICE_SEED, cacheDir: cacheDir(ctx) });
            facts[line.id] = result.facts;
            lines[line.id] = { key: result.facts.key, voice: voiceId, cached: result.cacheHit };
            if (result.cacheHit) cached++;
            else synthesized++;
            ctx.event({ event: 'line', id: line.id, cached: result.cacheHit });
          } catch (e) {
            if (e instanceof KokoroUnavailableError) throw new CliError(e.message, EXIT.environment);
            throw e;
          }
        }
      }
    }
  } finally {
    await engine.close?.(); // stops the Kokoro worker process (a forgotten one would keep Node alive)
  }

  writeJsonAtomic(project.facts, facts);
  const record: VoiceRecord = {
    schema: 'ideareel.voice/1',
    engine: engine.id,
    fingerprint: engine.fingerprint(),
    seed: VOICE_SEED,
    voices: [...new Set(Object.values(lines).map((l) => l.voice))].sort(),
    lines,
    synthesized,
    cached,
  };
  writeJsonAtomic(path.join(project.root, 'voice.json'), record);
  ctx.say(`voice ${project.slug} (${engine.id}): synthesized ${synthesized}, cached ${cached}`);
  ctx.event({ event: 'voice', engine: engine.id, synthesized, cached, lines: synthesized + cached });
  return { synthesized, cached, lines: synthesized + cached };
}

// ---------------------------------------------------------------- compile

export interface CompileOutcome {
  timeline: ResolvedTimeline;
  errors: number;
  warnings: number;
}

export function runCompile(ctx: Context, project: ProjectPaths): CompileOutcome {
  const storyboard = loadStoryboard(ctx, project);
  requireFresh(project, 'voice', 'voice');
  const rawFacts = readJson<Record<string, unknown>>(project.facts);
  const facts: Record<string, UtteranceFacts> = {};
  for (const [id, value] of Object.entries(rawFacts)) facts[id] = UtteranceFactsSchema.parse(value);

  const { timeline, diags } = compileTimeline({ storyboard, facts, catalog: ctx.view() });
  // the compiler is trusted but verified: a timeline the renderer would reject must never reach disk
  ResolvedTimelineSchema.parse(timeline);
  writeJsonAtomic(project.timeline, timeline);
  writeJsonAtomic(project.report, { stage: 'compile', diags });

  const seconds = timeline.totalFrames / 30;
  ctx.say(`compile ${project.slug}: ${timeline.scenes.length} scenes, ${timeline.totalFrames} frames = ${seconds.toFixed(1)} s (target ${timeline.fit.targetS} s, ${timeline.fit.devPct >= 0 ? '+' : ''}${timeline.fit.devPct.toFixed(0)}%, ${timeline.fit.status})`);
  for (const s of timeline.fit.scenes) ctx.say(`  ${s.id.padEnd(8)} ${String(s.frames).padStart(5)} frames  ${String(s.words).padStart(4)} words  ${s.voiceSeconds.toFixed(1)} s of speech`);
  for (const line of formatDiags(diags)) ctx.say(line);

  const errors = diags.filter((d) => d.level === 'error').length;
  const warnings = diags.filter((d) => d.level === 'warn').length;
  ctx.event({ event: 'compile', frames: timeline.totalFrames, seconds, fit: timeline.fit, errors, warnings, diags });
  if (errors > 0) {
    process.exitCode = EXIT.storyboard;
    ctx.say(`FAILED: ${errors} error(s), ${warnings} warning(s)`);
  } else if (timeline.fit.status === 'out_of_range') {
    process.exitCode = EXIT.fit;
    ctx.say(`FAILED: ${seconds.toFixed(1)} s is outside the 60-180 s range: lengthen or shorten the script`);
  } else {
    ctx.say(`ok${warnings ? `: ${warnings} warning(s)` : ''}`);
  }
  return { timeline, errors, warnings };
}

// ---------------------------------------------------------------- check

export interface CheckOptions {
  formats: FormatId[];
  contactSheet: boolean;
}

/** Render the settled frame of every shot in every format and fail on overflow, overlap or missing fonts. Exit 7 on any issue. */
export async function runCheck(ctx: Context, project: ProjectPaths, opts: CheckOptions): Promise<CheckResult> {
  const timeline = loadTimeline(project);
  checkBrowser(ctx);
  const outDir = path.join(project.work, 'check');
  ctx.say(`check ${project.slug}: ${timeline.scenes.reduce((n, s) => n + s.shots.length, 0)} shots x ${opts.formats.length} format(s)`);
  const done = await spawnWorker(
    {
      kind: 'check',
      repoRoot: ctx.repoRoot,
      timelinePath: project.timeline,
      browserExecutable: ctx.config.render.browserExecutable,
      formats: opts.formats,
      outDir,
      contactSheet: opts.contactSheet,
    },
    { jobDir: path.join(project.work, 'jobs') },
  );
  const result: CheckResult = { issues: (done.issues as CheckResult['issues']) ?? [], stills: (done.stills as CheckResult['stills']) ?? [], contactSheets: (done.contactSheets as CheckResult['contactSheets']) ?? {} };
  writeJsonAtomic(path.join(outDir, 'report.json'), result);

  for (const i of result.issues) ctx.say(`  ${i.code.padEnd(14)} ${i.format.padEnd(9)} ${i.shotId}${i.slot ? ` [${i.slot}]` : ''}: ${i.detail}`);
  for (const [format, file] of Object.entries(result.contactSheets)) ctx.say(`  contact sheet (${format}): ${path.relative(ctx.repoRoot, file)}`);
  ctx.event({ event: 'check', issues: result.issues, contactSheets: result.contactSheets, stills: result.stills.length });
  if (result.issues.length > 0) {
    process.exitCode = EXIT.gate;
    ctx.say(`FAILED: ${result.issues.length} layout issue(s)`);
  } else {
    ctx.say(`ok: ${result.stills.length} stills, no layout issues`);
  }
  return result;
}

// ---------------------------------------------------------------- render

export interface RenderOptions {
  formats: FormatId[];
  /** half-resolution preview: no final-file QA */
  draft: boolean;
  /** let a development voice (say, fake) through the dev-voice gate */
  allowDevVoice: boolean;
}

export interface RenderOutcome {
  files: Partial<Record<FormatId, string>>;
  gates: Partial<Record<FormatId, GateResult[]>>;
  ok: boolean;
}

function devVoiceUsed(project: ProjectPaths): boolean {
  const file = path.join(project.root, 'voice.json');
  if (!existsSync(file)) return true; // unknown provenance counts as a development voice
  const record = JSON.parse(readFileSync(file, 'utf8')) as Partial<VoiceRecord>;
  return record.engine !== 'kokoro';
}

const printGates = (ctx: Context, label: string, gates: readonly GateResult[]): void => {
  for (const g of gates) ctx.say(`  ${g.status.toUpperCase().padEnd(4)} ${label} ${g.id.padEnd(14)} ${g.detail}`);
};

/** Voice -> compile -> render: this stage assumes facts.json and timeline.json are fresh and does the rest, for every format. */
export async function runRender(ctx: Context, project: ProjectPaths, opts: RenderOptions): Promise<RenderOutcome> {
  const timeline = loadTimeline(project);
  const storyboard = loadStoryboard(ctx, project);
  checkBrowser(ctx);
  const view = ctx.view();
  mkdirSync(project.out, { recursive: true });
  const audioDir = path.join(project.work, 'audio');
  const videoDir = path.join(project.work, 'video');
  mkdirSync(videoDir, { recursive: true });
  const t0 = Date.now();

  // 1. the muted picture, one format at a time (Chrome already uses every core, so formats run in sequence)
  const muted: Partial<Record<FormatId, string>> = {};
  for (const format of opts.formats) {
    const out = path.join(videoDir, `${baseName(project)}.${formatTag(format)}.muted.mp4`);
    ctx.say(`render ${formatLabel(format)} (${opts.draft ? 'draft' : 'final'}): ${timeline.totalFrames} frames`);
    const done = await spawnWorker(
      {
        kind: 'render',
        repoRoot: ctx.repoRoot,
        timelinePath: project.timeline,
        browserExecutable: ctx.config.render.browserExecutable,
        format,
        quality: opts.draft ? 'draft' : 'final',
        out,
        concurrency: ctx.config.render.concurrency === 'auto' ? null : ctx.config.render.concurrency,
        captions: ctx.config.captions.burnIn,
      },
      { jobDir: path.join(project.work, 'jobs'), onEvent: progressReporter(ctx, formatLabel(format)) },
    );
    muted[format] = out;
    ctx.say(`  ${formatLabel(format)} picture done in ${(Number(done.ms) / 1000).toFixed(1)} s`);
  }

  // 2. captions and credits (identical for every video of this timeline)
  const srt: Partial<Record<FormatId, string>> = {};
  for (const format of opts.formats) {
    const cues = timeline.captions.cues[format];
    srt[format] = outFile(project, format, 'srt');
    writeFileSync(srt[format], toSrt(cues));
    writeFileSync(outFile(project, format, 'vtt'), toVtt(cues));
  }
  const voiceIds = [...new Set(storyboard.cast.map((c) => c.voice))];
  writeFileSync(path.join(project.out, 'credits.txt'), sourcesText(storyboard.meta.sources) + creditsText(view, usedAssetIds(timeline, voiceIds, view)));

  // 3. stems -> master -> mux -> QA. If the true peak of the AAC file lands too high, re-master once with a lower limiter ceiling.
  ctx.say('audio: stems, master (-14 LUFS), mux');
  const stems = await buildStems({ audio: timeline.audio, totalFrames: timeline.totalFrames, generatedDir: defaultGeneratedDir(), outDir: audioDir });
  for (const d of stems.diags) ctx.say(`  ${d.level.toUpperCase().padEnd(5)} ${d.code}: ${d.msg}`);

  const files: Partial<Record<FormatId, string>> = {};
  const gates: Partial<Record<FormatId, GateResult[]>> = {};
  const devVoice = devVoiceUsed(project);
  let master: MasterResult | undefined;
  for (const attempt of [0, 1]) {
    master = await masterAudio({ stems: stems.files, totalSamples: timeline.audio.totalSamples, out: path.join(audioDir, 'master.wav'), preLimiterTrimDb: attempt === 0 ? -0.8 : -1.8 }); // a first ceiling a little lower than the plain recipe: Kokoro's peaks are higher than macOS say's
    writeJsonAtomic(path.join(audioDir, 'master.json'), master);
    ctx.say(`  master: ${master.loudness.integrated.toFixed(1)} LUFS, true peak ${master.loudness.truePeak.toFixed(1)} dBTP (${master.method}${attempt === 1 ? ', retry with a lower ceiling' : ''})`);
    for (const format of opts.formats) {
      const mp4 = outFile(project, format, 'mp4');
      await muxFinal({ video: muted[format] as string, masterWav: path.join(audioDir, 'master.wav'), ...(ctx.config.captions.softSubs ? { srt: srt[format] as string } : {}), out: mp4 });
      files[format] = mp4;
    }
    if (opts.draft) break;
    let retry = false;
    for (const format of opts.formats) {
      const results = runQa({ mp4: files[format] as string, format, timeline, srt: srt[format] as string, usedDevVoice: devVoice, allowDevVoice: opts.allowDevVoice });
      gates[format] = results;
      if (results.some((g) => (g.id === 'true-peak' || g.id === 'loudness') && g.status === 'fail')) retry = true;
    }
    if (!retry || attempt === 1) break;
  }

  let ok = true;
  for (const format of opts.formats) {
    const results = gates[format];
    if (!results) continue;
    printGates(ctx, formatLabel(format), results.filter((g) => g.status !== 'pass'));
    writeJsonAtomic(path.join(project.out, `qa.${formatTag(format)}.json`), results);
    const failed = results.filter((g) => g.status === 'fail').length;
    if (failed > 0) ok = false;
    ctx.say(`qa ${formatLabel(format)}: ${results.filter((g) => g.status === 'pass').length} pass, ${results.filter((g) => g.status === 'warn').length} warn, ${failed} fail`);
  }
  if (opts.draft) ctx.say('draft: final-file QA skipped');

  for (const format of opts.formats) ctx.say(`  ${path.relative(ctx.repoRoot, files[format] as string)}`);
  ctx.say(`done in ${((Date.now() - t0) / 1000).toFixed(0)} s${ok ? '' : ': QA FAILED'}`);
  ctx.event({ event: 'render', files, ok, draft: opts.draft, seconds: Math.round((Date.now() - t0) / 1000) });
  if (!ok) process.exitCode = EXIT.gate;
  return { files, gates, ok };
}

// ---------------------------------------------------------------- qa

/** Run the final-file gates on the videos already in out/ (no rendering). Exit 7 when any gate fails. */
export function runQaCommand(ctx: Context, project: ProjectPaths, opts: { formats: FormatId[]; allowDevVoice: boolean }): RenderOutcome {
  const timeline = loadTimeline(project);
  const devVoice = devVoiceUsed(project);
  const files: Partial<Record<FormatId, string>> = {};
  const gates: Partial<Record<FormatId, GateResult[]>> = {};
  let ok = true;
  let found = 0;
  for (const format of opts.formats) {
    const mp4 = outFile(project, format, 'mp4');
    if (!existsSync(mp4)) {
      ctx.say(`qa ${formatLabel(format)}: ${path.relative(ctx.repoRoot, mp4)} does not exist: run \`ideareel render -p ${project.slug}\``);
      continue;
    }
    found++;
    const srt = outFile(project, format, 'srt');
    const results = runQa({ mp4, format, timeline, ...(existsSync(srt) ? { srt } : {}), usedDevVoice: devVoice, allowDevVoice: opts.allowDevVoice });
    files[format] = mp4;
    gates[format] = results;
    writeJsonAtomic(path.join(project.out, `qa.${formatTag(format)}.json`), results);
    printGates(ctx, formatLabel(format), results);
    const failed = results.filter((g) => g.status === 'fail').length;
    if (failed > 0) ok = false;
    ctx.say(`qa ${formatLabel(format)}: ${failed === 0 ? 'ok' : `${failed} gate(s) failed`}`);
  }
  if (found === 0) throw new CliError(`no rendered videos in ${path.relative(ctx.repoRoot, project.out)}: run \`ideareel render -p ${project.slug}\` first`, EXIT.environment);
  ctx.event({ event: 'qa', ok, gates });
  if (!ok) process.exitCode = EXIT.gate;
  return { files, gates, ok };
}

// ---------------------------------------------------------------- voice samples

const SAMPLE_TEXT = 'Hello! I am the voice you are listening to. Here is how I sound when I explain something clearly, one idea at a time.';

/** One WAV per catalog voice (cached like any line), so the owner can choose the narrator by ear: `afplay .ideareel/samples/<id>.wav`. */
export async function runVoiceSamples(ctx: Context, engineId: string): Promise<string[]> {
  const view = ctx.view();
  const engine = makeEngine(engineId, ctx);
  const dir = path.join(ctx.repoRoot, '.ideareel', 'samples');
  mkdirSync(dir, { recursive: true });
  const files: string[] = [];
  try {
    for (const id of view.ids('voice')) {
      const voice = view.voice(id);
      try {
        const { facts } = await synthesizeLineDetailed({ engine, text: SAMPLE_TEXT, voice, seed: VOICE_SEED, cacheDir: cacheDir(ctx) });
        const out = path.join(dir, `${engineId}-${id}.wav`);
        const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'f32le', '-ar', '48000', '-ac', '1', '-i', facts.pcm, out]);
        if (r.status !== 0) throw new Error(`ffmpeg could not write ${out}`);
        files.push(out);
        const preset = engineId === 'kokoro' ? voice.kokoro?.voice : voice.say?.voice;
        ctx.say(`  ${id.padEnd(20)} ${String(preset ?? '').padEnd(10)} ${voice.tags.filter((t) => t !== 'narrator').join(', ').padEnd(32)} afplay ${path.relative(ctx.repoRoot, out)}`);
        ctx.event({ event: 'sample', voice: id, file: out });
      } catch (e) {
        if (e instanceof KokoroUnavailableError) throw new CliError(e.message, EXIT.environment);
        throw e;
      }
    }
  } finally {
    await engine.close?.();
  }
  ctx.say(`${files.length} samples in ${path.relative(ctx.repoRoot, dir)}. Pick one with \`ideareel make ... --voice <id>\`.`);
  return files;
}

/** Set the narrator's voice in a project's storyboard (make --voice). */
export function applyNarratorVoice(ctx: Context, project: ProjectPaths, voiceId: string): void {
  if (!ctx.view().has(voiceId, 'voice')) throw new CliError(`unknown voice "${voiceId}" (known: ${ctx.view().ids('voice').join(', ')})`, EXIT.environment);
  const storyboard = readJson<Storyboard>(project.storyboard);
  const next = { ...storyboard, cast: storyboard.cast.map((c) => (c.role === 'narrator' ? { ...c, voice: voiceId } : c)) };
  writeJsonAtomic(project.storyboard, next);
}

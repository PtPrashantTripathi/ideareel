import path from 'node:path';
import { SPF, SR, type AudioPlan, type Diag } from '@ideareel/contracts';
import { resolveCatalogAudio } from '../library/resolve.ts';
import { dbToGain, peakDb, rmsDb } from '../pcm/analyze.ts';
import { decodeToF32 } from '../pcm/decode.ts';
import { readF32, writeF32 } from '../pcm/f32.ts';
import type { ToolPaths } from '../proc.ts';
import { applyGains, duckGains } from './duck.ts';
import { applyLinearFades } from './fades.ts';
import { NARRATION_FADE_IN_MS, NARRATION_FADE_OUT_MS, musicNormalizeGainDb, sfxNormalizeGainDb } from './gain.ts';
import { loopSource } from './music.ts';

// Stem building: the AudioPlan (from the timeline) becomes three raw f32le stems, each EXACTLY totalFrames * 1600 samples long:
//   narration  mono    clips at their sample offsets, per-clip gainDb, 6 ms fade-in / 25 ms fade-out
//   music      stereo  catalog bed looped/cross-faded per the plan, faded, normalised to about -28 dBFS RMS, times the duck envelope
//   sfx        mono    cues at their sample offsets (onset compensation is the compiler's), peaks about -12 dBFS
// ffmpeg then only has to mix, limit and master them (mix/master.ts).

export interface StemFiles {
  /** mono f32le */
  narration: string;
  /** stereo f32le, interleaved */
  music: string;
  /** mono f32le */
  sfx: string;
}

export type DecodeFn = (file: string, channels: 1 | 2) => Promise<Float32Array>;

export interface RenderStemsOptions {
  /** timeline.audio */
  audio: AudioPlan;
  /** timeline.totalFrames; must satisfy audio.totalSamples === totalFrames * 1600. */
  totalFrames: number;
  /** Directory that relative music/sfx `file` values are relative to (packages/catalog/generated). */
  generatedDir: string;
  /** Directory that a relative narration `file` is relative to. Default: the current working directory. */
  baseDir?: string;
  tools?: ToolPaths;
  /**
   * Replaces both the lookup under generatedDir and the ffmpeg decode of music/sfx files: it receives the plan's `file` value as
   * written. For tests that must not need ffmpeg or generated assets.
   */
  decode?: DecodeFn;
}

export interface StemData {
  totalSamples: number;
  narration: Float32Array;
  /** interleaved stereo: 2 * totalSamples values */
  music: Float32Array;
  sfx: Float32Array;
  diags: Diag[];
}

export interface BuildStemsOptions extends RenderStemsOptions {
  /** Where narration.f32, music.f32 and sfx.f32 are written. */
  outDir: string;
}

export interface BuiltStems {
  files: StemFiles;
  totalSamples: number;
  diags: Diag[];
}

const msToSamples = (ms: number): number => Math.round((ms * SR) / 1000);

/** Add `clip` into `stem` (interleaved, `channels` per frame) starting at sample frame `at`, ignoring whatever falls outside the stem. */
function mixInto(stem: Float32Array, channels: number, clip: Float32Array, at: number): void {
  const stemFrames = stem.length / channels;
  const frames = Math.min(Math.floor(clip.length / channels), stemFrames - at);
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) stem[(at + i) * channels + c] = (stem[(at + i) * channels + c] as number) + (clip[i * channels + c] as number);
  }
}

/** Build the three stems in memory. */
export async function renderStems(options: RenderStemsOptions): Promise<StemData> {
  const { audio, totalFrames } = options;
  const totalSamples = totalFrames * SPF;
  if (!Number.isInteger(totalFrames) || totalFrames <= 0) throw new Error(`totalFrames must be a positive integer (got ${totalFrames})`);
  if (audio.totalSamples !== totalSamples) {
    throw new Error(`audio plan totalSamples ${audio.totalSamples} does not equal totalFrames * ${SPF} = ${totalSamples}`);
  }
  const decode: DecodeFn = options.decode ?? ((file, channels) => decodeToF32(file, { channels, tools: options.tools }));
  const locate = (file: string): string => (options.decode ? file : resolveCatalogAudio(options.generatedDir, file));
  const baseDir = options.baseDir ?? '.';
  const diags: Diag[] = [];
  const warn = (code: string, msg: string, ref?: string): void => {
    diags.push(ref === undefined ? { level: 'warn', code, msg } : { level: 'warn', code, msg, ref });
  };
  const decoded = new Map<string, Promise<Float32Array>>();
  const decodeOnce = (file: string, channels: 1 | 2): Promise<Float32Array> => {
    const id = `${channels}:${file}`;
    let hit = decoded.get(id);
    if (!hit) {
      hit = decode(file, channels);
      decoded.set(id, hit);
    }
    return hit;
  };

  // ---- narration
  const narration = new Float32Array(totalSamples);
  const fadeIn = msToSamples(NARRATION_FADE_IN_MS);
  const fadeOut = msToSamples(NARRATION_FADE_OUT_MS);
  let previousEnd = 0;
  for (const clip of [...options.audio.narration].sort((a, b) => a.offset - b.offset)) {
    const data = readF32(path.resolve(baseDir, clip.file));
    if (data.length < clip.length) warn('NARRATION_SHORT', `${clip.file} has ${data.length} samples, the plan says ${clip.length}`, clip.line);
    const wanted = Math.min(clip.length, data.length);
    const usable = Math.min(wanted, totalSamples - clip.offset);
    if (usable <= 0) {
      warn('NARRATION_OUTSIDE', `clip starts at sample ${clip.offset}, at or beyond the end of the programme (${totalSamples})`, clip.line);
      continue;
    }
    if (usable < wanted) warn('NARRATION_CLIPPED', `clip runs ${wanted - usable} samples past the end of the programme and was cut`, clip.line);
    if (clip.offset < previousEnd) warn('NARRATION_OVERLAP', `clip starts ${previousEnd - clip.offset} samples before the previous clip ends`, clip.line);
    previousEnd = Math.max(previousEnd, clip.offset + usable);

    const samples = data.slice(0, usable);
    const gain = dbToGain(clip.gainDb);
    for (let i = 0; i < samples.length; i++) samples[i] = (samples[i] as number) * gain;
    applyLinearFades(samples, 1, fadeIn, fadeOut);
    mixInto(narration, 1, samples, clip.offset);
  }

  // ---- music
  const music = new Float32Array(totalSamples * 2);
  const gains = audio.music.some((m) => m.duck) ? duckGains(audio.duck, totalSamples) : undefined;
  for (const segment of audio.music) {
    const startSample = segment.from * SPF;
    const endSample = Math.min(segment.to * SPF, totalSamples);
    const length = endSample - startSample;
    if (length <= 0) {
      warn('MUSIC_EMPTY', `music ${segment.asset} covers no samples (frames ${segment.from}..${segment.to})`, segment.asset);
      continue;
    }
    const file = locate(segment.file);
    const source = await decodeOnce(file, 2);
    if (source.length === 0) throw new Error(`music file ${file} decoded to no samples`);
    const bed = loopSource(source, 2, length, segment.loop, segment.xfadeFrames * SPF);
    const normalizeDb = musicNormalizeGainDb(rmsDb(source, { gateDb: -50 }));
    const gain = dbToGain(normalizeDb + segment.gainDb);
    for (let i = 0; i < bed.length; i++) bed[i] = (bed[i] as number) * gain;
    applyLinearFades(bed, 2, segment.fadeInFrames * SPF, segment.fadeOutFrames * SPF);
    if (segment.duck && gains) applyGains(bed, 2, gains.subarray(startSample, endSample));
    mixInto(music, 2, bed, startSample);
  }

  // ---- sfx
  const sfx = new Float32Array(totalSamples);
  for (const cue of audio.sfx) {
    if (cue.offset >= totalSamples) {
      warn('SFX_OUTSIDE', `cue ${cue.asset} starts at sample ${cue.offset}, at or beyond the end of the programme`, cue.src);
      continue;
    }
    const source = await decodeOnce(locate(cue.file), 1);
    const gain = dbToGain(sfxNormalizeGainDb(peakDb(source)) + cue.gainDb);
    const scaled = source.map((v) => v * gain);
    mixInto(sfx, 1, scaled, cue.offset);
  }

  return { totalSamples, narration, music, sfx, diags };
}

/** Build the three stems and write them as raw f32le files into `outDir`. */
export async function buildStems(options: BuildStemsOptions): Promise<BuiltStems> {
  const data = await renderStems(options);
  const files: StemFiles = {
    narration: path.join(options.outDir, 'narration.f32'),
    music: path.join(options.outDir, 'music.f32'),
    sfx: path.join(options.outDir, 'sfx.f32'),
  };
  writeF32(files.narration, data.narration);
  writeF32(files.music, data.music);
  writeF32(files.sfx, data.sfx);
  return { files, totalSamples: data.totalSamples, diags: data.diags };
}

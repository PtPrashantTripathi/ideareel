import { dbToGain, gainToDb } from '../pcm/analyze.ts';
import type { StemFiles } from './stems.ts';

// The ffmpeg filter graphs, as pure string builders so they can be golden-tested without running ffmpeg. The recipe is the one
// proven by spike SP3 (docs/SPIKES.md, docs/DECISIONS.md): stems -> highpass + compressor on narration -> amix normalize=0 ->
// pre-limiter -> two-pass LINEAR loudnorm -> aresample 48k -> pad/trim to the exact programme length.

/** Master targets. -2.1 dBTP (not -1.5) because AAC adds about 0.5 dB of true peak: the final MP4 then lands near -1.7. */
export const MASTER_LUFS = -14;
export const MASTER_TRUE_PEAK = -2.1;

/** alimiter `limit` is linear amplitude. 0.5 = -6 dBFS (default ceiling), 0.0625 = -24 dBFS (lowest the adaptive step may ask for). */
export const PRE_LIMITER_MAX = 0.5;
export const PRE_LIMITER_MIN = 0.0625;
/** Margin between the limiter ceiling and the true-peak target, dB, so inter-sample peaks stay under the target in linear mode. */
export const PRE_LIMITER_MARGIN_DB = 0.4;

export const clampLimit = (limit: number): number => Math.min(PRE_LIMITER_MAX, Math.max(PRE_LIMITER_MIN, limit));

/** ffmpeg input arguments for the three raw stems (inputs 0, 1, 2 in the graphs below). */
export function stemInputArgs(stems: StemFiles): string[] {
  return [
    '-f', 'f32le', '-ar', '48000', '-ac', '1', '-i', stems.narration,
    '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', stems.music,
    '-f', 'f32le', '-ar', '48000', '-ac', '1', '-i', stems.sfx,
  ];
}

/** The mix: narration gets a 70 Hz high-pass and gentle compression, all three go stereo, amix WITHOUT normalisation, then the pre-limiter. Ends in label [mix]. */
export function mixGraph(limit: number): string {
  return (
    '[0:a]highpass=f=70,acompressor=threshold=0.1:ratio=2.5:attack=10:release=150,pan=stereo|c0=c0|c1=c0[n];' +
    '[2:a]pan=stereo|c0=c0|c1=c0[s];' +
    `[n][1:a][s]amix=inputs=3:normalize=0:duration=longest:dropout_transition=0,alimiter=limit=${limit.toFixed(4)}:level=0:attack=5:release=50[mix]`
  );
}

/** loudnorm outputs 192 kHz here; always return to 48 kHz and make the length exactly `totalSamples`. */
export function lengthFilter(totalSamples: number): string {
  return `aresample=48000,apad=whole_len=${totalSamples},atrim=end_sample=${totalSamples}`;
}

/** loudnorm's measurement block (strings exactly as ffmpeg printed them, so they can be fed back verbatim). */
export interface LoudnormMeasured {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
}

/** Pass 1: measure only. Output is discarded (-f null). */
export function measureGraph(limit: number, lufs: number, truePeak: number): string {
  return `${mixGraph(limit)};[mix]loudnorm=I=${lufs}:TP=${truePeak}:LRA=11:print_format=json[o]`;
}

/** Pass 2: linear normalisation with the measured values, then the length filter. `lra` is the loudness-range allowance. */
export function linearGraph(limit: number, m: LoudnormMeasured, lufs: number, truePeak: number, lra: number, totalSamples: number): string {
  return (
    `${mixGraph(limit)};[mix]loudnorm=I=${lufs}:TP=${truePeak}:LRA=${lra}:measured_I=${m.input_i}:measured_LRA=${m.input_lra}:` +
    `measured_TP=${m.input_tp}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true:print_format=json,${lengthFilter(totalSamples)}[o]`
  );
}

/** Fallback when loudnorm refuses linear mode: a plain gain to the target followed by a limiter at the true-peak target. */
export function gainLimitGraph(limit: number, gainDb: number, truePeak: number, totalSamples: number): string {
  return (
    `${mixGraph(limit)};[mix]volume=${gainDb.toFixed(3)}dB,` +
    `alimiter=limit=${dbToGain(truePeak).toFixed(4)}:level=0:attack=5:release=50,${lengthFilter(totalSamples)}[o]`
  );
}

/** Preview: the same mix, no loudnorm, +4 dB (after the limiter, so it cannot clip) to roughly match the mastered level. */
export function previewGraph(totalSamples: number): string {
  return `${mixGraph(PRE_LIMITER_MAX)};[mix]volume=4dB,${lengthFilter(totalSamples)}[o]`;
}

/** What one pre-limiter ceiling measured: pass-1 loudnorm numbers taken with `limit` in the mix. */
export interface LimiterProbe {
  /** alimiter `limit` (linear amplitude) the mix was measured with. */
  limit: number;
  inputI: number;
  inputTp: number;
}

export interface PreLimiterOptions {
  targetLufs: number;
  truePeakTarget: number;
  /** <= 0. Aims every ceiling this many dB lower (the QA gate's one retry passes -1). */
  trimDb: number;
}

export interface PreLimiterPlan {
  /** Gain linear loudnorm would have to apply to the last probe, dB. */
  requiredGainDb: number;
  /** True peak after that gain, dB. loudnorm refuses linear mode (and ffmpeg silently goes dynamic) when this is above the target. */
  predictedTpDb: number;
  /** true when the last probe already allows linear mode (or no lower ceiling is allowed), so measuring further is pointless. */
  done: boolean;
  /** The ceiling to measure next; set only when !done. */
  next?: number;
}

/** The limiter ceiling before pass 1: -6 dBFS, lowered by `trimDb`. */
export const initialLimit = (trimDb: number): number => clampLimit(PRE_LIMITER_MAX * dbToGain(trimDb));

const LINEAR_SLACK_DB = 0.1;
const FALLBACK_SLOPE = 0.6;
const MIN_STEP_DB = 0.25;

/**
 * The adaptive pre-limiter (SP3). loudnorm only runs in LINEAR mode when the gain it must apply keeps the true peak under the
 * target. After the limiter the mix's peak sits at the ceiling, so the ceiling is chosen to leave room for that gain:
 *     first step:  ceiling_dBFS = TP_target - required_gain - 0.4 dB          (the proven SP3 formula, clamped to [0.0625, 0.5])
 * Lowering the ceiling also lowers the measured loudness (more gain is then required), so one step can undershoot on peaky
 * material; later steps therefore follow the secant through the last two probes until the prediction lands under the target.
 *
 * @param history every probe so far, in order; at least one.
 */
export function planPreLimiter(history: readonly LimiterProbe[], options: PreLimiterOptions): PreLimiterPlan {
  const last = history[history.length - 1];
  if (!last) throw new Error('planPreLimiter needs at least one probe');
  const requiredGainDb = options.targetLufs - last.inputI;
  const predictedOf = (probe: LimiterProbe): number => probe.inputTp + options.targetLufs - probe.inputI;
  const predictedTpDb = predictedOf(last);
  const aim = options.truePeakTarget - PRE_LIMITER_MARGIN_DB + options.trimDb;
  const floor = gainToDb(PRE_LIMITER_MIN);
  const lastDb = gainToDb(last.limit);

  if (predictedTpDb <= options.truePeakTarget - LINEAR_SLACK_DB || lastDb <= floor + 1e-9) return { requiredGainDb, predictedTpDb, done: true };

  let nextDb: number;
  const before = history[history.length - 2];
  if (!before) {
    nextDb = aim - requiredGainDb;
  } else {
    const slope = (predictedTpDb - predictedOf(before)) / (lastDb - gainToDb(before.limit));
    nextDb = lastDb - (predictedTpDb - aim) / (Number.isFinite(slope) && slope >= 0.05 && slope <= 1.5 ? slope : FALLBACK_SLOPE);
  }
  nextDb = Math.min(nextDb, lastDb - MIN_STEP_DB); // always make progress
  return { requiredGainDb, predictedTpDb, done: false, next: clampLimit(dbToGain(nextDb)) };
}

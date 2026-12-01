import type { Diag } from '@ideareel/contracts';
import { produceAtomic } from '../fsx.ts';
import { gainToDb } from '../pcm/analyze.ts';
import { ffmpeg, lastJsonObject, type ToolPaths } from '../proc.ts';
import {
  MASTER_LUFS,
  MASTER_TRUE_PEAK,
  gainLimitGraph,
  initialLimit,
  linearGraph,
  measureGraph,
  planPreLimiter,
  previewGraph,
  stemInputArgs,
  type LimiterProbe,
  type LoudnormMeasured,
} from './graph.ts';
import { measureLoudness, type Loudness } from './loudness.ts';
import type { StemFiles } from './stems.ts';

// Mastering: three stems -> master.wav at -14 LUFS with a true-peak ceiling, exactly totalSamples long.
// The recipe is spike SP3's: measure, make the pre-limiter ceiling adaptive so loudnorm can run in LINEAR mode (otherwise ffmpeg
// silently falls back to dynamic mode, which pumps on speech), re-measure, then pass 2 with linear=true.
// SP3 needed one adaptive step; peakier material (limiting lowers the loudness too) needs a few, so the step repeats, following the
// secant, until the prediction fits (MAX_ADAPTIVE_STEPS). If loudnorm still refuses linear mode, the documented fallback is a plain
// gain plus a limiter.

export interface MasterOptions {
  stems: StemFiles;
  /** timeline.audio.totalSamples; the master is padded or trimmed to exactly this many samples. */
  totalSamples: number;
  /** Output WAV (24-bit, 48 kHz, stereo). Written atomically. */
  out: string;
  /** Integrated loudness target, LUFS. Default -14. */
  targetLufs?: number;
  /** True-peak target of the master, dBTP. Default -2.1 (AAC adds about 0.5 dB, so the final MP4 lands near -1.7). */
  truePeakTarget?: number;
  /**
   * Lowers every pre-limiter ceiling by this many dB (give a negative number). The QA gate's one automatic retry passes -1.
   * Default 0.
   */
  preLimiterTrimDb?: number;
  tools?: ToolPaths;
}

export interface MasterResult {
  file: string;
  totalSamples: number;
  /** What loudnorm's pass 2 reported: 'linear' (wanted) or 'dynamic' (it refused linear). */
  normalizationType: string;
  /** How the written file was actually produced: loudnorm linear, or the plain gain + alimiter fallback. */
  method: 'linear' | 'gain-limit';
  /** ebur128 measurement of the written master. */
  loudness: Loudness;
  preLimiter: {
    /** alimiter `limit` (linear amplitude) of the final mix. */
    limit: number;
    limitDbfs: number;
    /** true when pass 1 predicted a true-peak overshoot and the ceiling was lowered. */
    adaptive: boolean;
    /** How many times the ceiling was lowered and the mix re-measured (0 when the default ceiling already allowed linear mode). */
    steps: number;
    requiredGainDb: number;
    predictedTpDb: number;
  };
  /** The pass-1 measurement (taken with the final limiter) that pass 2 consumed. */
  measured: LoudnormMeasured;
  diags: Diag[];
}

/** Upper bound on pre-limiter re-measurements (each is one fast analysis pass over the stems). */
export const MAX_ADAPTIVE_STEPS = 4;

async function measurePass(stems: StemFiles, limit: number, lufs: number, tp: number, tools?: ToolPaths): Promise<LoudnormMeasured> {
  const { stderr } = await ffmpeg([...stemInputArgs(stems), '-filter_complex', measureGraph(limit, lufs, tp), '-map', '[o]', '-f', 'null', '-'], tools);
  const json = lastJsonObject(stderr);
  const measured: LoudnormMeasured = {
    input_i: json.input_i ?? '',
    input_tp: json.input_tp ?? '',
    input_lra: json.input_lra ?? '',
    input_thresh: json.input_thresh ?? '',
    target_offset: json.target_offset ?? '',
  };
  if (!Number.isFinite(Number(measured.input_i))) {
    throw new Error('the mix is silent (loudnorm measured no signal): check that narration, music or SFX made it into the stems');
  }
  return measured;
}

/** Master the stems. Throws when the mix is silent or ffmpeg fails; reports a soft failure to reach linear mode as a diag. */
export async function masterAudio(options: MasterOptions): Promise<MasterResult> {
  const lufs = options.targetLufs ?? MASTER_LUFS;
  const tp = options.truePeakTarget ?? MASTER_TRUE_PEAK;
  const trimDb = options.preLimiterTrimDb ?? 0;
  const { stems, totalSamples, tools } = options;
  const diags: Diag[] = [];

  // pass 1 at the default ceiling, then lower the ceiling (re-measuring each time) until linear mode is reachable
  let limit = initialLimit(trimDb);
  let measured = await measurePass(stems, limit, lufs, tp, tools);
  const history: LimiterProbe[] = [{ limit, inputI: Number(measured.input_i), inputTp: Number(measured.input_tp) }];
  let plan = planPreLimiter(history, { targetLufs: lufs, truePeakTarget: tp, trimDb });
  let steps = 0;
  while (!plan.done && plan.next !== undefined && steps < MAX_ADAPTIVE_STEPS) {
    limit = plan.next;
    measured = await measurePass(stems, limit, lufs, tp, tools);
    history.push({ limit, inputI: Number(measured.input_i), inputTp: Number(measured.input_tp) });
    plan = planPreLimiter(history, { targetLufs: lufs, truePeakTarget: tp, trimDb });
    steps += 1;
  }

  // pass 2. A loudness range above loudnorm's LRA allowance also forces dynamic mode, so the allowance follows the measurement.
  const lra = Math.min(50, Math.max(11, Math.ceil(Number(measured.input_lra))));
  let normalizationType = '';
  let method: MasterResult['method'] = 'linear';
  await produceAtomic(options.out, async (temp) => {
    const pass2 = await ffmpeg(
      [...stemInputArgs(stems), '-filter_complex', linearGraph(limit, measured, lufs, tp, lra, totalSamples), '-map', '[o]', '-c:a', 'pcm_s24le', temp],
      tools,
    );
    normalizationType = lastJsonObject(pass2.stderr).normalization_type ?? '';
    if (normalizationType === 'linear') return;

    method = 'gain-limit';
    diags.push({
      level: 'warn',
      code: 'LOUDNORM_NOT_LINEAR',
      msg: `loudnorm reported "${normalizationType}" instead of linear; mastered with a plain gain and a limiter instead`,
    });
    const gainDb = lufs - Number(measured.input_i);
    await ffmpeg([...stemInputArgs(stems), '-filter_complex', gainLimitGraph(limit, gainDb, tp, totalSamples), '-map', '[o]', '-c:a', 'pcm_s24le', temp], tools);
  });

  const loudness = await measureLoudness(options.out, tools);
  return {
    file: options.out,
    totalSamples,
    normalizationType,
    method,
    loudness,
    preLimiter: {
      limit,
      limitDbfs: gainToDb(limit),
      adaptive: steps > 0,
      steps,
      requiredGainDb: plan.requiredGainDb,
      predictedTpDb: plan.predictedTpDb,
    },
    measured,
    diags,
  };
}

export interface PreviewOptions {
  stems: StemFiles;
  totalSamples: number;
  /** Output WAV (16-bit, 48 kHz, stereo). Written atomically. */
  out: string;
  tools?: ToolPaths;
}

export interface PreviewResult {
  file: string;
  totalSamples: number;
}

/**
 * The Studio preview: the same mix without loudnorm, +4 dB, 16-bit. One ffmpeg pass over the stems (about a second for a 3-minute
 * programme), so it is cheap to rebuild after every edit.
 */
export async function previewMix(options: PreviewOptions): Promise<PreviewResult> {
  await produceAtomic(options.out, async (temp) => {
    await ffmpeg([...stemInputArgs(options.stems), '-filter_complex', previewGraph(options.totalSamples), '-map', '[o]', '-c:a', 'pcm_s16le', temp], options.tools);
  });
  return { file: options.out, totalSamples: options.totalSamples };
}

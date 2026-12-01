import { SILENCE_DB } from '../pcm/analyze.ts';

// Level policy for the stems (docs/design/02-audio-timeline.md section 5). The compiler decides per-clip gainDb for narration;
// the stems builder normalises music and SFX itself because only it decodes those files.

/** The music stem sits about this far below full scale (RMS) before ducking, so the narration at about -20 dBFS stays on top. */
export const MUSIC_STEM_TARGET_DB = -28;
export const MUSIC_MAX_GAIN_DB = 18;
/** SFX cues are scaled so their peaks land here (plus the cue's own gainDb). */
export const SFX_PEAK_TARGET_DB = -12;
export const SFX_MAX_GAIN_DB = 30;

/** Narration clip fades, so a clip never clicks where it starts and ends. */
export const NARRATION_FADE_IN_MS = 6;
export const NARRATION_FADE_OUT_MS = 25;

export const clampDb = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** Gain (dB) that brings a music file measured at `measuredRmsDb` to the stem target; clamped so a near-silent file is not blown up. */
export function musicNormalizeGainDb(measuredRmsDb: number, targetDb: number = MUSIC_STEM_TARGET_DB): number {
  if (measuredRmsDb <= SILENCE_DB) return 0; // nothing to normalise
  return clampDb(targetDb - measuredRmsDb, -MUSIC_MAX_GAIN_DB, MUSIC_MAX_GAIN_DB);
}

/** Gain (dB) that brings an SFX file with peak `measuredPeakDb` to the SFX peak target. */
export function sfxNormalizeGainDb(measuredPeakDb: number, targetDb: number = SFX_PEAK_TARGET_DB): number {
  if (measuredPeakDb <= SILENCE_DB) return 0;
  return clampDb(targetDb - measuredPeakDb, -SFX_MAX_GAIN_DB, SFX_MAX_GAIN_DB);
}

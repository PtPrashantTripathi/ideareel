import { SR } from '@ideareel/contracts';

// Level measurements and silence trimming on raw sample arrays. Pure; no ffmpeg.

/** Level reported for silence, so values stay finite and JSON-safe (zod's number() rejects -Infinity). */
export const SILENCE_DB = -120;

/** Block length of the gated RMS (20 ms at 48 kHz). */
export const RMS_BLOCK_SAMPLES = 960;

export const dbToGain = (db: number): number => 10 ** (db / 20);

/** Linear amplitude to dB, floored at SILENCE_DB. */
export const gainToDb = (gain: number): number => (gain <= 1e-6 ? SILENCE_DB : 20 * Math.log10(gain));

/** Highest absolute sample in dBFS (SILENCE_DB for an empty or silent array). */
export function peakDb(samples: Float32Array): number {
  let max = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i] as number);
    if (a > max) max = a;
  }
  return gainToDb(max);
}

export interface RmsOptions {
  /**
   * Gate in dBFS. When set, only 20 ms blocks whose own RMS reaches the gate contribute, so leading/trailing silence and
   * breaths between words do not drag the level down. Omit for a plain RMS over every sample.
   */
  gateDb?: number;
}

/** RMS level in dBFS (SILENCE_DB when nothing passes the gate). */
export function rmsDb(samples: Float32Array, options: RmsOptions = {}): number {
  if (samples.length === 0) return SILENCE_DB;
  let sum = 0;
  let count = 0;
  if (options.gateDb === undefined) {
    for (let i = 0; i < samples.length; i++) sum += (samples[i] as number) ** 2;
    count = samples.length;
  } else {
    const gateEnergy = 10 ** (options.gateDb / 10);
    for (let from = 0; from < samples.length; from += RMS_BLOCK_SAMPLES) {
      const to = Math.min(samples.length, from + RMS_BLOCK_SAMPLES);
      let block = 0;
      for (let i = from; i < to; i++) block += (samples[i] as number) ** 2;
      if (block / (to - from) >= gateEnergy) {
        sum += block;
        count += to - from;
      }
    }
  }
  if (count === 0) return SILENCE_DB;
  return gainToDb(Math.sqrt(sum / count));
}

export interface TrimOptions {
  /** Samples whose magnitude is at or below this level count as silence. Default -50 dBFS. */
  thresholdDb?: number;
  /** Silence kept before the first and after the last loud sample. Default 10 ms. */
  keepMs?: number;
}

export interface TrimResult {
  pcm: Float32Array;
  /** Index of the first kept sample in the input (subtract it from times measured on the untrimmed audio). */
  start: number;
  /** One past the last kept sample in the input. */
  end: number;
}

/** Drop leading and trailing silence. An all-silent input yields an empty pcm with start = end = 0. */
export function trimSilence(samples: Float32Array, options: TrimOptions = {}): TrimResult {
  const threshold = dbToGain(options.thresholdDb ?? -50);
  const keep = Math.round(((options.keepMs ?? 10) * SR) / 1000);
  let first = -1;
  let last = -1;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i] as number) > threshold) {
      first = i;
      break;
    }
  }
  if (first < 0) return { pcm: new Float32Array(0), start: 0, end: 0 };
  for (let i = samples.length - 1; i >= first; i--) {
    if (Math.abs(samples[i] as number) > threshold) {
      last = i;
      break;
    }
  }
  const start = Math.max(0, first - keep);
  const end = Math.min(samples.length, last + 1 + keep);
  return { pcm: samples.slice(start, end), start, end };
}

/** True when any sample is NaN or infinite (an engine bug that would poison every later stage). */
export function hasNonFinite(samples: Float32Array): boolean {
  for (let i = 0; i < samples.length; i++) if (!Number.isFinite(samples[i] as number)) return true;
  return false;
}

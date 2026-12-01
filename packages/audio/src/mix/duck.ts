import { SPF } from '@ideareel/contracts';
import { dbToGain } from '../pcm/analyze.ts';

// The music duck envelope. The compiler emits breakpoints [frame, dB <= 0] (0 dB, a ramp to -8 dB just before speech, a hold, a
// release after it); this module turns them into one linear gain per sample. dB is interpolated linearly, which is what makes the
// ramp sound even. Applying it in Node while the music stem is built (instead of ffmpeg volume=eval=frame, which is stepped per
// audio block) keeps the mix plan pure and testable.

/** [frame, dB]. Frames are integers, non-decreasing; a repeated frame is a step (the later value wins from that frame on). */
export type DuckPoint = readonly [frame: number, db: number];

function checkPoints(points: readonly DuckPoint[]): void {
  let previous = -Infinity;
  for (const [frame, db] of points) {
    if (!Number.isInteger(frame) || frame < 0) throw new RangeError(`duck point frame must be a non-negative integer (got ${frame})`);
    if (frame < previous) throw new RangeError(`duck points must be sorted by frame (${frame} after ${previous})`);
    if (!Number.isFinite(db) || db > 0) throw new RangeError(`duck point dB must be finite and <= 0 (got ${db})`);
    previous = frame;
  }
}

/** The duck attenuation in dB at a (possibly fractional) frame. Holds the first value before the first point and the last after the last. */
export function duckDbAt(points: readonly DuckPoint[], frame: number): number {
  checkPoints(points);
  const first = points[0];
  if (!first) return 0;
  if (frame <= first[0]) return first[1];
  for (let k = 0; k < points.length - 1; k++) {
    const [fa, da] = points[k] as DuckPoint;
    const [fb, db] = points[k + 1] as DuckPoint;
    if (frame < fb) return fb === fa ? db : da + ((db - da) * (frame - fa)) / (fb - fa);
  }
  return (points[points.length - 1] as DuckPoint)[1];
}

/** Linear per-sample gain for `totalSamples` samples (one value per sample frame, mono envelope shared by every channel). */
export function duckGains(points: readonly DuckPoint[], totalSamples: number): Float32Array {
  checkPoints(points);
  const gains = new Float32Array(totalSamples);
  const first = points[0];
  if (!first) return gains.fill(1);

  let pos = Math.min(totalSamples, first[0] * SPF);
  gains.fill(dbToGain(first[1]), 0, pos);
  for (let k = 0; k < points.length - 1; k++) {
    const [fa, da] = points[k] as DuckPoint;
    const [fb, db] = points[k + 1] as DuckPoint;
    const a = fa * SPF;
    const b = fb * SPF;
    const end = Math.min(b, totalSamples);
    if (end <= pos) continue;
    if (da === db) gains.fill(dbToGain(da), pos, end);
    else for (let i = pos; i < end; i++) gains[i] = dbToGain(da + ((db - da) * (i - a)) / (b - a));
    pos = end;
  }
  if (pos < totalSamples) gains.fill(dbToGain((points[points.length - 1] as DuckPoint)[1]), pos, totalSamples);
  return gains;
}

/**
 * Multiply `samples` (interleaved when channels > 1) by `gains` starting at sample frame `offset` of the envelope.
 * In place; positions beyond the envelope are left untouched.
 */
export function applyGains(samples: Float32Array, channels: number, gains: Float32Array, offset = 0): void {
  const frames = samples.length / channels;
  const count = Math.min(frames, gains.length - offset);
  for (let i = 0; i < count; i++) {
    const g = gains[offset + i] as number;
    for (let c = 0; c < channels; c++) samples[i * channels + c] = (samples[i * channels + c] as number) * g;
  }
}

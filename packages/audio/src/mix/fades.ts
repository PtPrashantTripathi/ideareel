// Linear edge fades on f32 audio. Shape is the proven one from spike SP3: the first sample of a fade-in is exactly 0 and the last
// sample of a fade-out is exactly 0, so a clip placed on silence never clicks. Counts are in sample FRAMES (one value per channel).

/**
 * Gain of the k-th frame of a fade of `length` frames: k / length. For a fade-in k counts from the start; for a fade-out it counts
 * back from the last frame (k = 0), so both edges are exactly 0 at the clip boundary.
 */
export const fadeGain = (k: number, length: number): number => (k >= length ? 1 : k / length);

/**
 * Fade the start and end of `samples` in place. `channels` interleaved channels share one gain.
 * Fades longer than the clip are cut to the clip; where the two overlap their gains multiply.
 */
export function applyLinearFades(samples: Float32Array, channels: number, fadeInFrames: number, fadeOutFrames: number): void {
  const frames = Math.floor(samples.length / channels);
  const fi = Math.min(Math.max(0, Math.round(fadeInFrames)), frames);
  const fo = Math.min(Math.max(0, Math.round(fadeOutFrames)), frames);
  for (let k = 0; k < fi; k++) {
    const g = fadeGain(k, fi);
    for (let c = 0; c < channels; c++) samples[k * channels + c] = (samples[k * channels + c] as number) * g;
  }
  for (let k = 0; k < fo; k++) {
    const g = fadeGain(k, fo);
    const frame = frames - 1 - k;
    for (let c = 0; c < channels; c++) samples[frame * channels + c] = (samples[frame * channels + c] as number) * g;
  }
}

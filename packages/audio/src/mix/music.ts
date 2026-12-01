// Music bed looping. A catalog bed is shorter than the programme, so it is repeated to fill the segment.

export type LoopMode = 'none' | 'seamless' | 'xfade';

/**
 * Fill `outFrames` sample frames from `source` (interleaved, `channels` per frame).
 *  - none:     play once, then silence.
 *  - seamless: plain repetition; the bed was authored so its end flows into its start (the procedural pads complete whole cycles).
 *  - xfade:    each repeat starts `xfadeFrames` before the previous one ends and the overlap is cross-faded with an equal-power
 *              (sin/cos) pair, so the level does not dip or bump at the seam for beds that were not authored to loop.
 * Pure: returns a new array of outFrames * channels samples.
 */
export function loopSource(source: Float32Array, channels: number, outFrames: number, mode: LoopMode, xfadeFrames = 0): Float32Array {
  const srcFrames = Math.floor(source.length / channels);
  const out = new Float32Array(Math.max(0, outFrames) * channels);
  if (srcFrames === 0 || outFrames <= 0) return out;

  if (mode === 'none') {
    out.set(source.subarray(0, Math.min(srcFrames, outFrames) * channels));
    return out;
  }

  const x = mode === 'xfade' ? Math.min(Math.max(0, Math.round(xfadeFrames)), Math.floor(srcFrames / 2)) : 0;
  if (x === 0) {
    for (let i = 0; i < outFrames; i++) {
      const from = (i % srcFrames) * channels;
      for (let c = 0; c < channels; c++) out[i * channels + c] = source[from + c] as number;
    }
    return out;
  }

  const hop = srcFrames - x;
  for (let copy = 0; copy * hop < outFrames; copy++) {
    const start = copy * hop;
    const fadesOut = start + hop < outFrames; // a next copy will overlap this one's tail
    for (let j = 0; j < srcFrames; j++) {
      const pos = start + j;
      if (pos >= outFrames) break;
      let gain = 1;
      if (copy > 0 && j < x) gain = Math.sin((Math.PI / 2) * ((j + 0.5) / x));
      else if (fadesOut && j >= hop) gain = Math.cos((Math.PI / 2) * ((j - hop + 0.5) / x));
      for (let c = 0; c < channels; c++) out[pos * channels + c] = (out[pos * channels + c] as number) + (source[j * channels + c] as number) * gain;
    }
  }
  return out;
}

import type { CaptionCue } from '@ideareel/contracts';

// Caption lookup, pure. The compiler already segmented cues per format; the renderer only decides which cue is on screen and
// which word inside it is being spoken (karaoke highlight).

export interface CaptionWordRef {
  i: number;
  from: number;
  to: number;
}

/** The cue visible at `frame` (cue.from inclusive, cue.to exclusive), or null. Cues are ordered and non-overlapping. */
export function activeCue(cues: readonly CaptionCue[], frame: number): CaptionCue | null {
  // binary search: cues are sorted by `from`
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cue = cues[mid] as CaptionCue;
    if (frame < cue.from) hi = mid - 1;
    else if (frame >= cue.to) lo = mid + 1;
    else return cue;
  }
  return null;
}

/** Index (into the global caption word list) of the word being spoken at `frame` inside the cue, or -1 before the first word. */
export function spokenWordIndex(words: readonly CaptionWordRef[], cue: CaptionCue, frame: number): number {
  let current = -1;
  for (let i = cue.w[0]; i <= cue.w[1]; i++) {
    const w = words[i];
    if (!w) break;
    if (w.from <= frame) current = i;
    else break;
  }
  return current;
}

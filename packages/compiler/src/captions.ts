import { FPS, type CaptionCue, type Diag, type Frame } from '@ideareel/contracts';
import { DEFAULT_COMPILER_CONFIG, type CaptionConfig } from './config.ts';

// Caption cue segmentation (spec part D.8), one pass per format.
//   1. Hard breaks: a speaker change, a silence of >= gapBreakFrames, or a sentence end once the segment has >= 2 words.
//   2. Inside a segment, split into the FEWEST cues that fit (maxLines x maxChars, <= maxFrames of speech). Among those, pick the
//      split that is most balanced, prefers a break after , ; : and never leaves a one-word orphan (a small dynamic program).
//   3. Wrap every cue greedily to maxChars, then rebalance the lines to the narrowest width that keeps the same line count.
//   4. Timing: pre-roll before the first word, post-roll after the last, no overlap, held long enough to read.

/** One display word of the whole video, in reading order. `i` is the global caption word index. */
export interface CaptionWordIn {
  i: number;
  line: string;
  text: string;
  from: Frame;
  to: Frame;
  cast: string;
}

export interface CaptionProfile {
  maxLines: number;
  maxChars: number;
}

export interface SegmentCaptionsOptions {
  cfg?: CaptionConfig;
  /** No cue ends after this frame (the timeline's totalFrames). Default: unbounded. */
  endFrame?: Frame;
  /** Only used to label diagnostics, e.g. "landscape". */
  format?: string;
}

const SENTENCE_END = /[.!?…]["')\]”’]*$/;
const CLAUSE_END = /[,;:—–]["')\]”’]*$/;
const ORPHAN_PENALTY = 1000;
const CUE_PENALTY = 1_000_000; // dominates every other term, so the cue COUNT is always minimal

function greedyWrap(words: readonly string[], width: number): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (cur === '') cur = w;
    else if (cur.length + 1 + w.length <= width) cur += ` ${w}`;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur !== '') lines.push(cur);
  return lines;
}

/**
 * Greedy wrap to `maxChars`, then rebalance: the narrowest width that still wraps into the same number of lines. A word longer
 * than maxChars sits alone on its line (and overflows it); nothing else can exceed maxChars.
 */
export function wrapBalanced(words: readonly string[], maxChars: number): string[] {
  const greedy = greedyWrap(words, maxChars);
  if (greedy.length <= 1) return greedy;
  let lo = 1;
  let hi = Math.max(1, maxChars);
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (greedyWrap(words, mid).length <= greedy.length) hi = mid;
    else lo = mid + 1;
  }
  return greedyWrap(words, lo);
}

const sizeOf = (texts: readonly string[]): number => texts.reduce((n, t) => n + t.length, 0) + Math.max(0, texts.length - 1);

/** Split one same-speaker segment into the fewest, best-balanced cues that fit the profile. */
function splitSegment(seg: readonly CaptionWordIn[], profile: CaptionProfile, cfg: CaptionConfig): CaptionWordIn[][] {
  const n = seg.length;
  const texts = seg.map((w) => w.text);
  const fits = (i: number, j: number): boolean => {
    if (j - i <= 1) return true;
    const first = seg[i] as CaptionWordIn;
    const last = seg[j - 1] as CaptionWordIn;
    return last.to - first.from <= cfg.maxFrames && greedyWrap(texts.slice(i, j), profile.maxChars).length <= profile.maxLines;
  };

  let minCues = 0;
  for (let i = 0; i < n; ) {
    let j = i + 1;
    while (j < n && fits(i, j + 1)) j++;
    minCues++;
    i = j;
  }
  const ideal = sizeOf(texts) / minCues;

  const best: number[] = new Array<number>(n + 1).fill(Infinity);
  const from: number[] = new Array<number>(n + 1).fill(0);
  best[0] = 0;
  for (let j = 1; j <= n; j++) {
    for (let i = j - 1; i >= 0 && fits(i, j); i--) {
      const prev = best[i] as number;
      if (prev === Infinity) continue;
      let cost = prev + CUE_PENALTY + Math.abs(sizeOf(texts.slice(i, j)) - ideal);
      if (j - i === 1 && n >= 2) cost += ORPHAN_PENALTY;
      if (j < n && !CLAUSE_END.test(texts[j - 1] as string)) cost += cfg.punctBonusChars;
      if (cost < (best[j] as number)) {
        best[j] = cost;
        from[j] = i;
      }
    }
  }

  const parts: CaptionWordIn[][] = [];
  for (let j = n; j > 0; j = from[j] as number) parts.unshift(seg.slice(from[j] as number, j));
  return parts;
}

interface RawCue {
  words: CaptionWordIn[];
  lines: string[];
  from: Frame;
  to: Frame;
}

export function segmentCaptions(words: readonly CaptionWordIn[], profile: CaptionProfile, options: SegmentCaptionsOptions = {}): { cues: CaptionCue[]; diags: Diag[] } {
  const cfg = options.cfg ?? DEFAULT_COMPILER_CONFIG.captions;
  const label = options.format ?? 'captions';
  const diags: Diag[] = [];

  // 1. hard breaks
  const segments: CaptionWordIn[][] = [];
  let cur: CaptionWordIn[] = [];
  for (const w of words) {
    const prev = cur[cur.length - 1];
    if (prev && (w.cast !== prev.cast || w.from - prev.to >= cfg.gapBreakFrames || (cur.length >= 2 && SENTENCE_END.test(prev.text)))) {
      segments.push(cur);
      cur = [];
    }
    cur.push(w);
  }
  if (cur.length > 0) segments.push(cur);

  // 2 + 3. cues and their lines
  const raw: RawCue[] = [];
  for (const seg of segments) {
    for (const part of splitSegment(seg, profile, cfg)) {
      const first = part[0] as CaptionWordIn;
      const last = part[part.length - 1] as CaptionWordIn;
      raw.push({
        words: part,
        lines: wrapBalanced(
          part.map((w) => w.text),
          profile.maxChars,
        ),
        from: Math.max(0, first.from - cfg.preFrames),
        to: last.to + cfg.postFrames,
      });
    }
  }

  // 4a. no overlap: where padded cues collide, the boundary is the instant the next cue's first word starts
  for (let k = 0; k + 1 < raw.length; k++) {
    const a = raw[k] as RawCue;
    const b = raw[k + 1] as RawCue;
    if (a.to > b.from) {
      const lastFrom = (a.words[a.words.length - 1] as CaptionWordIn).from;
      a.to = Math.max(Math.min(a.to, (b.words[0] as CaptionWordIn).from), lastFrom + 1);
      b.from = Math.max(b.from, a.to);
      b.to = Math.max(b.to, b.from + 1);
    }
  }

  // 4b. hold each cue long enough to read, as far as the next cue (or the end of the video) allows
  const cues = raw.map((c, k): CaptionCue => {
    const limit = k + 1 < raw.length ? (raw[k + 1] as RawCue).from : (options.endFrame ?? Infinity);
    const chars = sizeOf(c.lines);
    const readFrames = Math.ceil((chars * FPS) / cfg.maxCps);
    const wanted = c.from + Math.max(cfg.minFrames, readFrames);
    let to = Math.min(Math.max(c.to, wanted), limit);
    if (options.endFrame !== undefined) to = Math.min(to, options.endFrame);
    to = Math.max(to, c.from + 1);
    const n = k + 1;
    if (to - c.from < readFrames) {
      diags.push({ level: 'warn', code: 'CAPTION_CPS', msg: `cue ${n} shows ${chars} characters in ${to - c.from} frames (limit ${cfg.maxCps} characters per second)`, ref: `${label}.${n}` });
    }
    for (const line of c.lines) {
      if (line.length > profile.maxChars && !line.includes(' ')) {
        diags.push({ level: 'warn', code: 'CAPTION_WORD_TOO_LONG', msg: `"${line}" is longer than ${profile.maxChars} characters and overflows its caption line`, ref: `${label}.${n}` });
      }
    }
    const first = c.words[0] as CaptionWordIn;
    const last = c.words[c.words.length - 1] as CaptionWordIn;
    return { n, from: c.from, to, lines: c.lines, w: [first.i, last.i], cast: first.cast };
  });

  return { cues, diags };
}

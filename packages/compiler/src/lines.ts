import { FPS, SPF, parseAnchors, type Diag, type Frame, type Line, type ParsedAnchor, type Sample, type UtteranceFacts } from '@ideareel/contracts';
import type { CompilerConfig } from './config.ts';

// Per-line preparation: marker-stripped text, display words, and word times in integer frames RELATIVE to the line start.
// A line always begins on a frame boundary (its narration offset is a multiple of 1600 samples), so absolute word frames are
// simply `line.from + rel`, and floor((from*1600 + t0) / 1600) == from + floor(t0 / 1600).

/** ceil(ms * 30 / 1000) in integer arithmetic: an authored pause is never shortened by rounding. */
export const msToFramesCeil = (ms: number): Frame => Math.floor((ms * FPS + 999) / 1000);

/** Frames a line occupies on the grid: ceil(samples / 1600), at least 1 so every line has a visible extent. */
export const lineFramesOf = (samples: Sample): Frame => Math.max(1, Math.ceil(samples / SPF));

export interface PreparedWord {
  text: string;
  /** Frames relative to the line start, 0 <= from < to <= line.frames. */
  from: Frame;
  to: Frame;
  est: boolean;
}

export interface PreparedLine {
  id: string;
  cast: string;
  /** Marker-stripped text: the captions AND TTS source. */
  text: string;
  words: PreparedWord[];
  anchors: ParsedAnchor[];
  /** Length on the 30 fps grid (>= 1). */
  frames: Frame;
  /** Real audio length; for a line without facts it is the estimated length. */
  samples: Sample;
  /** The facts for this line; absent after MISSING_FACTS (then no narration clip is emitted). */
  facts?: UtteranceFacts;
  pauseAfterMs: number;
}

const isNonNegInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;

/** spec part D: from = floor(t0/1600), to = max(from + 1, ceil(t1/1600)); the clamps keep every word inside its line and monotone. */
function wordFrames(t0: Sample, t1: Sample, frames: Frame, prevFrom: Frame): { from: Frame; to: Frame } {
  const from = Math.min(frames - 1, Math.max(prevFrom, Math.floor(t0 / SPF)));
  return { from, to: Math.min(frames, Math.max(from + 1, Math.ceil(t1 / SPF))) };
}

/**
 * Spread `samples` over the display words by character count (a space counts as one). Used when the facts are missing or do not
 * describe the same words as the text, so the timeline still compiles; every word is flagged `est`.
 */
function proportionalWords(words: readonly string[], samples: Sample, frames: Frame): PreparedWord[] {
  const total = words.reduce((n, w) => n + w.length, 0) + Math.max(0, words.length - 1);
  const out: PreparedWord[] = [];
  let cursor = 0;
  let prevFrom = 0;
  for (const text of words) {
    const t0 = total === 0 ? 0 : Math.round((samples * cursor) / total);
    cursor += text.length;
    const t1 = total === 0 ? 0 : Math.round((samples * cursor) / total);
    cursor += 1;
    const f = wordFrames(t0, t1, frames, prevFrom);
    prevFrom = f.from;
    out.push({ text, ...f, est: true });
  }
  return out;
}

export function prepareLine(line: Line, facts: UtteranceFacts | undefined, cfg: CompilerConfig, diags: Diag[]): PreparedLine {
  const parsed = parseAnchors(line.text);
  for (const e of parsed.errors) diags.push({ level: 'warn', code: 'ANCHOR_SYNTAX', msg: e, ref: line.id });
  const words = parsed.words;
  const pauseAfterMs = isNonNegInt(line.pause_after_ms) ? line.pause_after_ms : cfg.defaultPauseMs.line;
  const base = { id: line.id, cast: line.speaker, text: parsed.clean, anchors: parsed.anchors, pauseAfterMs };

  if (!facts || !isNonNegInt(facts.samples) || !Array.isArray(facts.words)) {
    diags.push({ level: 'error', code: 'MISSING_FACTS', msg: `no audio facts for line ${line.id}; its length is estimated and it has no narration clip`, ref: line.id });
    const samples = Math.max(SPF, Math.round(parsed.clean.length * cfg.missingFactsMsPerChar * (SPF / 1000) * FPS));
    const frames = lineFramesOf(samples);
    return { ...base, words: proportionalWords(words, samples, frames), frames, samples };
  }

  const frames = lineFramesOf(facts.samples);
  const usable = facts.words.length === words.length && facts.words.every((w, k) => w.i === k && Number.isFinite(w.t0) && Number.isFinite(w.t1));
  if (!usable) {
    diags.push({
      level: 'error',
      code: 'FACT_WORD_MISMATCH',
      msg: `facts describe ${facts.words.length} words but line ${line.id} has ${words.length} display words; word times are estimated proportionally`,
      ref: line.id,
    });
    return { ...base, words: proportionalWords(words, facts.samples, frames), frames, samples: facts.samples, facts };
  }

  let prevFrom = 0;
  const timed = words.map((text, k): PreparedWord => {
    const w = facts.words[k] as UtteranceFacts['words'][number];
    const t0 = Math.min(facts.samples, Math.max(0, w.t0));
    const t1 = Math.min(facts.samples, Math.max(t0, w.t1));
    const f = wordFrames(t0, t1, frames, prevFrom);
    prevFrom = f.from;
    return { text, ...f, est: w.est === true };
  });
  return { ...base, words: timed, frames, samples: facts.samples, facts };
}

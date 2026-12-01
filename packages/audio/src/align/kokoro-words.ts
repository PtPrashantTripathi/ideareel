import { SR, splitDisplayWords, type WordTiming } from '@ideareel/contracts';
import { trimSilence } from '../pcm/analyze.ts';
import type { WorkerSuccess, WorkerToken } from '../tts/kokoro-protocol.ts';
import { proportionalWordTimes } from './proportional.ts';

// Kokoro's raw facts -> word times for the DISPLAY words (docs/design/02 section A, adapted: token times are the source, the
// phoneme/duration arrays are checks). Pure and offline, so it is golden-tested from recorded worker JSON.
//
// Three alphabets meet here: display words (`text`: what captions show and WordTiming.i indexes), spoken words (`spoken`: what Kokoro
// read after the lexicon, spelled-out acronyms and symbol expansion) and Kokoro tokens (misaki's cut of `spoken`: one token per
// word with contractions and hyphenated words merged, punctuation as its own tokens, digits as one token). The chain is
//   token -> spoken word   by character span (tokens are located in `spoken` in order)
//   spoken word -> display word   by a small alignment (one display word may be spoken as several: "SQL" -> "S Q L", "50%" -> "50 percent")
// and a word's time is the span of its non-punctuation tokens. Anything that cannot be trusted degrades to proportional times for
// the whole line instead of publishing wrong ones.

/** At least this share of the words that can be spoken must be timed natively, else the line counts as `proportional`. */
export const NATIVE_SHARE_MIN = 0.95;

const ALNUM = /[\p{L}\p{N}]/u;
/** Kokoro's token times may run this far past the audio before they are judged garbage rather than rounding. */
const OVERRUN_S = 0.25;
/** A first word that starts this far from the first energy in the audio is reported (the source has an unexplained -3 frame offset). */
const ONSET_SUSPECT_S = 0.12;
/** How far ahead of the cursor a token may be found when misaki changed or dropped the text before it. */
const LOOKAHEAD_CHARS = 24;
const MAX_SPOKEN_PER_DISPLAY = 8;

export interface KokoroWordsInput {
  /** Display text (marker-stripped): `splitDisplayWords(text)` are the words WordTiming.i refers to. */
  text: string;
  /** What was sent to Kokoro. */
  spoken: string;
  response: WorkerSuccess;
  /** The 48 kHz mono audio the times refer to (also used to bound the fallback). */
  pcm: Float32Array;
}

export interface KokoroWords {
  words: WordTiming[];
  timing: 'native' | 'proportional';
  /** Things worth telling the owner (fallbacks, suspect offsets). Empty on a clean line. */
  notes: string[];
}

// ---------------------------------------------------------------- text helpers

const FOLDED: Record<string, string> = {
  '‘': "'",
  '’': "'",
  'ʼ': "'",
  '“': '"',
  '”': '"',
  '–': '-',
  '—': '-',
  '−': '-',
  '\u00a0': ' ',
};
/** misaki normalises typographic quotes and dashes; fold both sides one char to one char so indices stay valid. */
const fold = (text: string): string => text.replace(/[‘’ʼ“”–—−\u00a0]/g, (c) => FOLDED[c] ?? c);
const letters = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const hasWord = (text: string): boolean => ALNUM.test(text);

interface Span {
  text: string;
  start: number;
  end: number;
}

function spokenWords(spoken: string): Span[] {
  return [...spoken.matchAll(/\S+/g)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));
}

/** Start index of every token in `spoken` (folded), or -1 when it could not be found. Tokens come in reading order. */
export function locateTokens(spoken: string, tokens: readonly WorkerToken[]): number[] {
  const hay = fold(spoken);
  let cursor = 0;
  return tokens.map((token) => {
    const needle = fold(token.text);
    if (needle.trim() === '') return -1;
    let at = cursor;
    while (at < hay.length && /\s/.test(hay[at] as string)) at += 1;
    if (hay.startsWith(needle, at)) {
      cursor = at + needle.length;
      return at;
    }
    // misaki rewrote or dropped something before this token: look a little further for it, on a word boundary
    for (let found = hay.indexOf(needle, at); found >= 0 && found <= at + LOOKAHEAD_CHARS; found = hay.indexOf(needle, found + 1)) {
      if (found === 0 || !hasWord(hay[found - 1] as string)) {
        cursor = found + needle.length;
        return found;
      }
    }
    return -1;
  });
}

// ---------------------------------------------------------------- spoken words -> display words

/** Characters expandSymbols() in text/prep.ts turns into words. */
const SYMBOL = /[%&+=→⇒>]/;

/** How plausible it is that `group` (consecutive spoken words) is how display word `display` was spoken. Lower is better. */
function groupCost(display: string, group: readonly string[]): number {
  const want = letters(display);
  const got = letters(group.join(''));
  const extra = group.length - 1;
  if (want === got) return 0; // "SQL" / "S Q L", "APIs" / "A P I's", identical words
  if (SYMBOL.test(display)) {
    // "50%" -> "50 percent", "&" -> "and": the extra words are what the symbol became
    return 0.1 * extra + (want === '' || got.startsWith(want) ? 0.05 : 0.4);
  }
  return 0.5 + 0.25 * extra; // a respelling from the lexicon ("Nginx" / "engine x"): plausible, but worse than an exact match
}

/**
 * Split the spoken words into consecutive groups, one per display word, minimising the total mismatch. Returns the index of the first
 * spoken word of each display word plus a final entry for the end, or undefined when there are fewer spoken than display words.
 * prepareSpeech never drops a word, so equal counts are the (overwhelmingly common) identity.
 */
export function alignSpokenToDisplay(display: readonly string[], spoken: readonly string[]): number[] | undefined {
  const n = display.length;
  const m = spoken.length;
  if (n === 0 || m < n) return undefined;
  if (m === n) return Array.from({ length: n + 1 }, (_, i) => i);

  const width = m + 1;
  const best = new Array<number>((n + 1) * width).fill(Infinity);
  const took = new Array<number>((n + 1) * width).fill(0);
  best[0] = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i; j < m; j++) {
      const here = best[i * width + j] as number;
      if (here === Infinity) continue;
      const room = Math.min(MAX_SPOKEN_PER_DISPLAY, m - j - (n - i - 1)); // leave one spoken word for each remaining display word
      for (let k = 1; k <= room; k++) {
        const cost = here + groupCost(display[i] as string, spoken.slice(j, j + k));
        const slot = (i + 1) * width + j + k;
        if (cost < (best[slot] as number)) {
          best[slot] = cost;
          took[slot] = k;
        }
      }
    }
  }
  if ((best[n * width + m] as number) === Infinity) return undefined;
  const starts = new Array<number>(n + 1).fill(m);
  for (let i = n, j = m; i > 0; i--) {
    j -= took[i * width + j] as number;
    starts[i - 1] = j;
  }
  return starts;
}

// ---------------------------------------------------------------- the mapping

const hasTime = (t: WorkerToken): t is WorkerToken & { start_ts: number; end_ts: number } =>
  t.start_ts !== null && t.end_ts !== null && t.end_ts >= t.start_ts;

/** Times of the display words from Kokoro's token times, or proportional times for the whole line when they cannot be trusted. */
export function mapKokoroWords(input: KokoroWordsInput): KokoroWords {
  const { response, pcm } = input;
  const display = splitDisplayWords(input.text);
  const notes: string[] = [];
  const audioS = pcm.length / SR;
  const speech = trimSilence(pcm, { thresholdDb: -50, keepMs: 0 });
  const [speechFrom, speechTo] = speech.end > speech.start ? [speech.start, speech.end] : [0, pcm.length];

  const degrade = (reason: string): KokoroWords => ({
    words: proportionalWordTimes(display, speechFrom, speechTo),
    timing: 'proportional',
    notes: [`Kokoro word times unusable (${reason}); using proportional times for "${input.text}"`],
  });

  // 1. the worker's own bookkeeping: every chunk must carry one duration per phoneme character plus bos/eos
  if (response.chunks.length === 0) return degrade('the worker reported no audio chunks');
  for (const chunk of response.chunks) {
    if (chunk.n_dur !== chunk.n_ps + 2) {
      return degrade(`pred_dur has ${chunk.n_dur} entries for ${chunk.n_ps} phonemes, expected ${chunk.n_ps + 2}: Kokoro dropped phoneme characters`);
    }
  }
  const durationS = response.pred_dur.reduce((sum, d) => sum + d, 0) / 40; // pred_dur counts 25 ms frames
  const spokenS = response.samples / response.sr;
  if (Math.abs(durationS - spokenS) > 0.03 * spokenS) {
    notes.push(`pred_dur adds up to ${durationS.toFixed(2)} s but the audio is ${spokenS.toFixed(2)} s long; word times may be off`);
  }

  // 2. tokens with usable times
  const timedTokens = response.tokens.filter(hasTime);
  if (timedTokens.length === 0) return degrade('no token has start_ts/end_ts');
  const lastEnd = Math.max(...timedTokens.map((t) => t.end_ts));
  if (lastEnd > audioS + OVERRUN_S) return degrade(`token times run to ${lastEnd.toFixed(2)} s but the audio is ${audioS.toFixed(2)} s`);

  // 3. tokens -> spoken words -> display words
  const words = spokenWords(input.spoken);
  const groups = alignSpokenToDisplay(display, words.map((word) => word.text));
  if (!groups) return degrade(`${words.length} spoken words cannot cover ${display.length} display words`);
  const displayOfSpoken = new Array<number>(words.length).fill(0);
  for (let i = 0; i < display.length; i++) {
    for (let j = groups[i] as number; j < (groups[i + 1] as number); j++) displayOfSpoken[j] = i;
  }
  const starts = locateTokens(input.spoken, response.tokens);
  const span: ({ from: number; to: number } | undefined)[] = new Array(display.length).fill(undefined);
  let w = 0;
  response.tokens.forEach((token, t) => {
    const at = starts[t] as number;
    // punctuation tokens only shape pauses; a token Kokoro could not time or we could not find tells us nothing about a word
    if (at < 0 || !hasTime(token) || !hasWord(token.text)) return;
    while (w < words.length - 1 && (words[w] as Span).end <= at) w += 1;
    const i = displayOfSpoken[w] as number;
    const current = span[i];
    span[i] = current ? { from: Math.min(current.from, token.start_ts), to: Math.max(current.to, token.end_ts) } : { from: token.start_ts, to: token.end_ts };
  });

  // 4. is that enough to call the line natively timed?
  const speakable = display.filter(hasWord).length;
  const timed = display.filter((word, i) => hasWord(word) && span[i] !== undefined).length;
  if (speakable === 0) return degrade('the line has no speakable words');
  if (timed / speakable < NATIVE_SHARE_MIN) return degrade(`only ${timed} of ${speakable} words could be matched to Kokoro tokens`);

  // 5. seconds -> samples, monotone and inside the audio
  const slots: (WordTiming | undefined)[] = new Array(display.length).fill(undefined);
  let previousEnd = 0;
  display.forEach((_, i) => {
    const s = span[i];
    if (!s) return;
    const t0 = Math.min(pcm.length, Math.max(previousEnd, Math.round(s.from * SR)));
    const t1 = Math.min(pcm.length, Math.max(t0, Math.round(s.to * SR)));
    slots[i] = { i, t0, t1 };
    previousEnd = t1;
  });
  const first = slots.find((slot) => slot !== undefined);
  if (first && Math.abs(first.t0 - speechFrom) > ONSET_SUSPECT_S * SR) {
    notes.push(`first word starts at ${(first.t0 / SR).toFixed(2)} s but the audio starts at ${(speechFrom / SR).toFixed(2)} s (suspect offset)`);
  }

  // 6. words without tokens (symbols, or an unmatched stray) share the gap between their timed neighbours in proportion to characters
  const out: WordTiming[] = [];
  for (let i = 0; i < display.length; ) {
    const slot = slots[i];
    if (slot) {
      out.push(slot);
      i += 1;
      continue;
    }
    let end = i;
    while (end < display.length && !slots[end]) end += 1;
    const before = out[out.length - 1];
    const after = slots[end];
    const gapTo = after ? after.t0 : Math.max(speechTo, before ? before.t1 : 0);
    const gapFrom = Math.min(before ? before.t1 : speechFrom, gapTo);
    const run = proportionalWordTimes(display.slice(i, end), gapFrom, gapTo);
    for (const guess of run) out.push({ ...guess, i: guess.i + i });
    if (display.slice(i, end).some(hasWord)) notes.push(`no Kokoro token for "${display.slice(i, end).join(' ')}": time interpolated`);
    i = end;
  }
  return { words: out, timing: 'native', notes };
}

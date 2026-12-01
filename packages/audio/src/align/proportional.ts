import type { Sample, WordTiming } from '@ideareel/contracts';

// Word times for engines that report none (macOS `say`, FakeTts): spread the display words over the speech interval in proportion to
// their characters. Always flagged `est: true` so the compiler and QA know these are estimates, not measurements.
// Weights are in "characters": a comma carves ~2 characters of pause out of the end of its word's slot, a sentence end ~4, so words
// before punctuation finish early instead of stretching across the pause.

const CLAUSE_PAUSE = 2;
const SENTENCE_PAUSE = 4;

/** Letters and digits of a word, minimum 1 (a lone dash still takes a slot). */
export function wordWeight(word: string): number {
  const chars = word.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  return Math.max(1, chars);
}

/** Pause weight carved after a word, from its trailing punctuation. */
export function pauseWeight(word: string): number {
  const last = word.replace(/["'”’)\]]+$/u, '').slice(-1); // look through closing quotes and brackets
  if (last === '') return 0;
  if ('.!?…'.includes(last)) return SENTENCE_PAUSE;
  if (',;:'.includes(last)) return CLAUSE_PAUSE;
  return 0;
}

/** Total weight of a line's speech: every word, plus the pauses between words (none after the last). */
export function totalWeight(words: readonly string[]): number {
  let total = 0;
  words.forEach((word, i) => {
    total += wordWeight(word);
    if (i < words.length - 1) total += pauseWeight(word);
  });
  return total;
}

/**
 * Place `words` (display words, in order) inside [from, to) samples. Monotone by construction: boundaries are rounded from a
 * running sum, so t1 of one word never exceeds t0 of the next and every time is an integer.
 */
export function proportionalWordTimes(words: readonly string[], from: Sample, to: Sample): WordTiming[] {
  const total = totalWeight(words);
  if (words.length === 0 || total <= 0) return [];
  const span = Math.max(0, to - from);
  const at = (weight: number): Sample => from + Math.round((span * weight) / total);
  const out: WordTiming[] = [];
  let cursor = 0;
  words.forEach((word, i) => {
    const start = cursor;
    const end = start + wordWeight(word);
    cursor = end + (i < words.length - 1 ? pauseWeight(word) : 0);
    out.push({ i, t0: at(start), t1: at(end), est: true });
  });
  return out;
}

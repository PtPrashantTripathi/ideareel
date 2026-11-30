import { isInlineAnchorId, type InlineAnchorId } from './common.ts';

// Narration text carries inline anchor markers: `{#a1}` sits immediately BEFORE the word it
// anchors, e.g. "The {#a1}bill goes to the {#a2}House". The marker moves with its word when the
// text is edited, which is why this beats word indices (LLMs miscount; indices rot on edit).
// A trailing marker (after the last word) anchors to the end of the line: wordIndex = words.length.

export interface ParsedAnchor {
  id: InlineAnchorId;
  /** Index into `words`. Equals words.length for a trailing marker. */
  wordIndex: number;
}

export interface ParsedLine {
  /** Text with markers removed and whitespace collapsed to single spaces: the captions AND TTS source. */
  clean: string;
  /** clean.split(' ') - the "display words" every later stage indexes into. */
  words: string[];
  anchors: ParsedAnchor[];
  /** Human-readable problems; empty when the line is well formed. */
  errors: string[];
}

const LEADING_MARKER = /^\{#([^}]*)\}/;
const HAS_MARKER = /\{#[^}]*\}/; // non-global on purpose: .test() on a global regex is stateful
const ALL_MARKERS = /\{#[^}]*\}/g;

export function parseAnchors(input: string): ParsedLine {
  const errors: string[] = [];
  const anchors: ParsedAnchor[] = [];
  const words: string[] = [];
  const seen = new Set<string>();
  let pending: InlineAnchorId[] = [];

  const trimmed = input.trim();
  const tokens = trimmed === '' ? [] : trimmed.split(/\s+/);

  for (const token of tokens) {
    let rest = token;
    for (;;) {
      const match = LEADING_MARKER.exec(rest);
      if (!match) break;
      const id = match[1] ?? '';
      rest = rest.slice(match[0].length);
      if (!isInlineAnchorId(id)) {
        errors.push(`invalid anchor marker {#${id}} (allowed: a1..a8)`);
      } else if (seen.has(id)) {
        errors.push(`duplicate anchor {#${id}}`);
      } else {
        seen.add(id);
        pending.push(id);
      }
    }
    if (rest.includes('{#') || rest.includes('}')) {
      if (HAS_MARKER.test(rest)) errors.push(`anchor marker must sit immediately before a word: "${token}"`);
      else errors.push(`malformed anchor marker in "${token}"`);
      rest = rest.replace(ALL_MARKERS, '').replace(/\{#/g, '');
    }
    if (rest === '') continue; // marker-only token: pending markers attach to the next word
    const wordIndex = words.length;
    for (const id of pending) anchors.push({ id, wordIndex });
    pending = [];
    words.push(rest);
  }
  for (const id of pending) anchors.push({ id, wordIndex: words.length });

  return { clean: words.join(' '), words, anchors, errors };
}

/** The display words of already-clean text. Same tokenisation as parseAnchors().words. */
export function splitDisplayWords(clean: string): string[] {
  const trimmed = clean.trim();
  return trimmed === '' ? [] : trimmed.split(/\s+/);
}

export interface ShotAnchorReport {
  lines: ParsedLine[];
  /** Cross-line problems: duplicates across lines, or ids that are not in increasing reading order (a1 before a2 ...). */
  errors: string[];
}

/** Parse every line of one shot and check uniqueness and reading order across lines. */
export function parseShotAnchors(lineTexts: readonly string[]): ShotAnchorReport {
  const lines = lineTexts.map((text) => parseAnchors(text));
  const errors: string[] = [];
  const seen = new Set<string>();
  let lastNumber = 0;
  lines.forEach((line, lineIndex) => {
    for (const anchor of line.anchors) {
      if (seen.has(anchor.id)) {
        errors.push(`anchor ${anchor.id} used more than once in the shot (line ${lineIndex + 1})`);
        continue;
      }
      seen.add(anchor.id);
      const n = Number(anchor.id.slice(1));
      if (n < lastNumber) errors.push(`anchor ${anchor.id} appears after a${lastNumber}; anchors must be in reading order`);
      lastNumber = Math.max(lastNumber, n);
    }
  });
  return { lines, errors };
}

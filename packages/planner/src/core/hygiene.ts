// L8 text hygiene. One text field is both the captions and the TTS source (docs/DECISIONS.md), so digits and most symbols are fine
// (the audio package's prepareSpeech reads numbers and expands "%", "&" and spelled acronyms). What a voice or a caption cannot
// handle is flagged: web addresses, emoji, markdown, unbalanced quotes and symbols prepareSpeech does not expand.
import { MAX_LINE_CHARS } from './constants.ts';
import type { Findings } from './findings.ts';
import { cleanText } from './util.ts';

const URL_RE = /\b(?:https?:\/\/|www\.)\S+|\b[a-z0-9][a-z0-9-]*\.(?:com|org|net|io|dev|co|ai|app|gov|edu|info|tv|me)\b/i;
const EMOJI_RE = /\p{Extended_Pictographic}/u;
const MARKDOWN_RE = /\*\*[^*]+\*\*|__[^_]+__|`|^#{1,6}\s|^\s*[-*•]\s+\S|\[[^\]]+\]\([^)]+\)/m;
/** Symbols prepareSpeech does not expand: the engine would skip or mispronounce them. */
const HARD_SYMBOLS = /[$@#|^~<>\\]/g;
/** Symbols prepareSpeech turns into words ("%" -> percent, "&" -> and); allowed, but the prompt asks for the words. */
const SOFT_SYMBOLS = /[%&]/g;

const distinct = (text: string, re: RegExp): string => [...new Set(text.match(re) ?? [])].join(' ');

function unbalancedQuotes(text: string): boolean {
  const straight = (text.match(/"/g) ?? []).length;
  const opening = (text.match(/“/g) ?? []).length;
  const closing = (text.match(/”/g) ?? []).length;
  return straight % 2 === 1 || opening !== closing;
}

/**
 * Checks one narrated line (markers are stripped first) or one slot text. Narration gets the full set; a slide only needs to stay
 * free of addresses, emoji and markdown (captions and slides share one font).
 */
export function checkHygiene(out: Findings, text: string, path: string, kind: 'narration' | 'slot'): void {
  const clean = cleanText(text);
  if (URL_RE.test(clean)) out.warn('L8_URL', `contains a web address ("${(URL_RE.exec(clean) as RegExpExecArray)[0]}"); a voice reads it letter by letter and a caption cannot be tapped`, { path });
  if (EMOJI_RE.test(clean)) out.warn('L8_EMOJI', 'contains an emoji, which a voice skips and the caption font may not draw', { path });
  if (MARKDOWN_RE.test(clean)) out.warn('L8_MARKDOWN', 'contains markdown (**bold**, `code`, # headings, - bullets or [links](...)); write plain text', { path });
  if (kind === 'slot') return;
  if (unbalancedQuotes(clean)) out.warn('L8_QUOTES', 'has unbalanced quotation marks', { path });
  const hard = distinct(clean, HARD_SYMBOLS);
  if (hard !== '') out.warn('L8_SYMBOL', `contains ${hard}, which a voice cannot say; write the words`, { path });
  const soft = distinct(clean, SOFT_SYMBOLS);
  if (soft !== '') out.info('L8_SYMBOL', `contains ${soft}; the voice reads it as a word, but spelling it out ("percent", "and") is safer`, { path });
}

/** A single line longer than the contracts allow (220 characters) cannot even be assembled into a storyboard. */
export function checkLineLength(out: Findings, text: string, path: string): void {
  if (text.length > MAX_LINE_CHARS) out.error('L8_LINE_LENGTH', `the line has ${text.length} characters (max ${MAX_LINE_CHARS}); split it into two lines`, { path });
}

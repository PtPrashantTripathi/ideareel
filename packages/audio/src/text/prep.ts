import { parseAnchors } from '@ideareel/contracts';
import { DEFAULT_LEXICON, WORD_LIKE_CAPS } from './lexicon.ts';

// Text preparation: one Line.text is BOTH the captions and the TTS source (docs/DECISIONS.md), so there is no second hand-written
// string that can drift. `clean` is that text without anchor markers; `spoken` is a deterministic rewrite of it for the engine
// (pronunciation lexicon, spelled-out acronyms, symbols). Digits are left alone: say and misaki both expand numbers themselves.
// Display words stay the only index: nothing here changes `words`, and `spoken` is never mapped back word by word.

export interface PreparedSpeech {
  /** Marker-stripped, whitespace-normalised text: what captions show and what cache keys hash. */
  clean: string;
  /** The display words (`clean` split on whitespace); every later stage indexes into this array. */
  words: string[];
  /** What the TTS engine reads. */
  spoken: string;
}

type Lookup = (core: string) => string | undefined;

function makeLookup(lexicon: Readonly<Record<string, string>>): Lookup {
  const exact = new Map(Object.entries(lexicon));
  const folded = new Map<string, string>();
  for (const [key, value] of exact) if (key === key.toLowerCase()) folded.set(key, value);
  return (core) => exact.get(core) ?? folded.get(core.toLowerCase());
}

/** "SQL" -> "S Q L": spaced capitals are read letter by letter by every engine. */
const spellOut = (letters: string): string => letters.split('').join(' ');

function spellPart(part: string, lookup: Lookup): string {
  const hit = lookup(part);
  if (hit !== undefined) return hit;
  if (/^[A-Z]{2,5}$/.test(part) && !WORD_LIKE_CAPS.has(part)) return spellOut(part);
  const plural = /^([A-Z]{2,5})s$/.exec(part); // APIs, CPUs
  if (plural && !WORD_LIKE_CAPS.has(plural[1] as string)) return `${spellOut(plural[1] as string)}'s`;
  return part;
}

function spellCore(core: string, lookup: Lookup): string {
  const whole = lookup(core);
  if (whole !== undefined) return whole;
  const possessive = /^(.+?)(['’]s)$/.exec(core); // SQL's, FBI's
  if (possessive) return `${spellPart(possessive[1] as string, lookup)}${possessive[2] as string}`;
  if (core.includes('-')) return core.split('-').map((part) => spellPart(part, lookup)).join('-');
  return spellPart(core, lookup);
}

function speakToken(token: string, lookup: Lookup): string {
  const parts = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u.exec(token);
  const [, lead = '', core = '', trail = ''] = parts ?? [];
  if (core === '') return token; // punctuation only
  return `${lead}${spellCore(core, lookup)}${trail}`;
}

/** Symbols that a TTS engine would skip or mispronounce become words. Order matters: percent before the generic passes. */
function expandSymbols(text: string): string {
  return text
    .replace(/(\d)\s*%/g, '$1 percent')
    .replace(/%/g, ' percent ')
    .replace(/&/g, ' and ')
    .replace(/\s*(?:→|⇒|->|=>)\s*/g, ' to ')
    .replace(/(^|\s)\+(?=\s|$)/g, '$1plus')
    .replace(/(^|\s)=(?=\s|$)/g, '$1equals');
}

/**
 * Prepare one narration line for synthesis.
 * @param text   Line text, anchor markers allowed ("The {#a1}bill ...").
 * @param lexicon Pronunciation overrides, merged over DEFAULT_LEXICON (project entries win). See DEFAULT_LEXICON for matching rules.
 */
export function prepareSpeech(text: string, lexicon: Readonly<Record<string, string>> = {}): PreparedSpeech {
  const { clean, words } = parseAnchors(text);
  const lookup = makeLookup({ ...DEFAULT_LEXICON, ...lexicon });
  const spoken = expandSymbols(clean.replace(/\[\[|\]\]/g, '')) // `[[` opens an embedded `say` command; never let text reach it
    .split(/\s+/)
    .filter((token) => token !== '')
    .map((token) => speakToken(token, lookup))
    .join(' ')
    .trim();
  return { clean, words, spoken };
}

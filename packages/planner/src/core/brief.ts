// S0 of the planner (no LLM): the user's words about length, style and tone become a Brief with a word budget
// (docs/design/01-planner-storyboard.md, algorithms A and B). Deterministic: the same input always yields the same Brief.
import {
  DEFAULT_SECONDS,
  FIXED_OVERHEAD_S,
  HOOK_WORDS,
  MAX_SCENES,
  MAX_SECONDS,
  MIN_SCENES,
  MIN_SECONDS,
  OUTRO_WORDS,
  PROFILE_LINES,
  PROFILE_WPM,
  SCENE_OVERHEAD_S,
  SCENE_WORDS,
  WPM_LIMITS,
} from './constants.ts';
import type { Brief, Calibration, StyleName, ToneName, WordBudget } from './types.ts';
import { clamp, median } from './util.ts';

export interface AskInput {
  idea: string;
  /** The user's own words about length and style ("90 seconds, funny"), or empty. */
  ask?: string;
  /** CLI flag --seconds: beats any parsed duration. */
  seconds?: number;
  /** CLI flag --style: beats any parsed style. */
  style?: StyleName;
}

// ---------------------------------------------------------------- duration (algorithm A)

/** Number words people use for a length; "a"/"an" count as one ("a minute"), "couple" as two, "few" as three. */
const WORD_NUMBERS: Readonly<Record<string, number>> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  couple: 2,
  few: 3,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
  forty: 40,
  'forty-five': 45,
  fifty: 50,
  sixty: 60,
  ninety: 90,
};
const WORD_ALT = Object.keys(WORD_NUMBERS)
  .sort((a, b) => b.length - a.length)
  .join('|');
/** Words that can start a range ("two to three minutes"); "a", "few" and "couple" cannot. */
const RANGE_ALT = Object.keys(WORD_NUMBERS)
  .filter((w) => !['a', 'an', 'few', 'couple'].includes(w))
  .sort((a, b) => b.length - a.length)
  .join('|');
const DIGITS = '\\d+(?:\\.\\d+)?';
const LONG_UNIT = 'hours?|hrs?|minutes?|mins?|seconds?|secs?';
/** Single letters (2m, 90s) only count in the ask, where the user is describing a length; in an idea they are probably measurements. */
const SHORT_UNIT = `${LONG_UNIT}|m|s`;

interface Patterns {
  compoundHalf: RegExp;
  compoundHalfWords: RegExp;
  compoundSeconds: RegExp;
  compoundBare: RegExp;
  range: RegExp;
  single: RegExp;
  wordUnit: RegExp;
  halfUnit: RegExp;
}

function patterns(unit: string): Patterns {
  const longUnit = '(hours?|hrs?|minutes?|mins?)';
  return {
    // "a minute and a half", "2 minutes and a half"
    compoundHalf: new RegExp(`(?<![\\w.])(\\d+|a|an|one|two|three|four|five)\\s*-?\\s*${longUnit}\\s*(?:and\\s+)?(?:a\\s+)?half(?![a-z])`),
    // "two and a half minutes"
    compoundHalfWords: new RegExp(`(?<![\\w.])(\\d+|one|two|three|four|five|six|seven|eight|nine|ten)\\s+and\\s+a\\s+half\\s+${longUnit}(?![a-z])`),
    // "1 minute 30 seconds", "1m30s"
    compoundSeconds: new RegExp(`(?<![\\w.])(\\d+)\\s*(minutes?|mins?${unit === SHORT_UNIT ? '|m' : ''})\\s*(?:and\\s+)?(\\d{1,2})\\s*(seconds?|secs?${unit === SHORT_UNIT ? '|s' : ''})(?![a-z])`),
    // "1 min 30" (a bare number after minutes is seconds), only at the end of a clause
    compoundBare: new RegExp(`(?<![\\w.])(\\d+)\\s*(minutes?|mins?${unit === SHORT_UNIT ? '|m' : ''})\\s+(\\d{1,2})(?![\\d:.])(?=\\s*(?:$|[.,;!?)]))`),
    // "1-3 minutes", "30 to 60 seconds", "30 seconds to 2 minutes", "two or three minutes"
    range: new RegExp(`(?<![\\w.])(${DIGITS}|${RANGE_ALT})\\s*(?:(${unit})\\s*)?(?:-|to|or|and)\\s*(${DIGITS}|${RANGE_ALT})\\s*-?\\s*(${unit})(?![a-z])`),
    // "90 seconds", "90-second", "1.5 minutes", "2m"
    single: new RegExp(`(?<![\\w.:])(${DIGITS})\\s*-?\\s*(${unit})(?![a-z])`),
    // "a couple of minutes", "ninety seconds", "a minute"; the singular "second" is excluded ("wait a second")
    wordUnit: new RegExp(`(?<![\\w-])(${WORD_ALT})\\s*-?\\s*(?:of\\s+)?(minutes?|mins?|seconds|secs?|hours?|hrs?)(?![a-z])`),
    // "half a minute"
    halfUnit: /(?<![\w-])half\s+(?:an?\s+)?(minute|min|hour|hr)s?(?![a-z])/,
  };
}
const ASK_PATTERNS = patterns(SHORT_UNIT);
const IDEA_PATTERNS = patterns(LONG_UNIT);

const CLOCK = /(?<![\d:.])(\d{1,2}):([0-5]\d)(?![\d:])/;

/** Keywords that stand in for a length when the user gave no number. The first one in the text wins. */
const SHORT_WORDS = /(?<![\w-])(?:quick(?:ly)?|short|brief|snappy|bite-sized|bite sized|tl;dr)(?![\w-])/;
const LONG_WORDS = /(?<![\w-])(?:deep dive|in-depth|in depth|detailed|thorough|comprehensive|long)(?![\w-])/;
/** "not too long" says nothing about wanting a long video. */
const NEGATED = /(?:\bnot|n't|\bno|\bnever|\bwithout)\s+(?:too\s+|very\s+|that\s+|so\s+|overly\s+)?$/;

const unitSeconds = (unit: string): number => (unit.startsWith('h') ? 3600 : unit.startsWith('m') ? 60 : 1);
const numberOf = (token: string): number => (/^\d/.test(token) ? Number(token) : (WORD_NUMBERS[token] ?? Number.NaN));

interface DurationHit {
  seconds: number;
  kind: 'explicit' | 'keyword';
}

function keyword(text: string): DurationHit | null {
  const hits: { at: number; seconds: number }[] = [];
  for (const [re, seconds] of [
    [SHORT_WORDS, MIN_SECONDS],
    [LONG_WORDS, MAX_SECONDS],
  ] as const) {
    const m = re.exec(text);
    if (!m || NEGATED.test(text.slice(0, m.index))) continue;
    hits.push({ at: m.index, seconds });
  }
  const first = hits.sort((a, b) => a.at - b.at)[0];
  return first ? { seconds: first.seconds, kind: 'keyword' } : null;
}

/**
 * Length in seconds from free text, or null. Order (first pattern that matches wins): clock "3:30"; compound "a minute and a half",
 * "1 min 30"; range "1-3 minutes" (midpoint); single "90 seconds"; number word "a couple of minutes"; then keywords.
 * `strict` (used for the idea, which is a topic and not a spec) accepts only spelled-out units and no keywords.
 */
function scanDuration(raw: string, strict: boolean): DurationHit | null {
  const text = raw.toLowerCase().replace(/[–—]/g, '-').replace(/forty[ -]five/g, 'forty-five');
  const p = strict ? IDEA_PATTERNS : ASK_PATTERNS;
  const explicit = (seconds: number): DurationHit => ({ seconds, kind: 'explicit' });

  if (!strict) {
    const clock = CLOCK.exec(text);
    if (clock) return explicit(Number(clock[1]) * 60 + Number(clock[2]));
  }
  let m = p.compoundHalf.exec(text);
  if (m) return explicit(numberOf(m[1] as string) * unitSeconds(m[2] as string) + unitSeconds(m[2] as string) / 2);
  m = p.compoundHalfWords.exec(text);
  if (m) return explicit((numberOf(m[1] as string) + 0.5) * unitSeconds(m[2] as string));
  m = p.compoundSeconds.exec(text);
  if (m) return explicit(Number(m[1]) * 60 + Number(m[3]));
  m = p.compoundBare.exec(text);
  if (m) return explicit(Number(m[1]) * 60 + Number(m[3]));
  m = p.range.exec(text);
  if (m) {
    const unit2 = unitSeconds(m[4] as string);
    const unit1 = m[2] ? unitSeconds(m[2]) : unit2;
    return explicit(((numberOf(m[1] as string) * unit1 + numberOf(m[3] as string) * unit2) / 2));
  }
  m = p.single.exec(text);
  if (m) return explicit(Number(m[1]) * unitSeconds(m[2] as string));
  m = p.halfUnit.exec(text);
  if (m) return explicit(unitSeconds(m[1] as string) / 2);
  m = p.wordUnit.exec(text);
  if (m) return explicit(numberOf(m[1] as string) * unitSeconds(m[2] as string));
  return strict ? null : keyword(text);
}

// ---------------------------------------------------------------- style, tone, profile

/** Deviation from the design: "between X and Y" only counts after a conversational noun, because "the difference between RAM and storage" is an explainer. */
const CARTOON_WORDS =
  /(?<![\w-])(?:cartoons?|skits?|sketch(?:es)?|stor(?:y|ies)|dialogues?|conversations?|argu(?:e|es|ed|ing)|debat(?:e|es|ed|ing)|banter|(?:conversation|dialogue|debate|argument|chat|discussion|fight|talk)\s+between|between\s+(?:two|2))(?![\w-])/;
const EXPLAINER_WORDS = /(?<![\w-])(?:explain(?:s|ed|er|ers|ing)?|how\s+(?:does|do|did|to|can)|why|what\s+(?:is|are)|guide|tutorial|overview|history\s+of|introduction|basics)(?![\w-])/;
const TECHNICAL_WORDS = /(?<![\w-])(?:technical|deep dive|in-depth|in depth|detailed|advanced|under the hood)(?![\w-])/;

function styleOf(text: string): { style: StyleName; parsed: boolean } {
  if (CARTOON_WORDS.test(text)) return { style: 'cartoon', parsed: true };
  if (EXPLAINER_WORDS.test(text)) return { style: 'explainer', parsed: true };
  return { style: 'explainer', parsed: false };
}

function toneOf(text: string): ToneName {
  if (/(?<![\w-])(?:funny|silly|humou?rous|comedic|comedy|hilarious|jokes?|witty|goofy)(?![\w-])/.test(text)) return 'funny';
  if (/(?<![\w-])(?:serious|formal|professional|sober|somber)(?![\w-])/.test(text)) return 'serious';
  if (/(?<![\w-])(?:kids?|children|child|eli5|simple|simply|beginners?)(?![\w-])|like\s+i'?m\s+(?:five|5)(?![\w-])/.test(text)) return 'simple';
  return 'neutral';
}

// ---------------------------------------------------------------- the budget (algorithm B)

/** Median of the measured per-voice speaking rates, as words per minute; null when there is no usable measurement. */
function calibratedWpm(calibration: Calibration | undefined): number | null {
  const rates = Object.values(calibration?.wpsByVoice ?? {}).filter((wps) => Number.isFinite(wps) && wps > 0);
  if (rates.length === 0) return null;
  return clamp(Math.round(median(rates) * 600) / 10, WPM_LIMITS.min, WPM_LIMITS.max);
}

const evenly = (total: number, parts: number): number[] => {
  const base = Math.floor(total / parts);
  const extra = total - base * parts;
  return Array.from({ length: parts }, (_, i) => base + (i < extra ? 1 : 0));
};

/**
 * Splits W words over N scenes: the hook gets about 25, the outro about 20, the rest share evenly (the remainder goes to the
 * earliest middle scenes, so the targets sum to W exactly). When the middle scenes would fall below the 12-word minimum (a very
 * slow voice), the split is even over all scenes instead.
 */
function splitWords(words: number, scenes: number): number[] {
  const middle = scenes - 2;
  const rest = words - HOOK_WORDS - OUTRO_WORDS;
  if (middle >= 1 && rest / middle >= SCENE_WORDS.min) return [HOOK_WORDS, ...evenly(rest, middle), OUTRO_WORDS];
  return evenly(words, scenes);
}

/**
 * N = clamp(round(T / 10), 6, 18); L = round(N x linesPerScene); overhead = 0.4 N + pause x L + 3.5 (title and outro holds);
 * W = round((T - overhead) x wpm / 60). `tone` is accepted so a Brief-like object can be passed; it does not change the numbers.
 */
export function wordBudget(
  input: { targetSeconds: number; style: StyleName; tone?: ToneName; profile?: WordBudget['profile'] },
  calibration?: Calibration,
): WordBudget {
  const profile = input.profile ?? (input.style === 'cartoon' ? 'cartoon' : 'explainer');
  const { perScene: linesPerScene, pauseS } = PROFILE_LINES[profile];
  const sceneCount = clamp(Math.round(input.targetSeconds / 10), MIN_SCENES, MAX_SCENES);
  const lineCount = Math.round(sceneCount * linesPerScene);
  const overhead = SCENE_OVERHEAD_S * sceneCount + pauseS * lineCount + FIXED_OVERHEAD_S;
  const wpm = calibratedWpm(calibration) ?? PROFILE_WPM[profile];
  const words = Math.max(0, Math.round(((input.targetSeconds - overhead) * wpm) / 60));
  return { profile, wpm, sceneCount, lineCount, words, perScene: splitWords(words, sceneCount) };
}

// ---------------------------------------------------------------- parseAsk

/** Round to 5 s, then clamp to the 60-180 s the product delivers; `clamped` says the ask was outside that range. */
function targetOf(rawSeconds: number): { targetSeconds: number; clamped: boolean } {
  const rounded = Math.round(rawSeconds / 5) * 5;
  return { targetSeconds: clamp(rounded, MIN_SECONDS, MAX_SECONDS), clamped: rounded < MIN_SECONDS || rounded > MAX_SECONDS };
}

/**
 * Brief from the user's words (algorithm A; first match wins, case-insensitive; the CLI flags --seconds and --style override).
 * The ask is scanned for a length first, then the idea (spelled-out units only: "explain DNS in 2 minutes").
 */
export function parseAsk(input: AskInput, calibration?: Calibration): Brief {
  const idea = input.idea.trim();
  const ask = (input.ask ?? '').trim();
  if (input.seconds !== undefined && !(Number.isFinite(input.seconds) && input.seconds > 0)) {
    throw new RangeError(`parseAsk: seconds must be a positive number, got ${String(input.seconds)}`);
  }

  let raw: number = DEFAULT_SECONDS;
  let durationSource: Brief['durationSource'] = 'default';
  if (input.seconds !== undefined) {
    raw = input.seconds;
    durationSource = 'flag';
  } else {
    const hit = scanDuration(ask, false) ?? scanDuration(idea, true);
    if (hit) {
      raw = hit.seconds;
      durationSource = hit.kind;
    }
  }
  const { targetSeconds, clamped } = targetOf(raw);

  const words = `${ask} ${idea}`.toLowerCase();
  const parsedStyle = styleOf(words);
  const style: StyleName = input.style ?? parsedStyle.style;
  const styleSource: Brief['styleSource'] = input.style ? 'flag' : parsedStyle.parsed ? 'parsed' : 'default';
  const tone = toneOf(words);
  const profile: WordBudget['profile'] = style === 'cartoon' ? 'cartoon' : TECHNICAL_WORDS.test(words) ? 'technical' : 'explainer';

  return {
    idea,
    ask,
    targetSeconds,
    durationSource,
    clamped,
    style,
    styleSource,
    tone,
    budget: wordBudget({ targetSeconds, style, tone, profile }, calibration),
  };
}

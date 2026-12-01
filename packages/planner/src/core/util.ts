// Small pure helpers shared by the planner core: edit distance and "nearest id" suggestions, natural ordering, word counting,
// JSON paths. No catalog knowledge here.
import { parseAnchors } from '@ideareel/contracts';
import { ALLOWED_LIMIT, CHARS_PER_TOKEN, SNAP_DISTANCE } from './constants.ts';

export const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return 0;
  return sorted.length % 2 === 1 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

/** Rough token estimate used for every prompt budget in the planner (docs/design/01: characters / 3.2). */
export const estimateTokens = (text: string): number => Math.ceil(text.length / CHARS_PER_TOKEN);

/** "item2" sorts before "item10": numbers inside names compare as numbers, everything else by UTF-16 order. */
export function naturalCompare(a: string, b: string): number {
  const re = /(\d+)|(\D+)/g;
  const pa = a.match(re) ?? [];
  const pb = b.match(re) ?? [];
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const x = pa[i] as string;
    const y = pb[i] as string;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) - Number(y);
    return x < y ? -1 : 1;
  }
  return pa.length - pb.length;
}

export const sortedUnique = (values: readonly string[]): string[] => [...new Set(values)].sort(naturalCompare);

/** Levenshtein distance (insert, delete, substitute; each costs 1). */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      row[j] = Math.min((prev[j] as number) + 1, (row[j - 1] as number) + 1, (prev[j - 1] as number) + cost);
    }
    prev = row;
  }
  return prev[b.length] as number;
}

/** What a model most plausibly meant: trimmed and lower-cased, since the API does not guarantee enum capitalisation. */
export const normalizeId = (value: string): string => value.trim().toLowerCase();

/** The `limit` candidates closest to `value`, nearest first (ties in candidate order). Suggestions for repair prompts. */
export function nearest(value: string, candidates: readonly string[], limit: number = ALLOWED_LIMIT): string[] {
  const v = normalizeId(value);
  return candidates
    .map((candidate, index) => ({ candidate, index, d: levenshtein(v, candidate.toLowerCase()) }))
    .sort((x, y) => x.d - y.d || x.index - y.index)
    .slice(0, limit)
    .map((x) => x.candidate);
}

/**
 * The single candidate within `maxDistance` edits of `value`, or null when none is that close or two are equally close.
 * A short id may only move one edit per three characters ("ghost" must not become "guest"): the allowance is
 * min(maxDistance, floor(length / 3)), which leaves catalog ids (long, dotted) at the full two edits.
 */
export function snapUnique(value: string, candidates: readonly string[], maxDistance: number = SNAP_DISTANCE): string | null {
  const v = normalizeId(value);
  const allowance = Math.min(maxDistance, Math.floor(v.length / 3));
  let best = Infinity;
  let hit: string | null = null;
  let ties = 0;
  for (const candidate of candidates) {
    const d = levenshtein(v, candidate.toLowerCase());
    if (d < best) {
      best = d;
      hit = candidate;
      ties = 1;
    } else if (d === best) ties++;
  }
  return best <= allowance && ties === 1 ? hit : null;
}

/** The closest allowed number (ties go to the larger one: a pause is better too long than cut short). */
export function nearestNumber<T extends number>(value: number, allowed: readonly T[]): T {
  let best = allowed[0] as T;
  for (const candidate of allowed) {
    const d = Math.abs(candidate - value);
    const bd = Math.abs(best - value);
    if (d < bd || (d === bd && candidate > best)) best = candidate;
  }
  return best;
}

/** Marker-stripped, whitespace-collapsed text: what captions show and what TTS reads (contracts' parseAnchors). */
export const cleanText = (text: string): string => parseAnchors(typeof text === 'string' ? text : '').clean;
export const countWords = (text: string): number => parseAnchors(typeof text === 'string' ? text : '').words.length;

/** Sentences of already-clean text (a split after . ! ? or an ellipsis, optionally followed by a closing quote). */
export function sentencesOf(clean: string): string[] {
  return clean
    .split(/(?<=[.!?…]["'”’)]?)\s+/u)
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

export const wordsIn = (text: string): number => (text.trim() === '' ? 0 : text.trim().split(/\s+/).length);

/** "shots[1].beats[2].at": numbers become [n], keys are dotted. */
export function jsonPath(...segments: (string | number | undefined)[]): string {
  let out = '';
  for (const s of segments) {
    if (s === undefined || s === '') continue;
    if (typeof s === 'number') out += `[${s}]`;
    else out += out === '' ? s : `.${s}`;
  }
  return out;
}

/** The Node-assigned scene id for a 0-based position. */
export const sceneLabel = (index: number): string => `s${index + 1}`;

export const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export const deepClone = <T>(value: T): T => structuredClone(value);

/** Percent as "+12.3%" / "-4.0%". */
export const signedPct = (ratio: number): string => `${ratio >= 0 ? '+' : '-'}${Math.abs(ratio * 100).toFixed(1)}%`;

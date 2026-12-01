import type { Cast, Frame, Shape } from '@ideareel/contracts';

// Viseme tracks: per cast member with a character, [frame, shape] keys that hold until the next key (docs/design/02 section C).
// The shapes are the Rhubarb set: A lips pressed (m b p), B narrow, slightly open (e i), C open, D wide open (a), E mid round (o),
// F pucker (u w), G teeth on lip (f v), H tongue up (unused here), X closed / rest. C (open) is only used for a digit or a symbol, whose
// sound the letters do not tell.
//
// There are no phones in a plain storyboard run, so the builder reads the WORDS: letters stand in for phonemes. Each word becomes a few
// mouth units (a vowel group opens the mouth, m b p press the lips, f v tuck the lip, w and u pucker); the word's frames are shared
// out between them (the mouth dips between two syllables that open the same way), and it closes (X) after every word that is followed
// by a gap and after every line. The whole track runs
// `visemeLeadFrames` before the sound, so the mouth moves slightly ahead of the voice. Pure and deterministic: the same lines give
// the same keys, whatever order the cast is in.
//
// What the keys guarantee (property-tested): first key [0, 'X']; frames strictly increasing (one key per frame, a later key at the
// same frame wins); no two neighbours with the same shape; a non-X shape only inside the speaker's own lines (from the first word's
// start minus the lead until the last word's end); an open or round shape lasts at least two frames, a closure (A, G) or a dip between
// syllables (B) may last one.

/** One word of a spoken line: absolute frames, [from, to). */
export interface SpokenWord {
  text: string;
  from: Frame;
  to: Frame;
}

/** One spoken line, absolute frames; `cast` is the speaker. */
export interface SpokenLine {
  cast: string;
  from: Frame;
  words: readonly SpokenWord[];
}

export type VisemeTracks = Record<string, [Frame, Shape][]>;

/** Mouth units of a word: a shape, its weight in the word's time, and whether it is a closure that may last a single frame. */
export interface MouthUnit {
  shape: Shape;
  weight: number;
  brief: boolean;
}

const VOWELS = 'aeiou';
const isVowelAt = (letters: string, i: number): boolean => {
  const c = letters[i] as string;
  if (VOWELS.includes(c)) return true;
  // y is a consonant at the start of a word and before a vowel ("yes", "beyond"), a vowel elsewhere ("my", "rhythm")
  return c === 'y' && i > 0 && !VOWELS.includes(letters[i + 1] ?? '-');
};

/** The shape of a group of vowel letters: the diphthongs that round or spread the mouth first, then the first letter. */
function vowelShape(group: string): Shape {
  if (['oo', 'ou', 'ow', 'ew', 'ue', 'ui', 'eu'].includes(group)) return 'F';
  if (['ai', 'ay', 'ae', 'aa'].includes(group)) return 'D';
  if (['oa', 'oi', 'oy', 'au', 'aw', 'oe', 'io'].includes(group)) return 'E';
  switch (group[0]) {
    case 'a':
      return 'D';
    case 'o':
      return 'E';
    case 'u':
      return 'F';
    default:
      return 'B'; // e, i, y and the groups they lead: ee, ea, ie, ei, ey ...
  }
}

/** A spoken digit is a vowel-ish unit: the shape of the vowel in its name (zero, one, two, three ...). */
const DIGIT_SHAPE: Record<string, Shape> = { '0': 'E', '1': 'C', '2': 'F', '3': 'B', '4': 'E', '5': 'D', '6': 'B', '7': 'C', '8': 'B', '9': 'D' };

/** Letters of a display word as mouth units, in reading order. Never empty: a word with no usable letter opens the mouth a little. */
export function unitsOfWord(text: string): MouthUnit[] {
  const letters = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[^a-z0-9]/g, '');
  const units: MouthUnit[] = [];
  /** A consonant without a shape of its own sat between the last unit and the next letter. */
  let gap = false;
  const push = (shape: Shape, weight: number, brief = false): void => {
    const last = units[units.length - 1];
    if (last && last.shape === shape) {
      // one long shape ("mm", "oo"), unless two syllables with the same vowel follow each other: the mouth dips between them
      if (brief || !gap || shape === 'B') {
        last.weight += weight;
        gap = false;
        return;
      }
      units.push({ shape: 'B', weight: 2, brief: true });
    }
    units.push({ shape, weight, brief });
    gap = false;
  };

  let i = 0;
  while (i < letters.length) {
    const c = letters[i] as string;
    if (/\d/.test(c)) {
      push(DIGIT_SHAPE[c] as Shape, 6);
      i++;
    } else if (isVowelAt(letters, i)) {
      let j = i + 1;
      while (j < letters.length && isVowelAt(letters, j)) j++;
      const group = letters.slice(i, j);
      // a silent final "e" ("time", "are") adds no sound of its own
      const silentE = group === 'e' && j === letters.length && i > 1 && units.some((u) => !u.brief && u.weight >= 6);
      if (!silentE) push(vowelShape(group), group.length > 1 ? 8 : 6);
      i = j;
    } else if (c === 'p' && letters[i + 1] === 'h') {
      push('G', 2, true);
      i += 2;
    } else if (c === 'm' || c === 'b' || c === 'p') {
      push('A', 2, true);
      i++;
    } else if (c === 'f' || c === 'v') {
      push('G', 2, true);
      i++;
    } else if (c === 'w') {
      push('F', 3);
      i++;
    } else {
      gap = true; // t, s, k, l, n, r ...: the mouth stays where the neighbouring vowel left it
      i++;
    }
  }
  if (units.length === 0) units.push({ shape: letters.length === 0 ? 'C' : 'B', weight: 4, brief: false });
  return units;
}

/** Frames a vowel or round shape needs to be seen at all; a closure may flash for one. */
const MIN_FRAMES = 2;

/** Drop units until the word's frames can hold them: the last closure first, then the lightest remaining unit (the later one on a tie). */
function fit(units: readonly MouthUnit[], frames: number): MouthUnit[] {
  const kept = [...units];
  const need = (): number => kept.reduce((n, u) => n + (u.brief ? 1 : MIN_FRAMES), 0);
  while (kept.length > 1 && need() > frames) {
    const closure = kept.findLastIndex((u) => u.brief);
    if (closure >= 0) {
      kept.splice(closure, 1);
      continue;
    }
    let lightest = 0;
    kept.forEach((u, k) => {
      if (u.weight <= (kept[lightest] as MouthUnit).weight) lightest = k;
    });
    kept.splice(lightest, 1);
  }
  return kept;
}

/** The frames of each unit: closures one each, the others two plus a share of what is left by weight (cumulative rounding, so nothing is lost). */
function share(units: readonly MouthUnit[], frames: number): number[] {
  const closures = units.filter((u) => u.brief).length;
  const open = units.filter((u) => !u.brief);
  const spare = Math.max(0, frames - closures - MIN_FRAMES * open.length);
  const total = open.reduce((n, u) => n + u.weight, 0);
  let cumulative = 0;
  let given = 0;
  return units.map((u) => {
    if (u.brief) return 1;
    cumulative += u.weight;
    const upTo = total === 0 ? 0 : Math.round((spare * cumulative) / total);
    const extra = upTo - given;
    given = upTo;
    return MIN_FRAMES + extra;
  });
}

/**
 * [frame, shape] keys of one word that sounds during [from, to): its units one after the other, then X. Frames are shifted by `lead`
 * (the mouth moves before the sound) and are not clamped here; a word of one frame keeps one unit.
 */
function keysOfWord(word: SpokenWord, end: Frame, lead: number): [Frame, Shape][] {
  const frames = Math.max(0, end - word.from);
  if (frames === 0) return [];
  const units = fit(unitsOfWord(word.text), frames);
  const lengths = share(units, frames);
  const keys: [Frame, Shape][] = [];
  let at = word.from;
  units.forEach((u, k) => {
    keys.push([at - lead, u.shape]);
    at += lengths[k] as number;
  });
  keys.push([word.from + frames - lead, 'X']);
  return keys;
}

/**
 * The viseme tracks of the cast: one per member with a character, none for a voice-only member. `lines` are the spoken lines of the
 * whole video in any order; each track only reads the lines of its own speaker.
 */
export function buildVisemes(cast: readonly Cast[], lines: readonly SpokenLine[], leadFrames = 1): VisemeTracks {
  const tracks: VisemeTracks = {};
  for (const member of cast) {
    if (member.char === 'none') continue;
    const mine = lines.filter((l) => l.cast === member.id).sort((a, b) => a.from - b.from);
    const track: [Frame, Shape][] = [[0, 'X']];
    const put = (frame: Frame, shape: Shape): void => {
      // never before the previous key, and never on frame 0, which stays the first key's
      const at = Math.max(frame, 1, (track[track.length - 1] as [Frame, Shape])[0]);
      // one key per frame: a later key on the same frame replaces the earlier one (an X closing between abutting words, for instance)
      if (track.length > 1 && (track[track.length - 1] as [Frame, Shape])[0] === at) track.pop();
      if ((track[track.length - 1] as [Frame, Shape])[1] !== shape) track.push([at, shape]);
    };
    for (const line of mine) {
      line.words.forEach((word, k) => {
        // a word never sounds past the start of the next one (word frames may overlap by a frame)
        const next = line.words[k + 1];
        const end = next && next.from >= word.from ? Math.min(word.to, next.from) : word.to;
        for (const [frame, shape] of keysOfWord(word, end, leadFrames)) put(frame, shape);
      });
    }
    tracks[member.id] = track;
  }
  return tracks;
}

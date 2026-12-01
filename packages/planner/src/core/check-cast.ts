// L7 cast and voice: who the cast is, whether the voices are distinct, whether the style's cast rules hold.
// Rules that need something the catalog may not have yet are scaled to it: "a cartoon needs two actors with a character" only
// applies when the catalog offers characters, and "distinct voices" never asks for more voices than the catalog has.
import type { CatalogView } from '@ideareel/catalog';
import type { Cast } from '@ideareel/contracts';
import { CAST_ID_PATTERN } from './constants.ts';
import type { Findings } from './findings.ts';
import { resolveId } from './ids.ts';
import type { StyleName, Vocab } from './types.ts';

export interface CastCheck {
  out: Findings;
  view: CatalogView;
  vocab: Vocab;
  cast: readonly Cast[];
  /** The declared style of the video (the script's style, the storyboard's meta.style). */
  style: StyleName;
  /** Cast ids that speak somewhere in the video. */
  speakers: ReadonlySet<string>;
  /** Path of the cast array: "cast" (script: "cast" under the script prefix) or "cast" in a storyboard pass. */
  path: string;
  /** 'script' also checks the ids against the catalog; a storyboard pass leaves that to the contracts' validator. */
  mode: 'script' | 'plan';
}

export function checkCast(c: CastCheck): void {
  const { out, vocab, cast, style, speakers, path } = c;
  // ids, names, voices, characters and variants: in a storyboard pass the contracts' validator has already checked all of it
  if (c.mode === 'script') {
    const seen = new Set<string>();
    cast.forEach((member, i) => {
      const at = `${path}[${i}]`;
      if (!CAST_ID_PATTERN.test(member.id)) {
        out.error('L7_CAST_ID', `cast id ${JSON.stringify(member.id)} must be lowercase letters, digits or underscores, start with a letter and have at most 12 characters`, { path: `${at}.id` });
      }
      if (seen.has(member.id)) out.error('L5_DUP_ID', `duplicate cast id ${JSON.stringify(member.id)}`, { path: `${at}.id` });
      seen.add(member.id);
      if (member.name.trim() === '') out.warn('L5_EMPTY_FIELD', `cast member ${JSON.stringify(member.id)} has no name`, { path: `${at}.name` });
      resolveId(out, vocab, 'voice', member.voice, `${at}.voice`);
      const char = resolveId(out, vocab, 'character', member.char, `${at}.char`);
      if (char !== undefined && char !== 'none') {
        const variants = Object.keys(c.view.character(char).variants).sort();
        if (!variants.includes(member.variant)) out.error('L2_UNKNOWN_ID', `unknown variant ${JSON.stringify(member.variant)} of ${char}`, { path: `${at}.variant`, allowed: variants });
      }
    });
  }

  const narrators = cast.filter((m) => m.role === 'narrator');
  if (narrators.length === 0) {
    if (c.mode === 'script') out.error('L5_NO_NARRATOR', 'the cast needs a narrator', { path });
  } else if (style === 'explainer' && narrators.length !== 1) {
    out.error('L7_NARRATOR_COUNT', `an explainer has exactly one narrator, the cast has ${narrators.length}`, { path });
  }

  if (style === 'cartoon' && vocab.character.length > 0) {
    const actors = cast.filter((m) => m.role === 'actor' && m.char !== 'none');
    if (actors.length < 2) out.error('L7_CARTOON_CAST', `a cartoon needs at least two actors with a character, the cast has ${actors.length}`, { path });
  }

  // voices: every speaking member gets their own voice as long as the catalog has voices left
  const talking = cast.filter((m) => speakers.has(m.id));
  const distinct = new Set(talking.map((m) => m.voice));
  const needed = Math.min(talking.length, vocab.voice.length);
  if (distinct.size < needed) {
    const shared = talking.filter((m, i) => talking.findIndex((o) => o.voice === m.voice) !== i).map((m) => JSON.stringify(m.id));
    out.error('L7_VOICE_SHARED', `${shared.join(', ')} share${shared.length === 1 ? 's' : ''} a voice with another speaker, but the catalog has ${vocab.voice.length} voices; give each speaker a different one`, { path, allowed: vocab.voice });
  }

  cast.forEach((member, i) => {
    if (!speakers.has(member.id)) out.warn('L7_CAST_UNUSED', `cast member ${JSON.stringify(member.id)} never speaks`, { path: `${path}[${i}]` });
  });
}

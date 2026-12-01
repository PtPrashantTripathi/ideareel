import type { CatalogView, TemplateManifest } from '@ideareel/catalog';
import type { Cast } from './storyboard/schema.ts';

// The stage of a talking-head shot: who stands where (layout.actors) and what the actor beats (pose, expr, look, emote, point) may say.
// Pure and defensive like flattenLayout: the layout is a loose object and the planner calls this on raw model output, so every
// read is type-checked and a malformed entry becomes a problem, never a throw. Used by the storyboard validator (L2-L4, L7) and
// by the planner's staging check, so a wire body that passes there passes validateStoryboard after assembly.

/** layout.actors[].facing: auto and front both mean "toward the middle of the frame" in the front-view-only rig. */
export const FACING_VALUES = ['auto', 'front', 'left', 'right'] as const;
export type Facing = (typeof FACING_VALUES)[number];

/** Gaze targets of a `look` beat (and the default of every actor: the viewer). */
export const LOOK_VALUES = ['viewer', 'left', 'right', 'up', 'down'] as const;
export type Look = (typeof LOOK_VALUES)[number];

/** Beat acts whose `who` is a cast member standing on stage. */
export const ACTOR_ACTS = ['pose', 'expr', 'look', 'emote', 'point'] as const;

/** What an actor does when the storyboard leaves pose or expr empty. */
export const DEFAULT_POSE = 'pose.idle';
export const DEFAULT_EXPR = 'expr.neutral';

export interface StageProblem {
  code: string;
  msg: string;
  /** Where inside the shot: "layout.actors[1].pose", "beats[2].value". */
  at: string;
  /** The closed list the value should have come from. */
  allowed?: string[];
}

type Obj = Record<string, unknown>;
const isRecord = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The actors of a layout that name a cast member and a slot: the only entries the rest of the pipeline can use. */
export function layoutActors(layout: Obj): { who: string; slot: string; entry: Obj }[] {
  if (!Array.isArray(layout.actors)) return [];
  return layout.actors.flatMap((a) => (isRecord(a) && typeof a.who === 'string' && typeof a.slot === 'string' ? [{ who: a.who, slot: a.slot, entry: a }] : []));
}

/**
 * Validate the actors and actor beats of one shot against its template, the cast and the characters' vocabularies.
 * Codes: L3_LAYOUT (malformed entry), L3_ACTOR_SLOT, L3_ACTOR_COUNT, L3_ACTOR_FACING, L2_UNKNOWN_ID (pose or expression the character
 * does not have), L7_UNKNOWN_ACTOR, L7_ACTOR_DUP, L7_ACTOR_NO_CHARACTER, L7_BEAT_OFF_STAGE, L4_BEAT_VALUE.
 * The `point` target is a plain beat target: flattenLayout exposes the occupied actor slots, so the shot's target check covers it.
 */
export function checkStage(layout: Obj, beats: readonly unknown[], template: TemplateManifest, cast: ReadonlyMap<string, Cast>, catalog: CatalogView): StageProblem[] {
  const problems: StageProblem[] = [];
  const add = (code: string, msg: string, at: string, allowed?: readonly string[]): void => void problems.push(allowed === undefined ? { code, msg, at } : { code, msg, at, allowed: [...allowed] });
  const stage = template.actors;
  const castIds = [...cast.keys()];
  const vocabOf = (who: string): { poses: readonly string[]; expressions: readonly string[]; emotes: readonly string[] } | undefined => {
    const char = cast.get(who)?.char;
    return char !== undefined && char !== 'none' && catalog.has(char, 'character') ? catalog.character(char) : undefined;
  };

  // ---------------------------------------------------------------- actors
  const onStage = new Set<string>();
  const slotsTaken = new Set<string>();
  let counted = 0;
  const raw = layout.actors;
  if (raw !== undefined && !Array.isArray(raw)) add('L3_LAYOUT', 'layout.actors must be an array', 'layout.actors');
  const entries = Array.isArray(raw) ? raw : [];
  if (!stage && entries.length > 0) add('L3_LAYOUT', `${template.id} has no stage: layout.actors must be empty`, 'layout.actors');
  entries.forEach((a, i) => {
    const at = `layout.actors[${i}]`;
    if (!isRecord(a) || typeof a.who !== 'string' || typeof a.slot !== 'string') {
      add('L3_LAYOUT', `${at} needs a "who" (cast id) and a "slot"`, at);
      return;
    }
    if (!stage) return;
    counted++;
    if (!stage.slots.includes(a.slot)) add('L3_ACTOR_SLOT', `${template.id} has no actor slot "${a.slot}" (slots: ${stage.slots.join(', ')})`, `${at}.slot`, stage.slots);
    else if (slotsTaken.has(a.slot)) add('L3_ACTOR_SLOT', `two actors on slot "${a.slot}"`, `${at}.slot`, stage.slots.filter((s) => !slotsTaken.has(s)));
    slotsTaken.add(a.slot);

    const member = cast.get(a.who);
    if (!member) add('L7_UNKNOWN_ACTOR', `"${a.who}" is not in the cast`, `${at}.who`, castIds);
    else if (member.char === 'none') add('L7_ACTOR_NO_CHARACTER', `"${a.who}" has no character (char "none"), so they cannot stand on stage`, `${at}.who`, castIds.filter((id) => cast.get(id)?.char !== 'none'));
    if (onStage.has(a.who)) add('L7_ACTOR_DUP', `"${a.who}" appears twice in one shot`, `${at}.who`);
    onStage.add(a.who);

    const vocab = vocabOf(a.who);
    for (const [field, list] of [['pose', vocab?.poses], ['expr', vocab?.expressions]] as const) {
      const value = a[field];
      if (value !== undefined && typeof value !== 'string') add('L3_LAYOUT', `${at}.${field} must be a string`, `${at}.${field}`);
      else if (typeof value === 'string' && value !== '' && list && !list.includes(value)) add('L2_UNKNOWN_ID', `unknown ${field === 'pose' ? 'pose' : 'expression'} "${value}" for ${member?.char ?? 'this character'}`, `${at}.${field}`, list);
    }
    if (a.facing !== undefined && !(FACING_VALUES as readonly unknown[]).includes(a.facing)) add('L3_ACTOR_FACING', `facing ${JSON.stringify(a.facing)} is not one of ${FACING_VALUES.join(', ')}`, `${at}.facing`, FACING_VALUES);
  });
  if (stage && (counted < stage.min || counted > stage.max)) {
    add('L3_ACTOR_COUNT', `${template.id} needs ${stage.min === stage.max ? stage.min : `${stage.min}-${stage.max}`} actor${stage.max === 1 ? '' : 's'} (slots: ${stage.slots.join(', ')}), got ${counted}`, 'layout.actors', stage.slots);
  }

  // ---------------------------------------------------------------- actor beats
  beats.forEach((beat, i) => {
    // an act the template does not support is reported once, by the shot's act check; its payload is not worth a second finding
    if (!isRecord(beat) || !(ACTOR_ACTS as readonly unknown[]).includes(beat.act) || !template.acts.includes(String(beat.act))) return;
    const at = `beats[${i}]`;
    const who = typeof beat.who === 'string' ? beat.who : '';
    if (!cast.has(who)) add('L7_UNKNOWN_ACTOR', `"${who}" is not in the cast`, `${at}.who`, castIds);
    else if (!onStage.has(who)) add('L7_BEAT_OFF_STAGE', `${String(beat.act)} beat for "${who}", who is not on stage in this shot`, `${at}.who`, [...onStage]);
    if (beat.act === 'point' || typeof beat.value !== 'string') return;
    const vocab = vocabOf(who);
    const list: readonly string[] | undefined = beat.act === 'look' ? LOOK_VALUES : beat.act === 'pose' ? vocab?.poses : beat.act === 'expr' ? vocab?.expressions : vocab?.emotes;
    if (list && !list.includes(beat.value)) add('L4_BEAT_VALUE', `${String(beat.act)} value "${beat.value}" is not one of ${list.join(', ')}`, `${at}.value`, list);
  });
  return problems;
}

// Deterministic repairs that run before any repair call (docs/design/01 algorithm D, "Autofix"). Idempotent: running a fix on its own
// output changes nothing and reports nothing. Each returns what it changed, so reports and logs can show it. What it repairs:
// id case and whitespace, near-miss ids (the unique nearest catalog id within edit distance 2), pauses and holds moved to the
// nearest allowed value, wrong-case or loosely written markers, unused markers, whitespace in texts, beats out of anchor order.
// What it never touches: wording (the script lock), structure, or any id that has no unique nearest neighbour.
import type { CatalogView } from '@ideareel/catalog';
import { parseAnchors } from '@ideareel/contracts';
import { normalizeWire, SCENE_NUMBER_PATHS, SCRIPT_NUMBER_PATHS, sceneIdPaths, scriptIdPaths, type NormalizeNote } from './kinds.ts';
import type { SceneBodyWire, SceneContext, ScriptWire } from './types.ts';
import { snapUnique } from './util.ts';
import { catalogFacts } from './vocab.ts';

const HOW = { case: 'case or whitespace', snap: 'nearest catalog id', clamp: 'nearest allowed value' } as const;
/** A few lines of detail, then a count: a model that wrote every id in capitals should not flood a log. */
const SHOWN = 6;

function describeNotes(notes: readonly NormalizeNote[]): string[] {
  const lines = notes.slice(0, SHOWN).map((n) => `${n.path}: ${JSON.stringify(n.from)} -> ${JSON.stringify(n.to)} (${HOW[n.how]})`);
  if (notes.length > SHOWN) lines.push(`and ${notes.length - SHOWN} more ids or values normalized`);
  return lines;
}

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();
const ANY_MARKER = /\{#[^}]*\}/g;

/** "{#A1}" and "{# a1 }" are the same marker as "{#a1}". */
const lowerMarkers = (text: string): string => text.replace(/\{#\s*([aA]\d)\s*\}/g, (_, id: string) => `{#${id.toLowerCase()}}`);

/** Valid markers in `text` that `keep` does not list (a line with malformed markers is left alone, so it drops none). */
function droppedMarkers(text: string, keep: ReadonlySet<string>): number {
  const parsed = parseAnchors(lowerMarkers(text));
  return parsed.errors.length > 0 ? 0 : parsed.anchors.filter((a) => !keep.has(a.id)).length;
}

/** Canonical text of a staged line: markers lower-case, glued to their word, only `keep` of them left, whitespace collapsed. */
function rebuild(text: string, keep: ReadonlySet<string>): string {
  const lowered = lowerMarkers(text);
  const parsed = parseAnchors(lowered);
  if (parsed.errors.length > 0) return collapse(lowered); // a malformed marker: rewriting would lose where it was meant to sit
  const at = (index: number): string =>
    parsed.anchors
      .filter((a) => a.wordIndex === index && keep.has(a.id))
      .map((a) => `{#${a.id}}`)
      .join('');
  const words = parsed.words.map((word, i) => `${at(i)}${word}`);
  const trailing = at(parsed.words.length);
  return trailing === '' ? words.join(' ') : `${words.join(' ')} ${trailing}`;
}

const ALL_MARKERS: ReadonlySet<string> = new Set(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']);

// ---------------------------------------------------------------- stage 1

export function autofixScript(script: ScriptWire, view: CatalogView): { script: ScriptWire; fixes: string[] } {
  const { vocab } = catalogFacts(view);
  const normalized = normalizeWire(script, scriptIdPaths(), SCRIPT_NUMBER_PATHS, vocab);
  const next = normalized.value as ScriptWire;
  const fixes = describeNotes(normalized.notes);

  // speakers: snap to the unique nearest cast id
  const castIds = next.cast.map((c) => c.id);
  let snapped = 0;
  for (const scene of next.scenes) {
    for (const line of scene.lines) {
      if (castIds.includes(line.speaker)) continue;
      const hit = snapUnique(line.speaker, castIds);
      if (hit !== null) {
        line.speaker = hit;
        snapped++;
      }
    }
  }
  if (snapped > 0) fixes.push(`${snapped} speaker${snapped === 1 ? '' : 's'} moved to the nearest cast id`);

  // script lines carry plain narration: drop markers, collapse whitespace
  let tidied = 0;
  for (const scene of next.scenes) {
    for (const line of scene.lines) {
      const clean = collapse(line.text.replace(ANY_MARKER, ' '));
      if (clean !== line.text) {
        line.text = clean;
        tidied++;
      }
    }
  }
  if (tidied > 0) fixes.push(`${tidied} script line${tidied === 1 ? '' : 's'} cleaned (markers removed, whitespace collapsed)`);
  return { script: next, fixes };
}

// ---------------------------------------------------------------- stage 2

/** start first, the end last, markers in reading order: a1 < a2 < ... Anything unknown keeps its place behind the markers. */
const anchorRank = (at: string): number => (at === 'start' ? -1 : at === 'end' ? 99 : /^a[1-8]$/.test(at) ? Number(at.slice(1)) : 50);

export function autofixScene(body: SceneBodyWire, ctx: SceneContext, view: CatalogView): { body: SceneBodyWire; fixes: string[] } {
  const { vocab, specs } = catalogFacts(view);
  const normalized = normalizeWire(body, sceneIdPaths(Object.values(specs)), SCENE_NUMBER_PATHS, vocab);
  const next = normalized.value as SceneBodyWire;
  const fixes = describeNotes(normalized.notes);

  // people: snap speakers and actors to the unique nearest cast id
  const castIds = ctx.cast.map((c) => c.id);
  let snapped = 0;
  const snap = (who: string): string => {
    if (castIds.includes(who)) return who;
    const hit = snapUnique(who, castIds);
    if (hit === null) return who;
    snapped++;
    return hit;
  };
  for (const shot of next.shots) {
    for (const line of shot.lines) line.speaker = snap(line.speaker);
    for (const beat of shot.beats) if ('who' in beat) beat.who = snap(beat.who);
    for (const actor of shot.layout.actors ?? []) actor.who = snap(actor.who);
    for (const prop of shot.layout.props ?? []) if (prop.held_by !== '') prop.held_by = snap(prop.held_by);
  }
  if (snapped > 0) fixes.push(`${snapped} cast reference${snapped === 1 ? '' : 's'} moved to the nearest cast id`);

  let slotTexts = 0;
  let lineTexts = 0;
  let strippedMarkers = 0;
  let sortedShots = 0;
  for (const shot of next.shots) {
    for (const [key, value] of Object.entries(shot.layout.slots ?? {})) {
      if (typeof value === 'string') {
        if (collapse(value) !== value) {
          (shot.layout.slots as Record<string, unknown>)[key] = collapse(value);
          slotTexts++;
        }
      } else {
        for (const item of value) {
          if (collapse(item.text) !== item.text) {
            item.text = collapse(item.text);
            slotTexts++;
          }
        }
      }
    }

    const sorted = [...shot.beats].sort((a, b) => anchorRank(a.at) - anchorRank(b.at)); // Array.prototype.sort is stable
    if (sorted.some((beat, k) => beat !== shot.beats[k])) {
      shot.beats = sorted;
      sortedShots++;
    }

    const used = new Set(shot.beats.map((b) => b.at as string));
    const keep = new Set([...ALL_MARKERS].filter((id) => used.has(id)));
    for (const line of shot.lines) {
      const text = rebuild(line.text, keep);
      if (text === line.text) continue;
      strippedMarkers += droppedMarkers(line.text, keep);
      lineTexts++;
      line.text = text;
    }
  }
  if (slotTexts > 0) fixes.push(`whitespace collapsed in ${slotTexts} slot text${slotTexts === 1 ? '' : 's'}`);
  if (strippedMarkers > 0) fixes.push(`${strippedMarkers} unused marker${strippedMarkers === 1 ? '' : 's'} removed`);
  if (lineTexts > 0) fixes.push(`${lineTexts} line${lineTexts === 1 ? '' : 's'} rewritten in canonical form (markers lower-case and glued to their word, whitespace collapsed)`);
  if (sortedShots > 0) fixes.push(`beats of ${sortedShots} shot${sortedShots === 1 ? '' : 's'} sorted by anchor`);
  return { body: next, fixes };
}

import type { CatalogView, TemplateManifest } from '@ideareel/catalog';
import type { Diag } from './common.ts';
import { flattenLayout } from './layout.ts';
import { checkStage } from './stage.ts';
import { StoryboardSchema, type Cast, type Shot, type Storyboard } from './storyboard/schema.ts';
import { parseShotAnchors } from './text.ts';

// Storyboard validators, layers L1-L5 plus the stage of talking-head shots (L7_*; the planner owns the rest of L6-L8).
// Pure and fast (< 1 s): schema parse, catalog references, slot limits, anchors and beats, cast, actors and id integrity.
// Never throws on bad input: every problem becomes a Diag with a stable code and a ref ("s2.1", "cast.narr", "meta.palette").
// This module has no runtime imports from @ideareel/catalog (only types), so it stays safe to bundle anywhere.

export interface ValidationResult {
  /** The parsed storyboard when L1 passed (it may still carry L2-L5 errors), otherwise null. */
  storyboard: Storyboard | null;
  diags: Diag[];
  /** true when there is no error-level diag. */
  ok: boolean;
}

export const hasErrors = (diags: readonly Diag[]): boolean => diags.some((d) => d.level === 'error');

const SCENE_ID = /^s\d+$/;
const SHOT_ID = /^s\d+\.\d+$/;
const LINE_ID = /^s\d+\.\d+\.\d+$/;

export function validateStoryboard(input: unknown, catalog: CatalogView): ValidationResult {
  const diags: Diag[] = [];
  const err = (code: string, msg: string, ref?: string): void => void diags.push(ref === undefined ? { level: 'error', code, msg } : { level: 'error', code, msg, ref });
  const warn = (code: string, msg: string, ref?: string): void => void diags.push(ref === undefined ? { level: 'warn', code, msg } : { level: 'warn', code, msg, ref });

  // ---------------------------------------------------------------- L1: schema
  const parsed = StoryboardSchema.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) err('L1_SCHEMA', issue.message, issue.path.join('.') || undefined);
    return { storyboard: null, diags, ok: false };
  }
  const sb = parsed.data;

  validateMeta(sb, catalog, err);
  const cast = validateCast(sb, catalog, err);

  const seenIds = new Set<string>();
  const nonCutTransitions = new Set<string>();
  sb.scenes.forEach((scene, sceneIndex) => {
    // ---------------------------------------------------------------- L5 (ids) + L2 (scene refs)
    checkId(scene.id, SCENE_ID, 'scene', scene.id, seenIds, err);
    if (!catalog.has(scene.bg, 'background')) err('L2_UNKNOWN_ID', `unknown background "${scene.bg}"`, scene.id);
    if (!catalog.has(scene.transition_in, 'transition')) err('L2_UNKNOWN_ID', `unknown transition "${scene.transition_in}"`, scene.id);
    else if (scene.transition_in !== 'tr.cut') nonCutTransitions.add(scene.transition_in);
    if (sceneIndex === 0 && scene.transition_in !== 'tr.cut') warn('L2_FIRST_TRANSITION', 'the first scene has nothing to transition from; use tr.cut', scene.id);

    scene.shots.forEach((shot) => {
      checkId(shot.id, SHOT_ID, 'shot', shot.id, seenIds, err);
      if (!shot.id.startsWith(`${scene.id}.`)) err('L5_ID_FORMAT', `shot id "${shot.id}" must start with its scene id "${scene.id}."`, shot.id);
      validateShot(shot, cast, catalog, seenIds, { err, warn });
    });
  });

  if (nonCutTransitions.size > 2) err('L2_TOO_MANY_TRANSITIONS', `at most two non-cut transition types per video; found ${[...nonCutTransitions].join(', ')}`);

  return { storyboard: sb, diags, ok: !hasErrors(diags) };
}

type Report = (code: string, msg: string, ref?: string) => void;

function validateMeta(sb: Storyboard, catalog: CatalogView, err: Report): void {
  const palette = /^pal\.(.+)$/.exec(sb.meta.palette)?.[1];
  if (!palette || !(palette in catalog.tokens.palettes)) {
    err('L2_UNKNOWN_ID', `unknown palette "${sb.meta.palette}" (known: ${Object.keys(catalog.tokens.palettes).map((p) => `pal.${p}`).join(', ')})`, 'meta.palette');
  }
  if (!catalog.moods.includes(sb.meta.music_mood)) err('L2_UNKNOWN_ID', `unknown music mood "${sb.meta.music_mood}" (known: ${catalog.moods.join(', ')})`, 'meta.music_mood');
}

function validateCast(sb: Storyboard, catalog: CatalogView, err: Report): Map<string, Cast> {
  const cast = new Map<string, Cast>();
  for (const member of sb.cast) {
    if (cast.has(member.id)) err('L5_DUP_ID', `duplicate cast id "${member.id}"`, `cast.${member.id}`);
    cast.set(member.id, member);
    if (!catalog.has(member.voice, 'voice')) err('L2_UNKNOWN_ID', `unknown voice "${member.voice}"`, `cast.${member.id}`);
    if (member.char === 'none') continue;
    if (!catalog.has(member.char, 'character')) err('L2_UNKNOWN_ID', `unknown character "${member.char}"`, `cast.${member.id}`);
    else if (!(member.variant in catalog.character(member.char).variants)) {
      err('L2_UNKNOWN_ID', `unknown variant "${member.variant}" of ${member.char} (known: ${Object.keys(catalog.character(member.char).variants).join(', ')})`, `cast.${member.id}`);
    }
  }
  if (!sb.cast.some((c) => c.role === 'narrator')) err('L5_NO_NARRATOR', 'the cast needs at least one narrator', 'cast');
  return cast;
}

function checkId(id: string, pattern: RegExp, what: string, ref: string, seen: Set<string>, err: Report): void {
  if (!pattern.test(id)) err('L5_ID_FORMAT', `${what} id "${id}" does not match ${pattern}`, ref);
  if (seen.has(id)) err('L5_DUP_ID', `duplicate id "${id}"`, ref);
  seen.add(id);
}

function validateShot(shot: Shot, cast: ReadonlyMap<string, Cast>, catalog: CatalogView, seenIds: Set<string>, r: { err: Report; warn: Report }): void {
  const { err, warn } = r;
  const ref = shot.id;

  // ---------------------------------------------------------------- L2: template + camera refs
  const templateId = String(shot.layout.template);
  if (!catalog.has(templateId, 'template')) {
    err('L2_UNKNOWN_ID', `unknown template "${templateId}"`, ref);
    return; // nothing below makes sense without a template
  }
  const template: TemplateManifest = catalog.template(templateId);
  if (!catalog.has(shot.camera.move, 'camera')) err('L2_UNKNOWN_ID', `unknown camera move "${shot.camera.move}"`, ref);

  // ---------------------------------------------------------------- L3: slot limits (flatten once, reuse for beats)
  const { flat, problems } = flattenLayout(shot.layout, template);
  for (const p of problems) err('L3_LAYOUT', p, ref);
  for (const [key, spec] of Object.entries(template.slots)) {
    if (spec.kind === 'text') {
      const value = flat.text[key];
      if (value !== undefined && value.length > spec.maxChars) err('L3_SLOT_TOO_LONG', `slot "${key}" has ${value.length} chars (max ${spec.maxChars})`, ref);
    } else {
      const items = flat.targets.filter((t) => t.startsWith(spec.ordinal) && /\d+$/.test(t));
      if (items.length < spec.min || items.length > spec.max) err('L3_ITEMS_COUNT', `"${key}" needs ${spec.min}-${spec.max} items, got ${items.length}`, ref);
      for (const name of items) {
        const t = flat.text[name] ?? '';
        if (t.length > spec.itemMaxChars) err('L3_SLOT_TOO_LONG', `${name} has ${t.length} chars (max ${spec.itemMaxChars})`, ref);
        const icon = (flat.data.icons as Record<string, string> | undefined)?.[name];
        if (spec.icon && icon !== undefined && !catalog.has(icon, 'icon')) err('L2_UNKNOWN_ID', `unknown icon "${icon}" on ${name}`, ref);
      }
    }
  }

  // ---------------------------------------------------------------- L5: lines (ids, speakers)
  shot.lines.forEach((line) => {
    checkId(line.id, LINE_ID, 'line', line.id, seenIds, err);
    if (!line.id.startsWith(`${shot.id}.`)) err('L5_ID_FORMAT', `line id "${line.id}" must start with its shot id "${shot.id}."`, line.id);
    if (!cast.has(line.speaker)) err('L5_UNKNOWN_SPEAKER', `line speaks as "${line.speaker}", who is not in the cast`, line.id);
  });

  // ---------------------------------------------------------------- L4: anchors and beats
  const anchors = parseShotAnchors(shot.lines.map((l) => l.text));
  for (const e of anchors.errors) err('L4_ANCHOR_SYNTAX', e, ref);
  anchors.lines.forEach((l, i) => {
    for (const e of l.errors) err('L4_ANCHOR_SYNTAX', e, shot.lines[i]?.id ?? ref);
    if (l.clean === '' && shot.lines[i]) err('L4_EMPTY_LINE', 'a line has no words', shot.lines[i]?.id);
  });
  const present = new Set<string>(['start', 'end']);
  for (const l of anchors.lines) for (const a of l.anchors) present.add(a.id);

  // ---------------------------------------------------------------- stage: actors and actor beats (refs: s2.1.layout.actors[1], s2.1.beats[0]; the `point` target is an ordinary target below)
  for (const p of checkStage(shot.layout, shot.beats, template, cast, catalog)) err(p.code, p.msg, `${ref}.${p.at.replace(/\]\.[a-z]+$/, ']')}`);

  const legalTargets = new Set(flat.targets.filter((t) => template.beatTargets.includes(t)));
  let wordBeats = 0;
  shot.beats.forEach((beat, i) => {
    const bref = `${ref}.beats[${i}]`;
    if (!present.has(beat.at)) err('L4_BEAT_ANCHOR_MISSING', `beat anchors to "${beat.at}", which is not marked in this shot's lines`, bref);
    else if (beat.at !== 'start' && beat.at !== 'end') wordBeats++;
    if (!template.acts.includes(beat.act)) {
      err('L4_BEAT_ACT_UNSUPPORTED', `${template.id} does not support the "${beat.act}" act (supports: ${template.acts.join(', ')})`, bref);
      return;
    }
    if ('target' in beat && !legalTargets.has(beat.target)) {
      err('L4_BEAT_TARGET_ILLEGAL', `"${beat.target}" is not a legal target in this shot (legal: ${[...legalTargets].join(', ') || 'none'})`, bref);
    }
    if (beat.act === 'emphasize') {
      const allowed = catalog.beatAct('emphasize').valueEnum;
      if (allowed && !allowed.includes(beat.style)) err('L4_BEAT_VALUE', `style "${beat.style}" is not one of ${allowed.join(', ')}`, bref);
    }
    if (beat.act === 'sfx' && !catalog.has(beat.ref, 'sfx')) err('L2_UNKNOWN_ID', `unknown sfx "${beat.ref}"`, bref);
    if (beat.act === 'camera') {
      if (!catalog.has(beat.move, 'camera')) err('L2_UNKNOWN_ID', `unknown camera move "${beat.move}"`, bref);
      if (beat.focus !== 'full' && !legalTargets.has(beat.focus)) err('L4_BEAT_TARGET_ILLEGAL', `camera focus "${beat.focus}" is not a legal target`, bref);
    }
  });
  if (shot.camera.focus !== 'full' && !legalTargets.has(shot.camera.focus)) err('L4_BEAT_TARGET_ILLEGAL', `camera focus "${shot.camera.focus}" is not a legal target`, ref);
  if (shot.lines.length > 0 && wordBeats === 0) warn('L4_NO_WORD_BEAT', 'no visual event is tied to a spoken word; add a {#a1} marker and a beat', ref);
  if (shot.lines.length === 0 && shot.hold_ms === 0) warn('L4_SILENT_SHOT', 'a shot with no lines and hold_ms 0 will last only the template minimum', ref);
}

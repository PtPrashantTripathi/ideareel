// Per-shot validation. `checkShot` is the staging check of one shot of a scene body (layers L2-L5, L7, L8) with paths relative to
// the scene ("shots[1].beats[2].at"); it reuses the contracts' pure helpers (flattenLayout, parseShotAnchors) and the contracts'
// codes, so a wire body that passes here passes validateStoryboard after assembly. `checkPlanShot` is what a whole-video pass adds
// on an assembled shot: text hygiene and who is on stage. Everything else about a shot is the contracts' validator's business
// there, and the staging budgets (beat density, shot words, sentence length) were enforced when the scene was staged.
import type { CatalogView, TemplateManifest } from '@ideareel/catalog';
import { flattenLayout, isInlineAnchorId, parseShotAnchors, type Cast, type FlatLayout } from '@ideareel/contracts';
import {
  ACTOR_ACTS,
  BEATS_PER_SHOT,
  HOLD_VALUES,
  PAUSE_VALUES,
  SENTENCE_WORDS,
  SHOT_WORDS,
  SILENT_SHOT_MIN_HOLD_MS,
  WORDS_PER_BEAT,
} from './constants.ts';
import type { Findings } from './findings.ts';
import { checkHygiene, checkLineLength } from './hygiene.ts';
import { resolveId } from './ids.ts';
import type { ShotWire, TemplateSpec, Vocab, WireLine } from './types.ts';
import { cleanText, countWords, nearest, normalizeId, sentencesOf, wordsIn } from './util.ts';

export interface ShotEnv {
  view: CatalogView;
  vocab: Vocab;
  specs: Readonly<Record<string, TemplateSpec>>;
  out: Findings;
  /** The cast by id: the script's cast while staging, the storyboard's cast in a whole-video pass. */
  cast: ReadonlyMap<string, Cast>;
}

export interface ShotFacts {
  /** Canonical id of the shot's template when the layout names a known one. */
  template: string | undefined;
  /** Spoken words (markers stripped). */
  words: number;
  /** Cast ids of the people who speak in this shot. */
  speakers: string[];
}

type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj => (typeof v === 'object' && v !== null ? (v as Obj) : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** The cast id a line means: exact, or the trimmed lower-case form (a wrong-case speaker is reported separately and still counts as speaking). */
export const canonicalSpeaker = (cast: ReadonlyMap<string, Cast>, speaker: unknown): string => {
  const raw = str(speaker) ?? '';
  return cast.has(raw) ? raw : normalizeId(raw);
};

// ---------------------------------------------------------------- lines

/** L5: a sentence above 15 words is a warning, above 20 an error; an actor's whole line is held to the same 20. */
function checkSentences(env: ShotEnv, text: string, path: string, isActorLine: boolean, lineWords: number): void {
  const { out } = env;
  const limit = SENTENCE_WORDS.error;
  if (isActorLine && lineWords > limit) {
    out.error('L5_WORDS_LINE', `a dialogue line has ${lineWords} words (max ${limit}); split it`, { path });
    return;
  }
  const longest = sentencesOf(cleanText(text)).reduce((m, s) => Math.max(m, wordsIn(s)), 0);
  if (longest > SENTENCE_WORDS.error) out.error('L5_WORDS_SENTENCE', `a sentence has ${longest} words (max ${SENTENCE_WORDS.error}); split it`, { path });
  else if (longest > SENTENCE_WORDS.warn) out.warn('L5_WORDS_SENTENCE', `a sentence has ${longest} words (more than ${SENTENCE_WORDS.warn} is hard to follow by ear)`, { path });
}

/**
 * One spoken line of a script or of a staged shot: speaker, pause, length, hygiene, sentence length. Returns its spoken words.
 * `markers: 'forbidden'` is the script stage, where staging has not added {#aN} markers yet.
 */
export function checkLine(env: ShotEnv, line: WireLine, path: string, opts: { markers: 'allowed' | 'forbidden' }): number {
  const { out, cast } = env;
  const speaker = str(line.speaker) ?? '';
  const text = str(line.text) ?? '';
  if (!cast.has(speaker)) {
    const tidy = normalizeId(speaker);
    if (cast.has(tidy)) out.error('L2_ID_CASE', `speaker ${JSON.stringify(speaker)} must be written exactly as the cast id ${JSON.stringify(tidy)}`, { path: `${path}.speaker`, allowed: [tidy] });
    else out.error('L5_UNKNOWN_SPEAKER', `line speaks as ${JSON.stringify(speaker)}, who is not in the cast`, { path: `${path}.speaker`, allowed: nearest(speaker, [...cast.keys()]) });
  }
  if (!PAUSE_VALUES.includes(line.pause_after_ms)) out.error('L5_PAUSE_VALUE', `pause_after_ms ${String(line.pause_after_ms)} is not allowed`, { path: `${path}.pause_after_ms`, allowed: PAUSE_VALUES.map(String) });
  checkLineLength(out, text, `${path}.text`);
  if (opts.markers === 'forbidden' && /\{#/.test(text)) out.error('L4_SCRIPT_MARKER', 'script lines carry no {#aN} markers; staging adds them', { path: `${path}.text` });
  const words = countWords(text);
  checkHygiene(out, text, `${path}.text`, 'narration');
  checkSentences(env, text, `${path}.text`, cast.get(canonicalSpeaker(cast, speaker))?.role === 'actor', words);
  return words;
}

// ---------------------------------------------------------------- layout

/** "required slot "title" is missing or empty" -> layout.slots.title; "items[1] needs an icon" -> layout.slots.items[1]. */
function slotPath(problem: string, layoutPath: string): string {
  const named = /slot "([^"]+)"/.exec(problem);
  if (named) return `${layoutPath}.slots.${named[1]}`;
  const indexed = /^([A-Za-z0-9_]+)\[(\d+)\]/.exec(problem);
  if (indexed) return `${layoutPath}.slots.${indexed[1]}[${indexed[2]}]`;
  return `${layoutPath}.slots`;
}

/** L3: slot presence, text lengths, item counts and icons, with the contracts' codes and wording. */
function checkSlots(env: ShotEnv, layout: Obj, manifest: TemplateManifest, flat: FlatLayout, problems: string[], layoutPath: string): void {
  const { out, vocab } = env;
  for (const problem of problems) out.error('L3_LAYOUT', problem, { path: slotPath(problem, layoutPath) });
  const slots = asObj(layout.slots);
  for (const [key, spec] of Object.entries(manifest.slots)) {
    if (spec.kind === 'text') {
      const value = flat.text[key];
      if (value !== undefined && value.length > spec.maxChars) {
        out.error('L3_SLOT_TOO_LONG', `slot "${key}" has ${value.length} chars (max ${spec.maxChars}); shorten it`, { path: `${layoutPath}.slots.${key}` });
      }
      continue;
    }
    const names = flat.targets.filter((t) => t.startsWith(spec.ordinal) && /\d+$/.test(t));
    if (names.length < spec.min || names.length > spec.max) {
      out.error('L3_ITEMS_COUNT', `"${key}" needs ${spec.min}-${spec.max} items, got ${names.length}`, { path: `${layoutPath}.slots.${key}` });
    }
    const items = Array.isArray(slots[key]) ? (slots[key] as unknown[]) : [];
    items.forEach((raw, i) => {
      const item = asObj(raw);
      const text = str(item.text) ?? '';
      if (text.length > spec.itemMaxChars) {
        out.error('L3_SLOT_TOO_LONG', `${spec.ordinal}${i + 1} has ${text.length} chars (max ${spec.itemMaxChars}); shorten it`, { path: `${layoutPath}.slots.${key}[${i}].text` });
      }
      if (spec.icon && item.icon !== undefined && item.icon !== '') resolveId(out, vocab, 'icon', item.icon, `${layoutPath}.slots.${key}[${i}].icon`);
    });
  }
}

/**
 * A target (beat target or camera focus) must be legal in THIS shot. Wrong case is its own finding so autofix can repair it;
 * `allowed` always lists what the layout really offers.
 */
function checkTarget(out: Findings, value: unknown, path: string, legal: readonly string[], extra: readonly string[], what: string): void {
  const offered = [...extra, ...legal];
  if (typeof value === 'string' && offered.includes(value)) return;
  const tidy = typeof value === 'string' ? normalizeId(value) : '';
  if (offered.includes(tidy)) {
    out.error('L2_ID_CASE', `${what} ${JSON.stringify(value)} must be written exactly as ${JSON.stringify(tidy)}`, { path, allowed: [tidy] });
    return;
  }
  out.error('L4_BEAT_TARGET_ILLEGAL', `${what} ${JSON.stringify(value)} is not a legal target in this shot (legal: ${offered.join(', ') || 'none'})`, { path, allowed: nearest(String(value), offered) });
}

// ---------------------------------------------------------------- the staging check of one shot

export function checkShot(env: ShotEnv, shot: ShotWire, base: string): ShotFacts {
  const { out, vocab, view, cast } = env;
  const layout = asObj(shot.layout);
  const layoutPath = `${base}.layout`;

  // L2/L3: template, slots, camera
  const template = resolveId(out, vocab, 'template', layout.template, `${layoutPath}.template`);
  const spec = template === undefined ? undefined : env.specs[template];
  const manifest = template === undefined ? undefined : view.template(template);
  let flat: FlatLayout = { text: {}, data: {}, targets: [] };
  if (manifest) {
    const flattened = flattenLayout(layout, manifest);
    flat = flattened.flat;
    checkSlots(env, layout, manifest, flat, flattened.problems, layoutPath);
    for (const [key, text] of Object.entries(flat.text)) checkHygiene(out, text, `${layoutPath}.slots.${key}`, 'slot');
  }
  const legal = manifest ? flat.targets.filter((t) => manifest.beatTargets.includes(t)) : [];
  resolveId(out, vocab, 'camera', shot.camera.move, `${base}.camera.move`);
  if (manifest && shot.camera.focus !== 'full') checkTarget(out, shot.camera.focus, `${base}.camera.focus`, legal, ['full'], 'camera focus');

  // lines
  const speakers: string[] = [];
  let words = 0;
  shot.lines.forEach((line, i) => {
    words += checkLine(env, line, `${base}.lines[${i}]`, { markers: 'allowed' });
    speakers.push(canonicalSpeaker(cast, line.speaker));
  });

  // L4: anchors and beats
  const anchors = parseShotAnchors(shot.lines.map((l) => str(l.text) ?? ''));
  for (const message of anchors.errors) out.error('L4_ANCHOR_SYNTAX', message, { path: `${base}.lines` });
  anchors.lines.forEach((line, i) => {
    for (const message of line.errors) out.error('L4_ANCHOR_SYNTAX', message, { path: `${base}.lines[${i}].text` });
    if (line.clean === '') out.error('L4_EMPTY_LINE', 'a line has no words', { path: `${base}.lines[${i}].text` });
  });
  const defined = anchors.lines.flatMap((l) => l.anchors.map((a) => a.id as string));
  const present = new Set<string>(['start', 'end', ...defined]);
  const used = new Set<string>();
  let wordBeats = 0;
  const castIds = [...cast.keys()];
  shot.beats.forEach((beat, i) => {
    const b = asObj(beat);
    const path = `${base}.beats[${i}]`;
    let at = str(b.at) ?? '';
    if (!present.has(at) && present.has(normalizeId(at))) {
      out.error('L2_ID_CASE', `anchor ${JSON.stringify(at)} must be written exactly as ${JSON.stringify(normalizeId(at))}`, { path: `${path}.at`, allowed: [normalizeId(at)] });
      at = normalizeId(at);
    } else if (!present.has(at)) {
      out.error('L4_BEAT_ANCHOR_MISSING', `beat anchors to "${at}", which is not marked in this shot's lines`, { path: `${path}.at`, allowed: [...defined, 'start', 'end'] });
    }
    used.add(at);
    if (isInlineAnchorId(at) && present.has(at)) wordBeats++;

    const act = str(b.act) ?? '';
    if (manifest && !manifest.acts.includes(act)) {
      out.error('L4_BEAT_ACT_UNSUPPORTED', `${manifest.id} does not support the "${act}" act (supports: ${manifest.acts.join(', ')})`, { path: `${path}.act`, allowed: manifest.acts });
      return;
    }
    if (manifest && 'target' in b) checkTarget(out, b.target, `${path}.target`, legal, [], 'target');
    if (act === 'emphasize') {
      const styles = view.beatAct('emphasize').valueEnum;
      if (styles && !styles.includes(String(b.style))) out.error('L4_BEAT_VALUE', `style ${JSON.stringify(b.style)} is not one of ${styles.join(', ')}`, { path: `${path}.style`, allowed: styles });
    }
    if (act === 'sfx') resolveId(out, vocab, 'sfx', b.ref, `${path}.ref`);
    if (act === 'camera') {
      resolveId(out, vocab, 'camera', b.move, `${path}.move`);
      if (manifest && b.focus !== 'full') checkTarget(out, b.focus, `${path}.focus`, legal, ['full'], 'camera focus');
    }
    if (ACTOR_ACTS.includes(act) && !cast.has(str(b.who) ?? '')) {
      out.error('L7_UNKNOWN_ACTOR', `${JSON.stringify(str(b.who) ?? '')} is not in the cast`, { path: `${path}.who`, allowed: nearest(str(b.who) ?? '', castIds) });
    }
  });

  // L4/L5: beat counts, markers, words, holds
  if (shot.beats.length < BEATS_PER_SHOT.min || shot.beats.length > BEATS_PER_SHOT.max) {
    out.error('L4_BEATS_COUNT', `a shot needs ${BEATS_PER_SHOT.min}-${BEATS_PER_SHOT.max} beats, got ${shot.beats.length}`, { path: `${base}.beats` });
  } else if (shot.lines.length > 0 && wordBeats === 0) {
    out.error('L4_NO_WORD_BEAT', 'no beat is tied to a spoken word: add a {#a1} marker before a content word and a beat that anchors to it ("start" and "end" do not count)', { path: `${base}.beats` });
  }
  const expected = Math.floor(words / WORDS_PER_BEAT);
  if (shot.beats.length >= BEATS_PER_SHOT.min && shot.beats.length < expected) {
    out.warn('L4_BEAT_DENSITY', `${shot.beats.length} beats for ${words} spoken words (about one per ${WORDS_PER_BEAT} words would be ${expected})`, { path: `${base}.beats` });
  }
  anchors.lines.forEach((line, i) => {
    const unused = line.anchors.filter((a) => !used.has(a.id)).map((a) => a.id);
    if (unused.length > 0) out.warn('L4_MARKER_UNUSED', `marker${unused.length === 1 ? '' : 's'} ${unused.join(', ')} ${unused.length === 1 ? 'is' : 'are'} not used by any beat`, { path: `${base}.lines[${i}].text` });
  });
  if (words > SHOT_WORDS.error) out.error('L5_WORDS_SHOT', `the shot speaks ${words} words (max ${SHOT_WORDS.error}); split the scene into more shots`, { path: `${base}.lines` });
  else if (words > SHOT_WORDS.warn) out.warn('L5_WORDS_SHOT', `the shot speaks ${words} words (about ${SHOT_WORDS.warn} fit comfortably)`, { path: `${base}.lines` });
  if (!HOLD_VALUES.includes(shot.hold_ms)) out.error('L5_HOLD_VALUE', `hold_ms ${String(shot.hold_ms)} is not allowed`, { path: `${base}.hold_ms`, allowed: HOLD_VALUES.map(String) });
  if (shot.lines.length === 0 && shot.hold_ms < SILENT_SHOT_MIN_HOLD_MS) {
    out.error('L5_SILENT_HOLD', `a shot without lines needs hold_ms of at least ${SILENT_SHOT_MIN_HOLD_MS}, got ${shot.hold_ms}`, { path: `${base}.hold_ms` });
  }

  if (spec?.talkingHead) checkStage(env, layout, speakers, base);
  return { template, words, speakers };
}

// ---------------------------------------------------------------- the whole-video check of one assembled shot

/** What validatePlan adds for a shot of an assembled storyboard: hygiene of its texts and who is on stage. */
export function checkPlanShot(env: ShotEnv, shot: ShotWire, base: string): ShotFacts {
  const { out, vocab, view, cast } = env;
  const layout = asObj(shot.layout);
  const rawTemplate = layout.template;
  const template = typeof rawTemplate === 'string' && vocab.template.includes(rawTemplate) ? rawTemplate : undefined;
  if (template !== undefined) {
    for (const [key, text] of Object.entries(flattenLayout(layout, view.template(template)).flat.text)) checkHygiene(out, text, `${base}.layout.slots.${key}`, 'slot');
  }
  const speakers: string[] = [];
  let words = 0;
  shot.lines.forEach((line, i) => {
    const text = str(line.text) ?? '';
    words += countWords(text);
    checkHygiene(out, text, `${base}.lines[${i}].text`, 'narration');
    speakers.push(canonicalSpeaker(cast, line.speaker));
  });
  if (template !== undefined && env.specs[template]?.talkingHead) checkStage(env, layout, speakers, base);
  return { template, words, speakers };
}

/** Talking-head layouts name their actors; every speaker with a body must be one of them, and nobody appears twice. */
function checkStage(env: ShotEnv, layout: Obj, speakers: readonly string[], base: string): void {
  const { out, cast } = env;
  const actors = (Array.isArray(layout.actors) ? layout.actors : []).map(asObj);
  const onStage: string[] = [];
  actors.forEach((actor, i) => {
    const who = str(actor.who) ?? '';
    if (!cast.has(who)) out.error('L7_UNKNOWN_ACTOR', `${JSON.stringify(who)} is not in the cast`, { path: `${base}.layout.actors[${i}].who`, allowed: nearest(who, [...cast.keys()]) });
    if (onStage.includes(who)) out.error('L7_ACTOR_DUP', `${JSON.stringify(who)} appears twice in one shot`, { path: `${base}.layout.actors[${i}].who` });
    onStage.push(who);
  });
  for (const speaker of new Set(speakers)) {
    const member = cast.get(speaker);
    if (member && member.char !== 'none' && !onStage.includes(speaker)) {
      out.error('L7_SPEAKER_OFF_STAGE', `${JSON.stringify(speaker)} speaks in this shot but is not on stage; add them to layout.actors`, { path: `${base}.layout.actors` });
    }
  }
}

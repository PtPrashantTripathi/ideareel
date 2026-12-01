// The catalog digest: compact menus of everything the model may reference, shown in the system prompt (docs/design/01 section 4).
// `light` serves the script stage (templates, backgrounds, voices, moods ...), `full` the staging stage (adds slot limits, beat
// targets, icons, sfx, camera moves and the shared vocabularies). Both are sorted, carry a format version and no timestamps, so
// the prompt prefix is byte-stable and the prompt cache survives until the catalog really changes.
import type { CatalogView } from '@ideareel/catalog';
import { ACT_FIELDS, DIGEST_VERSION, ENERGIES, HOLD_VALUES, PAUSE_VALUES, SCENE_KINDS, SYNCS, type ActName } from './constants.ts';
import type { SlotLimit, TemplateSpec, Vocab } from './types.ts';
import { compressTargets } from './vocab.ts';

const slotNotation = (slot: SlotLimit): string =>
  slot.kind === 'text' ? `${slot.key}:t${slot.maxChars}${slot.optional ? '?' : ''}` : `${slot.key}:${slot.min}-${slot.max}x(t${slot.itemMaxChars}${slot.icon ? '+icon' : ''})`;

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

function repeatNote(spec: TemplateSpec): string {
  if (spec.oncePerVideo) return 'once per video';
  return spec.avoidRepeatWithin === 0 ? 'may repeat' : `not within ${spec.avoidRepeatWithin} scene${spec.avoidRepeatWithin === 1 ? '' : 's'} of itself`;
}

/** What a template is for, as one line: use_when, avoid_when and the repeat rule. */
function templateGuide(spec: TemplateSpec): string {
  const use = oneLine(spec.useWhen || spec.description);
  const avoid = spec.avoidWhen ? `; avoid: ${oneLine(spec.avoidWhen)}` : '';
  return `use: ${use}${avoid}; ${repeatNote(spec)}`;
}

/** An icon's tags minus the one that just repeats its name. */
function iconHint(view: CatalogView, id: string): string {
  const name = (id.split('.').pop() ?? '').replace(/_/g, ' ');
  return (view.get(id)?.tags ?? [])
    .filter((tag) => tag !== name)
    .slice(0, 3)
    .join(', ');
}

const section = (title: string, lines: readonly string[]): string[] => (lines.length === 0 ? [] : [`## ${title}`, ...lines, '']);

function sharedLines(vocab: Vocab, full: boolean): string[] {
  const lines = [
    `scene kinds: ${SCENE_KINDS.join(', ')}`,
    `energy: ${ENERGIES.join(', ')}`,
    `pause_after_ms: ${PAUSE_VALUES.join(', ')}`,
  ];
  if (!full) return lines;
  const acts = vocab.acts.map((act) => {
    const fields = ACT_FIELDS[act as ActName].map((f) => (f === 'style' && vocab.emphasis.length > 0 ? `style ${vocab.emphasis.join('|')}` : f));
    return `${act}(${fields.join(', ')})`;
  });
  return [
    ...lines,
    `hold_ms: ${HOLD_VALUES.join(', ')}`,
    'anchors: a1..a8 are inline markers {#a1} written immediately before the word a visual hits; start and end are the shot edges',
    `sync: ${SYNCS.join(', ')} (lead: settled when the word starts; on: begins at the word; after: begins when the word ends)`,
    `beat acts: ${acts.join('; ')}`,
    'camera focus: full, or a beat target of the layout',
  ];
}

export function buildDigest(view: CatalogView, vocab: Vocab, specs: Readonly<Record<string, TemplateSpec>>): { light: string; full: string } {
  const templates = vocab.template.map((id) => specs[id] as TemplateSpec);
  const describe = (id: string): string => oneLine(view.get(id)?.description_for_llm ?? '');
  const tagsOf = (id: string): string => (view.get(id)?.tags ?? []).join(', ');

  const templateMenu = (full: boolean): string[] =>
    templates.map((t) => {
      const head = `${t.id} | ${t.family}${t.talkingHead ? ' (talking head)' : ''} | ${templateGuide(t)}`;
      if (!full) return head;
      const acts = t.acts.filter((a) => vocab.acts.includes(a));
      const sameActs = acts.length === vocab.acts.length;
      return `${head} | slots ${t.slots.map(slotNotation).join(' ')} | beats ${compressTargets(t.beatTargets)}${sameActs ? '' : ` | acts ${acts.join(', ')}`}`;
    });

  const backgrounds = vocab.background.map((id) => `${id} | ${describe(id)}`);
  const transitions = vocab.transition.map((id) => `${id} | ${describe(id)}`);
  const voices = vocab.voice.map((id) => `${id} | ${tagsOf(id)}`);
  const characters = vocab.character.length === 0 ? ['none in this catalog: every cast member uses char "none" (voice only)'] : vocab.character.map((id) => `${id} | ${describe(id)}`);
  const header = [`CATALOG DIGEST v${DIGEST_VERSION}`, 'Use only the ids listed here, spelled exactly (lowercase). Slot notation: key:tN = text of at most N characters; "?" = optional (use "" to leave it empty); key:A-BxL(tN+icon) = A to B items, each text at most N characters, each with an icon.', ''];

  const light = [
    ...header,
    ...section('TEMPLATES (id | family | guidance)', templateMenu(false)),
    ...section('BACKGROUNDS', backgrounds),
    ...section('TRANSITIONS (between scenes only; at most two kinds besides tr.cut)', transitions),
    ...section('VOICES', voices),
    ...section('CHARACTERS', characters),
    ...section('MUSIC MOODS', [vocab.mood.join(', ')]),
    ...section('PALETTES', [vocab.palette.join(', ')]),
    ...section('SHARED', sharedLines(vocab, false)),
  ];

  const full = [
    ...header,
    ...section('TEMPLATES (id | family | guidance | slots | beat targets)', templateMenu(true)),
    ...section('BACKGROUNDS', backgrounds),
    ...section('TRANSITIONS (between scenes only; at most two kinds besides tr.cut)', transitions),
    ...section('CAMERA MOVES', vocab.camera.map((id) => `${id} | ${describe(id)}`)),
    ...section('ICONS', vocab.icon.map((id) => `${id}${iconHint(view, id) ? ` | ${iconHint(view, id)}` : ''}`)),
    ...section('SFX', vocab.sfx.map((id) => `${id} | ${describe(id)}`)),
    ...section('PROPS', vocab.prop.map((id) => `${id} | ${describe(id)}`)),
    ...section('VOICES', voices),
    ...section('CHARACTERS', characters),
    ...section('MUSIC MOODS', [vocab.mood.join(', ')]),
    ...section('PALETTES', [vocab.palette.join(', ')]),
    ...section('SHARED', sharedLines(vocab, true)),
  ];

  return { light: `${light.join('\n').trimEnd()}\n`, full: `${full.join('\n').trimEnd()}\n` };
}

// Catalog -> planner vocabulary: per-template specs (slot limits, targets, acts, spacing) and the sorted closed lists the wire
// schemas, validators and digest share. Everything is read through CatalogView; no id and no count is written here.
import type { CatalogView, TemplateManifest } from '@ideareel/catalog';
import { ACT_NAMES, MAX_SCENES } from './constants.ts';
import type { TemplateSpec, Vocab } from './types.ts';
import { sortedUnique } from './util.ts';

export function templateSpecOf(m: TemplateManifest): TemplateSpec {
  return {
    id: m.id,
    family: m.family,
    talkingHead: m.talkingHead,
    usesBackground: m.usesBackground,
    avoidRepeatWithin: m.avoidRepeatWithin,
    // avoidRepeatWithin counts scenes; once it covers the longest video the template can only appear once (title, outro)
    oncePerVideo: m.avoidRepeatWithin >= MAX_SCENES,
    description: m.description_for_llm,
    useWhen: m.use_when ?? '',
    avoidWhen: m.avoid_when ?? '',
    tags: [...m.tags],
    slots: Object.entries(m.slots).map(([key, spec]) => {
      switch (spec.kind) {
        case 'text':
          return { key, kind: 'text' as const, role: spec.role, maxChars: spec.maxChars, maxLines: spec.maxLines, optional: spec.optional };
        case 'items':
          return {
            key,
            kind: 'items' as const,
            ordinal: spec.ordinal,
            min: spec.min,
            max: spec.max,
            itemMaxChars: spec.itemMaxChars,
            itemMaxLines: spec.itemMaxLines,
            icon: spec.icon,
          };
        default: {
          // a new slot kind (actor, asset, bars ...) needs a wire shape before the planner can offer its templates
          const kind = (spec as { kind: string }).kind;
          throw new Error(`planner: template ${m.id} slot "${key}" has kind "${kind}", which the wire schema does not support yet`);
        }
      }
    }),
    beatTargets: [...m.beatTargets],
    acts: [...m.acts],
    ...(m.actors ? { actors: { slots: [...m.actors.slots], min: m.actors.min, max: m.actors.max } } : {}),
    timing: { ...m.timing },
  };
}

export function buildTemplateSpecs(view: CatalogView): Record<string, TemplateSpec> {
  return Object.fromEntries(view.ids('template').map((id) => [id, templateSpecOf(view.template(id))]));
}

/** Emphasis styles come from beat_actions.yaml (the emphasize act's value list). */
function emphasisStyles(view: CatalogView): string[] {
  try {
    return [...(view.beatAct('emphasize').valueEnum ?? [])];
  } catch {
    return [];
  }
}

export function buildVocab(view: CatalogView, specs: Record<string, TemplateSpec>): Vocab {
  const list = Object.values(specs);
  const sfx = view.ids('sfx');
  const camera = view.ids('camera');
  const offered = new Set(list.flatMap((t) => t.acts));
  const characters = view.ids('character').map((id) => view.character(id));
  return {
    template: view.ids('template'),
    background: view.ids('background'),
    transition: view.ids('transition'),
    camera,
    icon: view.ids('icon'),
    sfx,
    voice: view.ids('voice'),
    character: view.ids('character'),
    prop: view.ids('prop'),
    palette: Object.keys(view.tokens.palettes)
      .sort()
      .map((key) => `pal.${key}`),
    mood: [...view.moods].sort(),
    pose: sortedUnique(characters.flatMap((c) => c.poses)),
    expr: sortedUnique(characters.flatMap((c) => c.expressions)),
    emote: sortedUnique(characters.flatMap((c) => c.emotes)),
    target: sortedUnique(list.flatMap((t) => t.beatTargets)),
    emphasis: emphasisStyles(view),
    // acts the contracts can express AND some template supports; sfx and camera need something to point at
    acts: ACT_NAMES.filter((act) => offered.has(act) && (act !== 'sfx' || sfx.length > 0) && (act !== 'camera' || camera.length > 0)),
  };
}

/** "title, item1..item5, headline": consecutive numbered names with one stem collapse into a range; the order given is kept. */
export function compressTargets(names: readonly string[]): string {
  const parts: string[] = [];
  for (let i = 0; i < names.length; ) {
    const name = names[i] as string;
    const m = /^(.*\D)(\d+)$/.exec(name);
    if (!m) {
      parts.push(name);
      i++;
      continue;
    }
    const stem = m[1] as string;
    let j = i;
    while (j + 1 < names.length && names[j + 1] === `${stem}${Number((names[j] as string).slice(stem.length)) + 1}`) j++;
    parts.push(j - i >= 2 ? `${name}..${names[j] as string}` : names.slice(i, j + 1).join(', '));
    i = j + 1;
  }
  return parts.join(', ');
}

const FACTS = new WeakMap<CatalogView, { specs: Record<string, TemplateSpec>; vocab: Vocab }>();

/** Specs and vocabulary of a catalog, computed once per CatalogView (views are immutable, and every validator call needs both). */
export function catalogFacts(view: CatalogView): { specs: Record<string, TemplateSpec>; vocab: Vocab } {
  let facts = FACTS.get(view);
  if (!facts) {
    const specs = buildTemplateSpecs(view);
    facts = { specs, vocab: buildVocab(view, specs) };
    FACTS.set(view, facts);
  }
  return facts;
}

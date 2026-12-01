import type { TemplateManifest } from '@ideareel/catalog';
import { layoutActors } from './stage.ts';

// Layout flattening: the storyboard's per-template `layout.slots` (strings, item arrays) become the flat maps the compiler puts
// in the ResolvedTimeline and the renderer reads: `text` (title, subtitle, item1..itemN ...) and `data` (icons per item ...).
// Used by BOTH the validators and the compiler, so a slot can never mean two different things. Pure; browser-safe.

export interface FlatLayout {
  /** Text per slot or ordinal target: { title, item1, item2 ... }. */
  text: Record<string, string>;
  /** Non-text per-target data: { icons: { item1: 'icon.lucide.rocket' } }. */
  data: Record<string, unknown>;
  /** Everything that can be a beat target in THIS shot (ordinals beyond the item count do not exist; an actor slot exists when an actor stands on it). */
  targets: string[];
}

export interface FlattenResult {
  flat: FlatLayout;
  /** Human-readable problems (wrong types, missing required slots, unknown slot keys). Empty when the layout is well formed. */
  problems: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Flatten `layout.slots` according to the template manifest. Never throws; collects problems. */
export function flattenLayout(layout: Record<string, unknown>, template: TemplateManifest): FlattenResult {
  const problems: string[] = [];
  const text: Record<string, string> = {};
  const icons: Record<string, string> = {};
  const targets: string[] = [];
  const slots = isRecord(layout.slots) ? layout.slots : {};

  if (layout.slots !== undefined && !isRecord(layout.slots)) problems.push('layout.slots must be an object');
  for (const key of Object.keys(slots)) {
    if (!(key in template.slots)) problems.push(`unknown slot "${key}" for ${template.id} (allowed: ${Object.keys(template.slots).join(', ')})`);
  }

  for (const [key, spec] of Object.entries(template.slots)) {
    const value = slots[key];
    if (spec.kind === 'text') {
      if (value === undefined || value === '') {
        if (!spec.optional) problems.push(`required slot "${key}" is missing or empty`);
        continue;
      }
      if (typeof value !== 'string') {
        problems.push(`slot "${key}" must be a string`);
        continue;
      }
      text[key] = value;
      targets.push(key);
    } else {
      // items
      if (!Array.isArray(value)) {
        problems.push(`slot "${key}" must be an array of items`);
        continue;
      }
      value.forEach((item, i) => {
        const name = `${spec.ordinal}${i + 1}`;
        if (!isRecord(item) || typeof item.text !== 'string' || item.text === '') {
          problems.push(`${key}[${i}] needs a non-empty "text"`);
          return;
        }
        text[name] = item.text;
        targets.push(name);
        if (spec.icon) {
          if (typeof item.icon === 'string' && item.icon !== '') icons[name] = item.icon;
          else problems.push(`${key}[${i}] needs an "icon" id`);
        }
      });
    }
  }

  // an occupied actor slot (left, host ...) is a target too: a camera can focus on it and a `point` beat can aim at it
  if (template.actors) {
    for (const { slot } of layoutActors(layout)) if (template.actors.slots.includes(slot) && !targets.includes(slot)) targets.push(slot);
  }

  const data: Record<string, unknown> = {};
  if (Object.keys(icons).length > 0) data.icons = icons;
  return { flat: { text, data, targets }, problems };
}

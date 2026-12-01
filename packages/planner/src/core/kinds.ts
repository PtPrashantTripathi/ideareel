// Where the wire objects hold ids, and which closed list each position draws from. One table per wire object drives three things:
// case-insensitive normalization before zod, the "nearest allowed ids" in findings, and the choice of finding code.
import { ANCHOR_IDS } from '@ideareel/contracts';
import { CAST_ROLES, ENERGIES, FACINGS, HOLD_VALUES, LOOK_VALUES, PAUSE_VALUES, SCENE_KINDS, STYLE_NAMES, SYNCS, VALUE_ACTS } from './constants.ts';
import type { IdKind, IdPath, TemplateSpec, Vocab } from './types.ts';
import { isRecord, jsonPath, nearestNumber, normalizeId, snapUnique } from './util.ts';

/** Kinds whose values are catalog ids (an unknown one is L2_UNKNOWN_ID); the rest are closed lists owned by the planner. */
const CATALOG_KINDS: ReadonlySet<IdKind> = new Set<IdKind>(['template', 'background', 'transition', 'camera', 'icon', 'sfx', 'voice', 'character', 'palette', 'mood']);
export const isCatalogKind = (kind: IdKind): boolean => CATALOG_KINDS.has(kind);

/** How findings name a kind ("unknown background", "unknown camera move"). */
export const KIND_LABEL: Record<IdKind, string> = {
  template: 'template',
  background: 'background',
  transition: 'transition',
  camera: 'camera move',
  icon: 'icon',
  sfx: 'sfx',
  voice: 'voice',
  character: 'character',
  palette: 'palette',
  mood: 'music mood',
  target: 'beat target',
  focus: 'camera focus',
  emphasis: 'emphasis style',
  anchor: 'anchor',
  sync: 'sync',
  act: 'beat act',
  cast: 'cast member',
  style: 'style',
  sceneKind: 'scene kind',
  energy: 'energy',
  role: 'cast role',
  facing: 'facing',
  pose: 'pose',
  expr: 'expression',
  emote: 'emote',
  look: 'gaze',
};

/** The closed list for a kind, or null when the list depends on the video (cast ids are whatever the script's cast declares). */
export function allowedOf(kind: IdKind, vocab: Vocab): readonly string[] | null {
  switch (kind) {
    case 'template':
    case 'background':
    case 'transition':
    case 'camera':
    case 'icon':
    case 'sfx':
    case 'voice':
    case 'palette':
    case 'mood':
    case 'target':
    case 'emphasis':
    case 'pose':
    case 'expr':
    case 'emote':
      return vocab[kind];
    case 'look':
      return LOOK_VALUES;
    case 'character':
      return [...vocab.character, 'none'];
    case 'focus':
      return [...vocab.target, 'full'];
    case 'anchor':
      return ANCHOR_IDS;
    case 'sync':
      return SYNCS;
    case 'act':
      return vocab.acts;
    case 'style':
      return STYLE_NAMES;
    case 'sceneKind':
      return SCENE_KINDS;
    case 'energy':
      return ENERGIES;
    case 'role':
      return CAST_ROLES;
    case 'facing':
      return FACINGS;
    case 'cast':
      return null;
  }
}

// ---------------------------------------------------------------- the tables

export function scriptIdPaths(): IdPath[] {
  return [
    { path: ['style'], kind: 'style' },
    { path: ['music_mood'], kind: 'mood' },
    { path: ['palette'], kind: 'palette' },
    { path: ['cast', '*', 'id'], kind: 'cast' },
    { path: ['cast', '*', 'role'], kind: 'role' },
    { path: ['cast', '*', 'char'], kind: 'character' },
    { path: ['cast', '*', 'voice'], kind: 'voice' },
    { path: ['scenes', '*', 'kind'], kind: 'sceneKind' },
    { path: ['scenes', '*', 'bg'], kind: 'background' },
    { path: ['scenes', '*', 'energy'], kind: 'energy' },
    { path: ['scenes', '*', 'lead_template'], kind: 'template' },
    { path: ['scenes', '*', 'transition_in'], kind: 'transition' },
    { path: ['scenes', '*', 'lines', '*', 'speaker'], kind: 'cast' },
  ];
}

export function sceneIdPaths(specs: readonly TemplateSpec[]): IdPath[] {
  const paths: IdPath[] = [
    { path: ['shots', '*', 'layout', 'template'], kind: 'template' },
    { path: ['shots', '*', 'camera', 'move'], kind: 'camera' },
    { path: ['shots', '*', 'camera', 'focus'], kind: 'focus' },
    { path: ['shots', '*', 'lines', '*', 'speaker'], kind: 'cast' },
    { path: ['shots', '*', 'beats', '*', 'at'], kind: 'anchor' },
    { path: ['shots', '*', 'beats', '*', 'sync'], kind: 'sync' },
    { path: ['shots', '*', 'beats', '*', 'act'], kind: 'act' },
    { path: ['shots', '*', 'beats', '*', 'target'], kind: 'target' },
    { path: ['shots', '*', 'beats', '*', 'style'], kind: 'emphasis' },
    { path: ['shots', '*', 'beats', '*', 'ref'], kind: 'sfx' },
    { path: ['shots', '*', 'beats', '*', 'move'], kind: 'camera' },
    { path: ['shots', '*', 'beats', '*', 'focus'], kind: 'focus' },
    { path: ['shots', '*', 'beats', '*', 'who'], kind: 'cast' },
    // a beat's value is a name from a different list for each act
    ...VALUE_ACTS.map((act): IdPath => ({ path: ['shots', '*', 'beats', '*', 'value'], kind: act, act })),
  ];
  const iconSlots = new Set(specs.flatMap((t) => t.slots.filter((s) => s.kind === 'items' && s.icon).map((s) => s.key)));
  for (const key of [...iconSlots].sort()) paths.push({ path: ['shots', '*', 'layout', 'slots', key, '*', 'icon'], kind: 'icon' });
  if (specs.some((t) => t.talkingHead)) {
    paths.push(
      { path: ['shots', '*', 'layout', 'actors', '*', 'who'], kind: 'cast' },
      { path: ['shots', '*', 'layout', 'actors', '*', 'facing'], kind: 'facing' },
      { path: ['shots', '*', 'layout', 'actors', '*', 'pose'], kind: 'pose' },
      { path: ['shots', '*', 'layout', 'actors', '*', 'expr'], kind: 'expr' },
      { path: ['shots', '*', 'layout', 'props', '*', 'held_by'], kind: 'cast' },
    );
  }
  return paths;
}

/** Closed numeric lists: a value that is not on the list is moved to the nearest entry. */
export interface NumberPath {
  path: readonly string[];
  allowed: readonly number[];
}
export const SCRIPT_NUMBER_PATHS: NumberPath[] = [{ path: ['scenes', '*', 'lines', '*', 'pause_after_ms'], allowed: PAUSE_VALUES }];
export const SCENE_NUMBER_PATHS: NumberPath[] = [
  { path: ['shots', '*', 'lines', '*', 'pause_after_ms'], allowed: PAUSE_VALUES },
  { path: ['shots', '*', 'hold_ms'], allowed: HOLD_VALUES },
];

// ---------------------------------------------------------------- lookups

const segmentMatches = (pattern: string, segment: string | number): boolean => (pattern === '*' ? typeof segment === 'number' : pattern === String(segment));

/** The `act` of the object that holds the leaf at `path` inside `root` (the sibling that decides which list a beat value draws from). */
function actAt(root: unknown, path: readonly (string | number)[]): unknown {
  let node = root;
  for (const seg of path.slice(0, -1)) node = Array.isArray(node) && typeof seg === 'number' ? node[seg] : isRecord(node) && typeof seg === 'string' ? node[seg] : undefined;
  return isRecord(node) ? node.act : undefined;
}

/** The id kind at a concrete path (zod issue paths hold numbers for array indices), or undefined. `root` resolves entries that depend on a sibling `act`. */
export function kindAt(table: readonly IdPath[], path: readonly (string | number)[], root?: unknown): IdKind | undefined {
  return table.find((entry) => entry.path.length === path.length && entry.path.every((seg, i) => segmentMatches(seg, path[i] as string | number)) && (entry.act === undefined || actAt(root, path) === entry.act))?.kind;
}

/** Every leaf a table entry addresses inside `root`: the container, its key and the concrete path. */
function leaves(root: unknown, pattern: readonly string[]): { parent: Record<string, unknown> | unknown[]; key: string | number; trail: (string | number)[] }[] {
  const out: { parent: Record<string, unknown> | unknown[]; key: string | number; trail: (string | number)[] }[] = [];
  const walk = (node: unknown, depth: number, trail: (string | number)[]): void => {
    const seg = pattern[depth];
    if (seg === undefined) return;
    const last = depth === pattern.length - 1;
    if (seg === '*') {
      if (!Array.isArray(node)) return;
      node.forEach((child, i) => (last ? out.push({ parent: node, key: i, trail: [...trail, i] }) : walk(child, depth + 1, [...trail, i])));
    } else if (isRecord(node) && seg in node) {
      if (last) out.push({ parent: node, key: seg, trail: [...trail, seg] });
      else walk(node[seg], depth + 1, [...trail, seg]);
    }
  };
  walk(root, 0, []);
  return out;
}

export interface NormalizeNote {
  path: string;
  from: string | number;
  to: string | number;
  /** case: trimmed or lower-cased; snap: moved to the unique nearest id; clamp: moved to the nearest allowed number. */
  how: 'case' | 'snap' | 'clamp';
}

const SET = (parent: Record<string, unknown> | unknown[], key: string | number, value: unknown): void => {
  (parent as Record<string | number, unknown>)[key] = value;
};

/**
 * Trim and lower-case every id position, snap near misses to the unique nearest catalog id (edit distance <= 2) and move numbers
 * to the nearest allowed value. Works on a deep copy; positions that do not hold a string/number are left for zod to report.
 * Cast ids are only trimmed and lower-cased here: their list belongs to the script, not the catalog.
 */
export function normalizeWire(raw: unknown, idPaths: readonly IdPath[], numberPaths: readonly NumberPath[], vocab: Vocab): { value: unknown; notes: NormalizeNote[] } {
  const value = structuredClone(raw);
  const notes: NormalizeNote[] = [];
  for (const entry of idPaths) {
    const allowed = allowedOf(entry.kind, vocab);
    for (const { parent, key, trail } of leaves(value, entry.path)) {
      if (entry.act !== undefined && (isRecord(parent) ? parent.act : undefined) !== entry.act) continue;
      const current = (parent as Record<string | number, unknown>)[key];
      if (typeof current !== 'string') continue;
      const tidy = normalizeId(current);
      let next = current;
      let how: NormalizeNote['how'] | undefined;
      if (allowed === null) {
        if (tidy !== current) {
          next = tidy;
          how = 'case';
        }
      } else if (!allowed.includes(current)) {
        if (allowed.includes(tidy)) {
          next = tidy;
          how = 'case';
        } else {
          const snapped = snapUnique(tidy, allowed);
          if (snapped !== null) {
            next = snapped;
            how = 'snap';
          }
        }
      }
      if (how !== undefined && next !== current) {
        SET(parent, key, next);
        notes.push({ path: jsonPath(...trail), from: current, to: next, how });
      }
    }
  }
  for (const entry of numberPaths) {
    for (const { parent, key, trail } of leaves(value, entry.path)) {
      const current = (parent as Record<string | number, unknown>)[key];
      if (typeof current !== 'number' || !Number.isFinite(current) || entry.allowed.includes(current)) continue;
      const next = nearestNumber(current, entry.allowed);
      SET(parent, key, next);
      notes.push({ path: jsonPath(...trail), from: current, to: next, how: 'clamp' });
    }
  }
  return { value, notes };
}

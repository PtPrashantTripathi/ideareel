// Model output (JSON text) -> typed wire value + findings. Never throws: any failure becomes a PlannerDiag with a JSON path and,
// for closed vocabularies, the nearest allowed ids. Order of work (docs/design/01 algorithm D, layer L1): strip a code fence,
// JSON.parse, normalize ids case-insensitively against the catalog (the API does not guarantee enum capitalisation), then zod.
import type { z } from 'zod';
import { Findings } from './findings.ts';
import { isCatalogKind, KIND_LABEL, kindAt, normalizeWire, SCENE_NUMBER_PATHS, SCRIPT_NUMBER_PATHS, type NormalizeNote, type NumberPath } from './kinds.ts';
import type { IdPath, PlannerDiag, PlannerSchemas, SceneBodyWire, ScriptWire, Vocab } from './types.ts';
import { isRecord, jsonPath, nearest } from './util.ts';

/** Zod stops at the first structural problem of an object; this many findings is already more than a repair prompt can use. */
const MAX_ISSUES = 40;

interface Cleaned {
  json: string;
  /** What was removed, for an info finding; undefined when the text was already bare JSON. */
  removed?: string;
}

/** A ```json fence, or prose around one object, is removed; anything else is left for JSON.parse to reject. */
function clean(text: string): Cleaned {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  const fence = /^```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/.exec(trimmed);
  if (fence) return { json: (fence[1] as string).trim(), removed: 'a code fence' };
  return { json: trimmed };
}

function tryParse(json: string): { ok: true; value: unknown } | { ok: false; message: string } {
  try {
    return { ok: true, value: JSON.parse(json) as unknown };
  } catch (error) {
    return { ok: false, message: (error as Error).message };
  }
}

function valueAt(root: unknown, segments: readonly (string | number)[]): unknown {
  let node = root;
  for (const seg of segments) {
    if (Array.isArray(node) && typeof seg === 'number') node = node[seg];
    else if (isRecord(node) && typeof seg === 'string') node = node[seg];
    else return undefined;
  }
  return node;
}

const typeName = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

function reportIssue(issue: z.core.$ZodIssue, root: unknown, table: readonly IdPath[], vocab: Vocab, out: Findings): void {
  const segments = issue.path.map((s) => (typeof s === 'number' ? s : String(s)));
  const path = jsonPath(...segments);
  const kind = kindAt(table, segments, root);
  const got = valueAt(root, segments);
  const where = path === '' ? 'the response' : path;

  switch (issue.code) {
    case 'invalid_type': {
      if (got === undefined) out.error('L1_MISSING', `missing required field "${String(segments[segments.length - 1] ?? '')}"`, { path });
      else out.error('L1_TYPE', `${where}: expected ${issue.expected}, got ${typeName(got)}`, { path });
      return;
    }
    case 'invalid_value': {
      const values = issue.values.map(String);
      if (got === undefined) {
        out.error('L1_MISSING', `missing required field "${String(segments[segments.length - 1] ?? '')}"`, { path, allowed: values });
        return;
      }
      const label = kind === undefined ? 'value' : KIND_LABEL[kind];
      const code = kind !== undefined && isCatalogKind(kind) ? 'L2_UNKNOWN_ID' : 'L1_ENUM';
      out.error(code, `unknown ${label} ${JSON.stringify(got)}`, { path, allowed: nearest(String(got), values) });
      return;
    }
    case 'invalid_union': {
      if (got === undefined) {
        out.error('L1_MISSING', `missing required field "${String(segments[segments.length - 1] ?? '')}"`, { path });
        return;
      }
      const options = ('options' in issue ? (issue.options ?? []) : []).map(String);
      const label = kind === undefined ? (issue.discriminator ?? 'value') : KIND_LABEL[kind];
      const code = kind !== undefined && isCatalogKind(kind) ? 'L2_UNKNOWN_ID' : 'L1_UNION';
      out.error(code, `unknown ${label} ${JSON.stringify(got)}`, { path, allowed: nearest(String(got), options) });
      return;
    }
    case 'unrecognized_keys': {
      out.error('L1_UNKNOWN_KEY', `${where}: unknown key${issue.keys.length === 1 ? '' : 's'} ${issue.keys.map((k) => JSON.stringify(k)).join(', ')} (not part of the schema)`, { path });
      return;
    }
    case 'too_small': {
      out.error('L1_TOO_FEW', `${where}: needs at least ${String(issue.minimum)} ${issue.origin === 'array' ? 'item' : 'character'}${issue.minimum === 1 ? '' : 's'}`, { path });
      return;
    }
    default:
      out.error('L1_SCHEMA', `${where}: ${issue.message}`, { path });
  }
}

function describeNotes(notes: readonly NormalizeNote[]): { ids: string | undefined; clamps: string | undefined; idPath?: string; clampPath?: string } {
  const show = (list: readonly NormalizeNote[]): string => {
    const head = list.slice(0, 3).map((n) => `${n.path} ${JSON.stringify(n.from)} -> ${JSON.stringify(n.to)}`);
    return `${head.join('; ')}${list.length > 3 ? `; and ${list.length - 3} more` : ''}`;
  };
  const ids = notes.filter((n) => n.how !== 'clamp');
  const clamps = notes.filter((n) => n.how === 'clamp');
  return {
    ids: ids.length > 0 ? `normalized ${ids.length} id${ids.length === 1 ? '' : 's'} (case, whitespace or a unique near miss): ${show(ids)}` : undefined,
    clamps: clamps.length > 0 ? `moved ${clamps.length} value${clamps.length === 1 ? '' : 's'} to the nearest allowed number: ${show(clamps)}` : undefined,
    idPath: ids[0]?.path,
    clampPath: clamps[0]?.path,
  };
}

function parseWire<T>(text: string, schema: z.ZodType<T>, table: readonly IdPath[], numbers: readonly NumberPath[], vocab: Vocab, out: Findings): T | null {
  if (text.trim() === '') {
    out.error('L1_EMPTY', 'the response is empty');
    return null;
  }
  const cleaned = clean(text);
  let parsed = tryParse(cleaned.json);
  let removed = cleaned.removed;
  if (!parsed.ok) {
    // prose before or after the object: take the outermost braces
    const open = cleaned.json.indexOf('{');
    const close = cleaned.json.lastIndexOf('}');
    const retry = open >= 0 && close > open ? tryParse(cleaned.json.slice(open, close + 1)) : null;
    if (retry?.ok) {
      parsed = retry;
      removed = 'text around the JSON object';
    }
  }
  if (!parsed.ok) {
    out.error('L1_JSON', `the response is not valid JSON (${parsed.message})`);
    return null;
  }
  if (removed !== undefined) out.info('L1_JSON_CLEANED', `removed ${removed} before parsing`);

  const { value, notes } = normalizeWire(parsed.value, table, numbers, vocab);
  const described = describeNotes(notes);
  if (described.ids !== undefined) out.info('L1_ID_NORMALIZED', described.ids, described.idPath === undefined ? {} : { path: described.idPath });
  if (described.clamps !== undefined) out.info('L1_VALUE_CLAMPED', described.clamps, described.clampPath === undefined ? {} : { path: described.clampPath });

  const result = schema.safeParse(value);
  if (result.success) return result.data;
  for (const issue of result.error.issues.slice(0, MAX_ISSUES)) reportIssue(issue, value, table, vocab, out);
  return null;
}

/** Stage 1 output: JSON text -> ScriptWire. Findings use paths rooted at "script". */
export function parseScriptJson(text: string, schemas: PlannerSchemas): { value: ScriptWire | null; diags: PlannerDiag[] } {
  const out = new Findings({ prefix: 'script' });
  const value = parseWire(text, schemas.script, schemas.idPaths.script, SCRIPT_NUMBER_PATHS, schemas.vocab, out);
  return { value, diags: out.diags };
}

/** Stage 2 output: JSON text -> SceneBodyWire. Findings use paths relative to the scene ("shots[1].beats[2].at"). */
export function parseSceneJson(text: string, schemas: PlannerSchemas): { value: SceneBodyWire | null; diags: PlannerDiag[] } {
  const out = new Findings();
  const value = parseWire(text, schemas.scene, schemas.idPaths.scene, SCENE_NUMBER_PATHS, schemas.vocab, out);
  return { value, diags: out.diags };
}


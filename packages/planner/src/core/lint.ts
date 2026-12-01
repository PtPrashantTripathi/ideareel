// Schema linter: the wire JSON Schemas must stay inside what structured outputs can compile (docs/design/01 "Schema budget").
// Runs in CI over the real catalog and a synthetic catalog four times its size, so a catalog that grows past the budget fails a
// test instead of failing the first live request.
import { ENUM_BUDGET, MAX_ANYOF_SITES, MAX_OPTIONAL_PROPS, SCHEMA_BYTE_BUDGET } from './constants.ts';
import { isRecord } from './util.ts';

export interface LintStats {
  optionalProps: number;
  anyOfSites: number;
  enumValues: number;
  bytes: number;
}

export interface LintLimits {
  optionalProps: number;
  anyOfSites: number;
  enumValues: number;
  bytes: number;
}

export const DEFAULT_LINT_LIMITS: LintLimits = { optionalProps: MAX_OPTIONAL_PROPS, anyOfSites: MAX_ANYOF_SITES, enumValues: ENUM_BUDGET, bytes: SCHEMA_BYTE_BUDGET };

/** Keywords structured outputs cannot enforce; the schema builder moves such limits into the validators and the digest. */
const UNSUPPORTED = ['minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'maxItems', 'uniqueItems', 'format'];

const defsOf = (schema: Record<string, unknown>): Record<string, unknown> => (isRecord(schema.$defs) ? schema.$defs : {});
const refTarget = (ref: unknown): string | null => (typeof ref === 'string' && ref.startsWith('#/$defs/') ? ref.slice('#/$defs/'.length) : null);

/** The sub-schemas of one schema node (properties, items, anyOf branches), without following $ref. */
function children(node: Record<string, unknown>): { schema: unknown; at: string }[] {
  const out: { schema: unknown; at: string }[] = [];
  if (isRecord(node.properties)) for (const [key, value] of Object.entries(node.properties)) out.push({ schema: value, at: `.${key}` });
  if (node.items !== undefined) out.push({ schema: node.items, at: '[]' });
  for (const keyword of ['anyOf', 'oneOf', 'allOf'] as const) {
    const branches = node[keyword];
    if (Array.isArray(branches)) branches.forEach((b, i) => out.push({ schema: b, at: `.${keyword}[${i}]` }));
  }
  return out;
}

/** Lint one wire JSON Schema. `ok` means no problems at all; limits default to the design budget. */
export function lintSchema(jsonSchema: Record<string, unknown>, limits: LintLimits = DEFAULT_LINT_LIMITS): { ok: boolean; problems: string[]; stats: LintStats } {
  const problems: string[] = [];
  const defs = defsOf(jsonSchema);
  let optionalProps = 0;
  let enumValues = 0;

  // --- every node as written: root, then each $defs entry once
  const visit = (node: unknown, path: string): void => {
    if (!isRecord(node)) {
      if (node !== undefined) problems.push(`${path}: a schema must be an object`);
      return;
    }
    if (Array.isArray(node.type)) problems.push(`${path}: type arrays are not allowed (nullable or multi-type)`);
    if (node.nullable === true) problems.push(`${path}: nullable is not allowed`);
    if (node.type === 'null') problems.push(`${path}: null types are not allowed`);
    if (node.oneOf !== undefined) problems.push(`${path}: oneOf is not allowed (use anyOf)`);
    if (node.allOf !== undefined) problems.push(`${path}: allOf is not allowed`);
    for (const keyword of UNSUPPORTED) if (keyword in node) problems.push(`${path}: "${keyword}" is not enforced by structured outputs; describe the limit in the validators instead`);
    if (Array.isArray(node.enum)) {
      enumValues += node.enum.length;
      if (node.enum.length === 0) problems.push(`${path}: empty enum`);
      if (node.enum.includes(null)) problems.push(`${path}: null in an enum is not allowed`);
    }
    if (node.type === 'object' || isRecord(node.properties)) {
      if (node.additionalProperties !== false) problems.push(`${path}: additionalProperties must be false`);
      const required = new Set(Array.isArray(node.required) ? (node.required as string[]) : []);
      for (const key of Object.keys(isRecord(node.properties) ? node.properties : {})) {
        if (!required.has(key)) {
          optionalProps++;
          problems.push(`${path}.${key}: optional property (use a sentinel such as "" or [])`);
        }
      }
    }
    if (typeof node.$ref === 'string') {
      const target = refTarget(node.$ref);
      if (target === null) problems.push(`${path}: only "#/$defs/..." references are allowed, got "${node.$ref}"`);
      else if (!(target in defs)) problems.push(`${path}: reference to missing definition "${target}"`);
    }
    if (Array.isArray(node.anyOf)) {
      for (const branch of node.anyOf) if (isRecord(branch) && branch.type === 'null') problems.push(`${path}: a null branch in anyOf means nullable`);
    }
    for (const child of children(node)) visit(child.schema, `${path}${child.at}`);
  };
  visit(jsonSchema, '#');
  for (const [name, def] of Object.entries(defs)) visit(def, `#/$defs/${name}`);

  // --- recursion: a $ref cycle anywhere in the definitions
  const edges = new Map<string, string[]>();
  const refsIn = (node: unknown, into: string[]): void => {
    if (!isRecord(node)) return;
    const target = refTarget(node.$ref);
    if (target !== null) into.push(target);
    for (const child of children(node)) refsIn(child.schema, into);
  };
  for (const [name, def] of Object.entries(defs)) {
    const refs: string[] = [];
    refsIn(def, refs);
    edges.set(name, refs);
  }
  const state = new Map<string, 'open' | 'done'>();
  const dfs = (name: string): void => {
    if (state.get(name) === 'done') return;
    if (state.get(name) === 'open') {
      problems.push(`#/$defs/${name}: recursive reference (recursion is not allowed)`);
      return;
    }
    state.set(name, 'open');
    for (const next of edges.get(name) ?? []) dfs(next);
    state.set(name, 'done');
  };
  for (const name of edges.keys()) dfs(name);

  // --- anyOf sites, counted the way a compiler expands them: every use of a referenced definition counts again
  const countAnyOf = (node: unknown, stack: readonly string[]): number => {
    if (!isRecord(node)) return 0;
    const target = refTarget(node.$ref);
    if (target !== null) return stack.includes(target) ? 0 : countAnyOf(defs[target], [...stack, target]);
    let n = Array.isArray(node.anyOf) ? 1 : 0;
    for (const child of children(node)) n += countAnyOf(child.schema, stack);
    return n;
  };
  const anyOfSites = countAnyOf(jsonSchema, []);

  const bytes = Buffer.byteLength(JSON.stringify(jsonSchema), 'utf8');
  if (anyOfSites > limits.anyOfSites) problems.push(`${anyOfSites} anyOf sites exceed the budget of ${limits.anyOfSites} (Layout and Beat unions only)`);
  if (optionalProps > limits.optionalProps) problems.push(`${optionalProps} optional properties exceed the budget of ${limits.optionalProps}`);
  if (enumValues > limits.enumValues) problems.push(`${enumValues} enum values exceed the budget of ${limits.enumValues}; demote the largest id kind to a free string`);
  if (bytes > limits.bytes) problems.push(`${bytes} bytes exceed the schema budget of ${limits.bytes}`);

  return { ok: problems.length === 0, problems, stats: { optionalProps, anyOfSites, enumValues, bytes } };
}

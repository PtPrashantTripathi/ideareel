import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogView, loadCatalog, type AnyManifest, type Catalog, type CatalogView, type Kind, type TemplateManifest } from '@ideareel/catalog';
import type { Storyboard } from '@ideareel/contracts';
import { buildPlannerSchemas, parseAsk, storyboardToWire, type Brief, type Calibration, type PlannerDiag, type SceneBodyWire, type ScriptWire } from '../../src/core/index.ts';

// Shared test fixtures of the planner core: the real catalog, the two golden storyboards, a catalog as it was when the explainer golden
// was written, and a synthetic catalog several times the size of the real one.

export const catalog: Catalog = loadCatalog();
export const view: CatalogView = catalogView(catalog);
export const schemas = buildPlannerSchemas(view);

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
export const loadFixture = (name: string): Storyboard => JSON.parse(readFileSync(path.join(repoRoot, 'fixtures', 'golden', name, 'storyboard.json'), 'utf8')) as Storyboard;
export const golden: Storyboard = loadFixture('explainer-90s');
export const gallery: Storyboard = loadFixture('gallery');
/** The two-character cartoon: Alex and Sam argue about the grandfather paradox (all three talking-head templates, a narrator, four explainer templates). */
export const cartoon: Storyboard = loadFixture('cartoon');

/** The explainer fixtures were written at three words per second (their hint.seconds are words / 3): the pace the Brief is calibrated to. */
export const FIXTURE_PACE: Calibration = { wpsByVoice: { 'voice.narrator_f': 3 } };
/** The cartoon is a little faster (3.2 words per second: hint.seconds are words / 3.2), as quick-fire dialogue is. */
export const CARTOON_PACE: Calibration = { wpsByVoice: { 'voice.narrator_f': 3.2 } };
export const briefFor = (sb: Storyboard, calibration: Calibration = sb.meta.style === 'cartoon' ? CARTOON_PACE : FIXTURE_PACE): Brief => parseAsk({ idea: sb.meta.idea, ask: sb.meta.ask }, calibration);

// ---------------------------------------------------------------- catalog views

/** A view that hides some ids: ids(), has() and get() see only what `keep` allows. */
export function restrictView(base: CatalogView, keep: (id: string, kind: Kind) => boolean): CatalogView {
  return {
    ...base,
    ids: (kind) => base.ids(kind).filter((id) => keep(id, kind)),
    has: (id, kind) => {
      const m = base.get(id);
      return m !== undefined && keep(id, m.kind) && (kind === undefined || m.kind === kind);
    },
    get: (id) => {
      const m = base.get(id);
      return m !== undefined && keep(id, m.kind) ? m : undefined;
    },
  };
}

/** The catalog the explainer golden was written against: three templates and two backgrounds. */
const GOLDEN_ERA = new Set(['tpl.title', 'tpl.bullets', 'tpl.outro', 'bg.paper', 'bg.grid']);
const ERA_CAMERAS = new Set(['cam.hold', 'cam.drift']);
export const goldenEraView: CatalogView = restrictView(view, (id, kind) => (kind === 'template' || kind === 'background' ? GOLDEN_ERA.has(id) : kind === 'camera' ? ERA_CAMERAS.has(id) : true));
/** The real catalog before the push/punch/pan camera moves: a hold and one slow drift. The gallery and cartoon goldens were written for it. */
export const twoCameraView: CatalogView = restrictView(view, (id, kind) => (kind === 'camera' ? ERA_CAMERAS.has(id) : true));

/** The real catalog plus (factor - 1) renamed clones of its templates, backgrounds, icons, sfx, cameras and voices, and one talking-head template (tpl.duet: a title card with two actor slots, any number of actors). */
export function syntheticCatalog(factor: number): Catalog {
  const cloned: AnyManifest[] = [];
  for (const m of catalog.manifests) {
    cloned.push(m);
    if (!['template', 'background', 'icon', 'sfx', 'camera', 'voice'].includes(m.kind)) continue;
    for (let k = 2; k <= factor; k++) cloned.push({ ...structuredClone(m), id: `${m.id}_${k}` });
  }
  const title = catalog.manifests.find((m): m is TemplateManifest => m.id === 'tpl.title');
  if (!title) throw new Error('tpl.title is missing from the real catalog');
  cloned.push({ ...structuredClone(title), id: 'tpl.duet', family: 'character', talkingHead: true, avoidRepeatWithin: 0, actors: { slots: ['left', 'right'], min: 0, max: 2 }, beatTargets: [...title.beatTargets, 'left', 'right'] });
  cloned.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { ...catalog, manifests: cloned, hash: `synthetic-${factor}x` };
}

// ---------------------------------------------------------------- findings

export const codesOf = (diags: readonly PlannerDiag[]): string[] => diags.map((d) => d.code);
export const errorsOf = (diags: readonly PlannerDiag[]): PlannerDiag[] => diags.filter((d) => d.level === 'error');
export const errorCodes = (diags: readonly PlannerDiag[]): string[] => codesOf(errorsOf(diags));

// ---------------------------------------------------------------- wire

export interface Wire {
  script: ScriptWire;
  scenes: SceneBodyWire[];
}
/** A deep copy of the wire form of a storyboard, safe to mutate. */
export const wireOf = (sb: Storyboard, v: CatalogView = view): Wire => storyboardToWire(structuredClone(sb), v);

// ---------------------------------------------------------------- a minimal JSON Schema validator
// Just the keywords the wire schemas use (type, enum, const, properties, required, additionalProperties:false, items, anyOf, minItems, $ref).
// Structured outputs enforce the JSON Schema while we re-check with zod, so the tests prove the two agree.

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

export function jsonSchemaErrors(root: Json, value: unknown): string[] {
  const defs = (isObj(root.$defs) ? root.$defs : {}) as Record<string, Json>;
  const check = (schema: Json, v: unknown, at: string): string[] => {
    if (typeof schema.$ref === 'string') {
      const target = defs[schema.$ref.replace('#/$defs/', '')];
      return target ? check(target, v, at) : [`${at}: dangling ${schema.$ref}`];
    }
    if (Array.isArray(schema.anyOf)) {
      const branches = (schema.anyOf as Json[]).map((b) => check(b, v, at));
      return branches.some((e) => e.length === 0) ? [] : [`${at}: matches no anyOf branch`];
    }
    const errs: string[] = [];
    if ('const' in schema && v !== schema.const) errs.push(`${at}: expected const ${JSON.stringify(schema.const)}`);
    if (Array.isArray(schema.enum) && !schema.enum.includes(v)) errs.push(`${at}: ${JSON.stringify(v)} not in enum`);
    switch (schema.type) {
      case 'string':
        if (typeof v !== 'string') errs.push(`${at}: expected string`);
        break;
      case 'number':
        if (typeof v !== 'number') errs.push(`${at}: expected number`);
        break;
      case 'integer':
        if (!Number.isInteger(v)) errs.push(`${at}: expected integer`);
        break;
      case 'object': {
        if (!isObj(v)) return [...errs, `${at}: expected object`];
        const props = (isObj(schema.properties) ? schema.properties : {}) as Record<string, Json>;
        for (const key of (schema.required as string[] | undefined) ?? []) if (!(key in v)) errs.push(`${at}.${key}: required`);
        for (const [key, child] of Object.entries(v)) {
          const sub = props[key];
          if (sub) errs.push(...check(sub, child, `${at}.${key}`));
          else if (schema.additionalProperties === false) errs.push(`${at}.${key}: additional property`);
        }
        break;
      }
      case 'array': {
        if (!Array.isArray(v)) return [...errs, `${at}: expected array`];
        if (typeof schema.minItems === 'number' && v.length < schema.minItems) errs.push(`${at}: fewer than ${schema.minItems} items`);
        if (isObj(schema.items)) v.forEach((item, i) => errs.push(...check(schema.items as Json, item, `${at}[${i}]`)));
        break;
      }
      default:
    }
    return errs;
  };
  return check(root, value, '$');
}

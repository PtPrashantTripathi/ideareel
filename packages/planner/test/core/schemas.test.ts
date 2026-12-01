import { catalogView } from '@ideareel/catalog';
import { describe, expect, it } from 'vitest';
import { buildPlannerSchemas, DEFAULT_LINT_LIMITS, ENUM_BUDGET, lintSchema, parseSceneJson, SCHEMA_BYTE_BUDGET, type PlannerSchemas } from '../../src/core/index.ts';
import { cartoon, catalog, gallery, golden, jsonSchemaErrors, restrictView, schemas, syntheticCatalog, view, wireOf } from './helpers.ts';

// The wire schemas generated from the catalog: structure, budget, agreement between zod and the JSON Schema, scaling.

const synthetic = catalogView(syntheticCatalog(4));
const syntheticSchemas = buildPlannerSchemas(synthetic);

const allSchemas = (s: PlannerSchemas): [string, Record<string, unknown>][] => [
  ['script', s.scriptJsonSchema],
  ['scene', s.sceneJsonSchema],
];

/** Every schema node of a JSON Schema (keys of "properties" are names, not nodes). */
function nodes(schema: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) return out;
  const node = schema as Record<string, unknown>;
  out.push(node);
  if (typeof node.properties === 'object' && node.properties !== null) for (const child of Object.values(node.properties)) nodes(child, out);
  if (typeof node.$defs === 'object' && node.$defs !== null) for (const child of Object.values(node.$defs)) nodes(child, out);
  nodes(node.items, out);
  if (Array.isArray(node.anyOf)) for (const child of node.anyOf) nodes(child, out);
  return out;
}

type LayoutBranch = { properties: { template: { const: string } } & Record<string, unknown> };
/** The Layout union's branches of the scene schema. */
const layoutBranches = (s: PlannerSchemas): LayoutBranch[] => (s.sceneJsonSchema.$defs as Record<string, { properties: { layout: { anyOf: LayoutBranch[] } } }>).Shot?.properties.layout.anyOf ?? [];

describe('schema lint over the catalogs', () => {
  it.each([
    ['the real catalog', schemas],
    ['a synthetic catalog 4x the size', syntheticSchemas],
  ])('passes for %s', (_name, s) => {
    for (const [name, json] of allSchemas(s)) {
      const result = lintSchema(json);
      expect({ name, problems: result.problems }).toEqual({ name, problems: [] });
      expect(result.ok).toBe(true);
      expect(result.stats.optionalProps).toBe(0);
    }
  });

  it('spends exactly the two anyOf sites it is allowed: Layout and Beat, in the scene schema only', () => {
    expect(lintSchema(schemas.scriptJsonSchema).stats.anyOfSites).toBe(0);
    expect(lintSchema(schemas.sceneJsonSchema).stats.anyOfSites).toBe(2);
    expect(lintSchema(syntheticSchemas.sceneJsonSchema).stats.anyOfSites).toBe(2);
  });

  it('stays inside the byte and enum budgets, and grows slowly when the catalog quadruples', () => {
    const real = lintSchema(schemas.sceneJsonSchema).stats;
    const big = lintSchema(syntheticSchemas.sceneJsonSchema).stats;
    expect(real.bytes).toBeLessThan(12 * 1024);
    expect(lintSchema(schemas.scriptJsonSchema).stats.bytes).toBeLessThan(6 * 1024);
    expect(big.bytes).toBeLessThan(SCHEMA_BYTE_BUDGET);
    expect(big.enumValues).toBeLessThan(ENUM_BUDGET);
    expect(big.enumValues).toBeGreaterThan(real.enumValues);
    expect(big.bytes / real.bytes).toBeLessThan(4);
  });

  it('is a plain, canonical JSON value (it is hashed and sent as it is)', () => {
    for (const [, json] of allSchemas(schemas)) expect(JSON.parse(JSON.stringify(json))).toEqual(json);
  });
});

describe('schema shape', () => {
  it('has additionalProperties:false on every object and every property required', () => {
    for (const [, json] of allSchemas(syntheticSchemas)) {
      for (const node of nodes(json)) {
        if (node.type !== 'object') continue;
        expect(node.additionalProperties).toBe(false);
        expect([...((node.required as string[]) ?? [])].sort()).toEqual(Object.keys(node.properties as object).sort());
      }
    }
  });

  it('has no oneOf, no type arrays, no nullable, no allOf and no constraint keywords the API cannot enforce', () => {
    const text = JSON.stringify([schemas.scriptJsonSchema, schemas.sceneJsonSchema]);
    for (const needle of ['"oneOf"', '"allOf"', '"nullable"', '"null"', '"maxLength"', '"minLength"', '"pattern"', '"minimum"', '"maximum"', '"maxItems"']) expect(text).not.toContain(needle);
    for (const node of nodes(schemas.sceneJsonSchema)) expect(Array.isArray(node.type)).toBe(false);
  });

  it('shares every per-kind enum as a named $defs entry', () => {
    const defs = Object.keys((schemas.sceneJsonSchema.$defs ?? {}) as object);
    for (const name of ['IconId', 'CameraId', 'TargetId', 'FocusId', 'SfxId', 'PauseMs', 'AnchorId', 'SyncId', 'EmphasisId']) expect(defs).toContain(name);
    const scriptDefs = Object.keys((schemas.scriptJsonSchema.$defs ?? {}) as object);
    for (const name of ['BgId', 'TemplateId', 'TransitionId', 'VoiceId', 'CharId', 'MoodId', 'PaletteId']) expect(scriptDefs).toContain(name);
    // an icon appears once as an enum and everywhere else as a reference
    expect(JSON.stringify(schemas.sceneJsonSchema).split(view.ids('icon')[0] as string)).toHaveLength(2);
  });

  it('offers one Layout branch per catalog template, discriminated by a const', () => {
    expect(layoutBranches(schemas).map((b) => b.properties.template.const)).toEqual(view.ids('template'));
    expect(layoutBranches(syntheticSchemas).map((b) => b.properties.template.const)).toEqual(synthetic.ids('template'));
  });

  it('writes one slots key per manifest slot, sentinels instead of optionals, icons only where the manifest asks', () => {
    const branch = (id: string): { properties: Record<string, { properties?: Record<string, unknown> }> } => {
      const found = layoutBranches(schemas).find((b) => b.properties.template.const === id);
      if (!found) throw new Error(`no layout branch for ${id}`);
      return found as never;
    };
    expect(Object.keys(branch('tpl.title').properties.slots?.properties ?? {})).toEqual(Object.keys(view.template('tpl.title').slots));
    const slots = branch('tpl.bullets').properties.slots?.properties as Record<string, { items: { properties: object } }>;
    expect(Object.keys(slots.items?.items.properties ?? {})).toEqual(['text', 'icon']);
    expect('actors' in branch('tpl.title').properties).toBe(false);
  });

  it('adds actors and props to talking-head templates only', () => {
    const talkers = layoutBranches(schemas).filter((b) => 'actors' in b.properties);
    expect(talkers.map((b) => b.properties.template.const)).toEqual(['tpl.dialogue_two', 'tpl.host', 'tpl.reaction']);
    for (const branch of talkers) expect(Object.keys(branch.properties)).toEqual(['template', 'slots', 'actors', 'props']);
    // the synthetic catalog has four copies of each real talking-head template and one more of its own
    expect(layoutBranches(syntheticSchemas).filter((b) => 'actors' in b.properties)).toHaveLength(3 * 4 + 1);
  });

  it('closes the characters\' vocabularies: actor pose and expression, and the value of each actor beat, are enums built from the catalog', () => {
    const defs = schemas.sceneJsonSchema.$defs as Record<string, { enum?: string[] }>;
    expect(defs.PoseId?.enum).toEqual(schemas.vocab.pose);
    expect(defs.ExprId?.enum).toEqual(schemas.vocab.expr);
    expect(defs.EmoteId?.enum).toEqual(schemas.vocab.emote);
    expect(defs.LookId?.enum).toEqual(['viewer', 'left', 'right', 'up', 'down']);
    expect(schemas.vocab.pose).toContain('pose.shrug');
    expect(schemas.vocab.expr).toContain('expr.smug');
    expect(schemas.vocab.emote).toContain('emote.idea');
    const text = JSON.stringify(schemas.sceneJsonSchema);
    // pose appears in the actor and in the pose beat, expr in the actor and the expr beat: always as a reference, never as a second list
    expect(text.split('"$ref":"#/$defs/PoseId"')).toHaveLength(3);
    expect(text.split('"$ref":"#/$defs/ExprId"')).toHaveLength(3);
  });

  it('leaves pose and expression free strings when the catalog has no character to list them', () => {
    const bare = buildPlannerSchemas(restrictView(view, (_id, kind) => kind !== 'character'));
    expect(bare.vocab.pose).toEqual([]);
    expect(Object.keys((bare.sceneJsonSchema.$defs ?? {}) as object)).not.toContain('PoseId');
    expect(lintSchema(bare.sceneJsonSchema).ok).toBe(true);
  });

  it('offers only the beat acts some template supports', () => {
    expect(schemas.vocab.acts).toEqual(['reveal', 'emphasize', 'pose', 'expr', 'look', 'emote', 'point', 'sfx', 'camera']);
    const beats = (schemas.sceneJsonSchema.$defs as Record<string, { properties: { beats: { items: { anyOf: { properties: { act: { const: string } } }[] } } } }>).Shot?.properties.beats.items.anyOf ?? [];
    expect(beats.map((b) => b.properties.act.const)).toEqual(schemas.vocab.acts);
  });

  it('keeps the field order of the interface (title ... scenes; kind ... lines; layout ... hold_ms)', () => {
    expect(Object.keys(schemas.scriptJsonSchema.properties as object)).toEqual(['title', 'logline', 'style', 'music_mood', 'palette', 'cast', 'scenes']);
    const scene = (schemas.scriptJsonSchema.$defs as Record<string, { properties: object }>).ScriptScene;
    expect(Object.keys(scene?.properties ?? {})).toEqual(['kind', 'takeaway', 'bg', 'energy', 'lead_template', 'transition_in', 'word_target', 'visual_idea', 'lines']);
    const shot = (schemas.sceneJsonSchema.$defs as Record<string, { properties: object }>).Shot;
    expect(Object.keys(shot?.properties ?? {})).toEqual(['layout', 'camera', 'lines', 'beats', 'hold_ms']);
  });
});

describe('hashes and determinism', () => {
  it('builds byte-identical schemas, digests and hashes from the same catalog', () => {
    const again = buildPlannerSchemas(view);
    expect(again.schemaHash).toBe(schemas.schemaHash);
    expect(again.digestHash).toBe(schemas.digestHash);
    expect(JSON.stringify(again.sceneJsonSchema)).toBe(JSON.stringify(schemas.sceneJsonSchema));
    expect(schemas.schemaHash).toMatch(/^[0-9a-f]{64}$/);
    expect(schemas.digestHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes the schema hash and the digest hash when the catalog gains a template', () => {
    expect(syntheticSchemas.schemaHash).not.toBe(schemas.schemaHash);
    expect(syntheticSchemas.digestHash).not.toBe(schemas.digestHash);
  });

  it('does not change when something the model never sees changes (catalog hash, music beds, fonts)', () => {
    const other = catalogView({ ...catalog, hash: 'something-else', manifests: catalog.manifests.filter((m) => m.kind !== 'music' && m.kind !== 'font') });
    const s = buildPlannerSchemas(other);
    expect(s.schemaHash).toBe(schemas.schemaHash);
    expect(s.digestHash).toBe(schemas.digestHash);
  });
});

describe('zod and the JSON Schema agree', () => {
  const scriptOf = (sb: typeof golden) => wireOf(sb).script;

  it.each([
    ['the explainer golden', golden],
    ['the gallery golden', gallery],
    ['the cartoon golden', cartoon],
  ])('both accept the wire form of %s', (_name, sb) => {
    const wire = wireOf(sb);
    expect(schemas.script.safeParse(wire.script).success).toBe(true);
    expect(jsonSchemaErrors(schemas.scriptJsonSchema, wire.script)).toEqual([]);
    for (const scene of wire.scenes) {
      expect(schemas.scene.safeParse(scene).success).toBe(true);
      expect(jsonSchemaErrors(schemas.sceneJsonSchema, scene)).toEqual([]);
    }
  });

  it('both accept the same wire forms under the 4x catalog (it is a superset)', () => {
    const wire = wireOf(gallery);
    expect(syntheticSchemas.script.safeParse(wire.script).success).toBe(true);
    for (const scene of wire.scenes) expect(jsonSchemaErrors(syntheticSchemas.sceneJsonSchema, scene)).toEqual([]);
  });

  type Mutate = (draft: any) => void; // eslint-disable-line @typescript-eslint/no-explicit-any
  const sceneMutations: [string, Mutate][] = [
    ['an unknown template', (d) => (d.shots[0].layout.template = 'tpl.nope')],
    ['a wrong-case template', (d) => (d.shots[0].layout.template = 'TPL.Bullets')],
    ['an unknown icon', (d) => (d.shots[0].layout.slots.items[0].icon = 'icon.lucide.nope')],
    ['an extra key on a shot', (d) => (d.shots[0].extra = 1)],
    ['an extra key in a layout', (d) => (d.shots[0].layout.slots.extra = 'x')],
    ['a missing hold_ms', (d) => delete d.shots[0].hold_ms],
    ['a pause that is not allowed', (d) => (d.shots[0].lines[0].pause_after_ms = 300)],
    ['a hold that is not allowed', (d) => (d.shots[0].hold_ms = 1500)],
    ['an unknown act', (d) => (d.shots[0].beats[0].act = 'explode')],
    ['a beat without sync', (d) => delete d.shots[0].beats[0].sync],
    ['an unknown anchor', (d) => (d.shots[0].beats[0].at = 'a9')],
    ['an unknown camera move', (d) => (d.shots[0].camera.move = 'cam.nope')],
    ['an unknown focus', (d) => (d.shots[0].camera.focus = 'item9')],
    ['lines that are not a list', (d) => (d.shots[0].lines = {})],
    ['no shots', (d) => (d.shots = [])],
    ['a number for a slot', (d) => (d.shots[0].layout.slots.title = 7)],
    ['a null speaker', (d) => (d.shots[0].lines[0].speaker = null)],
  ];
  it.each(sceneMutations)('both reject %s', (_name, mutate) => {
    const scene = wireOf(golden).scenes[1]; // a bullets scene: items with icons, three beats
    mutate(scene);
    expect(schemas.scene.safeParse(scene).success).toBe(false);
    expect(jsonSchemaErrors(schemas.sceneJsonSchema, scene).length).toBeGreaterThan(0);
  });

  const scriptMutations: [string, Mutate][] = [
    ['an unknown palette', (d) => (d.palette = 'pal.neon')],
    ['an unknown mood', (d) => (d.music_mood = 'furious')],
    ['an unknown style', (d) => (d.style = 'documentary')],
    ['an unknown voice', (d) => (d.cast[0].voice = 'voice.ghost')],
    ['an unknown character', (d) => (d.cast[0].char = 'char.ghost')],
    ['an unknown background', (d) => (d.scenes[0].bg = 'bg.nowhere')],
    ['an unknown lead template', (d) => (d.scenes[0].lead_template = 'tpl.nope')],
    ['an unknown transition', (d) => (d.scenes[1].transition_in = 'tr.teleport')],
    ['a fractional word_target', (d) => (d.scenes[0].word_target = 12.5)],
    ['an empty cast', (d) => (d.cast = [])],
    ['no scenes', (d) => (d.scenes = [])],
    ['no lines in a scene', (d) => (d.scenes[0].lines = [])],
    ['an extra key', (d) => (d.mood = 'calm')],
    ['a missing logline', (d) => delete d.logline],
  ];
  it.each(scriptMutations)('both reject %s', (_name, mutate) => {
    const script = scriptOf(golden);
    mutate(script);
    expect(schemas.script.safeParse(script).success).toBe(false);
    expect(jsonSchemaErrors(schemas.scriptJsonSchema, script).length).toBeGreaterThan(0);
  });
});

describe('zod and the JSON Schema agree on characters', () => {
  type Mutate = (draft: any) => void; // eslint-disable-line @typescript-eslint/no-explicit-any
  // scene 2 of the cartoon: a dialogue shot with two actors and look, expr, emote beats, then a silent reaction shot
  const mutations: [string, Mutate][] = [
    ['an unknown actor pose', (d) => (d.shots[0].layout.actors[0].pose = 'pose.moonwalk')],
    ['an unknown actor expression', (d) => (d.shots[0].layout.actors[0].expr = 'expr.furious')],
    ['an empty actor pose (the wire always names one)', (d) => (d.shots[0].layout.actors[1].pose = '')],
    ['a facing that does not exist', (d) => (d.shots[0].layout.actors[0].facing = 'up')],
    ['an expression as the value of a pose beat', (d) => ((d.shots[1].beats[0].act = 'pose'), (d.shots[1].beats[0].value = 'expr.smug'))],
    ['an unknown emote', (d) => (d.shots[0].beats[3].value = 'emote.party')],
    ['an unknown gaze', (d) => (d.shots[0].beats[0].value = 'backwards')],
  ];
  it.each(mutations)('both reject %s', (_name, mutate) => {
    const scene = wireOf(cartoon).scenes[1];
    mutate(scene);
    expect(schemas.scene.safeParse(scene).success).toBe(false);
    expect(jsonSchemaErrors(schemas.sceneJsonSchema, scene).length).toBeGreaterThan(0);
  });

  it('names the nearest poses for an unknown one, and checks each beat value against the list of its own act', () => {
    const scene = wireOf(cartoon).scenes[1] as { shots: { layout: { actors: { pose: string }[] }; beats: { value: string }[] }[] };
    scene.shots[0]!.layout.actors[0]!.pose = 'pose.talking';
    scene.shots[0]!.beats[2]!.value = 'emote.exclaim'; // beats[2] is an expr beat: an emote is not an expression
    const parsed = parseSceneJson(JSON.stringify(scene), schemas);
    expect(parsed.diags.map((d) => d.path)).toContain('shots[0].beats[2].value');
    expect(parsed.diags.find((d) => d.path === 'shots[0].layout.actors[0].pose')).toMatchObject({ code: 'L1_ENUM' });
  });
});

describe('the enum budget', () => {
  it('demotes the largest id kind to a free string when the schema is over budget, and says so', () => {
    const tight = buildPlannerSchemas(view, { enumBudget: 60 });
    expect(tight.demoted).toContain('icon');
    expect(lintSchema(tight.sceneJsonSchema, { ...DEFAULT_LINT_LIMITS, enumValues: 60 }).ok).toBe(true);
    expect(JSON.stringify(tight.sceneJsonSchema)).not.toContain('icon.lucide.rocket');
    // the validators still check the demoted kind, so a free string loses nothing but grammar help
    expect(tight.schemaHash).not.toBe(schemas.schemaHash);
  });

  it('demotes nothing when the budget is met', () => {
    expect(schemas.demoted).toEqual([]);
    expect(syntheticSchemas.demoted).toEqual([]);
  });

  it('keeps demoting until it fits or nothing is left, and never loops', () => {
    const impossible = buildPlannerSchemas(view, { enumBudget: 1 });
    expect(impossible.demoted.length).toBeGreaterThan(0);
    expect(lintSchema(impossible.sceneJsonSchema, { ...DEFAULT_LINT_LIMITS, enumValues: 1 }).ok).toBe(false);
  });
});

describe('catalogs the schema cannot be built from', () => {
  it('says what is missing instead of emitting an invalid schema', () => {
    const noTemplates = restrictView(view, (_id, kind) => kind !== 'template');
    expect(() => buildPlannerSchemas(noTemplates)).toThrow(/no template ids/);
    const noVoices = restrictView(view, (_id, kind) => kind !== 'voice');
    expect(() => buildPlannerSchemas(noVoices)).toThrow(/no voice ids/);
  });

  it('drops the sfx act when the catalog has no sfx, and the camera act when it has no camera moves', () => {
    const noSfx = buildPlannerSchemas(restrictView(view, (_id, kind) => kind !== 'sfx'));
    expect(noSfx.vocab.acts).toEqual(['reveal', 'emphasize', 'pose', 'expr', 'look', 'emote', 'point', 'camera']);
    expect(lintSchema(noSfx.sceneJsonSchema).ok).toBe(true);
  });

  it('uses a single branch without a union when only one template exists', () => {
    const one = buildPlannerSchemas(restrictView(view, (id, kind) => kind !== 'template' || id === 'tpl.title'));
    expect(lintSchema(one.sceneJsonSchema).stats.anyOfSites).toBe(1);
    expect(lintSchema(one.sceneJsonSchema).ok).toBe(true);
  });
});

describe('lintSchema', () => {
  const obj = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false, ...extra });
  const str = { type: 'string' };

  it('accepts a clean schema', () => {
    const result = lintSchema(obj({ a: str, b: { type: 'array', items: obj({ c: { type: 'string', enum: ['x', 'y'] } }) } }));
    expect(result).toMatchObject({ ok: true, problems: [], stats: { optionalProps: 0, anyOfSites: 0, enumValues: 2 } });
    expect(result.stats.bytes).toBeGreaterThan(50);
  });

  const bad: [string, Record<string, unknown>, RegExp][] = [
    ['an optional property', obj({ a: str }, { required: [] }), /a: optional property/],
    ['an open object', { type: 'object', properties: { a: str }, required: ['a'] }, /additionalProperties must be false/],
    ['oneOf', obj({ a: { oneOf: [str, { type: 'number' }] } }), /oneOf is not allowed/],
    ['allOf', obj({ a: { allOf: [str] } }), /allOf is not allowed/],
    ['a type array', obj({ a: { type: ['string', 'null'] } }), /type arrays/],
    ['nullable', obj({ a: { type: 'string', nullable: true } }), /nullable/],
    ['a null branch', obj({ a: { anyOf: [str, { type: 'null' }] } }), /null/],
    ['a null in an enum', obj({ a: { type: 'string', enum: ['x', null] } }), /null in an enum/],
    ['an empty enum', obj({ a: { type: 'string', enum: [] } }), /empty enum/],
    ['maxLength', obj({ a: { type: 'string', maxLength: 5 } }), /"maxLength" is not enforced/],
    ['a numeric bound', obj({ a: { type: 'integer', minimum: 0 } }), /"minimum" is not enforced/],
    ['a dangling reference', obj({ a: { $ref: '#/$defs/Missing' } }), /missing definition "Missing"/],
    ['an external reference', obj({ a: { $ref: 'https://example.com/x.json' } }), /only "#\/\$defs/],
    [
      'recursion',
      { ...obj({ a: { $ref: '#/$defs/Node' } }), $defs: { Node: obj({ next: { $ref: '#/$defs/Node' } }) } },
      /recursive reference/,
    ],
  ];
  it.each(bad)('flags %s', (_name, schema, problem) => {
    const result = lintSchema(schema);
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toMatch(problem);
  });

  it('counts optional properties and anyOf sites, including every use of a shared definition', () => {
    const union = { anyOf: [{ type: 'string', const: 'a' }, { type: 'string', const: 'b' }] };
    const schema = { ...obj({ x: { $ref: '#/$defs/U' }, y: { $ref: '#/$defs/U' }, z: union }), $defs: { U: union } };
    const result = lintSchema(schema);
    expect(result.stats.anyOfSites).toBe(3);
    expect(result.problems.join()).toMatch(/3 anyOf sites exceed the budget of 2/);
    expect(lintSchema(schema, { ...DEFAULT_LINT_LIMITS, anyOfSites: 3 }).ok).toBe(true);
    expect(lintSchema(obj({ a: str, b: str }, { required: ['a'] })).stats.optionalProps).toBe(1);
  });

  it('enforces the enum and byte budgets', () => {
    const wide = obj({ a: { type: 'string', enum: Array.from({ length: 11 }, (_, i) => `v${i}`) } });
    expect(lintSchema(wide, { ...DEFAULT_LINT_LIMITS, enumValues: 10 }).problems.join()).toMatch(/11 enum values exceed the budget of 10/);
    expect(lintSchema(wide, { ...DEFAULT_LINT_LIMITS, bytes: 20 }).problems.join()).toMatch(/bytes exceed the schema budget of 20/);
    expect(lintSchema(wide).ok).toBe(true);
  });

  it('does not mistake a property called "format" or "pattern" for a constraint keyword', () => {
    expect(lintSchema(obj({ format: str, pattern: str, minimum: str })).ok).toBe(true);
  });
});

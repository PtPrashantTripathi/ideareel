// Wire schemas generated from the catalog: what the model may write (ScriptWire for the script stage, SceneBodyWire for staging).
// One zod tree per wire object does two jobs: it validates the parsed response, and z.toJSONSchema turns it into the JSON Schema
// that goes in output_config.format. The budget rules (docs/design/01 "Schema budget"): every property required (sentinels
// instead of optionals), exactly two anyOf sites (the Layout union and the Beat union, both only in the scene schema), shared
// per-kind enums as $defs, additionalProperties:false everywhere, no recursion, no constraint keywords structured outputs cannot
// enforce (limits live in the validators and the digest).
import type { CatalogView } from '@ideareel/catalog';
import { ANCHOR_IDS } from '@ideareel/contracts';
import { hashOf } from '@ideareel/contracts/node';
import { z } from 'zod';
import { ACT_FIELDS, CAST_ROLES, ENERGIES, ENUM_BUDGET, FACINGS, HOLD_VALUES, LOOK_VALUES, PAUSE_VALUES, SCENE_KINDS, STYLE_NAMES, SYNCS, type ActName, type ValueAct } from './constants.ts';
import { buildDigest } from './digest.ts';
import { KIND_LABEL, sceneIdPaths, scriptIdPaths } from './kinds.ts';
import { lintSchema } from './lint.ts';
import type { IdKind, PlannerSchemas, SceneBodyWire, ScriptWire, TemplateSpec, Vocab } from './types.ts';
import { buildTemplateSpecs, buildVocab } from './vocab.ts';
import { isRecord } from './util.ts';

type Meta = { id?: string; description?: string };

/**
 * Kinds that may be demoted from an enum to a free string when the schemas outgrow the enum budget. Icons go first (the design's ladder:
 * the list grows to about a hundred, and the validators resolve ids anyway), then the largest of the rest.
 */
const DEMOTABLE: readonly IdKind[] = ['icon', 'sfx', 'background', 'camera', 'voice', 'template', 'target'];

function vocabSize(kind: IdKind, vocab: Vocab): number {
  switch (kind) {
    case 'target':
      return vocab.target.length * 2 + 1; // TargetId and FocusId (targets + full)
    case 'icon':
    case 'sfx':
    case 'background':
    case 'camera':
    case 'voice':
    case 'template':
      return vocab[kind].length;
    default:
      return 0;
  }
}

/** The next kind to demote: icons while they are still an enum, then whichever remaining kind saves the most. */
function nextDemotion(demoted: ReadonlySet<IdKind>, vocab: Vocab): IdKind | undefined {
  const left = DEMOTABLE.filter((kind) => !demoted.has(kind) && vocabSize(kind, vocab) > 1);
  if (left.includes('icon')) return 'icon';
  return left.sort((a, b) => vocabSize(b, vocab) - vocabSize(a, vocab))[0];
}

interface Built {
  scriptZod: z.ZodType;
  sceneZod: z.ZodType;
  scriptJson: Record<string, unknown>;
  sceneJson: Record<string, unknown>;
}

// ---------------------------------------------------------------- JSON Schema post-processing

/** Constraint keywords that structured outputs reject or ignore; zod adds some of them on its own (z.int() carries safe-integer bounds). */
const STRIPPED = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'pattern', 'format', 'maxItems', 'uniqueItems'];

/**
 * Makes zod's output API-safe, the way the SDK's own transform does: oneOf becomes anyOf (zod emits discriminated unions as oneOf),
 * unsupported constraint keywords are dropped, minItems keeps only 0 and 1. Walks schema positions only, so a property that happens
 * to be called "format" or "pattern" is never touched.
 */
function tidy(node: unknown): void {
  if (!isRecord(node)) return;
  if (node.oneOf !== undefined) {
    node.anyOf = node.oneOf;
    delete node.oneOf;
  }
  for (const keyword of STRIPPED) delete node[keyword];
  if (typeof node.minItems === 'number' && node.minItems > 1) delete node.minItems;
  if (isRecord(node.properties)) for (const child of Object.values(node.properties)) tidy(child);
  if (isRecord(node.$defs)) for (const child of Object.values(node.$defs)) tidy(child);
  tidy(node.items);
  if (Array.isArray(node.anyOf)) node.anyOf.forEach(tidy);
}

function toJson(schema: z.ZodType, registry: z.core.$ZodRegistry<Meta>): Record<string, unknown> {
  const raw = z.toJSONSchema(schema, { target: 'draft-2020-12', reused: 'ref', io: 'output', metadata: registry as z.core.$ZodRegistry<Record<string, unknown>> });
  const plain = JSON.parse(JSON.stringify(raw)) as Record<string, unknown>; // drops zod's non-enumerable "~standard" and gives plain objects (canonical JSON needs them)
  tidy(plain);
  return plain;
}

// ---------------------------------------------------------------- the zod trees

function build(specs: Readonly<Record<string, TemplateSpec>>, vocab: Vocab, demoted: ReadonlySet<IdKind>): Built {
  const registry = z.registry<Meta>();
  const named = <T extends z.ZodType>(schema: T, meta: Meta): T => {
    registry.add(schema, meta);
    return schema;
  };

  /**
   * One shared instance per id kind, created on first use: a per-kind enum registered under a $defs name, or a free string when the
   * kind was demoted. Reusing the instance is what makes zod emit one $defs entry and $refs; a kind the catalog lacks only throws when
   * something actually needs it.
   */
  const memo = new Map<string, z.ZodType>();
  const idEnum = (kind: IdKind, name: string, values: readonly string[]): z.ZodType => {
    const cached = memo.get(name);
    if (cached) return cached;
    let schema: z.ZodType;
    if (demoted.has(kind)) schema = named(z.string(), { description: `${KIND_LABEL[kind]} id from the catalog digest` });
    else if (values.length === 0) throw new Error(`planner: the catalog has no ${KIND_LABEL[kind]} ids, so the wire schema cannot offer one`);
    else schema = named(z.enum(values as [string, ...string[]]), { id: name });
    memo.set(name, schema);
    return schema;
  };
  const cameraId = (): z.ZodType => idEnum('camera', 'CameraId', vocab.camera);

  const pause = named(z.literal([...PAUSE_VALUES]), { id: 'PauseMs' });

  // ---------------------------------------------------------------- script stage (no unions at all)
  // object schemas that sit inside a min(1) array get an explicit $defs name: zod's min() clones the array, so the element would be
  // extracted anyway, and a readable name beats "__schema0"
  const scriptCast = named(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      role: z.enum(CAST_ROLES),
      char: idEnum('character', 'CharId', [...vocab.character, 'none']),
      variant: z.string(),
      voice: idEnum('voice', 'VoiceId', vocab.voice),
    }),
    { id: 'CastMember' },
  );
  const scriptLine = named(
    z.strictObject({
      speaker: z.string(),
      text: named(z.string(), { description: 'Narration for the ear, no markers.' }),
      pause_after_ms: pause,
    }),
    { id: 'ScriptLine' },
  );
  const scriptScene = named(
    z.strictObject({
      kind: z.enum(SCENE_KINDS),
      takeaway: z.string(),
      bg: idEnum('background', 'BgId', vocab.background),
      energy: z.enum(ENERGIES),
      lead_template: idEnum('template', 'TemplateId', vocab.template),
      transition_in: idEnum('transition', 'TransitionId', vocab.transition),
      word_target: named(z.int(), { description: 'Spoken words this scene should have.' }),
      visual_idea: named(z.string(), { description: 'One sentence, at most 160 characters.' }),
      lines: named(z.array(scriptLine).min(1), { description: '2-4 lines.' }),
    }),
    { id: 'ScriptScene' },
  );
  const script = z.strictObject({
    title: z.string(),
    logline: z.string(),
    style: z.enum(STYLE_NAMES),
    music_mood: idEnum('mood', 'MoodId', vocab.mood),
    palette: idEnum('palette', 'PaletteId', vocab.palette),
    cast: z.array(scriptCast).min(1),
    scenes: z.array(scriptScene).min(1),
  });

  // ---------------------------------------------------------------- staging stage (two unions: Layout and Beat)
  const target = idEnum('target', 'TargetId', vocab.target);
  const focus = idEnum('target', 'FocusId', [...vocab.target, 'full']);
  const icon = idEnum('icon', 'IconId', vocab.icon);
  const anchor = named(z.enum(ANCHOR_IDS), { id: 'AnchorId' });
  const sync = named(z.enum(SYNCS), { id: 'SyncId' });

  // what a character can do is a closed list per field, shared by the actors' base pose and expression and by the beats that change them;
  // a catalog without characters has nothing to list, and then the fields stay free strings
  const closed = (name: string, values: readonly string[]): z.ZodType => (values.length === 0 ? z.string() : named(z.enum(values as [string, ...string[]]), { id: name }));
  const poseId = closed('PoseId', vocab.pose);
  const exprId = closed('ExprId', vocab.expr);
  const valueOf: Record<ValueAct, z.ZodType> = { pose: poseId, expr: exprId, emote: closed('EmoteId', vocab.emote), look: named(z.enum(LOOK_VALUES), { id: 'LookId' }) };
  const actor = z.strictObject({ who: z.string(), slot: z.string(), pose: poseId, expr: exprId, facing: z.enum(FACINGS) });
  const prop = z.strictObject({ ref: z.string(), slot: z.string(), held_by: z.string() });

  const layoutBranch = (spec: TemplateSpec): z.ZodType => {
    const slots: Record<string, z.ZodType> = {};
    for (const slot of spec.slots) {
      slots[slot.key] = slot.kind === 'text' ? z.string() : z.array(z.strictObject(slot.icon ? { text: z.string(), icon } : { text: z.string() }));
    }
    const shape: Record<string, z.ZodType> = { template: z.literal(spec.id) };
    if (spec.slots.length > 0) shape.slots = z.strictObject(slots);
    if (spec.talkingHead) {
      shape.actors = z.array(actor);
      shape.props = z.array(prop);
    }
    return z.strictObject(shape);
  };

  const emphasis = vocab.emphasis.length === 0 ? z.string() : named(z.enum(vocab.emphasis as [string, ...string[]]), { id: 'EmphasisId' });
  const beatBranch = (act: ActName): z.ZodType => {
    const fields: Record<string, z.ZodType> = { at: anchor, sync, act: z.literal(act) };
    for (const field of ACT_FIELDS[act]) {
      if (field === 'target') fields.target = target;
      else if (field === 'style') fields.style = emphasis;
      else if (field === 'ref') fields.ref = idEnum('sfx', 'SfxId', vocab.sfx);
      else if (field === 'move') fields.move = cameraId();
      else if (field === 'focus') fields.focus = focus;
      else if (field === 'value') fields.value = valueOf[act as ValueAct];
      else fields[field] = z.string(); // who: cast ids are whatever the script's cast declares
    }
    return z.strictObject(fields);
  };

  /** A discriminated union, or the lone branch when there is only one (a one-entry anyOf is a wasted site). */
  const union = (discriminator: string, branches: z.ZodType[]): z.ZodType =>
    branches.length === 1 ? (branches[0] as z.ZodType) : z.discriminatedUnion(discriminator, branches as unknown as [z.ZodObject, z.ZodObject, ...z.ZodObject[]]);

  if (vocab.template.length === 0) throw new Error('planner: the catalog has no templates, so the wire schema cannot offer a layout');
  if (vocab.acts.length === 0) throw new Error('planner: no template supports a beat act the contracts know, so the wire schema cannot offer a beat');
  const layout = union('template', vocab.template.map((id) => layoutBranch(specs[id] as TemplateSpec)));
  const beat = union('act', vocab.acts.map((act) => beatBranch(act as ActName)));

  const sceneLine = z.strictObject({
    speaker: z.string(),
    text: named(z.string(), { description: 'The script line verbatim; put {#a1}..{#a8} immediately before the word a visual should hit.' }),
    pause_after_ms: pause,
  });
  const shot = named(
    z.strictObject({
      layout,
      camera: z.strictObject({ move: cameraId(), focus }),
      lines: z.array(sceneLine),
      beats: named(z.array(beat), { description: '1-8 beats; a shot with lines needs one tied to a spoken word (a1..a8).' }),
      hold_ms: named(z.literal([...HOLD_VALUES]), { description: 'Minimum shot length in ms; at least 1000 when the shot has no lines.' }),
    }),
    { id: 'Shot' },
  );
  const scene = z.strictObject({ shots: named(z.array(shot).min(1), { description: '1-4 shots.' }) });

  return { scriptZod: script, sceneZod: scene, scriptJson: toJson(script, registry), sceneJson: toJson(scene, registry) };
}

// ---------------------------------------------------------------- public

/**
 * The wire schemas, JSON Schemas, hashes, digest and template specs for one catalog. Pure and deterministic: the same catalog
 * yields byte-identical schemas, so `schemaHash` and `digestHash` are cache keys. When the schemas outgrow `enumBudget` the largest
 * demotable id kind becomes a free string (the validators still check it) until they fit; `demoted` lists what was demoted.
 */
export function buildPlannerSchemas(view: CatalogView, options: { enumBudget?: number } = {}): PlannerSchemas {
  const specs = buildTemplateSpecs(view);
  const vocab = buildVocab(view, specs);
  const budget = options.enumBudget ?? ENUM_BUDGET;
  const demoted = new Set<IdKind>();

  let built = build(specs, vocab, demoted);
  const enumValues = (b: Built): number => Math.max(lintSchema(b.scriptJson).stats.enumValues, lintSchema(b.sceneJson).stats.enumValues);
  while (enumValues(built) > budget) {
    const next = nextDemotion(demoted, vocab);
    if (next === undefined) break; // nothing left to demote: lintSchema reports the overrun
    demoted.add(next);
    built = build(specs, vocab, demoted);
  }

  const digest = buildDigest(view, vocab, specs);
  return {
    script: built.scriptZod as unknown as z.ZodType<ScriptWire>,
    scene: built.sceneZod as unknown as z.ZodType<SceneBodyWire>,
    scriptJsonSchema: built.scriptJson,
    sceneJsonSchema: built.sceneJson,
    schemaHash: hashOf({ script: built.scriptJson, scene: built.sceneJson }),
    digestHash: hashOf(digest),
    digest,
    templateSpecs: specs,
    vocab,
    idPaths: { script: scriptIdPaths(), scene: sceneIdPaths(Object.values(specs)) },
    demoted: [...demoted],
  };
}


import { z } from 'zod';

// Catalog manifests. Hand-authored YAML under packages/catalog/assets/, validated here. Node-safe: no React, no Remotion.
// Every asset records where it came from and under which license; the build fails on anything not on the allow-list (license.ts).
// Fields follow docs/design/04-integration.md ("Catalog") and docs/design/03-renderer-catalog-characters.md.

/** Dotted lowercase ids, max 48 chars: tpl.bullets, icon.lucide.rocket, voice.narrator_f ... */
export const IdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9._]*$/, 'ids are dotted lowercase [a-z0-9._]')
  .max(48);

export const KINDS = ['template', 'background', 'transition', 'camera', 'icon', 'voice', 'music', 'sfx', 'palette', 'font', 'character', 'prop'] as const;
export type Kind = (typeof KINDS)[number];

const FileRef = z.object({ path: z.string().min(1), sha256: z.string().optional() });

export const ManifestBaseSchema = z.object({
  id: IdSchema,
  kind: z.enum(KINDS),
  schemaVersion: z.literal(1),
  version: z.string().min(1),
  tags: z.array(z.string()),
  description_for_llm: z.string().min(1),
  use_when: z.string().optional(),
  avoid_when: z.string().optional(),
  /** SPDX id, or LicenseRef-ideareel-original / LicenseRef-user-supplied. Checked against the allow-list. */
  license: z.string().min(1),
  licenseUrl: z.string().optional(),
  /** "original" for assets authored in this repo, otherwise the URL they came from. */
  source: z.string().min(1),
  author: z.string().min(1),
  attribution_required: z.boolean(),
  attribution_text: z.string().optional(),
  redistributable: z.boolean(),
  files: z.array(FileRef).default([]),
});
export type ManifestBase = z.infer<typeof ManifestBaseSchema>;

// ---------------------------------------------------------------- templates

const TextSlot = z.object({
  kind: z.literal('text'),
  role: z.enum(['title', 'subtitle', 'body', 'label', 'headline', 'cta']),
  maxChars: z.number().int().positive(),
  maxLines: z.number().int().positive(),
  optional: z.boolean().default(false),
});
const ItemsSlot = z.object({
  kind: z.literal('items'),
  /** Ordinal stem: items become item1..itemN (text slots and beat targets). */
  ordinal: z.string().regex(/^[a-z][a-z0-9_]*$/),
  min: z.number().int().positive(),
  max: z.number().int().positive(),
  itemMaxChars: z.number().int().positive(),
  itemMaxLines: z.number().int().positive(),
  /** Each item carries an icon id (icon.*). */
  icon: z.boolean(),
});
export const SlotSpecSchema = z.discriminatedUnion('kind', [TextSlot, ItemsSlot]);
export type SlotSpec = z.infer<typeof SlotSpecSchema>;

export const TemplateTimingSchema = z.object({
  /** frames between the shot start and the first spoken word */
  leadIn: z.number().int().nonnegative(),
  /** minimum shot length in frames */
  min: z.number().int().positive(),
  /** frames the shot holds after the last spoken word */
  tail: z.number().int().nonnegative(),
  /** frames the shot holds after the last beat */
  beatTail: z.number().int().nonnegative(),
});
export type TemplateTiming = z.infer<typeof TemplateTimingSchema>;

/** Where characters may stand in a template that has a stage: named slots (left, right, host ...) and how many actors it takes. */
export const ActorSlotsSchema = z.object({
  slots: z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)).min(1),
  min: z.number().int().nonnegative(),
  max: z.number().int().positive(),
});
export type ActorSlots = z.infer<typeof ActorSlotsSchema>;

export const TemplateManifestSchema = ManifestBaseSchema.extend({
  kind: z.literal('template'),
  family: z.enum(['explainer', 'character']),
  talkingHead: z.boolean(),
  usesBackground: z.boolean(),
  /** Planner variety rule: do not reuse this template within N scenes. */
  avoidRepeatWithin: z.number().int().nonnegative(),
  slots: z.record(z.string(), SlotSpecSchema),
  /** Present on templates that put characters on stage (talkingHead). */
  actors: ActorSlotsSchema.optional(),
  /** Legal beat targets (1-based ordinal names like item2). */
  beatTargets: z.array(z.string()),
  /** Beat acts this template supports. */
  acts: z.array(z.string()),
  timing: TemplateTimingSchema,
});
export type TemplateManifest = z.infer<typeof TemplateManifestSchema>;

// ---------------------------------------------------------------- other kinds

export const TransitionManifestSchema = ManifestBaseSchema.extend({
  kind: z.literal('transition'),
  /** 0 = hard cut (tr.cut). Otherwise within tokens.transitions.minFrames..maxFrames. */
  frames: z.number().int().nonnegative(),
  /** Remotion presentation implementing it; null for cut. */
  presentation: z.enum(['fade', 'slide', 'wipe']).nullable(),
});
export type TransitionManifest = z.infer<typeof TransitionManifestSchema>;

export const CameraManifestSchema = ManifestBaseSchema.extend({
  kind: z.literal('camera'),
  /** Total scale change across the shot, e.g. 0.03 = 3% drift. */
  zoom: z.number(),
  /** Horizontal pan across the shot as a fraction of the frame width. */
  pan: z.number(),
});
export type CameraManifest = z.infer<typeof CameraManifestSchema>;

export const BackgroundManifestSchema = ManifestBaseSchema.extend({
  kind: z.literal('background'),
  /** Parallax layer factors (0.2-0.6 of camera speed). */
  layers: z.array(z.object({ id: z.string(), parallax: z.number() })),
  /** A busy background asks templates to draw their text on a card. */
  busy: z.boolean(),
});
export type BackgroundManifest = z.infer<typeof BackgroundManifestSchema>;

export const IconManifestSchema = ManifestBaseSchema.extend({
  kind: z.literal('icon'),
  /** SVG file relative to the catalog assets directory. */
  svg: z.string(),
});
export type IconManifest = z.infer<typeof IconManifestSchema>;

export const VoiceManifestSchema = ManifestBaseSchema.extend({
  kind: z.literal('voice'),
  kokoro: z.object({ voice: z.string(), speed: z.number().positive() }).optional(),
  say: z.object({ voice: z.string(), rate: z.number().int().positive() }).optional(),
  gainDb: z.number(),
});
export type VoiceManifest = z.infer<typeof VoiceManifestSchema>;

export const MOODS = ['calm', 'upbeat', 'curious', 'dramatic', 'playful'] as const;
export const MoodSchema = z.enum(MOODS);
export type Mood = z.infer<typeof MoodSchema>;

export const MusicManifestSchema = ManifestBaseSchema.extend({
  kind: z.literal('music'),
  mood: MoodSchema,
  /** Generator name in scripts/gen-audio.ts (procedural) or null for a user-supplied file. */
  generator: z.string().nullable(),
  /** Output file under packages/catalog/generated/ (procedural) relative to the generated dir. */
  file: z.string(),
  loopSeconds: z.number().positive(),
});
export type MusicManifest = z.infer<typeof MusicManifestSchema>;

export const SfxManifestSchema = ManifestBaseSchema.extend({
  kind: z.literal('sfx'),
  generator: z.string().nullable(),
  file: z.string(),
  /** Milliseconds from the file start to the audible onset; cues are placed so the onset hits the beat frame. */
  onsetMs: z.number().nonnegative(),
});
export type SfxManifest = z.infer<typeof SfxManifestSchema>;

export const FontManifestSchema = ManifestBaseSchema.extend({
  kind: z.literal('font'),
  family: z.string(),
  /** npm package that ships the font files (installed by the renderer package). */
  npm: z.string(),
  weights: z.array(z.number().int()),
});
export type FontManifest = z.infer<typeof FontManifestSchema>;

/** A hand-drawn stick-figure character. Appearance is data the renderer's rig reads; poses, expressions and emotes are the closed vocabularies the planner may use. */
export const CharacterManifestSchema = ManifestBaseSchema.extend({
  kind: z.literal('character'),
  rig: z.literal('stick'),
  /** variant id -> look. 'default' must exist. */
  variants: z.record(z.string(), z.object({ shades: z.boolean() })),
  poses: z.array(z.string()).min(1),
  expressions: z.array(z.string()).min(1),
  emotes: z.array(z.string()),
});
export type CharacterManifest = z.infer<typeof CharacterManifestSchema>;

export const AnyManifestSchema = z.discriminatedUnion('kind', [
  TemplateManifestSchema,
  CharacterManifestSchema,
  TransitionManifestSchema,
  CameraManifestSchema,
  BackgroundManifestSchema,
  IconManifestSchema,
  VoiceManifestSchema,
  MusicManifestSchema,
  SfxManifestSchema,
  FontManifestSchema,
]);
export type AnyManifest = z.infer<typeof AnyManifestSchema>;

// ---------------------------------------------------------------- beat actions (assets/beat_actions.yaml)

export const BeatActSchema = z.object({
  act: z.string(),
  /** What the beat points at: a layout slot/ordinal, an actor, or nothing. */
  targetKind: z.enum(['slot', 'actor', 'none']),
  /** Allowed values for the beat's value/style field, when it has one. */
  valueEnum: z.array(z.string()).optional(),
  /** Frames the visual fires BEFORE the anchored word (sync: lead). Applied exactly once, by the compiler. */
  leadFrames: z.number().int().nonnegative(),
  defaultFrames: z.number().int().nonnegative(),
  spring: z.string().optional(),
  defaultSfx: z.string().optional(),
});
export type BeatAct = z.infer<typeof BeatActSchema>;
export const BeatActionsFileSchema = z.object({ schemaVersion: z.literal(1), acts: z.array(BeatActSchema) });

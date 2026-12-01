import { z } from 'zod';
import { ANCHOR_IDS } from '../common.ts';

// STORYBOARD 'ideareel.storyboard/1' - authored by Claude (and by hand), renderer-agnostic:
// no pixels, no authored durations (only hints), catalog ids only, named stage slots.
//
// SKELETON (M0): ids are validated by shape only, and `layout` is a loose object. In M1 the
// catalog generates (a) per-kind id enums and (b) the discriminated Layout union (one branch per
// template) that replaces LayoutSchema here. LLM wire rules the generated schema must follow:
// every field required (sentinels '' | [] | 0 | 'none' instead of optional/null), unions only at
// Layout and Beat, no recursion, additionalProperties:false, Node assigns scene/shot/line ids.

/** Asset ids are dotted lowercase [a-z0-9._], max 48 chars: char.alex, prop.laptop, icon.lucide.rocket, tpl.bullets ... */
export const AssetIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9._]*$/, 'asset ids are dotted lowercase [a-z0-9._]')
  .max(48);
export const CastIdSchema = z.string().regex(/^[a-z][a-z0-9_]{0,11}$/, 'cast ids are [a-z][a-z0-9_]{0,11}');
export const AnchorIdSchema = z.enum(ANCHOR_IDS);
export const SyncSchema = z.enum(['lead', 'on', 'after']);
/** Closed, catalog-generated enum in M1 (title, item1..5, bar1..6, host, left, right ...). */
export const TargetIdSchema = z.string().min(1);

export const PauseMsSchema = z.union([z.literal(0), z.literal(250), z.literal(500), z.literal(800), z.literal(1200)]);
export const HoldMsSchema = z.union([z.literal(0), z.literal(1000), z.literal(2000), z.literal(3000)]);

export const CastSchema = z.object({
  id: CastIdSchema,
  name: z.string(),
  role: z.enum(['narrator', 'actor']),
  char: z.union([AssetIdSchema, z.literal('none')]),
  variant: z.string(),
  voice: AssetIdSchema,
});

export const LineSchema = z.object({
  id: z.string(),
  speaker: CastIdSchema,
  /** Captions AND TTS source (<= 220 chars). May contain inline {#a1}..{#a8} anchor markers. Write for the ear. */
  text: z.string().max(220),
  pause_after_ms: PauseMsSchema,
});

const beatBase = { at: AnchorIdSchema, sync: SyncSchema };
export const BeatSchema = z.discriminatedUnion('act', [
  z.object({ ...beatBase, act: z.literal('reveal'), target: TargetIdSchema }),
  z.object({
    ...beatBase,
    act: z.literal('emphasize'),
    target: TargetIdSchema,
    /** Validated against the catalog's beat_actions.yaml valueEnum (pulse | underline | highlight | shake), not hard-coded here. */
    style: z.string().min(1),
  }),
  z.object({ ...beatBase, act: z.literal('pose'), who: CastIdSchema, value: z.string() }),
  z.object({ ...beatBase, act: z.literal('expr'), who: CastIdSchema, value: z.string() }),
  z.object({ ...beatBase, act: z.literal('look'), who: CastIdSchema, value: z.string() }),
  z.object({ ...beatBase, act: z.literal('emote'), who: CastIdSchema, value: z.string() }),
  z.object({ ...beatBase, act: z.literal('point'), who: CastIdSchema, target: TargetIdSchema }),
  z.object({ ...beatBase, act: z.literal('sfx'), ref: AssetIdSchema }),
  z.object({ ...beatBase, act: z.literal('camera'), move: AssetIdSchema, focus: z.string() }),
]);

/** Placeholder until the catalog generates the per-template discriminated union. */
export const LayoutSchema = z.looseObject({ template: AssetIdSchema });

export const CameraSchema = z.object({ move: AssetIdSchema, focus: z.string() });

export const ShotSchema = z.object({
  id: z.string(),
  layout: LayoutSchema,
  camera: CameraSchema,
  lines: z.array(LineSchema),
  beats: z.array(BeatSchema),
  /** Minimum shot length in ms; 0 = as long as the speech needs. */
  hold_ms: HoldMsSchema,
});

export const SceneKindSchema = z.enum(['hook', 'explain', 'data', 'story', 'dialogue', 'recap', 'outro']);

export const SceneSchema = z.object({
  id: z.string(),
  kind: SceneKindSchema,
  takeaway: z.string(),
  bg: AssetIdSchema,
  energy: z.enum(['low', 'mid', 'high']),
  /** Transitions exist only at scene boundaries; tr.cut is allowed. */
  transition_in: AssetIdSchema,
  hint: z.object({ words: z.number().int().nonnegative(), seconds: z.number().nonnegative() }),
  locked: z.boolean(),
  /** sha256 of the canonical scene minus ids/hash; assigned by Node. */
  hash: z.string(),
  shots: z.array(ShotSchema).min(1),
});

export const StoryboardMetaSchema = z.object({
  title: z.string(),
  logline: z.string(),
  style: z.enum(['explainer', 'cartoon', 'mixed']),
  music_mood: z.string(),
  /** Caption look: 'plate' (default, a dark plate at the bottom) or 'pop' (big outlined words in the middle, a few at a time). */
  captions: z.enum(['plate', 'pop']).optional(),
  palette: AssetIdSchema,
  /** Original reporting or material the video is based on; credited in credits.txt (and should be linked in the video description). */
  sources: z.array(z.object({ title: z.string(), publisher: z.string(), author: z.string().optional(), date: z.string().optional(), url: z.string().url() })).optional(),
  idea: z.string(),
  ask: z.string(),
  target_seconds: z.number().positive(),
  provenance: z.object({
    promptVersion: z.string(),
    model: z.string(),
    effort: z.string(),
    catalogHash: z.string(),
    schemaHash: z.string(),
    costUsd: z.number().nonnegative(),
    createdAt: z.string(),
  }),
});

export const StoryboardSchema = z.object({
  schema: z.literal('ideareel.storyboard/1'),
  meta: StoryboardMetaSchema,
  cast: z.array(CastSchema).min(1),
  scenes: z.array(SceneSchema).min(1),
});

export type AssetId = z.infer<typeof AssetIdSchema>;
export type CastId = z.infer<typeof CastIdSchema>;
export type Sync = z.infer<typeof SyncSchema>;
export type Cast = z.infer<typeof CastSchema>;
export type Line = z.infer<typeof LineSchema>;
export type Beat = z.infer<typeof BeatSchema>;
export type Layout = z.infer<typeof LayoutSchema>;
export type Shot = z.infer<typeof ShotSchema>;
export type Scene = z.infer<typeof SceneSchema>;
export type Storyboard = z.infer<typeof StoryboardSchema>;

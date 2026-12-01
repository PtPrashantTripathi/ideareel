import { z } from 'zod';

// RESOLVED TIMELINE 'ideareel.timeline/1' - emitted by the pure timeline compiler after TTS.
// Absolute integer frames (30 fps) and samples (48 kHz, 1600 per frame). Identical frames for both
// formats; the only format-specific data is captions.cues. The Remotion composition is a dumb
// interpreter of this JSON: beat frames are FINAL (the compiler applied the visual lead exactly
// once), the interpreter does no lead math.
//
// SKELETON (M0): shapes follow docs/design; tightened when the compiler and renderer land in M1.
// Invariants (property-tested in @ideareel/compiler):
//   totalFrames = sum(scene.frames) - sum(transition frames)
//   scene i starts at sum(prior frames) - sum(transition frames up to i)
//   no narration inside a transition overlap window; recompiling is byte-identical.

const Frame = z.number().int().nonnegative();
const Id = z.string().min(1);

export const ShapeSchema = z.enum(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'X']);

export const ResolvedBeatSchema = z.object({
  frame: Frame,
  act: z.string(),
  target: z.string().optional(),
  who: z.string().optional(),
  value: z.string().optional(),
  style: z.string().optional(),
  ref: z.string().optional(),
  /** Where the frame came from: a word anchor, the shot edge, or synthesized (spread over the speech). */
  src: z.enum(['word', 'start', 'end', 'spread']),
  anchor: z.object({ line: Id, word: z.number().int().nonnegative() }).optional(),
});

export const ResolvedWordSchema = z.object({
  i: z.number().int().nonnegative(),
  text: z.string(),
  from: Frame,
  to: Frame,
  est: z.boolean().optional(),
});

export const ResolvedLineSchema = z.object({
  id: Id,
  cast: z.string(),
  text: z.string(),
  from: Frame,
  to: Frame,
  words: z.array(ResolvedWordSchema),
});

export const ResolvedActorSchema = z.object({
  ref: z.string(),
  slot: z.string(),
  view: z.literal('front'),
  facing: z.enum(['left', 'right']),
  pose: z.string(),
  expr: z.string(),
  look: z.string(),
});

export const ResolvedShotSchema = z.object({
  id: Id,
  from: Frame,
  frames: Frame,
  contentFrom: Frame,
  contentTo: Frame,
  template: z.string(),
  /** Flattened text slots: title, subtitle, item1..n ... */
  text: z.record(z.string(), z.string()),
  /** Template data (chart bars, big-number value, ...). */
  data: z.record(z.string(), z.unknown()),
  actors: z.array(ResolvedActorSchema),
  props: z.array(z.object({ ref: z.string(), slot: z.string(), heldBy: z.string().optional() })),
  camera: z.object({ move: z.string(), focus: z.string() }),
  lines: z.array(ResolvedLineSchema),
  beats: z.array(ResolvedBeatSchema),
});

export const ResolvedSceneSchema = z.object({
  id: Id,
  from: Frame,
  /** Includes the overlap tail of the following transition. */
  frames: Frame,
  bg: z.string(),
  transitionIn: z.object({ id: z.string(), frames: Frame }).optional(),
  shots: z.array(ResolvedShotSchema).min(1),
});

export const CaptionCueSchema = z.object({
  n: z.number().int().positive(),
  from: Frame,
  to: Frame,
  lines: z.array(z.string()),
  /** [first, last] caption-word index covered by the cue. */
  w: z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]),
  cast: z.string(),
});

export const AudioPlanSchema = z.object({
  /** totalFrames * 1600 */
  totalSamples: z.number().int().nonnegative(),
  /** WAV path (relative to the project work/public dir) played by Studio only; final renders are muted. */
  previewMix: z.string().optional(),
  narration: z.array(
    z.object({
      line: Id,
      cast: z.string(),
      file: z.string(),
      /** Sample offset; always divisible by 1600. */
      offset: z.number().int().nonnegative(),
      length: z.number().int().nonnegative(),
      gainDb: z.number(),
    }),
  ),
  music: z.array(
    z.object({
      asset: z.string(),
      file: z.string(),
      from: Frame,
      to: Frame,
      gainDb: z.number(),
      loop: z.enum(['none', 'seamless', 'xfade']),
      xfadeFrames: Frame,
      fadeInFrames: Frame,
      fadeOutFrames: Frame,
      duck: z.boolean(),
    }),
  ),
  /** Piecewise-linear duck envelope: [frame, dB <= 0]. */
  duck: z.array(z.tuple([Frame, z.number().max(0)])),
  sfx: z.array(z.object({ asset: z.string(), file: z.string(), offset: z.number().int().nonnegative(), gainDb: z.number(), src: z.string() })),
  /** The delivered target of the final file. The master WAV aims 0.6 dB lower on true peak (-2.1) so the AAC file lands below this. */
  master: z.object({ lufs: z.literal(-14), tp: z.literal(-1.5) }),
});

/** Measurements only; the planner decides which scenes to trim or expand. */
export const FitReportSchema = z.object({
  targetS: z.number().nonnegative(),
  actualS: z.number().nonnegative(),
  devPct: z.number(),
  status: z.enum(['ok', 'trim', 'expand', 'out_of_range']),
  scenes: z.array(z.object({ id: Id, frames: Frame, words: z.number().int().nonnegative(), voiceSeconds: z.number().nonnegative() })),
  wpsByVoice: z.record(z.string(), z.number()),
});

export const DiagSchema = z.object({
  level: z.enum(['info', 'warn', 'error']),
  code: z.string(),
  msg: z.string(),
  ref: z.string().optional(),
});

export const ResolvedTimelineSchema = z.object({
  schema: z.literal('ideareel.timeline/1'),
  /** sha256(storyboard, catalogHash, facts keys, config, compilerVersion) */
  key: z.string(),
  /** Key prefix; seeds idle/blink noise so renders are reproducible. */
  seed: z.string(),
  fps: z.literal(30),
  sr: z.literal(48000),
  totalFrames: Frame,
  meta: z.object({ title: z.string(), palette: z.string(), musicMood: z.string(), captions: z.enum(['plate', 'pop']).optional() }),
  cast: z.array(z.object({ id: z.string(), name: z.string(), char: z.string(), variant: z.string(), role: z.enum(['narrator', 'actor']) })),
  scenes: z.array(ResolvedSceneSchema).min(1),
  /** Per cast id: [frame, mouth shape] keys; hold until the next key; first key is [0, 'X']. Lead + smoothing already applied. */
  visemes: z.record(z.string(), z.array(z.tuple([Frame, ShapeSchema]))),
  captions: z.object({
    words: z.array(z.object({ i: z.number().int().nonnegative(), line: Id, text: z.string(), from: Frame, to: Frame })),
    cues: z.object({ landscape: z.array(CaptionCueSchema), portrait: z.array(CaptionCueSchema) }),
  }),
  audio: AudioPlanSchema,
  fit: FitReportSchema,
  diagnostics: z.array(DiagSchema),
});

export type Shape = z.infer<typeof ShapeSchema>;
export type ResolvedBeat = z.infer<typeof ResolvedBeatSchema>;
export type ResolvedLine = z.infer<typeof ResolvedLineSchema>;
export type ResolvedShot = z.infer<typeof ResolvedShotSchema>;
export type ResolvedScene = z.infer<typeof ResolvedSceneSchema>;
export type CaptionCue = z.infer<typeof CaptionCueSchema>;
export type AudioPlan = z.infer<typeof AudioPlanSchema>;
export type FitReport = z.infer<typeof FitReportSchema>;
export type ResolvedTimeline = z.infer<typeof ResolvedTimelineSchema>;

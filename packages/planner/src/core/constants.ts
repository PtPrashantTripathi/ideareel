// Planner constants: closed vocabularies that are NOT catalog data, and the numeric rules of docs/design/01-planner-storyboard.md
// (algorithms A-E). The catalog decides ids, per-template slot limits and spacing (avoidRepeatWithin); this file decides how the
// planner behaves around them. Nothing here names a catalog id.

// ---------------------------------------------------------------- closed vocabularies (shared by the wire schemas and the validators)

export const STYLE_NAMES = ['explainer', 'cartoon', 'mixed'] as const;
export const TONE_NAMES = ['neutral', 'funny', 'serious', 'simple'] as const;
export const SCENE_KINDS = ['hook', 'explain', 'data', 'story', 'dialogue', 'recap', 'outro'] as const;
export const ENERGIES = ['low', 'mid', 'high'] as const;
export const CAST_ROLES = ['narrator', 'actor'] as const;
export const SYNCS = ['lead', 'on', 'after'] as const;
export { FACING_VALUES as FACINGS, LOOK_VALUES } from '@ideareel/contracts';
/** pause_after_ms: the only values a line may carry (contracts' PauseMsSchema). */
export const PAUSE_VALUES = [0, 250, 500, 800, 1200] as const;
/** hold_ms: a minimum shot length (contracts' HoldMsSchema). */
export const HOLD_VALUES = [0, 1000, 2000, 3000] as const;

// ---------------------------------------------------------------- the beat acts the contracts know (docs/DECISIONS.md "Beat vocabulary")

/** Acts the contracts' BeatSchema can express, with the fields each one carries beyond `at` and `sync`. */
export const ACT_FIELDS = {
  reveal: ['target'],
  emphasize: ['target', 'style'],
  pose: ['who', 'value'],
  expr: ['who', 'value'],
  look: ['who', 'value'],
  emote: ['who', 'value'],
  point: ['who', 'target'],
  sfx: ['ref'],
  camera: ['move', 'focus'],
} as const;
export type ActName = keyof typeof ACT_FIELDS;
export const ACT_NAMES = Object.keys(ACT_FIELDS) as ActName[];
/** Beat acts whose `value` is a name from a closed list: the characters' vocabularies (pose, expr, emote) or the gaze targets (look). */
export const VALUE_ACTS = ['pose', 'expr', 'look', 'emote'] as const;
export type ValueAct = (typeof VALUE_ACTS)[number];

// ---------------------------------------------------------------- the brief (algorithms A and B)

export const MIN_SECONDS = 60;
export const MAX_SECONDS = 180;
export const DEFAULT_SECONDS = 90;
export const MIN_SCENES = 6;
export const MAX_SCENES = 18;
/** Words per minute per profile, before the first TTS run replaces them with a measured median. */
export const PROFILE_WPM = { explainer: 140, technical: 125, cartoon: 150 } as const;
/** Average spoken lines per scene and average pause after a line (seconds), per profile. */
export const PROFILE_LINES = {
  explainer: { perScene: 2.4, pauseS: 0.3 },
  technical: { perScene: 2.4, pauseS: 0.3 },
  cartoon: { perScene: 4, pauseS: 0.45 },
} as const;
/** Title and outro holds plus the fixed part of the overhead (seconds). */
export const FIXED_OVERHEAD_S = 3.5;
export const SCENE_OVERHEAD_S = 0.4;
/** Word targets the budget gives the first and last scene. */
export const HOOK_WORDS = 25;
export const OUTRO_WORDS = 20;
/** A measured speaking rate outside this range is a measurement accident (an empty or truncated line), not a voice. */
export const WPM_LIMITS = { min: 90, max: 220 } as const;

// ---------------------------------------------------------------- validator limits (algorithm D)

export const LINES_PER_SCENE = { min: 2, max: 4 } as const;
export const SHOTS_PER_SCENE = { min: 1, max: 4 } as const;
export const BEATS_PER_SHOT = { min: 1, max: 8 } as const;
/** Spoken words per shot: above `warn` the shot drags, above `error` it must be split. */
export const SHOT_WORDS = { warn: 22, error: 30 } as const;
export const SCENE_WORDS = { min: 12, max: 45 } as const;
/** A hook longer than this loses the viewer (a warning: the hook is a script property, not worth a repair call). */
export const HOOK_WORDS_MAX = 30;
export const SENTENCE_WORDS = { warn: 15, error: 20 } as const;
/** Total spoken words versus the budget: within `warn` is fine, beyond `error` is an error. */
export const TOTAL_WORDS_TOLERANCE = { warn: 0.08, error: 0.12 } as const;
export const WORD_TARGET_TOLERANCE = 0.2;
export const SCENE_COUNT_SLACK = 2;
export const SILENT_SHOT_MIN_HOLD_MS = 1000;
export const MAX_LINE_CHARS = 220;
export const MAX_VISUAL_IDEA_CHARS = 160;
/** One visual event per this many spoken words (the prompt rule "about 1 beat per 8 words"). */
export const WORDS_PER_BEAT = 8;
export const CAST_ID_PATTERN = /^[a-z][a-z0-9_]{0,11}$/;
/** Talking-head shots in a row: explainers 2, cartoons 3. */
export const TALKING_HEAD_RUN = { explainer: 2, cartoon: 3 } as const;
export const BG_RUN_MAX = 2;
export const CAMERA_RUN_MAX = 2;
/** Distinct backgrounds / camera moves a video must use, before scaling down to what the catalog offers. */
export const MIN_DISTINCT_BACKGROUNDS = 3;
export const MIN_DISTINCT_CAMERAS = 3;
/** Videos with at least this many scenes must show the distinct-background variety. */
export const VARIETY_MIN_SCENES = 6;
/** Template share cap before scaling: no template above 30% of the mid-video shots. */
export const TEMPLATE_SHARE_BASE = 0.3;
export const TEMPLATE_SHARE_MIN_SHOTS = 4;
export const MAX_NON_CUT_TRANSITIONS = 2;

// ---------------------------------------------------------------- schema budgets (docs/design/01 "Schema budget")

/** Optional properties allowed in a wire schema (structured outputs allow 24; we spend none). */
export const MAX_OPTIONAL_PROPS = 0;
/** anyOf sites allowed per schema: the Layout union and the Beat union (structured outputs allow 16 union parameters). */
export const MAX_ANYOF_SITES = 2;
/** Total enum values in one wire schema before the largest id kinds are demoted to free strings (design: provisional 400, spike S1). */
export const ENUM_BUDGET = 400;
/** Bytes of one wire schema JSON; the schema text costs input tokens on every call. */
export const SCHEMA_BYTE_BUDGET = 32 * 1024;
/** Digest tokens (characters / 3.2) allowed for the full digest. */
export const DIGEST_TOKEN_BUDGET = 10000;
/** Characters per token used for every token estimate in the planner. */
export const CHARS_PER_TOKEN = 3.2;
/** Closed vocabularies shown to the model in a repair prompt are cut to this many entries, nearest first. */
export const ALLOWED_LIMIT = 20;
/** Edit distance within which an unknown id may be snapped to its unique nearest neighbour. */
export const SNAP_DISTANCE = 2;
/** Bumped whenever the digest layout changes (it is part of the cached prompt prefix). */
export const DIGEST_VERSION = 2;

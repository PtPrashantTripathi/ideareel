// Shared vocabulary of the planner core (docs/design/m2-interfaces.md section 1): findings, the brief, and the wire types the
// MODEL produces. Wire types are written by hand (the zod schemas are generated from the catalog at run time, so TypeScript
// cannot infer them); the schema tests prove the two agree. Every wire field is required: sentinels ('' / [] / 0 / 'none')
// stand in for "absent", because structured outputs budget optional properties.
import type { Beat, Cast, Diag, Line, Shot, Storyboard } from '@ideareel/contracts';
import type { z } from 'zod';

// ---------------------------------------------------------------- findings

/** A validator or parser finding with enough structure to build a repair prompt. */
export interface PlannerDiag extends Diag {
  /**
   * JSON path of the finding. Scene findings (validateSceneBody, validatePlan) are relative to the scene ("shots[1].beats[2].at",
   * "bg"); script findings start at the script ("script.scenes[2].bg"). Absent for whole-video findings.
   */
  path?: string;
  /** Scene the finding belongs to as the Node-assigned id ("s3"); for script findings the scene's position-based id. */
  scene?: string;
  /** Closed vocabulary the model may choose from, nearest first, at most ALLOWED_LIMIT entries. */
  allowed?: string[];
}

// ---------------------------------------------------------------- the brief

export type StyleName = 'explainer' | 'cartoon' | 'mixed';
export type ToneName = 'neutral' | 'funny' | 'serious' | 'simple';

export interface WordBudget {
  profile: 'explainer' | 'technical' | 'cartoon';
  /** Words per minute: the profile default or the calibrated median. */
  wpm: number;
  /** clamp(round(T / 10), 6, 18) */
  sceneCount: number;
  lineCount: number;
  /** W = round((T - overhead) * wpm / 60) */
  words: number;
  /** word_target per scene: hook about 25, outro about 20, the rest even; sums to `words`. */
  perScene: number[];
}

export interface Brief {
  idea: string;
  /** The user's own words about length and style, or ''. */
  ask: string;
  /** Rounded to 5 s, clamped to [60, 180]. */
  targetSeconds: number;
  durationSource: 'flag' | 'explicit' | 'keyword' | 'default';
  /** The ask was outside 60-180 s (the CLI prints "minimum is 60 s"). */
  clamped: boolean;
  style: StyleName;
  styleSource: 'flag' | 'parsed' | 'default';
  tone: ToneName;
  budget: WordBudget;
}

/** Measured words per second per voice id (FitReport.wpsByVoice). */
export interface Calibration {
  wpsByVoice: Record<string, number>;
}

/** Exactly the shape of Storyboard.meta.provenance in @ideareel/contracts. */
export type Provenance = Storyboard['meta']['provenance'];

// ---------------------------------------------------------------- wire types (what the model writes)

export type PauseMs = Line['pause_after_ms'];
export type HoldMs = Shot['hold_ms'];

export interface WireLine {
  speaker: string;
  /** Script stage: plain narration. Staging stage: the same words with {#a1}..{#a8} markers. */
  text: string;
  pause_after_ms: PauseMs;
}

export interface ScriptSceneWire {
  kind: 'hook' | 'explain' | 'data' | 'story' | 'dialogue' | 'recap' | 'outro';
  takeaway: string;
  bg: string;
  energy: 'low' | 'mid' | 'high';
  lead_template: string;
  transition_in: string;
  word_target: number;
  /** At most 160 characters. */
  visual_idea: string;
  /** 2-4 lines, no markers. */
  lines: WireLine[];
}

export interface ScriptWire {
  title: string;
  logline: string;
  style: StyleName;
  music_mood: string;
  palette: string;
  /** Same shape as the storyboard's cast. */
  cast: Cast[];
  scenes: ScriptSceneWire[];
}

export interface ItemWire {
  text: string;
  /** Present when the items slot's icon flag is true. */
  icon?: string;
}

export interface ActorWire {
  who: string;
  slot: string;
  pose: string;
  expr: string;
  facing: 'auto' | 'front' | 'left' | 'right';
}

export interface PropWire {
  ref: string;
  slot: string;
  held_by: string;
}

/**
 * One branch per catalog template. `slots` has one key per manifest slot (text slot: string, '' when an optional slot is absent;
 * items slot: array of { text, icon? }). `actors` and `props` exist only for talking-head templates.
 */
export type LayoutWire = {
  template: string;
  slots?: Record<string, string | ItemWire[]>;
  actors?: ActorWire[];
  props?: PropWire[];
};

/** The contracts' Beat shapes (reveal, emphasize, pose, expr, look, emote, point, sfx, camera); anchors a1..a8, start, end. */
export type BeatWire = Beat;

export interface ShotWire {
  layout: LayoutWire;
  camera: { move: string; focus: string };
  lines: WireLine[];
  beats: BeatWire[];
  hold_ms: HoldMs;
}

/** Stage 2: the staging of ONE scene, 1-4 shots. */
export interface SceneBodyWire {
  shots: ShotWire[];
}

export interface SceneContext {
  /** 0-based position. */
  index: number;
  /** The scene as planned in stage 1 (script lock: staged lines must equal these lines after marker stripping). */
  script: ScriptSceneWire;
  cast: ScriptWire['cast'];
  brief: Brief;
  /** Template of the previous scene's last shot. */
  prevLastTemplate: string | null;
  nextLeadTemplate: string | null;
}

// ---------------------------------------------------------------- catalog-derived specs

export type SlotLimit =
  | { key: string; kind: 'text'; role: string; maxChars: number; maxLines: number; optional: boolean }
  | { key: string; kind: 'items'; ordinal: string; min: number; max: number; itemMaxChars: number; itemMaxLines: number; icon: boolean };

/** Everything a validator or a prompt needs to know about one template, copied from its manifest. */
export interface TemplateSpec {
  id: string;
  family: 'explainer' | 'character';
  talkingHead: boolean;
  usesBackground: boolean;
  avoidRepeatWithin: number;
  /** avoidRepeatWithin is so large the template can appear once per video (title, outro). */
  oncePerVideo: boolean;
  description: string;
  useWhen: string;
  avoidWhen: string;
  tags: string[];
  /** In manifest order. */
  slots: SlotLimit[];
  /** Legal beat targets as the manifest lists them. */
  beatTargets: string[];
  acts: string[];
  /** Where characters stand (talking-head templates only). */
  actors?: { slots: string[]; min: number; max: number };
  timing: { leadIn: number; min: number; tail: number; beatTail: number };
}

/** The id kinds a wire field can hold. Catalog kinds are checked against the catalog; the rest against a closed list. */
export type IdKind =
  | 'template'
  | 'background'
  | 'transition'
  | 'camera'
  | 'icon'
  | 'sfx'
  | 'voice'
  | 'character'
  | 'palette'
  | 'mood'
  | 'target'
  | 'focus'
  | 'emphasis'
  | 'anchor'
  | 'sync'
  | 'act'
  | 'cast'
  | 'style'
  | 'sceneKind'
  | 'energy'
  | 'role'
  | 'facing'
  | 'pose'
  | 'expr'
  | 'emote'
  | 'look';

/** A wire location that holds an id: segments are keys, or '*' for "any array index". */
export interface IdPath {
  path: readonly string[];
  kind: IdKind;
  /** Only when the object holding the id has this `act` (a beat's `value` is a pose, an expression, an emote or a gaze depending on its act). */
  act?: string;
}

/** Closed lists the schema, the validators and the digest share, all derived from the catalog (sorted, deterministic). */
export interface Vocab {
  template: string[];
  background: string[];
  transition: string[];
  camera: string[];
  icon: string[];
  sfx: string[];
  voice: string[];
  /** Catalog character ids; the wire also accepts 'none'. */
  character: string[];
  prop: string[];
  /** pal.* ids. */
  palette: string[];
  mood: string[];
  /** What the characters can do: the union over every catalog character, sorted. */
  pose: string[];
  expr: string[];
  emote: string[];
  /** Every beat target any template offers. */
  target: string[];
  /** Emphasis styles (the emphasize act's value list). */
  emphasis: string[];
  /** Beat acts offered on the wire: acts some template supports and the contracts can express. */
  acts: string[];
}

export interface PlannerSchemas {
  script: z.ZodType<ScriptWire>;
  scene: z.ZodType<SceneBodyWire>;
  /** The wire JSON Schema (draft 2020-12, shared per-kind enums as $defs); what goes in output_config.format. */
  scriptJsonSchema: Record<string, unknown>;
  sceneJsonSchema: Record<string, unknown>;
  /** sha256 over both JSON schemas (canonical JSON). */
  schemaHash: string;
  digestHash: string;
  /** Compact catalog menus for the prompts: `light` for the script stage, `full` for staging. */
  digest: { light: string; full: string };
  templateSpecs: Record<string, TemplateSpec>;
  /** The closed lists the schemas were built from. */
  vocab: Vocab;
  /** Where each wire object holds ids (used to normalize and to explain zod issues). */
  idPaths: { script: IdPath[]; scene: IdPath[] };
  /** Id kinds demoted from enums to free strings because the schema exceeded ENUM_BUDGET (the validators still check them). */
  demoted: IdKind[];
}

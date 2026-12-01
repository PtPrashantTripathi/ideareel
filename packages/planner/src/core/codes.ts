// Every finding code the planner core can emit, with what it means. The digit after "L" is the validation layer (docs/design/01
// section D): 1 parse, 2 catalog ids, 3 slot limits, 4 anchors and beats, 5 budgets and structure, 6 variety, 7 cast and voice,
// 8 text hygiene. Codes that the contracts package already uses (L2_UNKNOWN_ID, L3_*, L4_BEAT_*, L5_UNKNOWN_SPEAKER ...) keep their
// meaning here, so a repair prompt reads the same whichever layer found the problem. Codes are stable: tests, the repair loop and
// report.json key on them, so never rename one.

export const FINDING_CODES = {
  // L1 parse
  L1_JSON: 'the response is not valid JSON',
  L1_JSON_CLEANED: 'a code fence or text around the JSON object was removed before parsing (info)',
  L1_EMPTY: 'the response is empty',
  L1_TYPE: 'a field has the wrong JSON type',
  L1_MISSING: 'a required field is missing',
  L1_ENUM: 'a value is not in the closed list for its field',
  L1_UNION: 'an object matches none of the allowed variants (no matching discriminator)',
  L1_UNKNOWN_KEY: 'an object has a key that is not part of the schema',
  L1_TOO_FEW: 'a list is shorter than its minimum',
  L1_SCHEMA: 'any other structural problem (also the contracts schema check of an assembled storyboard)',
  L1_ID_NORMALIZED: 'ids were trimmed, lower-cased or snapped to the unique nearest catalog id before validation (info)',
  L1_VALUE_CLAMPED: 'a pause or hold was moved to the nearest allowed value before validation (info)',
  // L2 catalog ids
  L2_UNKNOWN_ID: 'an id is not in the catalog, or a pose, expression or variant is not one the character has (allowed lists the nearest ids)',
  L2_ID_CASE: 'an id differs from a catalog id only by case or whitespace',
  L2_FIRST_TRANSITION: 'the first scene has a transition; it has nothing to transition from',
  L2_TOO_MANY_TRANSITIONS: 'more than two transition types besides tr.cut',
  // L3 slot limits
  L3_LAYOUT: 'the layout does not match the template (missing, unknown or mistyped slot)',
  L3_SLOT_TOO_LONG: 'a slot text is longer than the template allows',
  L3_ITEMS_COUNT: 'an items slot has too few or too many items',
  L3_ACTOR_SLOT: 'an actor stands on a slot the template does not have, or two actors share one',
  L3_ACTOR_COUNT: 'a talking-head template has fewer or more actors than it takes',
  L3_ACTOR_FACING: 'an actor\'s facing is not auto, front, left or right',
  // L4 anchors and beats
  L4_ANCHOR_SYNTAX: 'a {#aN} marker is invalid, duplicated, out of reading order or not directly before a word',
  L4_EMPTY_LINE: 'a line has no words',
  L4_SCRIPT_MARKER: 'a script line contains an anchor marker (staging adds them)',
  L4_MARKER_UNUSED: 'a marker is defined but no beat uses it (autofix strips it)',
  L4_BEATS_COUNT: 'a shot has no beats or more than eight',
  L4_NO_WORD_BEAT: 'a shot with narration has no beat tied to a spoken word',
  L4_BEAT_DENSITY: 'fewer beats than about one per eight spoken words',
  L4_BEAT_ANCHOR_MISSING: 'a beat is anchored to a marker the shot does not define',
  L4_BEAT_ACT_UNSUPPORTED: 'the template does not support the beat act',
  L4_BEAT_TARGET_ILLEGAL: 'a beat or camera target does not exist in this shot',
  L4_BEAT_VALUE: 'a beat value (emphasis style, pose, expression, emote or gaze) is not allowed',
  // L5 structure and budgets
  L5_DUP_ID: 'duplicate id',
  L5_ID_FORMAT: 'an id does not have the required shape',
  L5_UNKNOWN_SPEAKER: 'a line is spoken by someone who is not in the cast',
  L5_NO_NARRATOR: 'the cast has no narrator',
  L5_EMPTY_FIELD: 'a required text field is empty',
  L5_SCENE_COUNT: 'the number of scenes is outside the brief range',
  L5_SHOT_COUNT: 'a scene has no shots or more than four',
  L5_LINES_COUNT: 'a script scene has fewer than two or more than four lines',
  L5_PAUSE_VALUE: 'pause_after_ms is not one of the allowed values',
  L5_HOLD_VALUE: 'hold_ms is not one of the allowed values',
  L5_SILENT_HOLD: 'a shot without lines needs hold_ms of at least 1000',
  L5_SCRIPT_LOCK: 'the staged lines differ from the script lines (wording is locked in staging)',
  L5_WORDS_TOTAL: 'total spoken words are off the word budget',
  L5_WORDS_SCENE: 'a scene is outside the allowed number of words',
  L5_WORDS_HOOK: 'the first scene is longer than a hook should be',
  L5_WORDS_SHOT: 'a shot carries more spoken words than it can show',
  L5_WORDS_SENTENCE: 'a sentence is too long to speak comfortably',
  L5_WORDS_LINE: 'a dialogue line is too long',
  L5_WORD_TARGET: 'a scene is far from its word_target',
  L5_VISUAL_IDEA_LONG: 'visual_idea is longer than 160 characters',
  L5_STYLE_MISMATCH: 'the style contradicts what the user asked for',
  L5_TARGET_MISMATCH: 'the storyboard target length differs from the brief',
  L5_SCENE_KIND: 'the first scene is not a hook or the last is not a closing scene',
  // L6 variety
  L6_TEMPLATE_REPEAT: 'the same template twice in a row',
  L6_TEMPLATE_SPACING: 'a template is reused sooner than its avoidRepeatWithin allows',
  L6_TEMPLATE_SHARE: 'one template takes more than its share of the shots',
  L6_TALKING_HEAD_RUN: 'too many talking-head shots in a row',
  L6_BG_RUN: 'the same background for too many scenes in a row',
  L6_BG_VARIETY: 'too few distinct backgrounds',
  L6_CAMERA_RUN: 'the same camera move too many times in a row',
  L6_CAMERA_VARIETY: 'too few distinct camera moves',
  L6_LEAD_MISMATCH: 'the first shot does not use the scene lead_template',
  // L7 cast and voice
  L7_CAST_ID: 'a cast id does not match [a-z][a-z0-9_]{0,11}',
  L7_NARRATOR_COUNT: 'an explainer needs exactly one narrator',
  L7_VOICE_SHARED: 'two cast members share a voice although unused voices remain',
  L7_CARTOON_CAST: 'a cartoon needs at least two actors with a character',
  L7_CAST_UNUSED: 'a cast member never speaks',
  L7_UNKNOWN_ACTOR: 'a layout or beat names someone who is not in the cast',
  L7_SPEAKER_OFF_STAGE: 'a speaker with a body is not on stage in their shot',
  L7_ACTOR_DUP: 'an actor appears twice in one shot',
  L7_ACTOR_NO_CHARACTER: 'a cast member without a character (char "none") is put on stage',
  L7_BEAT_OFF_STAGE: 'an actor beat names someone who is not on stage in its shot',
  L7_SLOT_SWAP: 'an actor changes sides within a scene',
  L7_NO_REACTION_SHOT: 'a dialogue scene has no reaction shot',
  // L8 text hygiene
  L8_LINE_LENGTH: 'a line is longer than 220 characters',
  L8_URL: 'text contains a URL or web address',
  L8_EMOJI: 'text contains an emoji',
  L8_MARKDOWN: 'text contains markdown',
  L8_QUOTES: 'quotes are not balanced',
  L8_SYMBOL: 'a symbol that TTS cannot read well',
} as const;

export type FindingCode = keyof typeof FINDING_CODES;

/** "L4_BEAT_ANCHOR_MISSING" -> 4; codes from other packages (GAP_EXTENDED) have no layer. */
export const layerOf = (code: string): number | null => {
  const m = /^L(\d)_/.exec(code);
  return m ? Number(m[1]) : null;
};

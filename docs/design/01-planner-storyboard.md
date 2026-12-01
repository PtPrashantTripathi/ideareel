# Storyboard IR and Claude planner (Specialist A)

> Exported verbatim from the 2026-11-30 design pass (specialist output BEFORE integrator reconciliation; docs/DECISIONS.md and 04-integration.md record what changed).

## Summary

Claude plans in two constrained-JSON stages, then deterministic code takes over. Stage 1 writes the whole script and a per-scene plan (bg, lead template, transition, word target) in one call. Stage 2 stages each scene in parallel (layout, camera, anchored beats) under a script lock, so wording cannot drift. The same scene call is also the repair, revise and duration-fit primitive. The storyboard schema is generated from catalog manifests and shaped around limits I verified on the structured-outputs page: 24 optional parameters, 16 union parameters, and 'Schema is too complex' 400s with a 180 s compile timeout. So every field is required (sentinels instead of optionals or nulls), the only unions are Layout (one branch per template) and Beat, and ids are shared per-kind $defs enums. Beats attach to words with inline markers {#a1} in the spoken string, not word indices, because models miscount. Opus 5.5 costs about $1.0-1.5 per 90 s video at effort high (my estimate, thinking tokens dominate), and the static prefix is cached for 1 h. storyboard.json is the only editable artifact, storyboard.md is generated, and content hashes drive invalidation.

## Decisions

### Single call vs staged planning
- **Choice:** Staged: S0 deterministic brief, S1 script+scene plan (1 call), S2 per-scene staging (N parallel calls, concurrency 4), S3 deterministic assemble/validate/repair, S4 post-TTS fit loop.
- **Why:** TheoremExplainAgent's ~20 s limit is about agentless generation of Manim code; a 90-180 s storyboard is 8-20K tokens of constrained JSON, which one call could emit. I stage because one scene-level call serves generation, repair, revise and trim/expand; a refusal or truncation costs one scene, not the video; and the static prefix is shared by 10-20 calls. Spike S6 compares against a single call.
- **Rejected:** One monolithic call (all-or-nothing repair, no scoped revise). Per-scene writer-director with outline only (parallel scenes cannot see each other's wording, so the narrative fragments).

### Schema shape under documented structured-output limits
- **Choice:** Static schema generated from manifests: zero optional properties, sentinels ('' / [] / 'none'), exactly two union sites (Layout, Beat), per-kind enums as shared $defs, no nullables or type arrays, no reasoning-style fields.
- **Why:** Docs: 24 optional params and 16 union params per request, an unspecified internal grammar limit ('Schema is too complex for compilation') and a 180 s compile timeout. Static means the grammar is cached 24 h and the prompt cache is shared across runs.
- **Rejected:** Per-run schemas with cast-id enums (recompile and cache invalidation each run). Optional/nullable fields (burn the 24-optional budget).

### Beat anchoring syntax
- **Choice:** Inline markers {#a1}..{#a8} placed immediately before the target word in the spoken string, scoped per shot; reserved 'start' and 'end'.
- **Why:** LLMs miscount word indices and indices rot on edit; markers move with their word, uniqueness is a regex check, and the compiler needs only wordIndex into the stripped string.
- **Rejected:** (line id, word index) and (quoted word, nth occurrence).

### Script lock
- **Choice:** S2 receives the script as read-only; its output lines must equal the script lines after marker stripping. Only REWRITE and FIX modes may change wording.
- **Why:** Keeps a coherent narrative while staging is parallel, and makes a staging failure unable to change what is said (TTS cache stays valid).
- **Rejected:** Letting staging rewrite freely.

### Parsing and enum casing
- **Choice:** Use zodOutputFormat only to produce the wire schema; call messages.stream().finalMessage(), then JSON.parse, case-insensitive id normalization, and our own zod safeParse mapped to repair messages.
- **Why:** Docs warn enum/const capitalization is not guaranteed; SDK parse() would throw on drift. We also want all issues, not the first five.
- **Rejected:** messages.parse() as the only path.

### Ids
- **Choice:** Node assigns scene/shot/line ids (s1, s1.1, s1.1.1), immutable once assigned. Claude emits only catalog refs and cast ids; cast ids are free strings validated in Node.
- **Why:** Removes duplicate/skipped-id failures; stable ids survive inserts and revises.
- **Rejected:** LLM-authored ids.

### Model settings
- **Choice:** bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator, output_config.effort 'high' pinned, thinking omitted (always on), no sampling params, max_tokens 32K (S1) / 24K (S2), always streamed. Effort pinned per route so cache is stable.
- **Why:** Settled stack; Opus 5.5 rejects thinking disabled and its default effort is medium, so set explicitly. Spike S10 tests medium for S2/repair. Sonnet 5.5 is a config switch.
- **Rejected:** Switching effort per call (invalidates cache).

### Caching layout
- **Choice:** 3 breakpoints: end of rules+few-shots (1 h TTL), end of catalog digest (1 h), end of run_context in the user message (5 min). Warm with scene 1, wait for first streamed token, then fan out.
- **Why:** Prefix-match caching; 1 h static prefix survives review/revise sessions; Opus 5.5 cache reads are $0.20/MTok, minimum 512 tokens.
- **Rejected:** Top-level automatic caching (breakpoint lands after per-scene unique tail).

### Refusals
- **Choice:** Opt in to fallbacks:'default' with beta server-side-fallback-2026-07-01 on client.beta.messages (S3 verifies with structured outputs); always branch on stop_reason first; report category to the user.
- **Why:** Classifier false positives on benign biology/security explainers are plausible; a fallback is the documented mitigation. reasoning_extraction is not retried, so the schema never asks for reasoning.
- **Rejected:** Ignoring refusals; hand-rolled retry only.

### Validation and repair
- **Choice:** Layered validators, deterministic autofix first, then scene-scoped repair (max 2 attempts, FIX mode, errors with paths and allowed values), merge-by-scene; cross-scene variety errors are charged to the later scene.
- **Why:** Cheap, bounded, no cascading rewrites; validators rather than 'double-check' prompts (Opus 5.x over-verifies when told to self-check).
- **Rejected:** Full-storyboard regeneration on any error.

### Duration control
- **Choice:** Deterministic ask parser, then a words budget (wpm minus pauses), then a post-TTS fit loop (max 2 iterations, tolerance 15%, hard bounds 60-180 s) that rewrites only offending scenes.
- **Why:** Scene length is derived from audio; LLM word counts are unreliable, so enforce by validator.
- **Rejected:** Trusting the model to hit a length.

### Review loop
- **Choice:** storyboard.json is the single editable artifact; storyboard.md is regenerated, never edited; invalidation by content hashes; Studio reads the ResolvedTimeline, not the storyboard.
- **Why:** One source of truth, minimal tooling, diffable.
- **Rejected:** Editing in Studio's props editor (not persisted back).

### Testability seam
- **Choice:** LlmClient interface with Anthropic, Replay (fixtures) and Scripted implementations; env IDEAREEL_LLM=live|replay|mock.
- **Why:** Specialists B and C can develop against golden storyboards with zero API spend.
- **Rejected:** Mocking at HTTP level.

## Contracts

Package @ideareel/storyboard, schema id "ideareel.storyboard/1". Renderer-agnostic: no pixels, no authored durations, catalog ids only.

CONVENTIONS. Every field is required; use sentinels ("", [], "none") instead of optional or null. Ids are lowercase dotted ASCII with no spaces (the API does not guarantee enum capitalization, so Node matches ids case-insensitively). Node, not Claude, assigns scene/shot/line ids.

```ts
type Sync = "lead" | "on" | "after";
type AnchorId = "start" | "end" | "a1" | "a2" | ... | "a8";            // z.enum
type Cast = { id: string /*[a-z][a-z0-9_]{0,11}*/; name: string; role: "narrator" | "actor";
              char: CharId | "none" /*voice only*/; voice: VoiceId };
type Line = {
  speaker: string;                      // Cast.id
  text: string;                         // captions, <=220 chars, digits/symbols allowed
  spoken: string;                       // TTS string; "" = same as text; numbers, symbols, acronyms spelled out
  pause_after_ms: 0 | 250 | 500 | 800 | 1200;   // hint (z.literal([...]) -> JSON enum)
};
```

ANCHORS. A marker {#a3} is written inline immediately BEFORE the word whose onset a visual should hit. Markers live in the string that is spoken (`spoken` if non-empty, else `text`); `text` and `spoken` are never both marked. Shared util parseAnchors(str) returns { clean, anchors: [{ id, wordIndex }] }, where clean is the string with markers removed and whitespace collapsed, and wordIndex indexes clean.split(/\s+/) (a trailing marker gets wordIndex = token count, meaning end of line). Ids a1..a8 are scoped to a SHOT (all its lines), are defined exactly once, and are numbered in reading order. Reserved: start = shot start, end = shot end (these do not satisfy the one-spoken-anchor-per-shot rule). Resolved time = aligned onset of that word. Visual lead is the per-beat enum sync: "lead" = the visual is settled at the word onset (compiler starts it one enter-animation earlier, capped by a compiler constant, ~250 ms default); "on" = starts at onset (sfx hits, emphasis); "after" = starts at the word's end (reactions).

TEMPLATE SLOTS WITHOUT RECURSION. Layout is z.discriminatedUnion("template", branches), one branch generated per catalog template from manifest slot specs (kinds: text, text_list, item_list, chart, actor, prop). Limits (max chars, max lines, min..max items) come from the manifest (planner takes the minimum across 16:9 and 9:16). They are not grammar-enforced; the SDK moves them into descriptions and our zod re-validates them client-side.

```ts
type Layout =
 | { template: "tpl.title";       slots: { title: string /*t40*/; subtitle: string /*t60, "" ok*/ } }
 | { template: "tpl.bullets";     slots: { title: string; items: { text: string /*t26*/; icon: IconId }[] /*3-5*/ } }
 | { template: "tpl.big_number";  slots: { value: string /*t8*/; label: string; context: string } }
 | { template: "tpl.chart_bar";   slots: { title: string; unit: string; series: { label: string; value: number }[] /*3-6*/; highlight: string } }
 | { template: "tpl.dialogue_two"; actors: Actor[] /*slots left,right*/; props: PropRef[] }   // no `slots` key if template has no text slots
 | ...                                                                                          // one branch per manifest template
type Actor   = { who: string /*Cast.id*/; slot: /*T's actor slots, literal union*/; pose: PoseId; expr: ExprId;
                 facing: "auto" | "front" | "left" | "right" };
type PropRef = { ref: PropId; slot: /*T's prop slots*/; held_by: string /*"" or Cast.id*/ };
type StageSlot = /*closed catalog vocabulary: left right center top bottom title subtitle body lower_third item1..item8 series1..series6 ...*/;
type Beat = { at: AnchorId; sync: Sync } & (
  | { act: "reveal";   target: StageSlot }
  | { act: "emphasis"; target: StageSlot; style: EmphasisId }      // pulse | underline | highlight | shake
  | { act: "pose";     target: string /*Cast.id*/; value: PoseId }
  | { act: "expr";     target: string /*Cast.id*/; value: ExprId }
  | { act: "sfx";      ref: SfxId }
  | { act: "camera";   move: CameraId; focus: StageSlot | "full" } );
type Shot = { layout: Layout; camera: { move: CameraId; focus: StageSlot | "full" }; lines: Line[]; beats: Beat[];
              hold_ms: 0 | 1000 | 2000 | 3000 };   // minimum hold if audio is shorter; silent/reaction shot = lines: []
type SceneBody = { shots: Shot[] };                // stage-2 output, 1-4 shots
```

STAGE-1 OUTPUT (no unions at all). No field asks for reasoning (avoids reasoning_extraction refusals); takeaway and visual_idea are content.

```ts
type ScriptScene = { kind: "hook"|"explain"|"data"|"story"|"dialogue"|"recap"|"outro"; takeaway: string; bg: BgId;
  energy: "low"|"mid"|"high"; lead_template: TemplateId; transition_in: TransitionId; word_target: number;
  visual_idea: string /*<=160 chars*/; lines: Line[] /*2-4 lines, no markers*/ };
type Script = { title: string; logline: string; style: "explainer"|"cartoon"|"mixed"; music_mood: MoodId;
  palette: PaletteId; cast: Cast[]; scenes: ScriptScene[] };
```

FINAL ARTIFACT storyboard.json (Node-assembled, the single editable file; this is what the compiler consumes).

```ts
type Storyboard = { schema: "ideareel.storyboard/1";
  meta: { title; logline; style; music_mood; palette; idea: string; ask: string; target_seconds: number;
          provenance: { promptVersion; model; effort; catalogHash; schemaHash; runId; createdAt; costUsd } };
  cast: Cast[];
  scenes: { id: "s1"; kind; takeaway; bg: BgId; energy; transition_in: TransitionId;
            hint: { words: number; seconds: number }; locked: boolean; hash: string;
            shots: { id: "s1.1"; layout; camera; beats; hold_ms; lines: (Line & { id: "s1.1.1" })[] }[] }[] };
```
Rules: ids immutable once assigned (inserts take max+1; order is array order); hash = sha256 of canonical scene JSON minus ids/hash; transition_in applies only at scene boundaries (shots inside a scene join with cut); one music bed per video chosen by mood; sfx only through beats; the only duration hints are hint.*, word_target, pause_after_ms and hold_ms; real durations come from audio.

SCHEMA BUDGET (CI linter lintSchema on every generated wire schema): 0 optional properties, at most 2 anyOf sites per request, no oneOf/recursion/nullable/type arrays, additionalProperties:false on every object, ids as one shared $defs enum per kind. If total enum values exceed ENUM_BUDGET (provisional 400, set by spike S1), the largest kinds are demoted to free strings plus Layer-2 validation and scoped repair (icons first: only icons flagged llm_menu are offered, about 100).

## Design

## 1. Staged pipeline, decided on evidence

TheoremExplainAgent's finding (agentless breaks beyond ~20 s) concerns generating Manim code. Our output is constrained JSON of roughly 8-20K tokens, which Opus 5.5 can emit in one call. So capability does not force staging; I stage for engineering reasons. (a) One scene-level call is reused for staging, repair, revise and trim/expand. (b) A refusal, truncation or schema failure costs one scene. (c) 10-20 calls share one cached prefix. (d) Script-first gives a cheap review point. Spike S6 builds the single-call variant to confirm; if it wins on quality and cost, collapse S2 into one call returning SceneBody[].

- S0 (no LLM) parseAsk -> Brief {idea, targetSeconds, styleHint, toneHint, wordBudget, sceneRange, profile}.
- S1 Script (1 call, schema Script). System = rules + LIGHT digest (template menu, bgs, chars, voices, moods, transitions). User = idea, ask, Brief numbers. Validate; on errors re-call with the error list and adopt only the failing scenes (merge-by-scene), max 2 attempts. Optional stop with `--stop-after script` writes script.md for approval.
- S2 Stage (N calls, schema SceneBody). System = rules + two few-shots + FULL digest. User = run_context (Brief, cast, whole script, scene plan table) then scene_task (scene id, mode, fixed bg, lead_template, previous scene's last template, next scene's lead template, script lines). Mode is STAGE (keep wording), REWRITE (instruction), or FIX (error list plus current JSON). Scene 1 goes first; wait for its first streamed event; then run the rest at concurrency 4.
- S3 Assemble (no LLM): script-lock check, id and hash assignment, all validator layers, autofix, scoped FIX repair, write storyboard.json, storyboard.md and report.json.
- S4 Fit loop after B compiles (algorithms F).

Cache breakpoints (max 4 allowed, 3 used). BP1 after rules and few-shots (1 h). BP2 after the digest (1 h; a catalog change rewrites only BP2). BP3 after run_context in the user message (5 min). The scene_task follows BP3 and is never cached. The prefix contains no timestamps, ids, or unsorted keys; the digest is sorted and versioned. output_config.format and effort are identical on every S2, repair and revise call, because a format or effort change invalidates the cache. S1 has its own format, so it has its own prefix. All of this is checked by spike S4.

## 2. Schema builder (catalog to schema)

buildSchemas(catalog) returns { script, scene } zod objects, the wire formats from zodOutputFormat, the digest strings, a per-template SlotSpec map for validators, and schemaHash. Reused enum instances are emitted as $defs/$ref (zod toJSONSchema with reused:'ref', which the SDK helper uses). The SDK converts oneOf to anyOf and strips unsupported constraints. Reuse each per-kind enum object so the schema stays small; the wire schema is also injected into the prompt, so its size costs input tokens. The CI linter enforces the budget in the contracts section.

## 3. System-prompt outline (frozen text, versioned PROMPT_VERSION)

1. Role: storyboard director for a 2D animation tool; JSON only; no preamble.
2. Hook: the first scene opens with a concrete hook (a question, surprise or stakes) in at most 25 words, never 'In this video'.
3. One idea per scene (kind + takeaway). Scene = 12-45 words, about 5-15 s; sentences at most 15 words (dialogue lines at most 20); 2-4 lines per scene so shots can cut between lines; end with a payoff or CTA.
4. Word budget: total within 8% of WORD_BUDGET; each scene within 20% of its word_target.
5. Show, don't tell: numbers, lists, processes, comparisons go to data/list/diagram templates; characters carry opinions, jokes, dialogue; at most 2 consecutive talking-head shots (3 in cartoons).
6. Anchors: every shot with narration has at least one beat tied to a spoken word via {#aN}, numbered in reading order, on content words (nouns, numbers, verbs), never on 'the' or 'and'; a visual event about every 3 s (about 1 beat per 8 words).
7. Catalog only: use ids from the CATALOG; never invent; if nothing fits, take the simplest nearest.
8. Variety budget: no template twice in a row; change bg at least every 2 scenes; vary camera moves; at most 2 transition types besides cut.
9. Text discipline: slides carry short phrases, not sentences; digits on slides, spelled out in `spoken`; no URLs; acronyms as letters ('G P U') unless pronounceable.
10. Dialogue: alternate speakers; the speaker is on stage in their shot; keep left/right positions stable within a scene; include a reaction shot (lines [], hold_ms 1000+, an expr beat).
11. Script lock (STAGE mode): copy lines verbatim; only insert markers and pick visuals.
12. Tone and safety: match tone; no real-person impersonation; do not invent statistics, use qualitative wording when unsure.
13. Keep every text field short. (Do NOT add 'double-check' or verification instructions: Opus 5.x over-verifies; validators do the checking. No reasoning/rationale fields.)

## 4. Catalog digest

Compact menu lines per kind, sorted by id, with templates carrying slot limits so the model sees the same numbers the validator uses:

```
## TEMPLATES  id | family | use when | slots (t=max chars)
tpl.bullets | explain | 3-5 parallel points | title:t36 items:3-5x(t26+icon)
tpl.big_number | data | one striking figure | value:t8 label:t32 context:t56
tpl.chart_bar | data | compare 3-6 quantities | title:t36 unit:t8 series:3-6x(label:t14,value) highlight
tpl.dialogue_two | dialogue | two characters talk; stacks in 9:16 | actors:left,right props:center
## BACKGROUNDS  bg.lab.night | science, calm, dark
## PROPS  prop.laptop:tech,work  prop.beaker:science ...      ## ICONS  icon.rocket icon.coin ...
## SFX  sfx.pop:reveal,ui  sfx.whoosh:transition               ## CAMERA cam.push_in cam.hold ...
## CHARACTERS  char.robo | friendly robot mascot | explainers, jokes   ## VOICES voice.warm_f:female,warm
## SHARED  poses=pose.idle,pose.talk,pose.point,...  exprs=expr.neutral,expr.happy,...  slots=left,right,...
```

Estimate for the starter catalog: about 2.7-3.5K tokens (templates 600-700, props 540, icons 400, sfx 280, bgs 220, characters/voices 340, rest 300). Add rules about 1.5K and few-shots about 1.5K, giving a system of about 6-7K. The injected wire-schema text is unknown (guess 3-5K; S1 measures it). Per-call cached prefix is therefore about 10-12K tokens. Gate: a snapshot test asserts digest tokens (approximated by chars/3.2) stay under 8K.

## 5. User-message format

run_context (cached): IDEA, ASK, TARGET (T s, WORD_BUDGET, SCENES), STYLE/TONE, CAST lines, then SCRIPT as `[s3] kind=data bg=bg.lab.night lead=tpl.big_number energy=mid words~20 | idea: ... | L1 (speaker) "text" / spoken "..."`. scene_task (uncached): `STAGE s3 of 9. bg fixed. prev last template tpl.bullets. next lead tpl.flow. Lines: ...`, or `REWRITE s3: 'make it funnier'` with current JSON and read-only neighbor lines, or `FIX s3` with errors as `[E4 shots[1].beats[2].at] undefined anchor a7; defined: a1,a2,a3`.

## 6. Few-shot skeletons (also asserted to validate against the schema in CI)

Explainer scene:
```json
{"shots":[{"layout":{"template":"tpl.big_number","slots":{"value":"73%","label":"of sunlight","context":"never becomes food"}},
 "camera":{"move":"cam.push_in","focus":"center"},
 "lines":[{"speaker":"narrator","text":"Most sunlight never becomes food.","spoken":"Most {#a1}sunlight never becomes {#a2}food.","pause_after_ms":250}],
 "beats":[{"at":"a1","sync":"lead","act":"reveal","target":"center"},{"at":"a2","sync":"on","act":"sfx","ref":"sfx.pop"}],"hold_ms":0}]}
```
Dialogue scene:
```json
{"shots":[{"layout":{"template":"tpl.dialogue_two","actors":[{"who":"ben","slot":"left","pose":"pose.talk","expr":"expr.smug","facing":"auto"},{"who":"zed","slot":"right","pose":"pose.idle","expr":"expr.confused","facing":"auto"}],"props":[{"ref":"prop.pizza","slot":"center","held_by":""}]},
 "camera":{"move":"cam.hold","focus":"full"},
 "lines":[{"speaker":"ben","text":"Pineapple belongs on pizza.","spoken":"{#a1}Pineapple belongs on {#a2}pizza.","pause_after_ms":500}],
 "beats":[{"at":"a1","sync":"lead","act":"expr","target":"zed","value":"expr.surprised"},{"at":"a2","sync":"on","act":"sfx","ref":"sfx.record_scratch"}],"hold_ms":0},
 {"layout":{"template":"tpl.dialogue_two","actors":[...swapped focus, zed talking...],"props":[]},"camera":{"move":"cam.push_in","focus":"right"},"lines":[...],"beats":[...],"hold_ms":0}]}
```

## 7. API settings, refusals, errors

One wrapper callClaude(stage, req) does everything: client.beta.messages.stream when fallbacks are enabled (betas ['server-side-fallback-2026-07-01'], fallbacks 'default'), else client.messages.stream; model bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator; max_tokens 32K (S1) / 24K (S2 and repair); output_config {effort:'high', format: zodOutputFormat(...)}; thinking omitted; system as blocks with cache_control. Read content by block type (thinking and fallback blocks may precede the text block).

- stop_reason checked before content. refusal: the server fallback has already run; if the final stop is still refusal, log stop_details.category, mark the scene or run failed, tell the user which scene and category, exit code 3, never silently drop a scene. A reasoning_extraction refusal means a prompt bug.
- max_tokens: retry once with 2x max_tokens; then mark the scene failed.
- API errors: SDK retries (maxRetries 4); 'Schema is too complex' 400 is a fatal config error pointing to `ideareel doctor --schema`; other 400s are fatal; after exhausted retries, persist state. Every successful response is stored in the replay cache keyed by sha256(promptVersion, model, effort, schemaHash, digestHash, canonical request), so re-running `plan` resumes.
- Usage log: runs/<id>/llm.jsonl per call with stage, scene, mode, attempt, tokens (input, cache_creation 5m/1h, cache_read, output), usage.iterations when a fallback ran, stop_reason, latency, request id, estimated USD from a pricing table. Warn when a call after the first has cache_read = 0. Default `--max-cost 5` aborts (exit 5).

## 8. Cost per run (Opus 5.5: $4/$20, 5m write $5, 1h write $8, read $0.20 per MTok, verified on the pricing page; estimates)

Assumptions: S2 prefix 10K tokens, run_context 1.2K, thinking plus JSON about 3.5K per scene call, S1 about 8K output. 90 s (9 scenes): S1 $0.19; S2 first scene $0.16 plus 8 x $0.073 = $0.74; about 2 repairs $0.15; about 1 fit call $0.08. Total about $1.1-1.3. 60 s about $0.8; 180 s (18 scenes) about $2.1-2.4. Effort medium on S2 and repair might cut 25-35%; Sonnet 5.5 is roughly half. Without caching add about 35%. Thinking volume is the main unknown; S9 replaces these with measured numbers.

## 9. Review and edit loop

Artifacts in videos/<slug>/: brief.json, script.json, storyboard.json, storyboard.md, report.json (validator findings, compile warnings), llm.jsonl. storyboard.md is regenerated from the JSON on every plan, validate and compile: per scene a heading (id, kind, bg, transition, hint seconds), one table per shot (template, slots, camera), the lines with anchors rendered as **[a1 sunlight]**, a beat list ('a1 -> reveal center (lead)'), and a warning section on top. Humans edit storyboard.json (or use revise commands); `ideareel validate` re-runs everything offline in under a second and `preview` watches the file.

Commands: `plan "idea"` (all stages), `plan --stop-after script`, `plan --revise "s3: make it funnier"` (scene id or position; REWRITE then re-validate neighbors), `plan --restage s3`, `plan --refit`, `validate`. An unscoped revise is an error; whole-video rewrites need `--replan`. Scenes with locked:true are skipped by fit and revise unless `--force`.

Invalidation (content-addressed): changing a line's marker-stripped spoken text or its voice re-synthesizes only that line (TTS key excludes markers, so moving an anchor never re-synthesizes); layout, camera, beats or hold_ms changes need only a recompile; any length change shifts later frames (compile is cheap) and requires a final re-render; scene.hash change marks that scene stale in the report; changing the catalog digest hash flags old storyboards for re-validation, not regeneration. A second aspect ratio reuses storyboard, TTS and timeline, with no LLM or TTS calls.

Studio preview: Studio never reads storyboard.json. `ideareel preview` = watch, validate, compile (B, cached TTS), write timeline.json, Studio reload; `preview --scene s3` uses a frame range. For that, every ResolvedTimeline segment carries {sceneId, shotId, lineId, beatIndex} back-references so Studio sequences and compile warnings show scene ids and takeaways. Studio props edits are ephemeral in v1.

## Algorithms

A. parseAsk(ask) -> Brief (deterministic; first match wins, case-insensitive; CLI flags --seconds/--style override).
- CLOCK: (\d+):(\d\d). COMPOUND: N min (and)? (N sec | a half | half), so 'a minute and a half' = 90 and '1 min 30' = 90. RANGE: N (-|to) N UNIT gives the midpoint. SINGLE: N UNIT, including hyphen forms ('90-second'). NUMWORD: a/one=1, two=2, couple=2, few=3, three=3 followed by a unit. UNIT: min|minute(s)|m = 60; sec|second(s)|s = 1.
- No number: quick|short|brief|snappy|bite-sized|tl;dr = 60; deep dive|in-depth|detailed|thorough|comprehensive|long = 180; otherwise default 90.
- targetSeconds = clamp(round to 5 s, 60, 180); record source (explicit|keyword|default) and whether it was clamped (the CLI prints 'minimum is 60 s').
- Style: cartoon if cartoon|skit|sketch|story|dialogue|conversation|argue|debate|'between .+ and'; else explainer if explain|how (does|do|to)|why|what is|guide|tutorial|overview|history of; cartoon wins on conflict. Tone: funny|silly|humorous|comedic -> funny; serious|formal|professional -> serious; kids|eli5|simple -> simple. The LLM may refine style or tone only where the parser found nothing; the validator errors if S1 contradicts an explicit parse.

B. Words budget. Profiles: explainer {wpm 140, lines per scene 2.4, avg pause 0.3 s}, technical {wpm 125}, cartoon {wpm 150, lines per scene 4, avg pause 0.45 s}. After the first TTS run, wpm is replaced by the measured median (words / voice seconds) per voice from FitReport, stored in calibration.json. N = clamp(round(T/10), 6, 18); L = round(N x linesPerScene); overhead = 0.4 N + pause x L + 3.5 (title and outro holds); W = round((T - overhead) x wpm / 60). Explainer examples: T 60 gives N 6, W 116; 90 gives 9, 178; 120 gives 12, 240; 180 gives 18, 365. Cartoon 90 gives W about 167. Tolerances: total within 8% (error beyond 12%); each scene 12-45 words; first scene at most 30; sentence at most 20 words (warning above 15); dialogue line at most 20 words. Per-scene word_target = W / N, with hook about 25 and outro about 20.

C. Anchors. Regex \{#(a[1-8])\}. parseAnchors strips markers, collapses spaces, and records wordIndex. Errors: undefined or duplicate marker, beat referencing an undefined anchor, marker in both text and spoken, unused marker (autofix: strip it). Unused markers are not an error after autofix.

D. Validator layers (each finding {code, severity, path, message, allowed?}; error blocks, warn is reported).
- L1 parse: JSON.parse, id normalization (case-insensitive, trim), zod safeParse; zod invalid_value -> E2-style ref errors, too_big/too_small -> E3 limits.
- L2 catalog refs: every id exists; pose and expr supported by that character; slot names exist in the template; held_by and who exist in cast; icons exist.
- L3 slot limits: max chars per slot, max lines (chars / width estimate), item counts, chart series count; minimum across formats.
- L4 anchors: at least one spoken-word anchor beat in every shot that has narration; markers defined once; beat targets exist in the layout (reveal item3 requires 3 items); pose/expr beat targets are actors in that shot; beats between 1 and 8 per shot; warn if fewer than floor(words/8) beats.
- L5 budgets: total words, per-scene range, shot words at most 22 (warn) or 30 (error), shots per scene 1-4, scene count within N +-2, script lock (stage-2 lines equal script lines after stripping), silent shots need hold_ms of at least 1000.
- L6 variety: no same template in consecutive shots (a dialogue template may repeat if camera.focus alternates, at most 3 in a row); talking-head family at most 2 in a row (3 in cartoons); any one template at most 30% of shots (videos with at least 4 shots, except title and outro); same bg at most 2 consecutive scenes and at least 3 distinct bgs when N >= 6; same non-hold camera move at most 2 in a row and at least 3 distinct moves; at most 2 non-cut transition types; lead_template mismatch is a warning.
- L7 cast and voice: speakers exist; explainer has exactly one narrator; cartoon has at least 2 actors with char not none; distinct voices per speaker; a speaker with a body is on stage in their shot; an actor appears once per shot; the left/right side stays stable within a scene (warning).
- L8 text hygiene: spoken has no digits, symbols ($ % & / @ #), or URLs outside markers; spoken word count is between 1x and 3x of text; markers are absent from text when spoken is non-empty.
- Autofix before any LLM call, logged and idempotent: id case, trimming, strip unused markers, snap an id to the unique nearest within edit distance 2, clamp pause to the nearest allowed value, reorder markers' beats stably, replace stage-2 line text with the script line when they differ only by whitespace or markers.

E. Scoped repair. Group errors by scene. For each failing scene, one FIX call (same prefix, schema and effort): scene_task contains the current SceneBody, the error list (path, rule, actual, limit, allowed or top-3 nearest ids from a tag index), read-only neighbor facts, and 'return the full corrected scene; change only what the errors require; do not alter wording unless an error concerns it'. Attempt 2 carries the remaining errors. Replace a scene only if its error count decreased. Cross-scene variety errors are charged to the later unlocked scene; the earlier one is passed as a constraint, never rewritten. After at most 2 global passes, remaining variety errors become warnings; any remaining L1-L5 or L7 error exits with code 2 and a report, and the storyboard is still written with status needs_attention so the user can hand-edit it. S1 repair re-calls the whole script with the error list and adopts only the failing scenes by position; if the scene count changed, adopt the whole result.

F. Fit loop (after compile returns FitReport {total_s, scenes[{id, words, voice_s, total_s}], wps}). Repeat at most 2 times: err = (total - T)/T. Stop OK when |err| <= 0.15 and 60 <= total <= 180. Otherwise need = clamp(T, 60, 180) - total; delta_words = need x median(scene wps) x 0.85 (pauses and holds do not scale). Eligible scenes are unlocked and, when trimming, not hook or outro below 18 words. Trim: rank by words descending, cap 35% of a scene's words, keep at least 12. Expand: rank by words ascending among explain/data/story scenes, cap +40%, at most 45. Allocate greedily until 90% of delta_words is covered. REWRITE only those scenes ('trim to about k words, currently m; keep key facts and the visual intent'), re-validate, re-synthesize only changed lines, recompile. After 2 iterations, accept with a warning if within 25% and inside 60-180 s; otherwise exit 4 with a report, leaving `plan --refit` and manual edit as options.

G. Fan-out. Send scene 1, await its first stream event (cache entries become readable only once streaming begins), then run the remaining scenes with a concurrency-4 pool; repair and fit calls reuse the same prefix.

H. Revise grammar: ^(?:scene\s*)?(s?\d+)\s*[:\-]\s*(.+)$; 's3' resolves by id, '3' by position.

I. Cost: sum over calls of (input x pIn + cache_write_5m x p5 + cache_write_1h x p1h + cache_read x pRead + output x pOut), taking per-attempt rows from usage.iterations when a fallback ran. The pricing table lives in config with the date it was checked.

## Files and packages

- packages/storyboard/ (@ideareel/storyboard, pure TS, no Anthropic and no Remotion imports): src/types.ts (static zod), src/build-schema.ts (catalog to Script/SceneBody zod, wire schemas, schemaHash), src/anchors.ts (parseAnchors, shared with B), src/ids.ts, src/hash.ts, src/validate/{parse,catalog,limits,anchors,budget,variety,cast,text}.ts, src/autofix.ts, src/markdown.ts, src/schema-lint.ts, src/index.ts
- packages/planner/ (@ideareel/planner): src/llm/{client.ts (interface), anthropic.ts, replay.ts, scripted.ts, pricing.ts, usage.ts}, src/brief/{parse-ask.ts, budget.ts}, src/digest.ts, src/prompts/{system.md, fewshot-explainer.json, fewshot-dialogue.json, version.ts}, src/stages/{script.ts, scene.ts}, src/{plan.ts, revise.ts, repair.ts, fit.ts, store.ts}
- packages/planner/test/: unit tests, fuzz, golden/{explainer,cartoon}/ (storyboard.json, storyboard.md, fixtures), digest.snap, schema.snap; packages/planner/eval/: ideas.yaml, rubric.md, judge prompt, baselines/
- apps/cli/src/commands/{plan,validate}.ts plus the planner parts of make and doctor (doctor --llm, doctor --schema)
- videos/<slug>/{brief.json, script.json, storyboard.json, storyboard.md, report.json, llm.jsonl} and cache/llm/<sha>.json (gitignored)

## Testing

- Mock planner: LlmClient interface with Anthropic, Replay (fixtures matched by stage, scene and mode, strict mode by request hash) and Scripted implementations; IDEAREEL_LLM=live|replay|mock. A recorder mode (PLAN_RECORD=1) saves real responses as fixtures. B and C develop against golden storyboards with zero API spend.
- Golden storyboards: hand-authored explainer (90 s vaccine explainer, 9 scenes) and cartoon (90 s two-friend pineapple-pizza debate, 2 actors); both must pass all validator layers in CI, produce a snapshot of storyboard.md, and have their few-shot excerpts validated against the schema.
- Schema property and fuzz tests (fast-check): arbitraries built from the catalog generate valid storyboards that must pass L1-L8 and round-trip through JSON; the schema linter asserts zero optional properties, at most 2 anyOf sites, no oneOf or nullable, additionalProperties:false everywhere, wire-schema size under a byte budget; adding templates or props to the fixture catalog must not break the budget silently.
- Mutation tests: flip id case, delete or duplicate a marker, reference an undefined anchor, oversize a slot, remove a cast member, repeat a template three times, drop all beats; each mutation must raise the specific finding code, autofix must be idempotent, and repair-prompt rendering is snapshot-tested.
- parseAsk table tests (50+ phrases: '2 min', '90 seconds', '1-3 minutes', 'a minute and a half', 'quick', 'deep dive', '3:30', out-of-range, no hint), budget formula tests, parseAnchors edge cases (trailing marker, adjacent markers, punctuation, markers in text), fit-loop tests with synthetic FitReports (trim, expand, locked scenes, stop conditions).
- Prompt-regression eval set (12 ideas: 5 explainers, 4 cartoons, 1 very short ask, 1 very long ask, 1 benign biology topic that may trip classifiers) run manually with `ideareel eval` against live Opus 5.5, about $15-25 per full run. Hard metrics: first-pass validity, repairs per scene, warnings, word-budget error, variety stats, cost. Rubric 1-5 (LLM judge on Sonnet 5.5 plus human spot check): hook, one idea per scene, show-don't-tell, anchor placement, variety, narration naturalness, humor (cartoons), factual caution. Prompt PRs must show no mean drop over 0.3 and first-pass validity of at least 85%.
- Catalog-digest snapshot: digest.snap (text) plus a token-budget assertion; schema.snap stores schemaHash and size. Any catalog change surfaces as a reviewed diff, since it invalidates caches and may need an eval run.
- Cache tests: offline test that two scene-call requests share a byte-identical prefix (no timestamps, sorted keys); opt-in live smoke test asserting cache_read_input_tokens > 0 on the second identical call.

## Milestone slices

### P0 Contract and budget (no API spend, runs first, alongside catalog fixtures)

Work:
- Static zod types, build-schema from a fixture catalog (8 explainer templates, then dialogue templates), parseAnchors, id and hash utilities, schema linter
- parseAsk, budget formula, autofix, validator layers L1-L8
- Hand-authored golden explainer storyboard plus storyboard.md renderer
- Run spikes S1 and S2 BEFORE freezing the schema shape

Acceptance:
- Golden explainer validates; mutation tests pass
- Linter passes on the full-size synthetic catalog
- S1 and S2 pass (or the fallback ladder is applied and recorded)

### P1 Live planner for explainers

Work:
- AnthropicClient wrapper (stream, caching, fallbacks, usage log), digest builder, S1 script, S2 staging with warm-then-fan-out
- Spikes S3, S4, S5 against the real API
- CLI `plan` and `validate`

Acceptance:
- `ideareel plan 'how vaccines work'` produces a validator-clean storyboard.json and storyboard.md for 3 ideas
- Cache hits visible in llm.jsonl; cost within the estimate band
- Replay fixtures recorded for CI

### P2 Repair, revise and review loop

Work:
- Scoped FIX repair, merge-by-scene for S1, revise and restage commands, locks
- Invalidation report, `preview` watcher contract with B
- Spike S7 (anchor quality)

Acceptance:
- Injected faults are repaired in at most 2 attempts without touching other scenes
- `plan --revise 's3: funnier'` changes only s3 and re-synthesizes only s3's lines (checked with B's cache)

### P3 Duration control integrated with B's compiler

Work:
- Fit loop on B's FitReport, calibration.json from measured wps
- Spike S8 (marker survival through TTS, with B)

Acceptance:
- 3 asks (60 s, 'quick', '3 minutes') land within 15% and inside 60-180 s after at most 2 iterations
- Second video's budget uses measured wpm

### P4 Cartoon (needs C's character rig milestone)

Work:
- Dialogue templates, actors, props, reaction-shot rules, cartoon few-shot and profile, L6 and L7 cartoon rules
- Golden cartoon storyboard

Acceptance:
- `plan 'a funny skit about ...'` validates for 3 ideas; speaker on stage in every dialogue shot; acting variety stats meet the rules

### P5 Eval and hardening

Work:
- Eval set and judge, effort and model sweep (S6, S9, S10), refusal paths with fallbacks, doctor checks

Acceptance:
- Eval baseline recorded; median cost at most $2 per 90 s video at defaults, otherwise defaults switched to the cheaper settings the sweep supports

## Spikes

### S1: Does a full-size wire schema (one Layout branch per template for 14+ templates, Beat union, enums for about 60 props, 100 icons, 40 sfx, 12 bgs) compile and behave under the documented limits (24 optional, 16 union, 'Schema is too complex', 180 s compile timeout)?
- **How:** Generate the schema from a synthetic catalog at 1x and 2x size; send a trivial scene prompt to bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator via messages.stream with output_config.format; repeat 20 times; measure first-request vs later latency, usage.input_tokens (to size the injected schema text), and L2 pass rate.
- **Pass:** No 400; cold-start extra latency at most 30 s and warm at most 3 s; 20/20 parse; at least 95% of outputs pass catalog-ref validation first try; injected schema at most 6K tokens at 1x.
- **If it fails:** Ladder: (1) demote icons to free strings plus Node resolver; (2) demote props and sfx; (3) replace Layout union with one generic slot list {slot, text, items[]} validated per template in Node; (4) split S2 into two calls (layout, then beats).

### S2: Does zod 4.6.7 plus the SDK's zodOutputFormat emit an acceptable wire schema (shared $defs enums, discriminated union as anyOf after SDK oneOf conversion, numeric literal enums, no type arrays, constraints moved to descriptions)?
- **How:** Emit the JSON schema from the real builder and run lintSchema; send it once; validate sample outputs with the original zod.
- **Pass:** Lint passes (0 optional, at most 2 anyOf, no oneOf, no type arrays); API accepts; .max()/.min() values appear in descriptions.
- **If it fails:** Write the JSON Schema directly from the manifests and use zod only for validation; pass it as a raw output_config.format {type:'json_schema', schema}.

### S3: Do fallbacks:'default' (beta server-side-fallback-2026-07-01) on client.beta.messages.stream, structured outputs, cache_control 1 h and effort work together, and what does the final message expose (parsed_output, fallback blocks, usage.iterations)?
- **How:** One real request with all params; inspect the response; test refusal handling against recorded or mock responses only (do not try to provoke a classifier).
- **Pass:** No 400; JSON text block parses; usage fields present; mock refusal path exits with the documented code.
- **If it fails:** Use plain client.messages.stream without fallbacks plus SDK betaRefusalFallbackMiddleware or our own retry on claude-opus-5; document the limitation.

### S4: Is the prompt cache actually hit, including 1 h TTL on BP1/BP2 before a 5 m BP3, the format-per-stage split, and the warm-first fan-out?
- **How:** 3 sequential then 4 parallel scene calls; compare cache_creation (5m/1h split) and cache_read; then change effort or format to confirm invalidation.
- **Pass:** Calls 2+ read at least 90% of the static prefix; parallel calls after the first-event wait read it; no 400 on TTL ordering.
- **If it fails:** Drop BP3, use one 1 h breakpoint after the digest, or run the first two scenes sequentially before fan-out.

### S5/S9: What are real latency and cost per video?
- **How:** Run the 12-idea eval with llm.jsonl logging at effort high.
- **Pass:** Median at most $2 per 90 s video, wall-clock at most 6 min for plan; thinking-token share recorded.
- **If it fails:** Switch S2 and repair to effort medium (S10) or to Sonnet 5.5; reduce concurrency or max_tokens.

### S6: Does the staged pipeline match or beat a single-call storyboard?
- **How:** 5 ideas at 90 s and 180 s, both variants on the same schema, scored by validators, rubric and cost.
- **Pass:** Staged first-pass validity at least single minus 5 points and rubric at least single minus 0.3.
- **If it fails:** Keep S1, replace S2 with one call returning SceneBody[]; keep the scene primitive for repair and revise.

### S7: Are {#aN} markers placed on the right word?
- **How:** 30 generated scenes; LLM-judge and human review of 10; measure fraction within 1 word of the intended content word, and uniqueness after autofix.
- **Pass:** At least 90% on target, 100% valid after autofix.
- **If it fails:** Change to quoted-word anchors (line, word, nth) or phrase-level anchors, keeping parseAnchors as the single resolver.

### S8 (with B): Do markers survive TTS normalization and Kokoro token alignment?
- **How:** 200 lines with numbers, acronyms and hyphens; map wordIndex to aligned tokens.
- **Pass:** At least 99% of anchors resolve to the intended word; failures degrade to line start with a warning.
- **If it fails:** Have the planner pre-normalize spoken with the same normalizer B uses before inserting markers.

### S10: Does effort medium for S2/repair match high?
- **How:** Eval subset at both settings.
- **Pass:** Rubric within 0.2 and repairs per scene not higher.
- **If it fails:** Keep high.

## Risks

- [high] Structured-output grammar limits (24 optional, 16 union, internal 'too complex', 180 s compile) are hit as the catalog grows. - Zero optionals, two union sites, shared $defs, CI schema linter with byte budget, ENUM_BUDGET demotion ladder, spike S1 before freezing.
- [medium] Opus 5.5 always-on thinking inflates cost and can truncate output (max_tokens includes thinking). - Generous max_tokens, retry once at 2x, effort pinned and sweepable, per-run cost cap, usage log.
- [medium] Anchors land on the wrong words, so visuals feel unsynchronized. - Inline markers, L4 checks, storyboard.md renders anchors visibly, S7 eval, fallback anchor syntax behind one resolver.
- [medium] Text overflow in 9:16 or on long slot content. - Use the minimum limit across formats from manifests, L3, repair with exact counts, ask C for a font-metric estimate function.
- [medium] Classifier refusals on benign topics. - fallbacks default opt-in, clear user message with category, no reasoning-style fields, eval includes a biology topic.
- [medium] Repetitive or flat cartoon acting. - Variety budget in validators, expression/pose beats required in reaction shots, menu hints in the digest, P4 acceptance on variety stats.
- [low] Catalog changes silently change prompts, schemas and caches. - Digest and schema snapshots, catalogHash in provenance, validate warns on stale storyboards.
- [low] Model returns enum values with different capitalization or invented cast ids. - Case-insensitive normalization, cast-id validation with scoped repair.
- [low] Parallel staging yields stylistic drift between scenes. - Script lock, full script in run_context, lead templates planned in S1; S6 measures against the single-call variant.

## Interface requests to other areas

- To C (catalog), manifest planner block per entry: a menu line of at most 110 characters (use when / avoid when), tags, and for templates: family (explainer|data|dialogue|title|outro), talking_head flag, uses_background flag, avoid_repeat_within, and slots[] drawn from a closed kind vocabulary {text, text_list, item_list, chart, actor, prop} with max_chars per format (planner takes the minimum), max_lines, min_items, max_items, actor and prop slot names, and reveal/emphasis target slot names.
- To C: publish closed vocabularies as data: stageSlots (about 40 names), emphasis styles, camera moves with focus semantics, transitions, music moods, palettes, a llm_menu flag on icons (about 100), and SHARED pose and expression vocabularies across characters plus each character's supported subset.
- To C: ids are lowercase dotted ASCII with no spaces or capitals, at most 24 characters, stable across versions; export loadCatalog() (typed) plus catalogHash; a pure checkShotFit(shot, format) estimate based on font metrics that validators can call without Chrome; reveal and emphasis must tolerate targets that resolve to nothing without crashing.
- To B (compiler/audio): compile() consumes the validated Storyboard, uses parseAnchors from @ideareel/storyboard to strip markers and resolve wordIndex to aligned word onset/end, and must degrade an unresolved anchor to line start with a structured warning {code, sceneId, shotId, message} that the planner shows in report.json.
- To B: return FitReport {total_s, scenes[{id, words, voice_s, total_s}], wps_by_voice}; the TTS cache key must hash marker-stripped spoken text, voice id and pronunciation overrides, never markers; expose voices as catalog entries {id, gender, tone, speed} so cast.voice can be an enum.
- To B: publish compile constants the contract refers to: sync lead cap (default about 250 ms), after-offset, scene boundary padding; define hold_ms as a minimum shot duration and pause_after_ms as a hint it may stretch; carry {sceneId, shotId, lineId, beatIndex} back-references on every ResolvedTimeline segment and per-scene frame ranges for `preview --scene`.
- To both: ResolvedTimeline must not depend on format (frames identical for 16:9 and 9:16), so a second aspect ratio needs no LLM or TTS calls.

## Open questions for the owner

- Is an expected cost of about $1-1.5 per 90 s video acceptable with bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator at effort high, or should the default be claude-sonnet-5-5 (about half the price) until the eval shows a quality gap?
- Should `ideareel make` pause for approval after the script stage by default, or run straight through and rely on the storyboard review step?
- Is English-only narration acceptable for v1 (Kokoro timestamps are English-only)?
- Do you have an ANTHROPIC_API_KEY, and do you want a hard default spend cap per run (I propose $5)?


# Integration: reconciled architecture, repo layout, CLI, QA, milestones

> Exported from the integrator's output of the 2026-11-30 design pass. This is the authoritative reconciliation of the three specialist specs.

## Architecture summary

Seven pnpm packages plus a Python voice worker, with one-way dependencies: catalog (YAML manifests, design tokens, slot specs, license enforcement, generated ids/menu/digest; no React) -> contracts (zod types for the two JSON contracts, anchor and hash utilities) -> planner, audio, compiler, renderer -> cli. Flow: idea -> deterministic ask parser -> Claude script call -> parallel per-scene staging calls (schema generated from the catalog; validators, autofix, scoped repair) -> storyboard.json, the single editable artifact -> per-line TTS (Kokoro through a JSON-lines worker; macOS say for dev) producing word/phoneme times -> pure compiler (integer 30 fps frames, audio is the clock, transitions only at scene boundaries, word-anchored beats, viseme tracks, ducking, captions for both formats) -> timeline.json -> Node-built stems and ffmpeg master -> Remotion interpreter renders each format muted in a worker subprocess -> ffmpeg mux, QA gates, credits. Remotion and React exist only in packages/renderer; everything upstream is renderer-agnostic JSON, so a fallback renderer could consume timeline.json later. Review loop: make stops after compile; the user edits storyboard.json or runs preview (Studio over timeline.json), then render. Every stage is content-addressed, so a one-line edit re-synthesizes one line and the second format costs only rendering. Scope cuts: front-view rig for two characters, 11 explainer plus 4 character templates, procedural music/SFX, English only, no whisper, pitch shifting, side views or walking in v1.

## Contract conflicts and decisions

### Narration text vs spoken text
- **Positions:** A: text + spoken, markers inside spoken. B: text only, deterministic text-prep, say[] overrides by word index. Research file: text + spoken.
- **Decision:** One Line.text field (captions AND TTS source) carrying inline {#a1} anchor markers. No spoken field and no say[] index overrides. Pronunciation comes from pronunciations.yaml plus deterministic acronym/symbol rules; digits are left to the engines (misaki and say expand them). The prompt tells Claude to write for the ear.
- **Why:** Removes a second string that can drift from captions, cuts output tokens, deletes A's marker-through-TTS risk (S8); B's char-span map already maps one display word to N spoken tokens.

### Beat anchoring
- **Positions:** A: markers + required at + sync. B: quoted word, nth, edge, offset_ms, or shot_ms, with at optional.
- **Decision:** A's inline markers. Beat = {at: a1..a8|start|end, sync: lead|on|after}. One shared parseAnchors in @ideareel/contracts. B's quoted-word/nth/edge/offset_ms and shot_ms anchors are dropped (use start/end, or hold_ms for silent shots).
- **Why:** Markers survive edits and LLM miscounting; one resolver; fewer fields per beat.

### Beat acts and target vocabulary
- **Positions:** A: 6 acts and StageSlot enum. C: 15 acts and token grammar like bar:i, point:i, actor:id.
- **Decision:** v1 acts: reveal, emphasize, pose, expr, look, emote, point, sfx, camera. Targets are ONE flat catalog-generated TargetId enum with 1-based names (item2, bar3, node1, host, visual). Actor acts use who: CastId. Deferred acts: hide, hold, move, face, spawn, countUp (automatic on reveal), sit.
- **Why:** One closed vocabulary shared by schema, validator, compiler and interpreter; smaller Beat union; no string parsing downstream.

### Beat lead frames
- **Positions:** B: CompilerConfig.lead table. C: leadFrames applied by the interpreter.
- **Decision:** Numbers live in catalog beat_actions.yaml (C). The compiler applies them exactly once (sync=lead subtracts leadFrames, on = word onset, after = word end). Timeline beat frames are final; the interpreter applies no lead.
- **Why:** Double application would shift visuals twice; keeps the interpreter dumb and the timeline renderer-agnostic.

### Missing or sparse beats
- **Positions:** A: validator warns when beats are sparse. B: at-less beats spread evenly. C: asks B to synthesize reveals.
- **Decision:** Storyboard requires at on every beat. The compiler synthesizes reveal beats for any ordinal target (items, bars, nodes, events) lacking one, spread over the shot's speech with at least 6 frames spacing, and emits an info diag. No at-less beats exist.
- **Why:** Nothing stays hidden if Claude forgets an item.

### Timeline shape
- **Positions:** B: flat shots plus scenes list, formats '16:9'|'9:16'. C: nested scenes, startFrame, seed, cast, visemes per line.
- **Decision:** Nested scenes[].shots[]; field names from/frames everywhere (C's startFrame/durationFrames renamed); seed = key prefix; cast[] included; visemes top-level per cast; format keys landscape|portrait (CLI accepts 16:9|9:16).
- **Why:** TransitionSeries wants scenes as the unit; one naming scheme avoids adapter code.

### Where transitions live
- **Positions:** A: scene-level. B: per-shot enter. C: per-scene via TransitionSeries.
- **Decision:** Scene boundaries only: Scene.transition_in (tr.cut allowed); shots inside a scene are hard cuts. Timeline: scene.transitionIn {id, frames}. Max two non-cut transition types per video.
- **Why:** Matches A's validators and Remotion's rules (no adjacent transitions, transition no longer than neighbours).

### Viseme and caption data layout
- **Positions:** B: per-cast keyframes, cues with word ranges. C: per-line visemes, cues as lines of timed words.
- **Decision:** B's: top-level visemes per cast id (lead and smoothing already applied; hold until next key) and captions {words[], cues[format] with lines:string[] and w:[first,last] word range}. The interpreter derives karaoke words from the range.
- **Why:** B computes them; the interpreter then needs no active-line logic.

### Studio preview audio field
- **Positions:** B: previewMix wav. C: studioMix 'any decodable' file.
- **Decision:** audio.previewMix = wav path relative to <project>/work/public (Studio --public-dir). Final renders are muted; the master wav is muxed by ffmpeg.
- **Why:** One name, one format, no ambiguity.

### Duplicated timing and caption constants
- **Positions:** B: CompilerConfig.captions and timing(shot). C: tokens.captions and durations{min,typical,max}.
- **Decision:** Catalog owns numbers: tokens.captions (landscape 2x42, portrait 3x26 chars), template timing {leadIn,min,tail,beatTail} in frames, transition frames 8-15 (default 10). CompilerConfig keeps only algorithm constants (gaps, duck, hold). hold_ms is a minimum shot length.
- **Why:** One source of truth; the renderer layout and the caption segmenter cannot disagree.

### Template ids and slot/data shapes
- **Positions:** A: tpl.dialogue_two, value as string, series. C: data{...} with optional fields, ordinal slots item1..5.
- **Decision:** C's ids (tpl.dialogue_two_shot, tpl.dialogue_solo, tpl.reaction, tpl.narrator_mascot, ...). Manifest slot kinds are the single source; Claude fields are flat, required, with sentinels (big_number: value:number, prefix, suffix, decimals; chart_bar: bars[{label,value}], unit, highlight:''). Storyboard uses arrays for lists; the compiler flattens to slot map item1..n and data in the timeline.
- **Why:** No optionals for structured outputs; renderer keeps its slot grammar.

### Id format and vocabularies
- **Positions:** A: max 24 chars, pose.talk style. C: longer ids, bare poses, talk_a/talk_b.
- **Decision:** Asset ids dotted lowercase [a-z0-9._], max 48 chars, no pack segment for props (prop.laptop). Closed vocabularies are bare lowercase enums (pose, expr, emote, look, style, sync, anchor, mood). LLM sees pose 'talk'; the rig alternates talk_a/talk_b itself.
- **Why:** Icon ids need length; fewer tokens in the digest; talk gestures are auto-acting, not planning.

### Voices
- **Positions:** A: VoiceId enum. B: VoiceSpec inside character manifest, pitch and blends. C: voices.allowed.
- **Decision:** voice.* catalog entries hold VoiceSpec {kokoro:{voice,speed}, say:{voice,rate}, gainDb}; character manifests list voices.allowed; Cast.voice is validated against it. v1 has no pitch shifting or blends (fields reserved).
- **Why:** Enum for Claude, spec for audio, allow-list for casting; pitch/blend adds time-scale math for no proven need.

### Fit report and re-prompt math
- **Positions:** A: computes delta_words and eligible scenes. B: also emits deltaWords and order.
- **Decision:** B emits measurements only: {targetS, actualS, devPct, status, scenes[{id,frames,words,voiceSeconds}], wpsByVoice}. The planner computes which scenes to trim/expand. B's deltaWords and order fields are removed.
- **Why:** One owner for the algorithm.

### Package ownership of shared code
- **Positions:** A: @ideareel/storyboard has parseAnchors. B: @ideareel/timeline has splitDisplayWords. C: catalog and renderer.
- **Decision:** @ideareel/contracts owns both JSON contracts, parseAnchors, splitDisplayWords, hashing, frame helpers. @ideareel/catalog owns ids/manifests/vocabularies/tokens. No second implementation anywhere.
- **Why:** Fewer packages for a hobbyist; anchor resolution is used by planner, compiler and tests.

### Cache, run and home locations
- **Positions:** A: videos/<slug>, cache/llm. B: .ideareel/cache and ~/.ideareel. C: .cache/bundle and .cache/vr.
- **Decision:** Repo .ideareel/cache/{llm,tts,pcm,align,bundle,vr,bench}; user home ~/.ideareel/{venv,hf,voice.lock.json,user-assets,setup-log.jsonl}; projects videos/<yyyymmdd-slug>/; nothing in $TMPDIR (a $TMPDIR bundle vanished mid-render in a reported issue).
- **Why:** One layout the CLI and docs can describe.

### Node-side text-fit estimator
- **Positions:** A: wants checkShotFit(shot, format) callable without Chrome. C: fitting needs fonts in Chrome.
- **Decision:** No Node-side font metrics. Validators use manifest limits (minimum across formats), proven in Chrome by assets verify-limits and enforced per shot by check.
- **Why:** Avoids a second, drifting measurement implementation.

### Actor state carry-over
- **Positions:** A: explicit per shot. C: asks B to carry state across shots.
- **Decision:** Storyboard states every actor (slot, pose, expr, facing) in every shot. The compiler only resolves facing:auto, view (front-only in v1) and look defaults.
- **Why:** No hidden inference; hand edits stay predictable.

### Pause semantics
- **Positions:** A: five-value enum hint. B: 0..3000 clamp, 0 continuous.
- **Decision:** pause_after_ms in {0,250,500,800,1200}; 0 = continuous inside a shot. Across shot/scene boundaries the compiler enforces holdOut+transition+holdIn and emits GAP_EXTENDED instead of overlapping speech.
- **Why:** Enum for Claude, numeric guard for correctness.

### Music vocabulary and measured facts
- **Positions:** A: MoodId enum. B: mood tags and sidecar. C: owns vocabulary and credits.
- **Decision:** Catalog owns MoodId and music/sfx manifests; audio's sha256-keyed audio-index sidecar adds measured LUFS/peak/onset and is merged by loadCatalog().
- **Why:** Manifests stay hand-authored; measurements stay derived.

## Final contracts

```text
OWNERSHIP: @ideareel/contracts = Storyboard, ResolvedTimeline, UtteranceFacts, text/anchor utils, hashing. @ideareel/catalog = ids, manifests, vocabularies, tokens, beat_actions, voice presets. planner owns LlmClient and planner-only wire types (Script, ScriptScene, SceneBody). audio owns TtsEngine and the worker protocol (B's JSON-lines protocol v1 unchanged, minus pitch/blend). compiler owns algorithm constants. TypeScript below is illustrative; zod is the source.

// ---------- common ----------
export const FPS = 30, SR = 48000, SPF = 1600;               // SPF = SR/FPS; all frames/samples are integers
export type Frame = number; export type Sample = number;
export type FormatId = 'landscape' | 'portrait';             // CLI also accepts 16:9 | 9:16
export type Diag = { level:'info'|'warn'|'error'; code:string; msg:string; ref?:string };
export type AnchorId = 'start'|'end'|'a1'|'a2'|'a3'|'a4'|'a5'|'a6'|'a7'|'a8';
// asset ids: dotted lowercase [a-z0-9._], <=48 chars: char.juno bg.paper prop.laptop icon.lucide.rocket tpl.bullets tr.fade cam.push_in sfx.pop music.calm_1 voice.narrator_f pal.paper
// closed vocabularies are bare lowercase enums: pose expr emote look emphasis-style sync target mood
export function parseAnchors(s:string): { clean:string; words:string[]; anchors:{ id:AnchorId; wordIndex:number }[] };
//  marker {#aN} sits immediately BEFORE its word; words = clean.split(/\s+/); trailing marker => wordIndex = words.length;
//  a1..a8 unique per shot, reading order; start/end reserved (shot start/end), never inline.
export function sha256(x:string|Uint8Array):string; export function canonicalJson(v:unknown):string;  // sorted keys; no clocks, no randomness

// ---------- Storyboard 'ideareel.storyboard/1' (Claude + Node; renderer-agnostic; no pixels, no authored durations) ----------
// LLM wire rules: every field required; sentinels ('' | [] | 0 | 'default' | 'none') instead of optional/null; unions only at Layout and Beat; shared $defs enum per id kind; no recursion; generated from catalog; Node assigns every id and hash.
export type Cast  = { id:string /*[a-z][a-z0-9_]{0,11}*/; name:string; role:'narrator'|'actor'; char:CharId|'none'; variant:VariantId|'default'; voice:VoiceId };
export type Line  = { speaker:CastId; text:string /*<=220; captions AND TTS source; may hold {#aN}; write for the ear*/; pause_after_ms:0|250|500|800|1200 };
export type Actor = { who:CastId; slot:ActorSlot /*per template*/; pose:PoseId; expr:ExprId; facing:'auto'|'front'|'left'|'right' };
export type AssetRef = { ref:PropId|IconId; slot:AssetSlot; held_by:CastId|'' };
export type Layout =   // one branch per catalog template; keys exist only for slot kinds the manifest declares
  | { template:'tpl.title';      slots:{ title:string; subtitle:string }; actors:Actor[] /*host 0..1*/ }
  | { template:'tpl.bullets';    slots:{ title:string; items:{ text:string; icon:IconId }[] /*2..5*/ }; props:AssetRef[] }
  | { template:'tpl.big_number'; slots:{ value:number; prefix:string; suffix:string; decimals:0|1|2; label:string; context:string }; props:AssetRef[]; actors:Actor[] }
  | { template:'tpl.chart_bar';  slots:{ title:string; unit:string; bars:{ label:string; value:number }[] /*2..6*/; highlight:string } }
  | { template:'tpl.dialogue_two_shot'; slots:{ lower_third:string }; actors:Actor[] /*left,right*/; props:AssetRef[] }
  | ...;
export type TargetId = /* closed, catalog-generated, 1-based: title subtitle body value label context headline cta quote term definition example verdict visual host left right center lower_third item1..item5 step1..step4 bar1..bar6 node1..node5 event1..event5 left1..left4 right1..right4. Each template manifest lists its legal beatTargets. */;
export type Beat = { at:AnchorId; sync:'lead'|'on'|'after' } & (
  | { act:'reveal';   target:TargetId }
  | { act:'emphasize'; target:TargetId; style:'pulse'|'underline'|'highlight'|'shake' }
  | { act:'pose';  who:CastId; value:PoseId }   | { act:'expr';  who:CastId; value:ExprId }
  | { act:'look';  who:CastId; value:LookId }   | { act:'emote'; who:CastId; value:EmoteId }
  | { act:'point'; who:CastId; target:TargetId }
  | { act:'sfx'; ref:SfxId } | { act:'camera'; move:CamId; focus:TargetId|'full' } );
export type Shot  = { id:string; layout:Layout; camera:{ move:CamId; focus:TargetId|'full' }; lines:(Line&{ id:string })[]; beats:Beat[]; hold_ms:0|1000|2000|3000 /*minimum shot length*/ };
export type Scene = { id:string; kind:'hook'|'explain'|'data'|'story'|'dialogue'|'recap'|'outro'; takeaway:string; bg:BgId; energy:'low'|'mid'|'high'; transition_in:TransitionId /*tr.cut allowed*/; hint:{ words:number; seconds:number }; locked:boolean; hash:string; shots:Shot[] };
export type Storyboard = { schema:'ideareel.storyboard/1'; meta:{ title:string; logline:string; style:'explainer'|'cartoon'|'mixed'; music_mood:MoodId; palette:PaletteId; idea:string; ask:string; target_seconds:number; provenance:{ promptVersion; model; effort; catalogHash; schemaHash; costUsd; createdAt } }; cast:Cast[]; scenes:Scene[] };
// Rules: ids immutable (inserts take max+1); transitions only at scene boundaries; one music bed chosen by mood; sfx only through beats; every beat/anchor/target must exist in its shot; every actor state explicit per shot; scene.hash = sha256(canonical scene minus ids/hash).

// ---------- Catalog (owned by @ideareel/catalog) ----------
Manifest base { id, kind:'character'|'background'|'prop'|'icon'|'template'|'transition'|'camera'|'music'|'sfx'|'voice'|'font'|'palette', version, tags[], description_for_llm, use_when, avoid_when, license (SPDX allow-list | 'LicenseRef-ideareel-original' | 'LicenseRef-user-supplied'), source, author, attribution_required, attribution_text, redistributable, files:{path,sha256}[] }
TemplateManifest += { family:'explainer'|'character'; talkingHead:boolean; usesBackground:boolean; avoidRepeatWithin:number; slots:Record<string,SlotSpec>; beatTargets:TargetId[]; acts:ActId[]; timing:{ leadIn; min; tail; beatTail } /*frames@30*/; layout:{ landscape; portrait } }
SlotSpec kinds: text{role,maxChars,maxLines,minFont,maxFont} | items{min,max,itemMaxChars,icon} | bars{min,max,labelMax} | nodes | events | number | actor{names,min,max} | asset{names,accepts:('prop'|'icon')[]}; limits are per format, planner/validators use the minimum.
CharacterManifest += { parts, poses:PoseId[], expressions:ExprId[], visemes:Shape[], variants[], voices:{ allowed:VoiceId[] } }
VoicePreset { kokoro?:{ voice:string; speed:number }; say?:{ voice:string; rate:number }; gainDb:number }
BeatActSpec { act; targetKind:'slot'|'actor'|'none'; valueEnum?:string[]; leadFrames:number; defaultFrames:number; defaultSfx?:SfxId }   // beat_actions.yaml = the single source of lead
tokens: palettes, type scale, spring presets, safe areas (5%, +12% bottom in portrait), zones, ground lines, captions{landscape:2x42, portrait:3x26}, transition frames 8..15 (default 10)
loadCatalog(); catalogHash; CatalogView { voice(voiceId), shapes(char), transition(id).frames, timing(template), beatLead(act), music(id), sfx(id){onsetMs}, caption(format) }

// ---------- Audio facts (audio -> compiler) ----------
UtteranceFacts { key; pcm:path /*f32le mono 48k, trimmed*/; samples; rmsDb; peakDb; words:{ i:number /*display word index*/; t0:Sample; t1:Sample; est?:boolean }[]; phones?:{ s; t0; t1 }[]; timing:'native'|'proportional' }
Cache keys k1/k2/k3 hash marker-stripped text, voice preset, engine fingerprint (versions, device), seed. Anchor markers never reach a key.

// ---------- ResolvedTimeline 'ideareel.timeline/1' (compiler output; identical frames for both formats) ----------
interface ResolvedTimeline { schema; key:string /*sha256(storyboard, catalogHash, facts keys, cfg, compilerVersion)*/; seed:string /*key prefix*/; fps:30; sr:48000; totalFrames:Frame;
  meta:{ title; palette; musicMood }; cast:{ id; name; char; variant; role }[];
  scenes:{ id; from:Frame; frames:number /*incl. overlap tail*/; bg; transitionIn?:{ id; frames }; shots:ResolvedShot[] }[];
  visemes:Record<CastId,[Frame,Shape][]>;   // hold until next key; first [0,'X']; lead and smoothing applied
  captions:{ words:{ i; line; text; from; to }[]; cues:Record<FormatId,{ n; from; to; lines:string[]; w:[number,number]; cast }[]> };
  audio:AudioPlan; fit:FitReport; diagnostics:Diag[] }
ResolvedShot { id; from; frames; contentFrom; contentTo; template; text:Record<string,string> /*flattened item1..n*/; data:Record<string,unknown>; actors:{ ref; slot; view:'front'; facing:'left'|'right'; pose; expr; look }[]; props:{ ref; slot; heldBy? }[]; camera:{ move; focus }; lines:{ id; cast; text; from; to; words:{ i; text; from; to; est? }[] }[]; beats:{ frame; act; target?; who?; value?; style?; ref?; src:'word'|'start'|'end'|'spread'; anchor?:{ line; word } }[] }
AudioPlan { totalSamples /*=totalFrames*1600*/; previewMix?:string; narration:{ line; cast; file; offset /*%1600==0*/; length; gainDb }[]; music:{ asset; file; from; to; gainDb; loop:'none'|'seamless'|'xfade'; xfadeFrames; fadeInFrames; fadeOutFrames; duck:boolean }[]; duck:[Frame,number][] /*piecewise-linear dB<=0*/; sfx:{ asset; file; offset; gainDb; src }[]; master:{ lufs:-14; tp:-1.5 } }
FitReport { targetS; actualS; devPct; status:'ok'|'trim'|'expand'|'out_of_range'; scenes:{ id; frames; words; voiceSeconds }[]; wpsByVoice:Record<VoiceId,number> }   // measurements only
compileTimeline({ storyboard, facts:Record<lineId,UtteranceFacts>, catalog:CatalogView, cfg:CompilerConfig, targetS }) => { timeline, diags }   // pure
INVARIANTS: totalFrames = sum(scene.frames) - sum(transition frames); scene i starts at sum(prior frames) - sum(transitions up to i); no narration inside an overlap window; beat frames are final (lead applied once, by the compiler); nothing format-specific except captions.cues; recompile is byte-identical.
INTERPRETER OBLIGATIONS (renderer): TransitionSeries over scenes using linearTiming only (springTiming derives its own duration); Sequence per shot at shot.from - scene.from; assert the scene arithmetic and throw on mismatch; dispatch beats by frame with no lead math; render muted; Studio plays one audio.previewMix; text sized by fitTextOnNLines clamped to manifest min/max (never below min: clip and log an IDEAREEL_LAYOUT event).
REVIEW SURFACE: storyboard.json is edited by hand or by plan --revise; storyboard.md is generated and never edited; Studio reads timeline props only (view props are ephemeral).
```

## Repo layout

```text
LOCAL REPO: /Users/ptripathi/.personal/hobby/ideareel, git init -b main, no remote.

ideareel/
  package.json            private; packageManager pnpm@12.14.0; engines.node >=24; scripts: ideareel, verify, test, test:render, test:live, typecheck, lint, catalog:build, eval, spike:*
  pnpm-workspace.yaml     packages: ['packages/*']
  pnpm-lock.yaml          committed. remotion and every @remotion/* exact 4.0.547; zod exact 4.6.7; @anthropic-ai/sdk exact 1.14.0
  tsconfig.base.json      strict, module nodenext, noEmit, erasableSyntaxOnly, verbatimModuleSyntax, allowImportingTsExtensions. Sources run directly under Node type stripping (verified working on v26.12.0): NO build step, tsc is typecheck only. Workspace packages export ./src/index.ts. TSX is never imported by Node-run code (renderer TSX is consumed only by Remotion's bundler and by vitest).
  eslint.config.js        (1) import-boundary rules per package (below); (2) frame-purity rules scoped to renderer templates/backgrounds/rig/compositions/captions/overlays: ban Math.random, Date, performance.now, timers, requestAnimationFrame, fetch, useState-driven animation, CSS transition/animation props
  vitest.config.ts        projects: unit (default, no browser, no network) | render (Chrome, serial) | live (needs IDEAREEL_LIVE=1)
  ideareel.config.json    committed defaults, zod-validated; user overrides in ~/.ideareel/config.json
  .env.example  .gitignore  .gitattributes (png/wav binary)  .nvmrc  LICENSE  README.md  CLAUDE.md  THIRD_PARTY_LICENSES.md (generated, committed)
  docs/                   ARCHITECTURE.md CONTRACTS.md CLI.md CATALOG.md PROMPTS.md SPIKES.md DECISIONS.md TROUBLESHOOTING.md LICENSES.md
  packages/
    catalog/    @ideareel/catalog   deps: zod, yaml. No React.
        assets/{characters,backgrounds,props,icons,templates,voices,music,sfx}/ (YAML manifests + SVG sources; icons vendored from lucide-static with licence files)
        assets/{transitions,camera_moves,beat_actions,palettes,pronunciations}.yaml
        src/{manifest.ts, tokens/, license.ts, credits.ts, menu.ts, catalog.ts}   loadCatalog(), CatalogView, catalogHash
        scripts/{build-catalog,ingest-icons,lint-assets,gen-sfx,gen-music}.ts
        generated/ (gitignored)  ids.ts catalog.json menu.txt digest.txt assets.ts
    contracts/  @ideareel/contracts deps: zod, catalog
        src/{common,text (parseAnchors, splitDisplayWords), hash, storyboard/{types,build-schema,schema-lint}, timeline/{types,schema}, facts}
    planner/    @ideareel/planner   deps: @anthropic-ai/sdk, contracts, catalog
        src/{llm/{client,anthropic,replay,scripted,pricing,usage}, brief/{parse-ask,budget}, digest, prompts/{system.md,fewshot-*.json,version}, stages/{script,scene}, validate/{L1..L8}, autofix, repair, fit, revise, markdown, store}
    audio/      @ideareel/audio     deps: contracts, catalog (node:child_process only; no ffmpeg wrapper libs)
        src/{text/{prep,lexicon}, tts/{engine,kokoro,say,fake}, align/, pcm/, mix/{stems,duck,graph,master,gate,preview}, captions/{srt,vtt}, index-audio}
    compiler/   @ideareel/compiler  pure, no IO; deps: contracts, catalog
        src/{compile,layout,beats,duck,captions,visemes,fit-report,config}
    renderer/   @ideareel/renderer  THE ONLY package depending on remotion, @remotion/*, react, react-dom, @fontsource/*
        src/engine/        pure TS, no React: plan.ts, geometry.ts, camera.ts, ik.ts, tracks.ts, fit.ts (unit-tested without a browser)
        src/{Root.tsx,index.ts,compositions/,templates/,backgrounds/,rig/{juno,bolt,mouth,eyes,idle},captions/,overlays/}
        src/node/          the only importer of @remotion/bundler and @remotion/renderer: bundle, render, stills, check, studio, worker (subprocess, JSON-line progress)
    cli/        @ideareel/cli       deps: all packages, commander. src/{bin,commands/*,pipeline/{make,fit-loop,review},project,config,doctor,setup,qa}
  python/voice-worker/  tts_worker.py prefetch.py requirements.in requirements.lock.txt README.md
  fixtures/
    golden/{explainer-90s,cartoon-90s}/   storyboard.json, storyboard.md snapshot, facts.json (FakeTts), timeline.json
    catalog-synthetic/                    full-size synthetic catalog for schema spikes and lint tests
    llm-replay/  kokoro/  stills/         recorded LLM responses, recorded worker JSON (no audio), golden PNGs (about 3 MB total)
  spikes/        spike scripts and RESULTS notes (results summarized in docs/SPIKES.md)
  tools/         check-large-files.ts, licence-report.ts
  videos/        gitignored project outputs
  .ideareel/     gitignored caches
  ~/.ideareel/   user home: venv, hf, voice.lock.json, user-assets, setup-log.jsonl, config.json

DEPENDENCY RULES (enforced by eslint no-restricted-imports plus a unit test that reads every package.json)
- catalog imports nothing internal. contracts imports catalog only. compiler/planner/audio import contracts and catalog only; they never import each other. renderer imports contracts and catalog. cli may import everything.
- remotion, @remotion/*, react, react-dom, @fontsource/* appear only in packages/renderer/package.json. @remotion/bundler and @remotion/renderer are imported only under renderer/src/node. renderer/src/engine and catalog must not import React.
- @anthropic-ai/sdk only in planner. No package other than cli reads process.env directly (config passes values down).
- The renderer consumes only the ResolvedTimeline JSON and catalog data, so replacing it later (HyperFrames or canvas) touches one package.

BUILD ORDER: pnpm catalog:build (validate manifests, lint SVG/YAML, licence allow-list, emit generated/, THIRD_PARTY_LICENSES.md) runs first in pnpm verify and postinstall. The renderer bundle is built once per source hash into .ideareel/cache/bundle/<hash> and reused across formats and runs; the bundle contains no per-project assets (timeline goes in as inputProps; fonts, grain/vignette PNGs and SVG strings are imported at bundle time). Studio is the only consumer of a per-project public dir (work/public holds previewMix and the props file).

SIZE RULES: no committed binary over 1 MB except golden stills under fixtures/stills (each under 300 KB); no weights, venvs, node_modules, stems or videos; procedural audio is generated into gitignored generated/ and verified by sha256 in the manifest. tools/check-large-files.ts runs inside pnpm verify.

PYTHON: the worker is the only Python. It runs from ~/.ideareel/venv created from /opt/homebrew/bin/python3.12 (never the system 3.9). The repo holds only source and the pip lock.
```

## Pipeline and CLI

COMMANDS (binary ideareel, run as pnpm ideareel <cmd>; common flags: -p/--project <slug|path> default most recent; --json for JSON-lines events on stdout; --yes; -v; --no-color; --llm live|replay|mock)
- make '<idea>' [--seconds N] [--style explainer|cartoon|mixed] [--formats both|landscape|portrait|16:9|9:16] [--engine kokoro|say] [--model ID] [--max-cost USD] [--slug name] [--review script|compile] [--yes]  Runs plan, voice, compile and the fit loop; STOPS at the review gate (exit 0, status awaiting_review) unless --yes, then continues to render.
- plan ['<idea>'] [--stop-after script|stage] [--revise 's3: make it funnier'] [--restage s3] [--refit] [--replan]  Unscoped revise is an error; locked scenes are skipped unless --force.
- validate  Offline, under one second: layers L1-L8, autofix, writes report.json and storyboard.md.
- voice [--engine] [--only s1.1.2] [--samples]  Per-line synthesis with caches; --samples writes one wav per candidate voice for listening.
- compile  Facts to timeline.json plus fit report; updates project.json.
- preview [--scene s3] [--port N]  Watches storyboard.json, then validate, compile, rewrite Studio props; starts Remotion Studio (needs local port binding).
- check [--formats]  Renders settled-frame stills of every shot in both formats, collects IDEAREEL_LAYOUT events, writes contact-sheet.html and contact-sheet.png (ffmpeg tile).
- render [--formats both] [--draft] [--scene s3] [--no-captions] [--soft-subs] [--force]  Mix, render muted video per format, mux, QA gates, srt/vtt, credits.txt.
- qa <mp4>|-p P  Runs the final-file gates alone.   status  Stage freshness table.   list / clean [--cache].
- review -p P --vision  Optional paid advisory critique of the contact sheet (claude-sonnet-5-5, capped).
- doctor [--llm] [--schema] [--audio] [--bench]   setup voice|browser|assets [--yes]   assets build|verify-limits|credits|licenses|gallery

EXIT CODES: 0 ok; 1 unexpected; 2 storyboard needs attention (validation errors remain, files still written); 3 model refusal (reports scene and stop_details.category); 4 duration fit failed after 2 loops; 5 cost cap exceeded; 6 environment/prerequisite missing (doctor hint printed); 7 QA or layout gate failed; 8 approval required but not given (non-interactive without --yes, or user declined); 130 interrupted.

PROJECT DIR videos/<yyyymmdd-slug>/: project.json (idea, ask, options, per-stage input and output hashes), brief.json, script.json, storyboard.json, storyboard.md, report.json, llm.jsonl (per call: stage, scene, mode, attempt, token usage incl. cache read/write, stop_reason, latency, USD estimate), facts.json (line id to cache keys), timeline.json, logs/, work/ (stems/*.f32, preview.wav, master.wav, public/ for Studio, stills/), out/ (<slug>.16x9.mp4, <slug>.9x16.mp4, .srt, .vtt, credits.txt, contact-sheet.*). Heavy intermediates are regenerable, so clean can drop work/.

CACHES (global, content-addressed, atomic tmp+rename, in repo .ideareel/cache): llm/<sha>.json replay cache keyed by promptVersion, model, effort, schemaHash, digestHash, canonical request; tts/<k1>.wav|json; pcm/<k2>.f32|json; align/<k3>.json; bundle/<srcHash>/; vr/; bench.json. Staleness uses project.json hashes: edit one line's text or voice = one synth; move an anchor or change layout, camera, beats, hold_ms = recompile only; length changes = remix and re-render; second format = render only (no LLM, TTS or compile); catalog change = revalidate, never regenerate silently.

PIPELINE (make): parseAsk -> script call -> staging calls (scene 1 first, wait for its first streamed token so the cache is warm, then concurrency 3) -> assemble, validate, autofix, scoped repair (2 attempts per scene) -> voice (all lines) -> compile -> fit loop: if outside 15% of target or outside 60-180 s, planner rewrites only offending scenes, revalidate, synthesize only changed lines, recompile, at most 2 iterations (accept within 25% and inside 60-180 s with a warning; else exit 4) -> REVIEW GATE -> mix (stems, preview, two-pass loudnorm master) -> render per format in the worker subprocess -> mux -> qa -> credits.
LLM CALL WRAPPER: stream with finalMessage(); branch on stop_reason before reading content; refusal reports stop_details.category (benign topics can trip classifiers; bio refusals are billed even with no output); max_tokens retried once at 2x; model bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator, output_config.effort high pinned per route, thinking omitted (always on); static prefix (rules, few-shots, digest) cached 1 h, run_context cached 5 min (longer TTL first); format and effort never vary within a route; fallbacks 'default' (beta server-side-fallback-2026-07-01 on client.beta.messages) only if SP4 passes, otherwise the SDK refusal-fallback middleware.

CONFIG AND SECRETS: precedence CLI flag > IDEAREEL_* env > ideareel.config.json (project) > ~/.ideareel/config.json > defaults. Keys: llm{model,effort,maxCostUsd 5,confirmAboveUsd 1.5,concurrency 3,fallbacks}, voice{engine,device}, render{final crf 18 x264 medium jpeg 95; draft scale 0.5 hardwareAcceleration if-possible videoBitrate; concurrency auto; browserExecutable}, captions{burnIn true, style plate, softSubs false}, duration{minS 60, maxS 180, defaultS 90, tolerance 0.15}. Secrets: ANTHROPIC_API_KEY only, from .env via process.loadEnvFile (verify in M0) or the shell; .env is gitignored, .env.example documents names with empty values; no tool or log prints env values; doctor reports presence only; llm.jsonl and logs hold token counts and hashes (replay cache entries hold prompts and stay gitignored). Idea text and storyboards are the only content sent to the Anthropic API.

DOCTOR (read-only unless --llm/--bench): node and pnpm versions vs engines; ffmpeg/ffprobe and required filters (amix, loudnorm, alimiter, acompressor, amultiply, ebur128, highpass, afade, apad, aresample, blackdetect, freezedetect, tile) and encoders (libx264, aac, mov_text); python3.12; free disk (warn under 20 GB); say voices; Chrome Headless Shell or configured browser; remotion packages all at one exact version; localhost port binding test; ~/.ideareel state (venv, weights, voice.lock.json); API key presence. --llm sends one tiny request (cents). --schema lints wire schemas (zero optionals, at most 2 anyOf sites, no oneOf/recursion/type arrays, additionalProperties false) and with --live sends one compile request. --audio runs the synthetic mix self-test. --bench measures render ms/frame at concurrency 2/4/6/8 and Kokoro RTF if installed. Output is a table (ok/warn/fail), exit 6 on any required fail.

SETUP AND APPROVALS: only setup commands download or install. Each prints what, why, estimated size (flagged unverified when unknown), destination and exact commands, then asks y/N on a TTY; non-TTY without --yes exits 8; --yes is never implied by another flag. setup voice: python3.12 -m venv ~/.ideareel/venv, pip upgrade, pip install from the lock (kokoro 0.9.4, misaki[en], soundfile, torch), spaCy en_core_web_sm, snapshot of hexgrad/Kokoro-82M plus cast voices, selftest printing RTF and device. setup browser: npx remotion browser ensure (Chrome Headless Shell) or record the installed Chrome path. setup assets: reserved for later pinned-sha256 fetches. Everything is logged to ~/.ideareel/setup-log.jsonl; renders run with HF_HUB_OFFLINE=1. Spend gate: before the first live call the CLI prints an estimate and asks when it exceeds confirmAboveUsd; --max-cost aborts with exit 5.

## QA and testing

TEST TIERS (Vitest projects)
- pnpm test (unit; no browser, no network, no API; target under 60 s): contracts (anchors fuzz, hash determinism, schema round-trips), catalog (manifest zod, id parity, SPDX allow-list, planted CC-BY-SA failure, credits from a fixture timeline, palette contrast >= 4.5:1), planner (parseAsk table of 50+ phrases, budget formula, validators L1-L8 with a mutation per rule, autofix idempotence, repair-prompt snapshots, fit-loop cases with synthetic FitReports, wire-schema lint, digest snapshot with token ceiling, cache-prefix byte-identity), audio (text prep table, recorded Kokoro worker JSON to word/phone times goldens, protocol test with a fake worker that crashes, hangs and prints to stdout, ffmpeg graph string goldens, SRT/VTT goldens, and ffmpeg integration on synthetic stems if ffmpeg is present), compiler (fast-check properties), renderer engine math (IK, tracks continuity, geometry, camera, scene arithmetic, spring presets vs Remotion spring()).
- pnpm test:render (needs Chrome; serial; minutes): purity (render a fixed frame list ascending, descending, in two Chrome instances, at concurrency 1 vs 8; PNG bytes equal), parity (same timeline in both formats: equal totalFrames, identical plan event logs, zero check issues), fonts (no validateFontIsLoaded errors at concurrency 1/4/8), golden stills (renderStill scale 0.5, pixelmatch threshold 0.1, fail above 0.15% differing pixels; diffs to .ideareel/cache/vr; refreshed deliberately with -u after review, and after any Remotion or Chrome bump), 90-frame smoke render per format with ffprobe assertions.
- pnpm test:live (IDEAREEL_LIVE=1, spends money, never in verify): schema compile, cache_read > 0 on a second identical call, one say synth, Kokoro selftest.
- pnpm verify = catalog:build, typecheck, lint, unit tests, check-large-files; run before every milestone commit. There is no remote CI; if one is added later, copy the same script.

TEST DOUBLES: LlmClient with Anthropic, Replay (fixtures matched by stage, scene, mode; strict by request hash) and Scripted implementations, selected by IDEAREEL_LLM=live|replay|mock; IDEAREEL_RECORD=1 saves real responses as fixtures. TtsEngine with FakeTts (deterministic blips and char-proportional word times), say (gated by IDEAREEL_TEST_SAY=1, structural assertions only) and recorded worker JSON. Golden storyboards (hand-authored, neutral topics: explainer-90s about how a bill becomes law, cartoon-90s two friends and a pizza debate) must pass every validator layer and are the inputs for compiler, renderer and CLI tests, so B and C never need the API.

COMPILER PROPERTIES (fast-check, FakeTts facts): integers everywhere and narration offsets divisible by 1600; shot[0].from = 0 and scene/shot tiling with overlaps; shot length >= max(manifest min, hold_ms, d_in + d_out + 1); transitions no longer than neighbours; narration clips never overlap and gaps >= pause; no speech inside a transition window; word frames monotone and inside the line; anchored beat frame = word frame minus lead before clamping and beats stay in the content window; viseme keys increasing, first [0,X], no duplicates, non-X only near speech; duck points in [-8,0] dB with exactly -8 inside narration; two compiles byte-identical; no format-specific data except captions.cues; caption cues ordered, within limits per format, covering all words.

FINAL-FILE QA GATES (ideareel qa; run automatically after every render; fail exits 7)
- Storyboard: zero validator errors (warnings listed).
- Duration: 60 <= total <= 180 s hard; deviation from target warn above 15%, error above 25%.
- Layout (check, both formats): zero overflow, out_of_safe, overlap, unknown_target, missing_font events; warn above 2500 nodes per frame.
- Container and video (ffprobe): width/height 1920x1080 or 1080x1920, 30 fps, frame count equals timeline totalFrames, h264 yuv420p bt709, moov before mdat (faststart), AAC 48 kHz stereo.
- Loudness (ffmpeg ebur128=peak=true on the final MP4): integrated -14 LUFS, fail if off by more than 1.0 LU (warn above 0.5), true peak fail above -1.0 dBTP (target -1.5). One automatic retry lowers the pre-limiter by 1 dB; if loudnorm reports normalization_type other than linear, plain gain plus alimiter.
- A/V sync: |video duration - audio duration| <= 1 frame (33 ms).
- Black frames: blackdetect d=0.4 pix_th=0.10; any run over 1.0 s outside the first/last 0.5 s fails, over 0.4 s warns.
- Frozen frames: freezedetect n=0.001 d=6; warn at 6 s, fail at 12 s (explainer holds are normally under 8 s and drift/idle keep pixels moving).
- Silence: silencedetect in the narration region; warn on gaps over 2.5 s inside a scene; fail if more than 40% of the program is silent (voice failure).
- Captions: srt/vtt parse, cues ordered and non-overlapping, warn above 20 characters per second.
- Licences: every used asset passes the allow-list and has attribution_text when required; credits.txt lists only used assets; say-engine audio blocks a final (non-draft) render unless --allow-dev-voice.
- Optional vision review (review --vision): at most 24 settled stills tiled into one contact sheet sent to claude-sonnet-5-5 with a rubric (clipped or overlapping text, unreadable contrast, empty frames, odd character poses); output is advisory JSON, never a gate, with a per-call cost cap.

PROMPT/EVAL: pnpm eval runs a small manual set (about 8 neutral ideas: explainers of different lengths, 2 cartoons once M6 lands, one very short ask, one very long ask) against live Opus 5.5 with a spend cap and prints first-pass validity, repairs per scene, warnings, word-budget error, variety stats, cost and latency. Baselines live in docs/PROMPTS.md. A prompt change must not lower first-pass validity (target at least 85%) or raise median cost by more than 20%. An LLM-judge rubric is deferred. One biology idea is kept as a deliberate refusal probe, run by hand.

SPIKE DISCIPLINE: every SP has a script under spikes/, explicit pass/fail numbers (in the milestones), a fallback, and a dated result in docs/SPIKES.md; a failed spike changes DECISIONS.md before any dependent code is written.

## Compliance and hygiene

Remotion: free for an individual hobbyist; videos you make are yours. Depend on it through npm only (never vendor or fork-and-redistribute); the repo carries its own LICENSE. README states that anyone else running it needs their own Remotion licence compliance, and that the terms must be re-read before monetising or sharing the repo (re-fetch LICENSE.md in M0 and store a dated note; Remotion 5 changes terms). Licences: allow-list CC0-1.0, MIT, ISC, Apache-2.0, BSD, OFL-1.1, CC-BY-4.0 (attribution_text required), LicenseRef-ideareel-original; deny NC/ND/SA/GPL/unknown and anything missing source or author. Excluded: unDraw, OpenMoji, DiceBear artist-terms styles, Humaaans, Pixabay/NC/SA content (only in the gitignored user folder, never exported). THIRD_PARTY_LICENSES.md is generated from the same data (licence texts copied from vendored Lucide, fontsource OFL, and so on); credits.txt per video lists only assets used. Kokoro (Apache-2.0) is credited in README. macOS say audio is Apple-licensed and for dev/CI only; final renders refuse it unless overridden. Brand and logo icons are excluded at ingest. Platform rules on synthetic or AI-generated media disclosure were not researched; check them before uploading. Hygiene: .gitignore covers node_modules, .ideareel/, videos/, .env and .env.*, !.env.example, packages/*/generated/, *.f32, *.wav (except tiny fixtures), user-assets/, coverage, .DS_Store; .nvmrc and engines pin Node (26.12.0 if SP1 passes, else 24); exact pins for remotion, zod and the SDK; lockfile committed; size gate in verify; commits only when the user asks, local only, each ending with the required Co-Authored-By trailer.

## Docs plan

- README.md: what it does, 10-minute quickstart (doctor, setup browser, setup voice, make, preview, render), requirements, licence and Remotion note, credits.
- CLAUDE.md: commands, package boundaries, frame-purity rules, never read or print .env, spike/decision logging rules, how to run tiers.
- docs/ARCHITECTURE.md: diagram, package graph, data flow, cache keys, what is renderer-specific.
- docs/CONTRACTS.md: generated from zod: Storyboard, ResolvedTimeline, UtteranceFacts, manifests, vocabularies; versioning policy.
- docs/CLI.md: generated from command help, exit codes, project directory layout.
- docs/CATALOG.md: how to add a template, prop, background, character, music; checklist (manifest, component, limits, gallery in both formats, verify-limits, golden update, catalog build).
- docs/PROMPTS.md: prompt versions, schema shape rules, eval ideas and baselines, cost log.
- docs/SPIKES.md and docs/DECISIONS.md: dated results, pass/fail numbers, chosen fallbacks, this reconciliation.
- docs/TROUBLESHOOTING.md: sandbox port binding, Chrome acquisition, Kokoro setup, loudnorm fallback, common QA failures.
- docs/LICENSES.md and generated THIRD_PARTY_LICENSES.md plus per-video credits.txt.

## Milestones

### M0 - Scaffold and de-risk spikes

Deliverables:
- Local repo (git init -b main at /Users/ptripathi/.personal/hobby/ideareel), pnpm workspace with 7 package skeletons, tsconfig.base for native TS execution, eslint boundary and purity rules, vitest projects, .gitignore/.gitattributes/.nvmrc/.env.example/ideareel.config.json, CLAUDE.md, docs/DECISIONS.md recording this reconciliation
- contracts primitives with tests: canonicalJson, sha256, parseAnchors, splitDisplayWords, frame/sample helpers
- ideareel doctor (read-only) and ideareel setup browser
- Spike scripts under spikes/ with dated results in docs/SPIKES.md: SP1 Remotion 4.0.547 on Node 26 (pnpm workspace TS bundling, fontsource woff2, muted MP4 in both formats, still, Studio, ffmpeg mux); SP2 render throughput on a synthetic SVG-heavy composition (2 puppet-like groups of about 100 nodes, 200-node background, captions; concurrency 2/4/6/8; jpeg 95/80 vs png); SP3 ffmpeg mix + loudnorm + mux sync on synthetic stems; SP4 structured outputs on a full-size synthetic catalog schema (live, needs API key); SP5 Kokoro install, RTF and timing (needs download approval)

Acceptance:
- pnpm install --frozen-lockfile, typecheck and unit tests green on Node 26.12 (or fallback to Node 24 recorded)
- SP1: two MP4s of 1920x1080 and 1080x1920, 60 frames, h264, the imported font demonstrably used, Studio answers on localhost, no engine or native-module errors
- SP2: ms/frame recorded; extrapolated 5400-frame final at best concurrency is at most 12 min and draft at most 5 min, otherwise the bake-layers/cut-nodes fallback is adopted
- SP3: 3-minute synthetic mix integrated -14 +/- 0.5 LU, true peak at most -1.5 dBTP, normalization_type linear, |video - audio| at most 1 frame after mux
- SP4: no 400 on the full-size schema; 20/20 outputs parse; at least 95% pass catalog-ref validation; calls 2+ read at least 90% of the static prefix; fallbacks 'default' accepted together with output_config.format and streaming (else middleware path recorded); total spend at most $3
- SP5: Kokoro RTF at most 0.5 on cpu or mps; median first-phone onset within 60 ms of waveform energy onset; len(dur) = len(ps)+2 on at least 99% of lines; otherwise proportional timing plus energy-driven visemes is adopted
- DECISIONS.md updated: Node version, TypeScript version, Chrome mode, wire-schema demotions (if any), Kokoro device

Verification:
- `pnpm install --frozen-lockfile && pnpm typecheck && pnpm test`
- `pnpm ideareel doctor --json | jq '.checks[] | select(.status=="fail")'  (prints nothing when healthy)`
- `pnpm spike:remotion && ffprobe -v error -select_streams v:0 -show_entries stream=width,height,nb_frames,codec_name,pix_fmt -of csv=p=0 .ideareel/spikes/remotion/landscape.mp4`
- `pnpm spike:throughput -- --frames 300 --concurrency 2,4,6,8`
- `pnpm spike:mix && ffmpeg -hide_banner -nostats -i .ideareel/spikes/mix/out.mp4 -vn -af ebur128=peak=true -f null - 2>&1 | grep -E 'I:|Peak:'`
- `pnpm spike:schema -- --live --calls 20 --max-cost 3`
- `pnpm spike:kokoro   (only after setup voice approval)`

### M1 - Walking skeleton: hand-written storyboard to two MP4s

Deliverables:
- contracts: Storyboard and ResolvedTimeline zod types, validators L1-L5 subset, schema lint
- catalog (minimal): tokens, templates title/bullets/outro, backgrounds paper/grid, tr.cut/tr.fade, camera hold/drift, palette paper, about 12 Lucide icons, fonts Inter and Fredoka, voices for say, 1 procedural music bed and 3 SFX
- audio: TtsEngine, FakeTts, say engine, pcm trim/gain, proportional word times, stems, duck envelope, preview and master mix, mux, SRT/VTT
- compiler: lines/gaps/shots/transitions/beats/duck/captions/fit with the property suite
- renderer: Landscape and Portrait compositions, interpreter with FontGate, 3 templates, captions (plate style), node worker render, check with settled stills
- cli: validate, voice, compile, check, render, qa, status
- golden explainer storyboard (60-90 s, neutral topic) in fixtures/golden

Acceptance:
- render produces both MP4s from one compile with 60 <= duration <= 180 s and every final-file gate green
- editing one line re-synthesizes exactly one line; rendering the second format performs zero synth and zero compile
- frames and beat event logs are identical across formats; check reports zero issues
- compiler property tests and golden timeline snapshot green; purity and parity render tests green

Verification:
- `pnpm verify && pnpm test:render`
- `pnpm ideareel validate -p golden-explainer`
- `pnpm ideareel voice -p golden-explainer --engine say && pnpm ideareel compile -p golden-explainer`
- `pnpm ideareel check -p golden-explainer --json | jq '.issues | length'  (expect 0)`
- `pnpm ideareel render -p golden-explainer --formats both --allow-dev-voice`
- `pnpm ideareel qa -p golden-explainer`
- `pnpm ideareel voice -p golden-explainer | tail -1  (expect 'synthesized 0, cached N' on rerun)`

### M2 - Claude planner: make an explainer from one idea

Deliverables:
- planner package: LlmClient (Anthropic, Replay, Scripted), digest builder, parseAsk and word budget, script stage, scene staging with warm-then-fan-out, validators L1-L8, autofix, scoped repair, fit loop, storyboard.md renderer, usage log and cost cap
- catalog growth for variety: templates big_number, quote, callout (6 total), backgrounds whiteboard and abstract (4 total)
- cli: make, plan, validate with the review gate and spend confirmation
- recorded replay fixtures for CI; PROMPTS.md baseline

Acceptance:
- make produces both MP4s for 3 different neutral ideas, validator-clean, each at or under $2 and the cost cap respected
- llm.jsonl shows cache_read > 0 on staging calls after the first; refusal path tested against mock responses
- asks of 60 s, 'quick' and '3 minutes' land within 15% and inside 60-180 s after at most 2 fit iterations
- IDEAREEL_LLM=replay pnpm test passes offline; injected faults are repaired in at most 2 attempts without touching other scenes

Verification:
- `pnpm ideareel doctor --llm --schema`
- `pnpm ideareel make 'how a bill becomes law' --seconds 90 --engine say --yes --max-cost 3`
- `jq -s 'map(select(.stage=="stage") | .usage.cache_read_input_tokens)' videos/*bill*/llm.jsonl`
- `pnpm ideareel make 'a quick tour of the water cycle' --engine say --yes`
- `pnpm ideareel make '3 minute explainer on how email works' --engine say --yes`
- `IDEAREEL_LLM=replay pnpm test && pnpm ideareel qa -p <slug>`

### M3 - Real voice: Kokoro with native timing

Deliverables:
- setup voice with approval prompt; worker, client, protocol tests; Kokoro adapter with word/phone mapping, calibration bias, fingerprint, seeding
- per-voice measured wpm feeding the planner budget; voice cast samples command; user listening session to choose the cast
- doctor --audio --bench with RTF

Acceptance:
- SP1-style checks from M0 re-pass in CI form: RTF at most 0.5, median onset error at most 60 ms, at least 99.5% of display words timed without interpolation on a 200-sentence corpus
- editing one line re-synthesizes one line; recorded-JSON golden tests added
- the M2 explainers re-render with Kokoro and pass all gates; user approves the narrator voice

Verification:
- `pnpm ideareel setup voice`
- `pnpm ideareel doctor --audio --bench`
- `pnpm ideareel voice -p <slug> --engine kokoro && pnpm ideareel voice -p <slug> | tail -1`
- `pnpm ideareel voice -p <slug> --samples`
- `pnpm test`
- `pnpm ideareel render -p <slug> --formats both && pnpm ideareel qa -p <slug>`

### M4 - Character rig (explicit early milestone): Juno front view

Deliverables:
- rig: skeleton, capsule limbs, analytic 2-bone IK, 8 poses, 8 expressions, parametric mouth with 9 visemes, gaze, seeded idle and blink, emotes (about 4), tracks builder, auto-acting
- viseme builder in the compiler (Kokoro phones to A-H,X, lead and smoothing) with golden viseme JSON
- Juno with 4 variants; templates narrator_mascot and dialogue_solo; character sheet via synthetic-timeline gallery
- planner support for cast with a character (narrator_mascot)

Acceptance:
- Juno delivers a 30 s narrated line with visibly in-sync visemes (lead 1-2 frames), blinking, breathing and gestures in both formats
- purity test includes a character shot; render at most 60 ms/frame for rig + background + template or the S5 fallback (bake layers) is applied
- character sheet reviewed and accepted by the user (gate)

Verification:
- `pnpm ideareel assets gallery --kind character --formats both`
- `pnpm test && pnpm test:render`
- `pnpm ideareel render -p golden-narrator-mascot --formats both && pnpm ideareel qa -p golden-narrator-mascot`
- `pnpm ideareel doctor --bench`

### M5 - Explainer breadth and audio beds

Deliverables:
- templates chart_bar, flow, comparison, timeline, definition (11 explainer total); remaining transitions verified against typings; camera push_in/pull_out/pan; about 30 props; about 120 Lucide icons offered
- about 6 procedural music beds, about 20 procedural SFX, ducking, credits writer, THIRD_PARTY_LICENSES generation, licence allow-list tests
- assets verify-limits (worst-case text fills in both formats), golden stills for every template, caption styles plate/outline/karaoke, 9:16 caption tuning
- planner digest regenerated; eval rerun

Acceptance:
- all templates pass verify-limits and parity in both formats; goldens stable on three consecutive runs
- a planted CC-BY-SA asset fails the build; credits.txt lists only used assets
- ducking property holds; loudness gate passes on music-heavy fixtures
- user reviews the gallery contact sheet and accepts the look (gate)

Verification:
- `pnpm ideareel assets build && pnpm ideareel assets verify-limits`
- `pnpm ideareel assets licenses`
- `pnpm verify && pnpm test:render`
- `pnpm ideareel make 'why do we have leap years' --yes --max-cost 3`
- `pnpm eval -- --cap 8`

### M6 - Cartoon completion

Deliverables:
- Bolt robot (LED mouth, antenna lag, variants); two characters in one shot using front view, flip and gaze toward each other; templates dialogue_two_shot and reaction
- about 4 scenic backgrounds, remaining props, emote set
- planner cartoon profile: cast and voices, dialogue rules, reaction shots, variety validators L6/L7, cartoon few-shot, golden cartoon storyboard
- portrait staging and speaker-follow camera tuning

Acceptance:
- a 60-90 s two-character cartoon renders in both formats with zero check issues and all QA gates green
- the speaker is on stage in every dialogue shot; acting variety stats meet the validator rules
- distinct, user-approved voices for narrator, Juno and Bolt
- a mixed-style idea (explainer plus characters) validates and renders

Verification:
- `pnpm ideareel make 'a funny skit about two friends arguing whether pineapple belongs on pizza' --style cartoon --engine kokoro --yes --max-cost 3`
- `pnpm ideareel check -p <slug> --formats both`
- `pnpm ideareel qa -p <slug>`
- `IDEAREEL_LLM=replay pnpm test && pnpm test:render`

### M7 - Hardening, review loop and docs

Deliverables:
- plan --revise, --restage, --refit, locks; invalidation report; calibration reuse
- optional review --vision; eval script and baselines; effort/model sweep with a measured cost report
- error taxonomy and messages, clean command, cache hygiene, schema migration stubs
- full docs set, README quickstart, CLAUDE.md, golden refresh procedure after Remotion bumps, licence report

Acceptance:
- revise changes only the named scene and re-synthesizes only its lines
- pnpm verify and pnpm test:render green three times in a row; goldens stable
- median cost per 90 s video measured and recorded; defaults changed if above $2
- a new template can be added in under an hour by following docs/CATALOG.md (dry run)

Verification:
- `pnpm ideareel plan -p <slug> --revise 's3: make it funnier' && pnpm ideareel voice -p <slug> | tail -1`
- `pnpm ideareel review -p <slug> --vision --max-cost 0.3`
- `pnpm verify && pnpm test:render && pnpm verify`
- `pnpm eval -- --cap 10`
- `pnpm ideareel assets licenses && pnpm ideareel clean --cache`

## First implementation session

Session 1 is the no-spend, mostly offline half of M0, in this order. (1) Ask for the pnpm install approval, then create /Users/ptripathi/.personal/hobby/ideareel with git init -b main (no commits unless asked). (2) Scaffold: pnpm workspace with 7 package skeletons, tsconfig.base for native TypeScript execution, eslint boundary and purity rules, vitest projects, .gitignore, .gitattributes, .nvmrc, .env.example, ideareel.config.json, CLAUDE.md, docs/DECISIONS.md capturing the contract decisions above. (3) contracts primitives with tests: canonicalJson, sha256, parseAnchors, splitDisplayWords, frame/sample helpers, plus the zod skeleton for Storyboard and ResolvedTimeline from contractsFinal. (4) ideareel doctor with the read-only checks (ffmpeg filter and encoder list, python3.12, disk, say voices, Chrome presence, package-version alignment, API key presence only) and pnpm verify wired up. (5) Spike SP3, the ffmpeg stem-mix, loudnorm and mux-sync script on synthetic audio, which needs no network. (6) If approvals are granted during the session: SP1 (Remotion 4.0.547 on Node 26, Chrome Headless Shell or the installed Chrome via browserExecutable, local port binding for Studio), then SP2 throughput. Not in session 1: any Anthropic call (SP4 waits for an API key and a spend approval), Kokoro install (SP5), music or asset fetching. End the session by writing spike results to docs/SPIKES.md and listing the go/no-go decisions made.

## Approvals needed from the owner

- Create the local repo directory /Users/ptripathi/.personal/hobby/ideareel and run git init (local only). Commits only when you ask.
- pnpm install from the npm registry (network): Remotion 4.0.547 packages with native compositor binaries, react, zod, @anthropic-ai/sdk, vitest, eslint, fontsource, lucide-static and similar. Size not measured. If pnpm reports ignored dependency build scripts, approve only the named packages.
- Chrome for rendering: either Remotion's pinned Chrome Headless Shell download via npx remotion browser ensure (size not measured, roughly a few hundred MB at most), or point browserExecutable at the already installed /Applications/Google Chrome.app. Your choice; I recommend the pinned shell for reproducibility.
- Allow localhost port binding for rendering and Remotion Studio (the renderer serves the bundle over HTTP). In this sandbox that means enabling sandbox.network.allowLocalBinding via /sandbox, or running render commands outside the sandbox.
- Anthropic API use: you create the .env with ANTHROPIC_API_KEY yourself (I will not read or print it) and approve spend: SP4 up to $3, a typical make run at most $5 with a confirmation above $1.50, evals about $10-25 per full run, optional vision review cents.
- Kokoro voice setup (M0 SP5 or M3): python3.12 venv in ~/.ideareel (torch, transformers, misaki, spaCy model; likely 1-2 GB, unverified), Hugging Face weights about 327 MB plus voices about 28 MB, roughly 15 minutes. Creates ~/.ideareel outside the repo.
- Only if SP1 fails on Node 26: installing an LTS Node (24) through a version manager for the render worker.
- Later and optional: curated CC0 music or Kenney packs (manual download steps), whisper.cpp via Homebrew (deferred out of v1), any CC-BY music fetch script.
- Opt-in paid review --vision calls per run; any change to the default model or per-run cost cap.

## Claims to distrust (verification debt)

- Context fact 'Chrome/Chromium not installed' is stale: /Applications/Google Chrome.app exists. Remotion still wants its own Chrome Headless Shell (a download) unless browserExecutable points at the installed Chrome; SP1 decides.
- A: 'documented limits: 24 optional params, 16 union params, Schema is too complex, 180 s compile timeout'. I fetched the structured-outputs page twice and found no such numbers (only the unsupported-feature list, SDK constraint stripping, a 24 h grammar cache, and that a format change invalidates the prompt cache). Keep the conservative schema shape, but treat the numbers as unverified; SP4 measures. Do not build the ENUM_BUDGET demotion ladder before a real failure.
- A: cost of $1.0-1.5 per 90 s video (and 0.8 / 2.1-2.4 for 60 / 180 s) is a model, not a measurement. Opus 5.5 pricing ($4/$20, cache read $0.20, thinking always on, thinking counted inside max_tokens) is verified in the API skill docs; token volumes are not.
- A: fallbacks 'default' as the mitigation for benign-biology false positives. Docs say default routing applies only when the refusal category has a recommended fallback; the only route I could find documented is cyber to Opus 4.8. Bio refusals are billed even with no output. Also unverified: fallbacks combined with output_config.format, streaming and adaptive thinking on client.beta.messages (SP4). A's golden 'vaccine explainer' is bio-classifier bait: keep baselines on neutral topics and use one biology idea only as a deliberate probe.
- A: max_tokens 32K/24K and 8-20K-token storyboards: thinking counts toward max_tokens, so an 18-scene S1 call can truncate. Measure; keep the retry-at-2x rule.
- A: injected wire-schema size (3-5K tokens) and digest size (2.7-3.5K tokens) are guesses.
- B: 'ffmpeg behaviours verified live'. I re-verified only presence here: amix normalize option, loudnorm linear, alimiter level, amultiply, asetrate, mov_text/srt/webvtt, blackdetect, freezedetect, tile, silencedetect; absent: drawtext, subtitles, rubberband. The 192 kHz loudnorm output, linear-mode fallback and raw f32 3-input graph behaviour are re-proved by SP3.
- B: Kokoro internals (pred_dur = 25 ms frames, -3 frame start offset, token tiling, torch.rand in the decoder) were read from source, not run on this Mac; kokoro 0.9.4 is dated 2025-04-05 and the research flags the project as stale. RTF <= 0.5, CPU vs MPS determinism and the whole word/phone mapping are hypotheses until SP5.
- B: whisper.cpp flags (-ml 1 -sow -ojf), brew bottle, WER QA loop, pitch shifting via asetrate, voice blends, CMUdict viseme fallback: unverified or unneeded in v1; cut.
- C: 4-12 min per 5400-frame render is extrapolated from a 68 fps trivial title benchmark. Puppets, parallax backgrounds and captions are untested; 60 ms/frame, 2500-node and 0.3-0.8 GB per tab are targets or guesses.
- C: presentations iris, clockWipe, flip, whip and shader presentations are unconfirmed; only fade/wipe/slide import paths are confirmed. Confirmed rules: no adjacent transitions, transition no longer than either neighbour, total = sum minus overlaps. Verify the rest against typings in M5.
- C: Studio props editor with z.custom, --props hot reload, @remotion/media Audio from staticFile, and layout-utils environment support are unverified (the layout-utils page lists fitTextOnNLines options, not an environment restriction). Design assumes Chrome-only measurement and restart-on-recompile as fallback.
- Node 26: Remotion declares no engines.node and documents Node 16+; Remotion Lambda uses Node 24; web claims that Node 26 is LTS are unconfirmed (process.release.lts is empty on this build). Native TypeScript stripping works here (checked). SP1 is the gate; Node 24 via a version manager (needs approval) is the fallback.
- npm 'latest' today (typescript 7.0.2, vitest 5.1.2, react 19.3.1, zod 4.6.7, remotion 4.0.547, @anthropic-ai/sdk 1.14.0) is only verified to exist. Combination with typescript-eslint, vitest and pnpm 12 build-script gating is untested; pin after an M0 install test, fallback TypeScript 5.9.x.
- Remotion licence summary (free for individuals and small companies, no vendoring) comes from the research file only; the licence pages could not be re-fetched in this pass. Re-read LICENSE.md in M0 and store a dated note.
- Research music/SFX sources: OpenGameArt and Pixabay returned 403 to scripted fetches and licence texts were not read, so v1 ships procedural audio only.

## Gaps found

- CLI surface, flags, outputs and exit codes spanning all three subsystems (A had plan/validate, B voice/compile/mix, C check/gallery/bench).
- Project directory, project.json stage state, single cache layout and one hashing helper.
- Orchestration across packages: make pipeline, the fit loop (needs planner + audio + compiler), preview watcher, review gate.
- Configuration precedence and secrets handling (.env, API key, spend caps); logging that never leaks secrets.
- doctor/setup flows and the approval protocol for downloads and spend.
- Final-file QA thresholds: loudness, A/V sync, ffprobe integrity, black frames, frozen frames, silence.
- Test infrastructure: tiers, fixture ownership, record/replay, visual-regression update workflow, dependency-boundary tests.
- Import boundaries and their enforcement; the shared contracts package.
- Docs, CLAUDE.md for future sessions, DECISIONS and SPIKES logs.
- Compliance wiring: repo LICENSE choice, THIRD_PARTY_LICENSES generation, credits.txt, say-voice publishing restriction.
- Schema versioning policy and what happens to old projects.
- Music supply without manual downloads (procedural generator).
- Sandbox/network reality during implementation sessions: local port binding for render and Studio, Chrome acquisition, downloads.
- Disk hygiene: stems about 140 MB per 3-minute project; clean command.
- Naming of scenes/shots/lines consistently across Studio Sequence names, diagnostics and reports.

## Deferred out of v1

- whisper.cpp alignment and WER pronunciation-QA loop; per-line pronunciation overrides (lexicon file only).
- Pitch shifting, voice blends, alternate TTS engines (Kitten, Qwen), non-English.
- Side views, walk/move/face/spawn/hide/hold acts, sit stance, 3/4 views, foot-planted IK, run cycles; poses reduced from 14 to about 8 at first (idle, talk, point, wave, shrug, think, celebrate, plus one more); emotes reduced to about 4.
- Tabler and Phosphor icon sets (Lucide only, about 120 offered to the LLM).
- chart_line, chart_pie, steps templates (11 explainer templates + 4 character templates instead of 14+4); shader presentations.
- Gallery composition (use synthetic timelines through the same interpreter), assets new scaffolder, LLM-judge rubric eval and eval CLI command (a plain script instead), single-call storyboard comparison (S6), effort/model sweeps before M7.
- Curated CC0 music packs, Kenney packs, CC-BY music fetching; v1 uses a seeded procedural generator for about 6 beds and about 20 SFX plus a bring-your-own folder.
- Backgrounds reduced from about 12 to 8, props from about 60 to about 30.
- Rhubarb backend, HyperFrames or canvas fallback renderer, Rive/Lottie.
- Persisting Studio edits, web UI, batch/queue mode, remote CI, cache GC beyond a clean command, Bangers font.

## Risks

- [high] Character art and animation quality and effort (poses, mouth, IK, two characters) is the largest schedule and quality risk. - Front view only, capsule limbs, one parametric mouth generator, 8 poses, Juno first, explainers shipped before rigs, user review gate on the character sheet at M4, cut to a single character if M4 overruns.
- [medium] Render throughput on SVG-heavy 5400-frame compositions is unmeasured (only a trivial title benchmark exists). - SP2 in M0 with a synthetic puppet scene; node budget, no filters, baked overlays, bake-layers fallback, draft mode, concurrency autotune in doctor --bench.
- [medium] Kokoro timing, male-voice quality and project staleness (0.9.4 from April 2025); torch install size and first-run downloads. - SP5 early; fallback chain native times to proportional plus energy-driven visemes; voice engine behind the adapter; cast chosen by ear at M3.
- [medium] Structured-output behaviour (grammar limits, combination with always-on thinking, fallbacks parameter, cache invalidation) is only partly documented. - Conservative schema (zero optionals, two union sites), schema lint in verify, SP4 with a full-size synthetic schema before contracts are frozen, demotion fallback only if measured.
- [medium] Classifier refusals on benign topics (bio and cyber categories on Opus 5.5), billed even without output; default fallback routing may not cover them. - Branch on stop_reason first, report scene and category, neutral baselines, one deliberate probe, fallback path verified in SP4, Sonnet 5.5 as a configurable alternative.
- [medium] Toolchain novelty: Node 26 without Remotion support statement, TypeScript 7, vitest 5, React 19.3, pnpm 12 build-script gating. - SP1 and an M0 install test before any feature code; documented fallbacks (Node 24, TypeScript 5.9, tsx); exact pins and committed lockfile.
- [medium] Beat anchors landing on wrong words or lip-sync lead feeling off. - Inline markers with validators, visible markers in storyboard.md, lead values in one data file, M4 eyeball gate with lead 0/1/2 trials.
- [medium] Text overflow or collisions in 9:16, especially charts and comparisons. - Conservative manifest limits (minimum across formats), verify-limits worst-case proof, check on every render, portrait-specific layouts for dense templates.
- [medium] Scope creep through catalog breadth and polish. - The deferral list above, milestone gates, template and asset counts fixed per milestone, CATALOG.md checklist.
- [low] LLM cost and latency higher than modelled (thinking tokens). - Hard cap and confirmation threshold, replay cache, per-stage model and effort config, M7 measured report and default switch to cheaper settings if needed.
- [low] Licence drift: Remotion 5 terms, asset licence mistakes, repo made public later. - Exact pins, allow-list build failure, generated credits and third-party licences, README caveats, dated licence note.
- [low] Implementation sessions blocked by sandbox limits (network, port binding, long downloads). - Approvals list up front, setup commands as explicit user-run steps, doctor reports what is blocked.

## Decisions for the owner

- **Which planning model and spend limits should be the default?**
  - Options: bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator at effort high for every call (settled stack; modelled $1-1.5 per 90 s video, unmeasured) | claude-sonnet-5-5 everywhere (about half the price) | Opus for the script stage, Sonnet for staging and repair
  - Recommendation: Start with Opus 5.5 high everywhere, per-stage model and effort configurable, hard cap $5 per run and a confirmation above $1.50; re-decide after the M7 measured cost report.
  - Why: The script drives quality and the total spend is small for a hobby; real measurements are needed before optimising.
- **Which licence for the repo and for original art and audio?**
  - Options: MIT code + CC0-1.0 original assets | MIT code + CC-BY-4.0 original assets | Keep everything private/all rights reserved for now
  - Recommendation: MIT code and CC0-1.0 for original characters, backgrounds and procedural audio.
  - Why: Simplest credits (none for your own assets), reversible, and compatible with sharing later; Remotion's own terms are noted separately in the README.
- **Where should the review pause sit by default?**
  - Options: One gate after storyboard and compile (plus optional --review script) | Also pause after the script before staging | No pause, review only on request
  - Recommendation: A single gate after compile, with --review script for opt-in earlier approval.
  - Why: The compiled timeline shows real durations and warnings, which a script-only pause cannot.
- **Music strategy for v1?**
  - Options: Seeded procedural beds plus your own bring-your-own folder | Add curated CC0 tracks (manual downloads; OpenGameArt and Pixabay blocked scripted fetches) | Allow CC-BY tracks with auto-generated credit text for your video description
  - Recommendation: Procedural beds plus bring-your-own folder in v1; CC0 curation later; CC-BY off by default.
  - Why: Zero licence work and no downloads on the critical path; the mood-tag catalog design lets better music drop in later.
- **When should the Kokoro install (1-2 GB, unverified) be approved?**
  - Options: During M0 as spike SP5 | Defer to M3
  - Recommendation: During M0.
  - Why: Voice timing is the biggest unmeasured audio risk and the viseme rig and fit loop depend on it; if it fails you want to know before building them.
- **Are the two proposed characters acceptable: Juno (gender-neutral chibi human, hoodie) and Bolt (orange robot mascot)?**
  - Options: Accept as designed | Accept with different names, colours or looks (tell me now or at the M4 character-sheet review)
  - Recommendation: Accept and review the actual character sheet at M4.
  - Why: Looks are cheap to change through palettes and variants before the rig is final.
- **Burned-in captions on by default for both formats?**
  - Options: On (plate style), with SRT/VTT always written and mov_text optional | Off unless --captions
  - Recommendation: On by default.
  - Why: Short vertical videos are often watched muted, and ffmpeg here cannot burn captions later.
- **What render time is acceptable for a 90 s video per format?**
  - Options: Final up to 10 min, draft up to 3 min | Faster, accepting simpler visuals | No limit
  - Recommendation: Final up to 10 minutes and draft up to 3 minutes per format.
  - Why: Sets how aggressively backgrounds are baked and node counts are cut after SP2; English-only narration is also assumed (Kokoro native timestamps are English-only).


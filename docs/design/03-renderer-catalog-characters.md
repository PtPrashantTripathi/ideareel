# Specialist C: Renderer, Catalog and Characters

> Exported verbatim from the 2026-11-30 design pass (specialist output BEFORE integrator reconciliation; docs/DECISIONS.md and 04-integration.md record what changed).

## Summary

Two packages. @ideareel/catalog is Node-safe data (no React): YAML manifests, design tokens, template slot specs and data schemas, the beat-act vocabulary, SPDX license enforcement, credits, and the generated LLM menu plus digest that specialist A builds enums from. @ideareel/renderer holds everything Remotion/React: Landscape (1920x1080) and Portrait (1080x1920) compositions sharing one interpreter, TransitionSeries for scenes, a Sequence per shot, 18 template components (14 explainer, 4 character), 12 procedural backgrounds, ~60 props, ~250 curated icons, two code-authored SVG puppets (Juno, a human-ish character; Bolt, a robot mascot), caption drawing, Studio review, and a Node render API run in a subprocess. Time is format-independent (a pure plan builder turns beats into per-frame tables) and geometry is per-format (named slots resolve to rects), so both formats always have identical frame counts and event frames. Video is rendered muted; B's mix is muxed by ffmpeg. Quality gates: frame-purity lint plus an order-independence render test, a layout check that renders the settled frame of every shot in both formats, golden-still diffs, a worst-case-text limit verifier, and a license allow-list. Ten spikes cover Node 26, throughput, fonts, purity, SVG fps and parity.

## Decisions

### Package split
- **Choice:** @ideareel/catalog (pure data, zod, yaml, scripts; no React/Remotion) and @ideareel/renderer (all Remotion/React + the only importer of @remotion/bundler and @remotion/renderer, behind the ./node export). Characters/backgrounds/templates are code (TSX) in renderer; their manifests, slot specs, tokens and ids are data in catalog.
- **Why:** A (schema generation), B (compiler, caption cue segmentation, credits) and the CLI need the vocabulary and limits without pulling React or Chrome. Satisfies 'Remotion-specific code stays in ONE package'. A consistency test checks manifest ids == registered components.
- **Rejected:** One package (drags React into schema/compiler code); one package per asset kind (too much ceremony for a hobbyist).

### Scenes via TransitionSeries with linearTiming only; shots via Sequence
- **Choice:** Per scene TransitionSeries.Sequence; a TransitionSeries.Transition only when transitionIn.id is not cut; every timing is linearTiming({durationInFrames, easing}); each shot is a Sequence with name='s3.shot2.tpl.bullets' so Studio's timeline is navigable. Renderer asserts scene.startFrame[i] == sum(dur[<i]) - sum(T[1..i]) and totalFrames == sum(dur) - sum(T), else throws.
- **Why:** Verified: transitions overlap and subtract from total duration; a transition cannot exceed either neighbour; consecutive transitions are forbidden. springTiming derives its duration (23 frames for damping 200 per docs), which would silently break B's frame arithmetic.
- **Rejected:** Custom overlap/crossfade logic; springTiming; shader presentations (zoomInOut, dissolve, ...) which need Chrome 157+ HTML-in-canvas.

### Remotion never mixes audio
- **Choice:** All renders (draft and final) use muted:true. B's mixer produces the master; ffmpeg muxes (-c:v copy). Studio plays ONE pre-mixed file via @remotion/media Audio from staticFile(timeline.audio.studioMix).
- **Why:** One source of truth for loudness/ducking (B's Node envelope); avoids per-line Audio tags and volume callbacks whose frame is relative to the Audio's own timeline; faster renders.
- **Rejected:** Per-line/per-music Audio components with volume callbacks.

### Time and geometry are separate
- **Choice:** buildShotPlan(shot, template, fps) is format-free; resolveGeometry(template, format) returns rects, ground line, caption zone, stage anchors. Test: plan event logs and frame counts are identical for both formats.
- **Why:** Rendering the second format needs no recompile; guarantees beats fire on the same frames in 16:9 and 9:16.
- **Rejected:** Per-format compilation or per-format beat timing.

### Character animation = precomputed per-shot per-frame tables
- **Choice:** For each actor, a pure forward simulation over the shot's frames (retargeting springs, additive idle, one-shots) fills Float32 tables (about 26 joint floats per frame) inside useMemo; the Puppet component samples row f. Springs use Remotion spring() with named presets.
- **Why:** Pure function of props, order-independent across Chrome workers, handles interrupted transitions without discontinuities, tiny cost (600 frames x 26 floats = 62 KB).
- **Rejected:** Per-joint hooks/state; closed-form per-keyframe lerps (pop when a pose is interrupted).

### Ground line and backgrounds in format-native coordinates
- **Choice:** groundY = content-rect bottom (landscape 838, portrait 1234); captions sit on the floor band just below (zones {210,856,1500,148} and {60,1252,960,232}). Backgrounds are procedural React generators given (w,h,groundY,focalX,palette,seed) with 12% overscan per side; no cropped panoramas.
- **Why:** Characters never collide with captions, all backgrounds share one walk line so staging is background-independent, 9:16 gets a genuine vertical composition rather than a crop.
- **Rejected:** Authoring wide 16:9 art and cropping to 9:16 (low-res zoom, composition mismatch).

### Text fitting and limit proof
- **Choice:** HTML text in slot rects sized by fitTextOnNLines (verified: returns fontSize and lines; fonts must be loaded first; browser-only) clamped to [min,max] per role/format, with a height re-check. Never below min: render clipped and emit an IDEAREEL_LAYOUT console event. 'ideareel check' renders the settled frame of every shot in both formats via renderStill with onBrowserLog and turns events into errors. 'assets verify-limits' renders worst-case fills (wide-corpus strings at exactly maxChars/maxLines) to prove manifest limits.
- **Why:** layout-utils cannot run in Node, so exactness comes from the real code path in Chrome; Node-side validators use the conservative manifest limits.
- **Rejected:** A separate probe composition; Node-side font metric libraries.

### Fonts
- **Choice:** Fontsource woff2 (OFL-1.1) imported through webpack (woff2 is a documented importable extension) and loaded with @remotion/fonts loadFont inside a FontGate component using the delayRender hook, never at module scope. Families: Fredoka (display), Inter (body/UI/captions), Bangers (comic accent). English/latin subset only in v1.
- **Why:** Offline, version-pinned, no per-run public dir needed; loadFont blocks render automatically (verified); file path pattern verified at unpkg (inter-latin-700-normal.woff2 etc.).
- **Rejected:** @remotion/google-fonts (network, v5 requires explicit weights), module-scope delayRender.

### Captions are drawn from B's per-format cue lists
- **Choice:** Interpreter draws captions.landscape / captions.portrait cues (lines of words with frames) in a plate style by default (rgba ink 72% rounded box, Inter 800, 48 px L / 54 px P), optional outline style via -webkit-text-stroke + paint-order, optional karaoke dimming of unspoken words. Segmentation limits (2x42 chars L, 3x26 chars P) live in catalog tokens so B's segmenter and my layout agree.
- **Why:** ffmpeg here has no drawtext/libass; Remotion is a dumb interpreter; per-format segmentation is data, not renderer logic.
- **Rejected:** Renderer-side segmentation; ffmpeg burn-in.

### Rig scope
- **Choice:** Capsule limbs (stroked round-cap segments), analytic 2-bone IK for arms only (point, hold, think, facepalm), FK sine walk for legs, parametric mouth generator driven by the 9 viseme parameter sets, front + side views (side swaps head/torso/shoe fragments only), left/right by flip. Bolt has treads instead of legs (walk = roll + bob). Sit is side-view only.
- **Why:** Smallest design that gives acting range; no deformation art; one mouth generator serves both views and both characters.
- **Rejected:** Foot-planted IK gait, run cycle, 3/4 view, hands with fingers, hair/cloth physics.

### Catalog authoring format
- **Choice:** Hand-authored YAML per pack (props, templates, transitions, camera moves, beat acts) validated by zod; prop/icon SVGs ingested by a build script into generated TS strings (inner markup + viewBox + anchors); icons vendored (curated list, license files copied), generated/ is gitignored. SVGs use palette classes (p-primary, s-ink, f-red swatches), never literal colors, ids, url(#), filters or <use>.
- **Why:** Props themeable per palette; no duplicate-id collisions when two identical assets appear; deterministic and offline.
- **Rejected:** Runtime SVG fetch; SVGR build chain; per-asset JSON files.

### Render execution
- **Choice:** Render runs in a worker subprocess (configurable node binary), bundle() once into a persistent .cache/bundle/<hash> with enableCaching, reused across formats and runs. Final: h264 software, crf 18, x264Preset medium, colorSpace bt709, jpeg frames quality 95 (spike S9 vs png). Draft: scale 0.5, hardwareAcceleration 'if-possible' + videoBitrate (crf is incompatible), jpeg 80. frameRange for scene previews.
- **Why:** Process isolation, cancel, progress lines, and a Node-version escape hatch if Node 26 misbehaves; bundle vanishing from $TMPDIR was an observed failure.
- **Rejected:** In-process rendering from the CLI; bundling per render.

### Frame-purity enforcement is three-layered
- **Choice:** ESLint restricted APIs (+ @remotion/eslint-plugin), a lint-assets pass over SVG/YAML, and a runtime test that renders a fixed frame list ascending, descending, in two Chrome instances and at concurrency 1 vs 8 and compares PNG bytes.
- **Why:** Lint cannot catch indirect impurity; the byte-compare test is the ground truth that parallel Chrome tabs will not flicker.
- **Rejected:** Lint only.

### Beat visual lead
- **Choice:** beat_actions.yaml carries leadFrames per act (reveal 3, emphasize 2, pose 3, expr 2, look 4, countUp 0, camera 0); the interpreter subtracts it so visuals land just before the spoken word.
- **Why:** Research says visuals should match or slightly precede the word; keeps B's timeline raw (word-anchored frames) and the lead tunable in one data file.
- **Rejected:** Baking lead into the timeline.

### No exit animations in templates
- **Choice:** Templates animate in only; scene changes are cuts or presentations; the last scene gets a 12-frame fade to background colour from the root.
- **Why:** Halves animation authoring and removes interactions with transition overlap.
- **Rejected:** Per-template exit tweens.

### Review artifacts
- **Choice:** 'check' emits settled-frame stills per shot per format at scale 0.25 plus a static contact-sheet.html (no compositor, no drawtext needed). Studio shows Sequence names for navigation, a view-props panel, and safe-area / slot-grid / actor-box overlays.
- **Why:** Cheapest reliable way to eyeball 40-80 shots in both formats; HTML needs no image tooling.
- **Rejected:** A ContactSheet Remotion composition with Freeze (cost, no benefit).

### Licenses and credits
- **Choice:** SPDX allow-list: CC0-1.0, MIT, ISC, Apache-2.0, BSD-2/3-Clause, OFL-1.1, CC-BY-4.0 (attribution_text required), LicenseRef-ideareel-original (own art). Deny NC/ND/SA/GPL/unknown and any entry missing source/author/attribution rules. Brand/logo icons excluded (tabler brand-*, phosphor *-logo). User-only assets get LicenseRef-user-supplied, redistributable:false, never exported.
- **Why:** Build fails closed; credits.txt generated from ids actually used in the timeline.
- **Rejected:** Free-text license strings; trusting package metadata only.

## Contracts

## What I consume (B owns it; shape assumed, see interface requests)

```
ResolvedTimeline { schema:'ideareel.timeline/1', fps:30, totalFrames, seed:string, style:{palette},
 cast:[{id, char, variant?}],
 scenes:[{id, startFrame, durationFrames, transitionIn?:{id,frames,direction?},
   shots:[{id, startFrame, durationFrames, bg, template,
     actors:[{ref,slot,view,facing,stance,pose,expr,look,hold?}],   // fully resolved initial state (carry-over done)
     props:[{ref,slot,layer?}], text:{[slot]:string}, data?:object,
     camera:{move,target?,amount?},
     beats:[{frame,act,target,value?}] }]}],                         // absolute frames
 lines:[{id,speaker,startFrame,endFrame,words:[{t,s,e}],visemes:[[frame,'A'..'H'|'X']]}],
 captions:{landscape:Cue[],portrait:Cue[]},                          // Cue={s,e,speaker?,lines:[[{t,s,e}]]}
 audio:{studioMix?:string} }                                         // path relative to run public dir; renderer ignores for final
```
Scene startFrame = first visible frame (start of the transition window); durationFrames includes the overlap tail.

## What I provide: @ideareel/catalog (Node-safe)

`getCatalog()` (zod-validated, frozen); `ids` (const arrays for enums: character, variant, background, prop, icon, template, transition, cameraMove, pose, expression, viseme, emote, beatAct, palette); `templateSpec(id)`, `slotLimits`, `dataSchemas[templateId]` (zod, flat, no recursion, no numeric constraints beyond what structured outputs tolerate); `beatActs`; `tokens` (palettes, type scales, spring/easing presets, safe areas, zones, ground lines, caption profiles, transition frame range 8-15 default 10); `llmMenu({icons:'ids'})` (stable sorted text, one line per item: id | tags | description_for_llm | use/avoid) and `catalogDigest` (sha256 of menu + ids); `collectUsedAssets(timeline)`, `creditsFor(ids)`, `licenseReport()`.

IDs: `char.juno`, `char.bolt`; `bg.paper|grid|whiteboard|abstract|office|home|classroom|lab|street|nature|night|stage`; `prop.<pack>.<name>`; `icon.lucide.*`, `icon.tabler.*`, `icon.ph.*`; `tpl.*`; `tr.cut|fade|slide|wipe|iris|clock_wipe|flip|whip`; `cam.hold|push_in|pull_out|pan|drift|shake`; palettes `paper|midnight|pop`. Poses (14): idle, talk_a, talk_b, point, wave, shrug, think, celebrate, facepalm, lean_in, cross_arms, slump, recoil, sit. Expressions (8): neutral, happy, sad, angry, surprised, thinking, confused, smug. Emotes (8): exclaim, question, sweat, heart, idea, anger, zzz, sparkle. Visemes: A-H, X (G->B, H->C if a character lacks them).

## Manifest base (zod) and kind additions

`id, kind, schemaVersion, version, tags[], synonyms[], description_for_llm, use_when?, avoid_when?, license(SPDX), licenseUrl?, source('original'|url), author, attribution_required, attribution_text?, redistributable, files[]{path,sha256}, anchors{name:[x,y]}, palette_slots{slot:hex}, bbox, safe_for_flip, orientation_support{landscape,portrait}, avoid_repeating_within?`. B's music/sfx entries reuse this base with kind music|sfx.
Character adds: `parts{pivot,parent,z}, bones, poses[], expressions[], visemes[], views[], stances[], variants[{id,palette}], voices{default,allowed[]}, voice_hint{speed}, default_scale`. Background adds: `layers[{id,parallax}], busy:boolean, generator`. Template adds the block below.

```yaml
id: tpl.bullets
kind: template
family: explainer            # explainer | character
slots:
  title:  {role: title,  maxChars: 40, maxLines: 2}
  item:   {role: bullet, ordinal: [2,5], maxChars: 60, maxLines: 2}
  visual: {optional: true, accepts: [prop, icon]}
layout:   {landscape: {...fractions of content rect...}, portrait: {...}}
stage:    {host: false}
anim:     {enter: rise_fade, itemEnter: {kind: rise, frames: 10, stagger: 6, preset: pop}, dimPrevious: true}
acts:     [reveal, emphasize, point, sfx]
durations: {min: 120, typical: 240, max: 600}   # frames
```

## Beat acts (beat_actions.yaml; A generates a discriminated union from it)

```
pose     actor -> pose id               lead 3  spring pose   (sit: side view only)
expr     actor -> expression id         lead 2  8 f
look     actor -> viewer|left|right|up|down|slot:<s>|actor:<id>   lead 4
face     actor -> left|right|front      8 f
move     actor -> slot, style walk|slide|hop, frames 24-90 (default from distance)
hold     actor -> prop ref | none
point    actor -> slot:<s>|item<N>|node:<i>|step<N>|prop:<ref>   (IK; hand=point)
emote    actor -> emote id              30 f, bouncy
reveal   target (slot|item<N>|bar:i|slice:i|point:i|node:i|event:i|left<N>|right<N>)  lead 3, defaultSfx sfx.pop
hide     target
emphasize target -> pulse|highlight|shake|underline | actor: nod|shake|hop   lead 2
countUp  'number' -> to?                36 f easeOutCubic
spawn    prop ref -> slot, effect pop|drop|slide
camera   cam id -> target slot, amount 0..1
sfx      sfx id (audio only; renderer ignores)
```
Each act lists targetKind, valueEnum, defaultFrames, springPreset, leadFrames, defaultSfx, and which templates support it.

## Template slot specs (limits are conservative; verified by verify-limits)

- tpl.title: title<=40ch/2ln; subtitle<=80/2 opt; host opt. acts reveal, emphasize, host pose/expr/emote.
- tpl.bullets: title<=40/2; item1..5<=60/2 (2-5); visual opt (prop|icon). reveal, emphasize, point.
- tpl.big_number: data{value:number, from?:number, prefix?<=3ch, suffix?<=4ch, decimals?:0-2, style?:plain|compact}; label<=50/2; context<=90/2 opt; visual opt; host opt. countUp, reveal, emphasize.
- tpl.chart_bar: title<=40/2 opt; data{unit?<=8ch, bars:[{label<=12ch, value:number>=0, highlight?}] 2-6}. reveal bar:i, emphasize bar:i.
- tpl.chart_line: data{unit?, x:string[]<=8ch 3-12, series:[{name<=16ch, values:number[] same length, tone?}] 1-2}. reveal point:i (draw up to i), emphasize point:i.
- tpl.chart_pie: data{slices:[{label<=16ch, value>0, highlight?}] 2-5}. reveal slice:i, emphasize slice:i.
- tpl.flow: title opt; data{nodes:[{label<=18ch, sub?<=30ch, icon?}] 2-5, loop?:boolean}. reveal/emphasize/point node:i.
- tpl.comparison: title opt; left_title,right_title<=20; left1..4,right1..4<=44/2 (2-4 per side); left_visual,right_visual opt; verdict<=60/2 opt. reveal, emphasize, point.
- tpl.timeline: title opt; data{events:[{when<=10ch, title<=28ch, detail?<=60ch}] 3-5}. reveal/emphasize event:i.
- tpl.quote: quote<=140/5; attribution<=40 opt; host opt. reveal, emphasize.
- tpl.steps: title opt; step1..4 {title<=28, detail?<=70} (2-4). reveal, emphasize, point.
- tpl.definition: term<=28/1; definition<=140/4; example<=100/3 opt; visual opt; host opt. reveal, emphasize.
- tpl.callout: data{variant:tip|warning|fact|idea}; headline<=50/2; body<=120/3 opt; host opt. reveal, emphasize, emote.
- tpl.outro: headline<=50/2; sub<=60/2 opt; cta<=30/1 opt; host opt (default mascot). reveal, emphasize(cta).
- tpl.dialogue_two_shot: actors left,right; lower_third<=28 opt. All actor acts + camera, spawn.
- tpl.dialogue_solo: actor center; visual opt; lower_third opt. Same acts.
- tpl.reaction: one actor + emote; optional line <=6 words. pose, expr, emote, look, camera.
- tpl.narrator_mascot: host actor; visual (prop|icon) REQUIRED; title<=40/2 opt; body<=80/4 opt. point, hold, pose, expr, reveal, emphasize.
Slot names are the only vocabulary for placement; actor/prop slots: left, right, center, host, visual, prop_left, prop_right.

## Node API (@ideareel/renderer/node; worker subprocess wraps it)

```
renderVideo({timeline, format, quality:'draft'|'final', out, sceneId?, frameRange?, concurrency?, onProgress}) -> {out, frames, ms}
checkTimeline({timeline, formats}) -> {issues:LayoutIssue[], stills[], contactSheet}
renderStills({timeline, format, frames|'settled', outDir, scale}) ; renderGallery({kinds?, ids?, formats, outDir})
benchmark({timeline, concurrencies}) ; startStudio({timelinePath, publicDir, port})
LayoutIssue {code:'overflow'|'out_of_safe'|'overlap'|'budget'|'unknown_target'|'missing_font', shotId, format, slot?, detail}
```

## Design

## 1. Renderer architecture

**Packages and process model.** @ideareel/catalog is pure data; @ideareel/renderer exposes the browser entry (src/index.ts, registerRoot) and @ideareel/renderer/node, the only importer of @remotion/bundler and @remotion/renderer. The CLI calls the Node API through a worker subprocess (node binary configurable, JSON progress lines): isolates Chrome memory, supports cancel, and lets rendering use an LTS Node if Node 26 misbehaves. bundle() runs once into .cache/bundle/<hash> (hash of renderer src + catalog generated + lockfile), serves both formats and all re-renders, and never lives in $TMPDIR. All remotion and @remotion/* packages are exact-pinned to 4.0.547; zod 4.6.7.

**Root.** Composition ids Landscape (1920x1080) and Portrait (1080x1920), fps 30, same VideoRoot. schema = z.object({timeline: z.custom<ResolvedTimeline>(), view: ViewSchema}); Studio's props editor edits only `view` (palette override, captions on/off, caption style plate|outline, karaoke, safe-area overlay, slot grid, actor boxes, grain, vignette) and shows the timeline read-only (a 400-line timeline in a generated editor would be useless). calculateMetadata parses the timeline with B's schema, asserts the scene arithmetic, returns {durationInFrames: totalFrames, props}. A third Composition Gallery (1 frame; width/height from props.format via calculateMetadata) renders QA stills. A tiny built-in sample timeline is the defaultProps so Studio always opens.

**Interpreter.** FontGate -> bg-colour AbsoluteFill -> TransitionSeries (scene = Sequence; Transition only for non-cut; linearTiming; presentations fade, slide, wipe, iris and clockWipe (both need width,height), flip, whip = slide at 6 frames) -> per shot Sequence. Above it, in absolute time: captions, overlays (vignette and grain PNG tiles generated at catalog build, 2-4% opacity, so no gradients/filters at render time), 12-frame end fade, debug overlays, and in Studio only a single @remotion/media Audio of audio.studioMix. Final and draft renders pass muted:true.

**Shot layers (z).** 0 Background (2-4 parallax layers, factor 0.2-0.6); 10 back props; 20 actors with held props and emotes; 30 front props; 40 template UI (screen space); 50 lower thirds. The camera wraps 0-30 only; UI and captions never move with it. Templates draw UI inside slot rects; a generic StageLayer places actors/props from staging presets.

**Time vs geometry.** buildShotPlan(shot, template, fps) takes no format and returns events, reveal frames, per-frame actor tables, camera keyframes; resolveGeometry(template, format) returns rects. Test: identical frame counts and event logs in both formats.

**Slot/layout engine.** Landscape: safe margins 96 x / 54 y px; caption zone {210,856,1500,148}; content rect {96,54,1728,784}; groundY 838. Portrait: safe 54 x / 96 y with the extra 12% at the bottom (safe bottom y=1594); caption zone {60,1252,960,232}; content {54,96,972,1138}; groundY 1234. Characters stand on the ground line directly above the captions, which sit on the floor band. Templates declare per-format rect fractions of the content rect plus flow specs (stack/grid with gap) for ordinal slots. Text: HTML in the rect, sized by fitTextOnNLines clamped to [min,max] per role/format, then height-checked; below-min is never shrunk (render clipped, emit IDEAREEL_LAYOUT event, check fails the run).

**Camera.** transform = translate+scale (origin 0 0) from a solve of staging preset {focus, anchor, zoom per format} plus shot move, clamped to the 12% background overscan; parallax layers use lerp(identity, camera, p). Six moves: hold, push_in, pull_out, pan, drift (always-on 1-3% over the shot, seeded direction), shake (decaying noise, 12 frames). Portrait two-shots follow the speaker at zoom ~1.12; reaction bust zoom 1.6 L / 1.9 P.

**Frame purity.** Allowed: useCurrentFrame, props, interpolate, spring, random(seed). Banned in src/: Math.random, Date, performance.now, timers, requestAnimationFrame, fetch, useState-driven animation, CSS transition/animation/@keyframes, SMIL, SVG filter/mask, blur, mix-blend-mode, backdrop-filter, box-shadow, text-shadow (the last two are on Remotion's own expensive list), ids/url(#)/use in puppet and prop SVG. Seeds are strings: `${timeline.seed}:${actor}:${purpose}:${n}`.

**Motion primitives.** tokens.motion has named springs (pop, soft, snappy, bouncy, pose, gaze), easings (enter easeOutCubic, move easeInOutCubic, camera easeInOutQuad), stagger 6 f, anticipation 4 f. Effects are pure (t, params)=>style functions: rise, pop, slide, wipe, fade, typewriter (reveal by slice with layout from the full string), draw (@remotion/paths evolvePath), countUp, pulse, shake, highlight (marker rect sized from measureText per line), wiggle. Acts are data (beat_actions.yaml); code registers one handler per act; a test fails on any mismatch.

## 2. Template families

Shared: enter 12 f; item reveal = rise 28 px + fade with pop spring (about 9% overshoot, about 16 f settle), stagger 6 f; unrevealed ordinal items stay hidden (B synthesizes reveal beats when the storyboard omits them); previously revealed items dim to 60% when the next appears (bullets, steps, comparison); text sits on a surface card when bg.busy. Durations min/typical in frames.

- title (75/105). L: title 104 px (64-120) centered at 38% height over an accent bar that wipes in 14 f; subtitle 52 px. P: stacked in the top third at 92 px. Words pop in at 4 f stagger, subtitle rises at +18. Use first; avoid mid-video (chapter cards at most).
- bullets (120/240). L: title top-left, single column in the left 60%, optional visual (prop/icon at 360 px) right; P: single column full width, visual small above. Dot markers pop, text rises; emphasize = marker sweep (12 f). Use for 2-5 parallel points; avoid sequences (steps) and comparisons.
- big_number (90/135). Number 300 px (160-380) centered, counts up 36 f with a 1.06 pop, label rises +14. P: number at 35% height. Use for one headline figure; avoid several numbers (chart/comparison).
- chart_bar (120/180). L vertical bars, labels below (28 px min, wrap 2 lines); P horizontal bars (label left, value at bar end). Bars grow with soft spring, 6 f stagger, values count up in sync; highlight uses accent. Baseline plus 3 faint ticks from niceScale. Use for comparing categories.
- chart_line (135/195). Same area aspect-adapted (P taller); path draws 40 f with evolvePath, dots pop as the line passes; reveal point:i advances the draw; P shows every 2nd x label above 6 points. Use for trends over time.
- chart_pie (120/180). Donut sweeping clockwise, 18 f per slice; legend right (L) or below (P); emphasize pops a slice 14 px radially and shows its percent in the centre. Use for parts of a whole, 2-5 slices.
- flow (135/210). L one row of 2-5 nodes; P vertical column; node pops, then connector draws 10 f; optional loop arrow. Use for processes/cause-effect; no hierarchies or branches.
- comparison (150/240). L two cards with a VS badge; P stacked cards; cards slide in from opposite sides 40 px; points reveal by beats; verdict banner rises last. Use for A vs B, before/after, myth/fact.
- timeline (150/240). L horizontal line, markers alternate above/below; P vertical line, markers left, text right; line draws, marker pops, text rises per event. 3-5 events.
- quote (90/150). Large quote glyph (Fredoka 220), text 68 px (52-80) left-aligned in L, centered in P; lines fade-rise 6 f apart.
- steps (150/240). Numbered badges joined by a dotted line (L horizontal, P vertical); active step gets an accent border, finished steps get a check that draws in 8 f.
- definition (105/165). Term 112 px types on at 2 chars/frame, underline wipes, definition fades, example in a tinted card. Use for jargon.
- callout (90/135). Rounded card 70% wide (P: icon on top); card scales 0.92 to 1 with pop, icon wiggles +/-8 degrees for 2 cycles. Variants tip, warning, fact, idea pick icon/colour. At most 2 per video.
- outro (75/120). Headline pops, CTA pill pulses 1 to 1.05 over 30 f twice, optional 24-rect confetti, host waves. Last scene only.
- dialogue_two_shot (90/270). Side-view characters facing each other: L feet x 0.30 W / 0.70 W scale 0.74; P x 0.27 W / 0.73 W scale 0.84 (tall narrow chibi bodies fit side by side). Name tags fade in; auto-acting runs.
- dialogue_solo (75/210). L actor at x 0.36 W scale 0.78 with the visual slot on the right; P actor center scale 0.92, visual top-right small.
- reaction (30/60, max 120). Bust framing, big expression, emote pop; max one per 20 s.
- narrator_mascot (90/180). Mascot beside a required visual; points at it via IK; L mascot left third, P mascot scale 0.5 bottom-left with visual above and body text right.
Host corner (optional on title, big_number, quote, definition, callout, outro): L x 0.86 W scale 0.42; P x 0.78 W scale 0.5; dense templates (bullets, charts, flow, comparison, timeline, steps) have no host.

## 3. Character system

**Conventions.** Character space: origin at the ground point between the feet, +y down, Juno 1000 units tall; staging scale maps units to px. Each part is a component whose origin is its pivot, drawn hanging in rest pose, so posing is nested translate(pivot) rotate(deg). Limbs are two round-cap stroked capsules (no deformation). Flat fills plus one shade tone; facial strokes 7 units; corner radius >= 24; no ids, gradients, clips or filters; node budget <= 120 per character. Palette slots (skin, skinShade, hair, primary, secondary, accent, ink, surface) arrive as props.

**Tree and z.** root > hips (pivot 0,-400) > torso > head; torso > armLead, armOff (shoulders +/-125,-655; bones 150+140); hips > legLead, legOff (hips +/-45,-400; bones 190+185; foot auto-levels). z: shadow 0 (flat ellipse, no blur), legs 10, armOff 20, torso 30, head 40, armLead 50, held prop 60; cross_arms promotes armOff to 55. Head: hairBack, ears, base, cheeks, eyes (sclera, pupil, lids), brows, nose, mouth, hairFront. Views: front and side (faces +x); facing left = scaleX(-1) on the actor group; side swaps head, torso and shoe fragments only. Lead arm = arm toward the scene centre (front) or facing direction (side), so poses are authored once as lead/off.

**Pose library** (shoulder a = degrees outward from straight down; elbow e = bend toward body/up; lead | off | torso lean | head tilt | hand). idle 8/10 | 8/10 | 0 | 0 | relaxed. talk_a 38/70 | 6/8 | 2 | 0 | open. talk_b 42/62 | 42/62 | 0 | 0 | open. point IK to target | 8/10 | 4 | 3 | point. wave 125/35 plus elbow +/-22 at 14 f | 8/10 | 0 | 4 | open. shrug 28/105 | 28/105 | 0 | 8, shoulders -12 | open. think IK to chin | 12/105 | -2 | -6 | relaxed. celebrate 150/12 | 150/12 | -4 | -4 | open, bounce +/-10 units at 12 f. facepalm IK to forehead | 8/10 | 3 | 14 down | open. lean_in 30/50 | 12/20 | 12 | 4 | open. cross_arms 20/155 | 25/150 | 0 | 0 | fist. slump 4/6 | 4/6 | 10 | 18 down, root +14 | relaxed. recoil 70/90 | 70/90 | -10 | -6 | open, stiff spring. sit (side view, needs a seat anchor): hips -190, thigh 90, shin -90. Hand sprites: relaxed, open, point, fist, grip. Pose spring damping 18, stiffness 170.

**Expressions** (eyeShape, lids, brows, restMouth, cornerBias, cheek): neutral, happy (arc eyes, brows up, smile, cheeks), sad (drooped lids, brows tilt, frown), angry (brows inward -18 degrees, lid top 0.35), surprised (wide eyes, mouthScale 1.3), thinking (one brow up, eyes aside), confused (asymmetric brows, wavy rest mouth), smug (half lids, one-sided smirk). **Visemes**: A-H and X are parameter sets {w,h,round,teeth,tongue,lipTuck} for one mouth generator (A press, B slight open with teeth, C open, D wide plus tongue, E mid round, F pucker, G teeth on lip, H tongue up, X = expression rest); 2-frame parametric tween; Bolt's LED bar-graph style consumes the same parameters. **Gaze**: pupil offset <= 14 units, head follows 30% up to 8 degrees. **Idle** always on and seeded (breath, sway, weight shift, blink 2-5 s). **Walk**: FK sine; Bolt rolls on treads. **Held props**: prop grip anchor binds to the hand grip anchor; safe_for_flip=false props are counter-flipped.

**Acting vocabulary for the planner**: 14 poses, 8 expressions, look targets, 8 emotes, emphasize nod/shake/hop on actors, move walk/slide/hop, face, hold, point, plus auto-acting (below) so unannotated dialogue still moves.

**Juno** (human-ish, gender-neutral chibi, 3.3 heads tall). Head 330x300 rounded rect centered (0,-840); messy short bob (hairBack behind, three-lock fringe with one cowlick, hair slot); eyes: white ellipses rx38 ry46 at (+/-78,-850), ink pupils r17 with a white highlight r6; brows 70 units long; tiny nose arc; cheeks r22 accent at 35%. Torso: hoodie, rounded trapezoid 240 wide at the shoulders to 190 at the waist (primary) with pocket line and hood ring; sleeves primary, cuffs accent; hands skin mitten r34; pants secondary capsule 62 wide; shoes accent 100x44 with a surface sole strip. Four variants: skin (#F6D2B8, #E3A77C, #B97A56, #7A4A32) x hair (#2B2A33, #5A3825, #C9812F, #8E3B46); variants 3-4 put the hoodie in accent.

**Bolt** (robot mascot, 690 units tall, default_scale 1.25 so on-screen height matches). Treads base 260x70 with two wheel circles r30 (secondary); body rounded rect 250x230 (primary) with a surface chest panel 130x90 holding an accent lightning-bolt glyph; head rounded rect 360x270, corner radius 70 (primary) hovering on a 60x30 neck joint; face screen 290x190 in ink with accent LED eyes (two 36x76 pills at +/-70,-495) and a 7-bar LED mouth at (0,-430); ear pods r32; antenna stalk with an accent bulb r24 that lags head rotation by 5 frames (the single follow-through effect); tube arms 34 wide with ball joints r26 and round claw hands r34. Variants orange, teal, purple.

**Staging per format**: see the template notes; speaker follow in portrait; Bolt supports stand and walk only (sit falls back to idle).

**Not attempted in v1**: 3/4 and 3D head turns, hair/cloth physics (except Bolt's antenna), mesh deformation, hands with fingers, planted-foot IK gait and run cycles, seated front view, depth-sorted crossing characters, lip-sync beyond the 9 shapes, non-English, crowd scenes, per-character shaders or SVG filters.

## 4. Catalog and assets

Layout: packages/catalog/assets/{characters,backgrounds,props,icons,templates,transitions.yaml,camera_moves.yaml,beat_actions.yaml,fonts}. Props are 200x200-unit SVGs with default `base` anchor, <= 40 nodes, flat classes only, anchors declared as <circle data-anchor="grip"> (stripped at ingest), 60 props in packs (tech, office, science, money, food, nature, signs/misc, 3 speech-bubble styles). Backgrounds are React generators with 2-4 parallax layers each, ground supplied by the engine, `busy` flag to trigger text cards. Icons: curated list per library (about 160 Lucide, 60 Tabler outline, 40 Phosphor duotone) copied from lucide-static/icons/*.svg (24x24, stroke currentColor, ISC), @tabler/icons/icons/outline/*.svg and icons/filled/*.svg (MIT), @phosphor-icons/core/assets/<weight>/<name>[-weight].svg (256 viewBox, MIT) with LICENSE files kept; tags from lucide-static/tags.json and @tabler/icons/icons.json. Fonts via fontsource with OFL texts. `catalog build` validates manifests, lints SVG (no script, style, filter, mask, foreignObject, animate, image, use, ids, url(), literal colors), runs the SPDX allow-list, emits generated/{catalog.index.json, menu.txt, digest, assets.ts} and THIRD_PARTY_LICENSES.md; credits.txt per MP4 lists only used assets. Gallery: Gallery composition renders a pose/expression/viseme sheet per character per view, every background x2 formats, every prop/icon contact grid, and two stills per template per format (typical data, worst-case data). New asset: `ideareel assets new template|prop|background|character` scaffolds manifest, component stub, demo data, registry line; checklist: manifest, component, data schema, typical + worst-case demos, registry, gallery review in both formats, verify-limits, golden update, catalog build (digest bump).

## 5. Style system

Palettes (slots bg, surface, ink, primary, accent, neutral plus derived shades): paper (#FAF6EE, #FFFFFF, #1E2335, #2A5FE8, #FF8A3D, #6B7385), midnight (#12172B, #1D2440, #F3F5FB, #6EA8FF, #FFC857, #9AA3BF), pop (#FFD84D, #FFFFFF, #231942, #FF4F81, #2EC4B6, #5E4B8B); ink/bg and ink/surface checked >= 4.5:1 by a unit test (hand-computed ink on accent about 6.6:1 for paper, ink on pop bg about 12:1). Type (px, landscape / portrait): title 104 [64-120] / 92 [60-108]; h2 72 / 64; body 52 [44-60] / 54 [46-60]; label 34 [28] / 36 [30]; big number 300 [160-380] / 320 [180-400]; quote 68 / 64; captions 48 / 54; line heights 1.05 display, 1.25 body. Tokens also: card radius 28, UI stroke 6, flat offset shadow (10 px solid ink at 12%), springs per the presets (pop damping 15 stiffness 150, soft 22/120, snappy 26/260, bouncy 10/140, pose 18/170, gaze 22/200). Checklist to defaults: overshoot 5-10% (pop), anticipation 4 f, stagger 6 f, 20-40 px offset rises, always-on idle, parallax 0.2-0.6, drift 1-3%, transitions 8-15 f (default 10, 2 types per video validated by A), safe areas, grain 2-4% and vignette, flat shadows, consistent stroke/radius.

## 6. Performance and preview

Per-frame budget: <= 2,500 DOM+SVG nodes total (character 120, background 250, template 300, captions 60), no filters/masks/blend/box-shadow/text-shadow, background gradients <= 3 static SVG linearGradients (spike S5; fallback bake layers to PNG), memoised plans and fits, pre-baked grain/vignette PNGs. Concurrency picked by `doctor --bench` (a 300-frame sample at 2/4/6/8, cached per machine+Remotion+Chrome); default is Remotion's half of threads capped at 8. Final: software x264 crf 18 medium; draft: scale 0.5 + VideoToolbox + videoBitrate (no crf); frameRange [scene.start, scene.end] for single-scene previews. Memory: Sequences unmount, per-shot tables <= 100 KB, timeline <= 300 KB, only two small PNGs as assets; est. 0.3-0.8 GB per tab (unverified). Expected 5400-frame landscape final: 4-12 minutes (extrapolated from a 68 fps trivial benchmark; S2 measures). Review: Studio for both comps, `check` stills + contact-sheet.html, and visual regression with renderStill scale 0.5 plus pixelmatch (threshold 0.1, fail above 0.15% differing pixels, diff PNGs to .cache/vr), goldens committed (about 100 files, about 3 MB), updated deliberately after Remotion/Chrome bumps.

## Algorithms

1. **Scene arithmetic.** start[i] = sum(dur[j<i]) - sum(T[1..i]); total = sum(dur) - sum(T), T=0 for cut. Assert against B's startFrame/totalFrames; assert T <= min(dur[i-1], dur[i]).

2. **Shot plan and tables.** Events = beats with frame' = frame - leadFrames(act) - shot.startFrame, sorted stably. Per actor channels: body (pose vector), face (expression params), gaze, facing, position, hold, stance. For f in 0..N-1: k = last key <= f of the channel; p = spring({frame:f-k.f, fps, config:k.preset}); v[f] = lerp(v[k.f], k.target, p), where v[k.f] is the value already computed at the retarget frame (so interrupted moves stay continuous). Discrete fields (hand sprite, eye shape) switch at the key. Then add idle (additive), emphasize one-shots (nod: head -8 degrees x2 over 14 f; shake: +/-10 degrees x3 over 18 f; hop: root y -24 with bouncy), anticipation (4 f squash scaleY 0.94 before move/hop/celebrate), and walk override. O(frames x 26).

3. **Spring presets.** zeta = c/(2 sqrt(k m)); overshoot = exp(-pi zeta / sqrt(1-zeta^2)). pop (15,150,1): zeta 0.61, 9% overshoot, about 16 f. pose (18,170): 0.69, 5%, about 13 f. snappy (26,260): 0.8, 1.5%, about 9 f. bouncy (10,140): 0.42, 23%. soft (22,120): 1.0, none. Unit test compares against Remotion spring() and measureSpring.

4. **Two-bone IK.** S shoulder, T target, l1,l2. d = clamp(|T-S|, |l1-l2|+e, l1+l2-e); phi = atan2(T-S); alpha = acos((l1^2+d^2-l2^2)/(2 l1 d)); upper-arm angle = phi -/+ alpha (side chosen by bend sign: outward for point, downward for think/facepalm); interior elbow beta = acos((l1^2+l2^2-d^2)/(2 l1 l2)); relative bend = pi - beta; convert to (a,e). Out-of-reach targets clamp d, so the arm straightens toward T (pointing works at any distance). World target -> character space by inverting actor translate/scale/flip; if the target is a template item, its slot rect centre is used.

5. **Idle (seeded).** phi_i = 2 pi random(`${seed}:${actor}:phase${i}`). breath: torso scaleY = 1 + 0.012 sin(2 pi (f/(30*3.6)) + phi1), chest y +/-3; sway: head = 1.2 sin(2 pi f/(30*5.3)+phi2) + 0.6 sin(2 pi f/(30*3.1)+phi3) degrees; weight shift x = 3 sin(2 pi f/(30*7.7)+phi4) units. Blink schedule computed over the whole video per actor (so it survives cuts): t(n+1) = t(n) + 60 + floor(random(`${seed}:${actor}:blink:${n}`)*90) frames (2-5 s), 12% double blink, lid curve over 6 f [0.5,1,1,0.6,0.2,0].

6. **Walk.** Move position eased easeInOutCubic over the move frames; phase = pi * traveledUnits/110; thigh +/-26 degrees sin(phase), knee 38 degrees * max(0, sin(phase + pi/2)), arms counter-swing 18 degrees (unless a pose or hold owns the arm), root bob -10|sin phase| units, foot level = -(thigh+knee). Bolt: wheel angle = traveled/r, bob 4 units, no legs.

7. **Viseme sampling.** shape(f) = last cue <= f belonging to the speaker's active line, else X; parameters tween linearly over 2 frames; X uses expression.restMouth; every other shape adds expression.cornerBias to the corners; missing G->B, H->C. Cues arrive already led/smoothed by B.

8. **Camera solve.** base {focusPx, anchorPx (screen fraction), zoom}; moves: push_in zoom = z0 (1 + a*0.14*ease(t)), pull_out inverse, pan focus.x lerps toward target slot by a*0.5, drift zoom *= 1 + 0.02 t/dur and x += 14 sin(2 pi t/dur), shake offset = A (1 - t/12) (random(seed:f) - 0.5)*2 with A=6 px. S = zoom, T = anchorPx - S*focusPx, clamped so the viewport stays inside [-0.12W,1.12W] x [-0.12H,1.12H]. Parallax layer p: S_p = 1 + (S-1)p, T_p = p*T. Auto-camera: portrait two-shot follows the current speaker (10 f ease at line start).

9. **Layout and fit.** rect = content.xy + frac*content.wh; flow stack(n,g): cell h = (rect.h-(n-1)g)/n (grid similarly). fit(text, rect, role): r = fitTextOnNLines({text, maxBoxWidth, maxLines, fontFamily, fontWeight, maxFontSize:max, validateFontIsLoaded:true}); f = max(r.fontSize, min); if lines*f*lh > rect.h then f = max(min, f*rect.h/(lines*f*lh)) and refit once; overflow = f==min and still too large. Memoised by (text, rect, role). Checks (AABB, 8 px tolerance): inside safe area, no pairwise overlap among text/UI boxes, caption zone vs UI boxes and actor head/torso boxes, node count <= budget.

10. **Charts.** niceScale(min,max,4): step = a in {1,2,2.5,5} x 10^k with at most 5 ticks. Bar length = value/niceMax * extent. Line: straight segments with round joins, drawn with evolvePath(progress, d). Pie: angle_i = 2 pi v_i/sum; slice progress p_i = ease((f - t0 - 18 i)/18); large-arc flag per slice. countUp: v = from + (to-from) easeOutCubic(clamp((f-f0)/36)); formatted with Intl.NumberFormat('en-US') and explicit fraction digits so output is locale-independent.

11. **Auto-acting (lowest priority, overridden by explicit beats within +/-15 f).** For each line (speaker S, a..b): S -> talk_a/talk_b/idle chosen by random(`${seed}:${S}:${line}`) with weights 0.4/0.4/0.2 at a+3, back to idle at b+8; listener gaze to S at a-4; listener nods with p=0.5 at sentence end; speaker gaze alternates viewer/listener per sentence; templates without actors do nothing.

12. **Credits and license.** used = scene bg, shot props/icons/characters/templates, transitions, camera moves, fonts (always), plus B's music/sfx ids; for each: check SPDX allow-list and attribution_text when attribution_required; emit credits.txt and fail on any deny-listed or missing-field entry; THIRD_PARTY_LICENSES.md is the same data grouped by license with license texts copied from the vendored packages.

## Files and packages

- CRITICAL: packages/renderer/src/compositions/VideoRoot.tsx (interpreter: FontGate, TransitionSeries, shot layer stack, captions, overlays)
- CRITICAL: packages/renderer/src/engine/plan.ts (buildShotPlan: beats to per-frame actor tables, time only) and engine/geometry.ts (resolveGeometry, slots, camera, fit)
- CRITICAL: packages/catalog/src/schema/manifest.ts (zod base + kind schemas) and packages/catalog/assets/templates/*.yaml + beat_actions.yaml (slot specs, limits, acts)
- CRITICAL: packages/renderer/src/rig/{skeleton,ik,tracks,idle,walk,mouth,eyes,Puppet}.ts(x) and rig/characters/{juno,bolt}/
- CRITICAL: packages/renderer/src/node/{worker,bundle,render,check,stills,gallery,benchmark,studio}.ts (Node API used by the CLI)
- packages/catalog/package.json (@ideareel/catalog: zod 4.6.7, yaml; no React) and packages/catalog/src/tokens/*.ts (palettes, type, motion, zones, caption profiles)
- packages/catalog/scripts/{build-catalog,ingest-icons,lint-assets,new-asset,credits}.ts; generated/ (gitignored): catalog.index.json, menu.txt, digest, assets.ts; THIRD_PARTY_LICENSES.md
- packages/catalog/assets/{characters,backgrounds,props,icons,fonts}/ with LICENSE files for lucide-static, @tabler/icons, @phosphor-icons/core, fontsource OFL texts
- packages/renderer/package.json (remotion, @remotion/cli, bundler, renderer, media, transitions, fonts, layout-utils, paths all exactly 4.0.547; react; zod 4.6.7; @fontsource/fredoka|inter|bangers) and eslint.config.js (purity rules)
- packages/renderer/src/index.ts, Root.tsx (Landscape, Portrait, Gallery), compositions/Gallery.tsx
- packages/renderer/src/templates/*.tsx + registry.ts; src/backgrounds/*.tsx; src/overlays/; src/captions/
- packages/renderer/tests/{unit,render,golden}/ (vitest; golden PNGs at scale 0.5)

## Testing

- Unit (vitest, no browser): zod parse of every manifest; id/enum parity (manifest ids == registered components == acts with handlers); IK reach/clamp cases; track builder (interrupted spring continuity, determinism of two runs); viseme sampler and fallbacks; geometry/flow rects both formats; scene arithmetic with mixed cuts/transitions; palette contrast >= 4.5:1; SPDX allow-list and attribution rules; credits from a fixture timeline; spring presets vs Remotion spring()/measureSpring.
- Lint: ESLint restricted-API rules (Math.random, Date, performance, timers, fetch, requestAnimationFrame, CSS transition/animation props) with fixtures that must fail; lint-assets on SVG/YAML (filters, ids, url(), literal colors, node budget); no-restricted-imports keeping React out of catalog and engine math.
- Purity runtime test: render 12 fixed frames ascending, descending, in a second Chrome instance, and at concurrency 1 vs 8; PNG bytes must match.
- Parity test: same timeline, both formats: equal totalFrames, identical plan event logs, zero check issues.
- check (renderStill of each shot's settled frame in both formats, onBrowserLog parsing of IDEAREEL_LAYOUT): overflow, out-of-safe, overlap, unknown targets, node-count budget; run on the sample timeline in CI.
- assets verify-limits: worst-case wide-corpus fills at exactly maxChars/maxLines for every slot in both formats must not overflow.
- Golden stills (renderStill scale 0.5, pixelmatch threshold 0.1, fail > 0.15% pixels): each template typical + worst-case x 2 formats, character sheets, backgrounds; diffs to .cache/vr; update flag after intentional changes.
- Smoke render: 90-frame muted MP4 per format, ffprobe asserts size, fps, frame count, h264, yuv420p, bt709; ffmpeg mux step adds audio without re-encode video.
- Font test: 0 validateFontIsLoaded errors across concurrency 1/4/8; text width differs from fallback font.
- Perf regression (informational): benchmark of a fixed 300-frame sample logged per Remotion/Chrome version.

## Milestone slices

### R0 Smoke and scaffolding (M0)

Work:
- Exact-pinned Remotion 4.0.547 workspace; hello Composition in both formats with a webpack-imported fontsource woff2 and an inline SVG
- npx remotion browser ensure; muted MP4 + still render in a worker subprocess; ffmpeg mux
- ESLint purity rules and the order-independence render test skeleton
- Workspace TS-source bundling proof (catalog generated module imported by renderer)

Acceptance:
- Spikes S1, S3, S4, S7 pass on Node 26.12 (or the LTS fallback is chosen)
- MP4s are 1920x1080 and 1080x1920, h264, correct frame counts
- Impure fixture fails lint and the runtime test

### R1 End-to-end explainer core

Work:
- Tokens, geometry/slot engine, fit, camera hold/drift, interpreter with TransitionSeries/Sequence, captions, overlays
- Backgrounds paper, grid, whiteboard, abstract; templates title, bullets, big_number, callout, quote, definition, outro
- Manifests + catalog build + llmMenu/digest + ids/dataSchemas exports for A; hand-written sample timeline
- check + settled stills + contact-sheet.html; Studio review wiring (--props, --public-dir, studioMix)

Acceptance:
- Sample 60-90 s timeline renders both formats from one compile; check reports 0 issues; goldens captured
- A can generate its schema from catalog exports; B can import durations and caption profiles
- Spikes S6 (partial), S8, S10 pass

### R2 Explainer completion and catalog tooling

Work:
- chart_bar/line/pie, flow, comparison, timeline, steps; 8 transitions; 6 camera moves
- Props (60), icon ingestion with licenses, remaining backgrounds as plain-scene versions
- Gallery composition, verify-limits, SPDX enforcement, credits.txt, THIRD_PARTY_LICENSES.md, scaffold command
- Draft/final render settings, bench autotune in doctor

Acceptance:
- All 14 explainer templates pass verify-limits and parity in both formats
- Build fails on a planted CC-BY-SA asset; credits list only used assets
- Spike S2 (non-character part) and S9 measured and recorded

### R3 Character rig core (Juno front) - early explicit milestone

Work:
- Skeleton, capsule limbs, 2-bone IK, 14 poses, 8 expressions, parametric mouth + 9 visemes, gaze, seeded idle, tracks builder, emotes, auto-acting
- Juno front view with 4 variants; dialogue_solo and narrator_mascot; Gallery character sheet
- Hold/point with props; viseme tuning against B's cues

Acceptance:
- Juno delivers a 30 s narrated line with in-sync visemes, blinking, breathing and gestures in both formats
- Spike S5 fps target met; character sheet reviewed and accepted by the user
- Same timeline renders deterministic frames (purity test includes a character shot)

### R4 Cartoon completion

Work:
- Bolt with LED mouth, antenna lag and treads; side views for both characters
- dialogue_two_shot, reaction; walk/move/face; sit (side view); remaining backgrounds as full scenes (office, home, classroom, lab, street, nature, night, stage)
- Portrait staging and speaker-follow camera tuning

Acceptance:
- A 60-90 s two-character cartoon renders in both formats with zero check issues
- Spike S6 passes for character templates; throughput within the S2 budget with two characters

### R5 Polish and hardening

Work:
- Visual regression CI set complete; perf tuning (baking layers if S5 demanded); doctor checks
- Scaffold checklists documented; license report; Remotion bump procedure (golden refresh)
- Review/Studio ergonomics and docs

Acceptance:
- pnpm test (unit + render) green; goldens stable across 3 consecutive runs
- A new template can be added in under an hour following the checklist

## Spikes

### S1: Does Remotion 4.0.547 run on Node v26.12.0, including the Chrome Headless Shell download, bundle(), selectComposition(), renderMedia(), renderStill() and Studio?
- **How:** After user approval for downloads, in a scratch workspace: pnpm add exact pins (remotion, @remotion/cli, bundler, renderer, media, transitions, fonts, layout-utils, paths; react; zod 4.6.7); npx remotion browser ensure (record size/time); two 60-frame compositions (1920x1080, 1080x1920) with an imported woff2 font and inline SVG; render muted MP4 via the worker subprocess, a still, and start Studio on a local port; ffprobe the outputs.
- **Pass:** Exit 0 with no engine/native-module errors on Node 26.12; MP4s have the right resolution, 60 frames, h264; the loaded font is used (width differs from fallback); Studio serves and renders (needs local port binding allowed).
- **If it fails:** Run only the render worker with an LTS Node (22/24) installed through a version manager (needs user approval); everything else stays on Node 26.

### S2: What is the real throughput for a 5400-frame landscape composition with characters on screen?
- **How:** Build a synthetic composition: 2 placeholder puppets (about 100 nodes each), a 200-node background, bullets template, captions, grain/vignette; remotion benchmark --concurrencies=2,4,6,8 --runs=3 on a 300-frame sample, extrapolate, then one real full render; compare jpeg 95/80 and gl default vs angle; draft preset too; record peak RSS.
- **Pass:** Final 5400 frames <= 12 min (target <= 8), draft <= 5 min, total peak memory <= 8 GB, zero delayRender timeouts.
- **If it fails:** Bake static background layers to PNG, cut node counts, flatten shading, lower concurrency; if still > 25 min, evaluate the HyperFrames/canvas fallback renderer on the same timeline (not built in v1).

### S3: Do fonts load reliably under concurrent Chrome tabs, and does fitTextOnNLines always run with the real font?
- **How:** Render 600 frames of a text-heavy template at concurrency 1, 4 and 8 (3 runs each) with validateFontIsLoaded:true and loadFont gated in FontGate; hash 30 sampled frames across concurrencies.
- **Pass:** No validation errors or timeouts; identical frame bytes across concurrencies.
- **If it fails:** Inline base64 @font-face via webpack, delayRender with retries, raise timeoutInMilliseconds, lower concurrency.

### S4: Does the frame-purity toolchain actually catch impurity and prove determinism?
- **How:** Add 8 seeded violations (Math.random, Date.now, CSS transition, SMIL, filter, timer, useState animation, duplicate ids) as fixtures; run ESLint, lint-assets and the ascending/descending/two-browser/concurrency 1 vs 8 PNG-byte test on a clean sample and on the fixtures.
- **Pass:** All 8 fixtures flagged by lint or the runtime test; clean sample byte-identical in every ordering.
- **If it fails:** Switch to tolerance diff (pixelmatch <= 0.01%) and locate nondeterministic sources; if Chrome AA is nondeterministic across instances, restrict byte-compare to one instance.

### S5: What does an SVG puppet cost per frame, and do SVG gradients/clipPath in backgrounds matter?
- **How:** Reuse one warm browser (puppeteerInstance) and renderStill 300 frames of scenes with 1, 2, 3 puppets (about 100/200/300 nodes) with and without 3 SVG linearGradients and one clipPath in the background; record ms/frame; then compare against baked PNG background layers.
- **Pass:** <= 60 ms/frame average for 2 puppets + bg + template at 1080p in one tab; gradients add <= 10%.
- **If it fails:** Bake backgrounds to PNG layers, drop clipPath, reduce puppet nodes, flatten shade layers.

### S6: Is portrait/landscape parity real (timing identical, no overflow, no collisions)?
- **How:** Run the 90 s sample timeline in both formats; run check with worst-case text; diff plan event logs; review both contact sheets for every template and for both characters.
- **Pass:** Equal frame counts and event logs; 0 check issues; no actor/caption/UI collisions; user accepts portrait composition.
- **If it fails:** Tighten per-template portrait limits or add portrait layout variants for the failing templates.

### S7: Can Remotion's bundler consume pnpm workspace TypeScript sources, generated TS modules and fontsource woff2 imports without duplicate React/Remotion instances?
- **How:** bundle() and Studio with catalog and renderer as symlinked workspace packages; import @fontsource/inter/files/inter-latin-700-normal.woff2; check for duplicate package warnings and HMR.
- **Pass:** Bundle succeeds, no multiple-instance warnings, font URL resolves and loads in render.
- **If it fails:** Build catalog to dist with tsc and import dist; or add webpackOverride to include workspace paths; or copy woff2 to a bundled public dir.

### S8: Does the Studio review loop work (props from file, public dir, audio sync, zod 4 schema with z.custom)?
- **How:** remotion studio --props=<timeline wrapper>.json --public-dir=<run>/public with a 3-minute studioMix; scrub to start/middle/end; toggle view props; edit the props file after a recompile and observe reload behaviour.
- **Pass:** Both compositions open; audio aligned within +/-1 frame at three points; view toggles apply; either file edits are picked up or restart is cheap (< 10 s).
- **If it fails:** Restart Studio per recompile, or fetch timeline.json from the public dir in calculateMetadata with watchStaticFile.

### S9: Final frame format and codec settings (jpeg quality vs png; crf 18).
- **How:** Render the same 300 frames with jpeg 80/95 and png; compare text-edge ringing visually and by SSIM against png, plus time.
- **Pass:** jpeg 95 shows no visible ringing/blocking on text and thin strokes and is >= 15% faster than png; otherwise choose png.
- **If it fails:** png for finals, jpeg for drafts.

### S10: Does TransitionSeries total duration match B's arithmetic for mixed cuts and transitions, in both formats?
- **How:** Timeline with cuts, fade, slide, wipe, iris and clockWipe (width/height from format) at minimum scene lengths; compare composition duration, Studio timeline and rendered frame count; sample frames at every cut for flicker.
- **Pass:** Rendered frames == totalFrames; no blank/duplicate frames at cuts; iris/clockWipe correct in 9:16.
- **If it fails:** Implement overlap with plain Sequences and my own presentation wrappers for the failing presentations.

## Risks

- [high] Character art quality and effort is the largest schedule/quality risk (poses, mouths, two views, two characters). - Capsule limbs, one parametric mouth generator, shared skeleton across views, Juno front first, explainers ship before rigs, gallery sheet review loop with the user at the end of R3.
- [medium] Render throughput on SVG-heavy 5400-frame compositions may exceed the 4-12 minute extrapolation (the only data point is a trivial 68 fps title benchmark). - Node budgets, no filters, baked overlays, S2 measurement before building R3/R4, bake-layer fallback, draft mode.
- [medium] Node 26 is not documented as supported by Remotion (minimum Node 16; one user report). - S1 first; render worker subprocess with configurable node binary so only rendering needs an LTS.
- [medium] Text overflow or collisions in portrait for dense templates. - Conservative limits, verify-limits worst-case proof, check on every run, portrait-specific layouts for charts/comparison/timeline.
- [low] Chrome Headless Shell or Remotion bumps change anti-aliasing and break goldens. - Exact pins, tolerance diffs, deliberate golden refresh procedure after bumps.
- [low] Remotion is source-available; 5.0 will change APIs and the license terms. - Exact pins, Remotion code confined to renderer/, timeline and storyboard stay renderer-agnostic; re-read LICENSE.md before any monetisation.
- [medium] Beat timing feels late relative to speech or lip-sync drifts. - Per-act leadFrames in data, viseme lead applied by B, tune against real audio in R3.
- [low] Icon sets from three libraries look inconsistent, or include trademarked logos. - Lucide is the primary set, Tabler outline for gaps, Phosphor duotone only as accent; brand-*/ *-logo excluded at ingest; gallery review.
- [low] Tooling drift: TypeScript on npm latest is 7.0.2 and React 19.3, which Remotion's templates may not track. - Pin to versions that pass S1/S7 (fall back to TypeScript 5.x if typings or vitest/tsx break); Remotion bundling uses its own transpiler.
- [low] Studio props editor is of limited use because the timeline is read-only there. - By design: edit the storyboard and recompile (cached), use Studio for scrub, overlays and view toggles; revisit if the user wants in-Studio edits.
- [low] Sit stance and 'seat' anchors add art and z-order complexity. - Side view only, optional until R4; fall back to stand if no seat prop.

## Interface requests to other areas

- B (timeline): emit ResolvedTimeline with absolute frames at fps 30, a seed string, per-scene startFrame defined as the first visible frame (start of the transition window) and durationFrames including the overlap tail; guarantee total = sum(dur) - sum(T) and that narration lines never fall inside overlap windows (scene tail pad >= transition frames + 6; scene duration >= T_in + T_out + 30).
- B: resolve template per shot (scene default inherited), fully resolved initial actor state per shot (slot, view, facing, stance, pose, expr, look, hold) with carry-over already applied, props, text slot map, data object, camera, and beats as {frame, act, target, value}.
- B: synthesize reveal beats for ordinal slots/items/bars/points that lack them (spread across the line's words, at least 6 frames apart) so nothing stays hidden; keep sfx beats in the timeline for scheduling.
- B: provide lines[] with speaker, startFrame/endFrame, words [{t,s,e}] and visemes [[frame,letter]] with the 1-2 frame audio lead and smoothing already applied.
- B: provide captions.landscape and captions.portrait cue lists (lines of words with frames, optional speaker) segmented with the caption profiles exported from @ideareel/catalog tokens (L 2x42 chars, P 3x26 chars, 1-6 s, pause split 300 ms).
- B: write the pre-mixed Studio preview audio (any Chrome-decodable format, e.g. mp3) into the run's public dir and set audio.studioMix to its relative name; final audio comes from B's master, never from Remotion.
- B: import @ideareel/catalog for template min/typical durations, transition frame range (8-15, default 10) and defaultSfx hints (acts and transitions), and schedule those SFX when the storyboard omits them; supply the voice-id registry (ids, tags, speed/pitch fields) so I can fill each character's voices.allowed, and make music/sfx manifests use my base manifest schema (kind music|sfx) so license/credits tooling is shared via collectUsedAssets(timeline).
- A (storyboard): generate every enum from @ideareel/catalog exports (ids, beat acts with targetKind/valueEnum, template slot specs, dataSchemas, caption/transition/camera ids) and include catalogDigest in the prompt-cache key; use llmMenu() for the stable cached prefix.
- A: cast entries {id, char, variant?} with voice limited to the character's voices.allowed; template is chosen per scene with optional per-shot override; text is keyed by slot name only (no coordinates), ordinal slots item1..n, and data objects must satisfy the template's dataSchema.
- A: beat targets use the token grammar slot:<name>, item<N>, bar:<i>, slice:<i>, point:<i>, node:<i>, event:<i>, actor:<castId>, prop:<ref>; every list-like template needs reveal beats for items beyond the first (or accept B's synthesized ones); respect avoid_repeating_within and per-template counts (callout <= 2, reaction <= 1 per 20 s, title first, outro last).
- A: validator rules to enforce on my behalf: at most 2 transition types per video, transitions only at scene boundaries, no template twice in a row, bounded consecutive talking-head shots, and character templates only with cast members that exist.

## Open questions for the owner

- Repo license: which license for code (suggest MIT) and for original art/characters (suggest CC0-1.0 or CC-BY-4.0)? This sets the SPDX/LicenseRef used by every original asset manifest.
- Approve the first-run download of Chrome Headless Shell by Remotion (needed for any render) and, only if spike S1 fails on Node 26, installing an LTS Node through a version manager?
- Characters: are a gender-neutral chibi human (Juno) and an orange robot mascot (Bolt) acceptable as the two v1 characters, or do you have preferences for names, looks or colours?
- Captions: burned-in captions ON by default in both formats (plate style, karaoke dimming), with SRT/VTT/mov_text soft subs also shipped?
- What render wall-clock is acceptable for a 90 s video per format (e.g. under 10 minutes final)? It decides how aggressively to bake backgrounds and which draft/final defaults to ship.


# Research: prior art, catalog and assets, schema patterns

> Exported from the 2026-11-30 research pass.

## Catalog taxonomy

Eight top-level kinds, each with a stable id namespace: character, background (set), prop, icon, template (scene layout), transition, camera_move, sfx_cue (music/SFX ids owned by researcher 2). Character: species/archetype, facing set (front, three-quarter L/R, side), expressions (neutral, happy, sad, angry, surprised, thinking, confused, smug), poses/actions (idle, talk, point, wave, shrug, walk, run, sit, hold-prop, celebrate, facepalm, lean-in), gaze targets, visemes. Background: location x time-of-day x tone (office, home, street, classroom, lab, nature, abstract gradient, whiteboard). Props: grouped by theme packs as Vyond does (tech, office, food, science, money). Templates: title, bullets, big-number, bar/line/pie chart, flow diagram, comparison, timeline, quote, list-reveal, definition, steps, code, map-less callout, outro/CTA. Every item carries tags and orientation support.

## Character rig design

Author rigs as TypeScript data plus SVG fragments, rendered as nested SVG groups (no editor, no runtime licence). Part tree: root > hips > torso > neck > head (face layers: brows, eyes, mouth slot) ; shoulders > upperArm > foreArm > hand slot (prop mount); hips > thigh > shin > foot. Each part has a pivot anchor, z-order and optional front/side variants. Pose = map of part -> rotation/offset; arms and legs use analytic 2-bone IK with a target point, so props can be held and feet planted. Expressions swap eye/brow/mouth sub-assets. Viseme set: the 9 Rhubarb shapes (A-H, X), mapped to 6-9 mouth sprites. Idle: blink every 2-5 s random-seeded, breathing sine on torso, slight head sway. Facing: front + three-quarter, left/right by horizontal flip (flip text-bearing props separately). Camera-facing limit: front and side only in v1. Walk: two-pose cycle with bob. Poses blend using springs. NOT: 3D head turns, hair/cloth physics, mesh deformation, free-form drawn limbs, full-body perspective, hands with fingers.

## Starter catalog

Legally clean v1, all authored or CC0/permissive: (1) 2 own procedural SVG characters (one human-ish, one mascot/robot) using the rig above, 8 expressions, ~14 poses, 9 visemes, both with front and side views. (2) 12 backgrounds as procedural SVG gradients/shapes (office, home, classroom, street, nature, lab, abstract, whiteboard, night, stage) with parallax layers. (3) ~60 props authored as simple flat SVG, plus bundled Lucide/Tabler/Phosphor icons (store the license files). (4) 14 templates: title, bullets, big-number, 3 chart types, flow diagram, comparison, timeline, quote, steps, definition, callout, outro. (5) 8 transitions (cut, fade, slide, wipe, push, zoom, iris, whip) and 6 camera moves (hold, push-in, pull-out, pan, drift, shake). (6) Fonts: 2 Fontsource OFL families plus one display face. (7) Paper-grain overlay from Poly Haven CC0, optional. Exclude unDraw, OpenMoji, DiceBear artist-terms styles. Ship a THIRD_PARTY_LICENSES file generated from manifests.

## Manifest fields

- id (namespaced slug, e.g. char.robo, prop.laptop, bg.office.day)
- kind (character|background|prop|icon|template|transition|camera_move|sfx)
- version and schemaVersion
- tags and synonyms (for retrieval and LLM menu)
- description_for_llm (one line, when to use / when not to)
- license (SPDX id) and licenseUrl
- source (url or 'original') and author
- attribution_required (bool) and attribution_text
- redistributable (bool)
- files (svg paths, optional raster fallback) and checksum
- anchors (named points: feet, hand_l, hand_r, head_top, mount, text_safe)
- parts and pivots (characters)
- poses[], expressions[], visemes map, facings[] (characters)
- palette_slots (primary, secondary, skin, accent, ink, bg) with default hex
- bbox and default scale, ground_line, z-layer hint
- orientation_support {landscape, portrait} and per-orientation overrides
- slots (templates: named regions and text limits: max chars, max lines, max items)
- min_duration, max_duration, default_duration, enter/exit animations
- energy/mood tags and avoid_repeating_within (scenes)
- safe_for_flip (bool, has text or asymmetry)

## Proposed IR (research version; superseded by 04-integration.md)

Versioned JSON: {schema:'ideareel/1', meta:{title,format:'16:9'|'9:16',fps:30,palette,style}, cast:[{id,char,voice}], scenes:[{id, bg, template?, shots:[{id, stage:{slots:{left:'cast.a', right:'cast.b', center:'prop.x'}}, actors:[{ref,slot,pose,expr,facing}], props:[{ref,slot,anchor}], text:[{slot,role:'title'|'bullet',text}], camera:{move,target,amount}, enter:'cut'|transition, lines:[{speaker, text}], beats:[{at:{line,word,offset?}|{time}, do:{act:'pose'|'expr'|'reveal'|'emphasis'|'sfx'|'camera', target, value}}], audio:[{ref:'sfx.whoosh', at}] }]}], music:{ref,duck}}. A beat's at.word indexes the narration word; after TTS word timestamps exist, a resolver emits a timed IR (all seconds/frames) that the renderer consumes. Scene length is derived from audio, never authored by the LLM.

## Responsive staging

Storyboard names slots, not pixels: left, right, center, top, bottom, title, body, lower_third, caption, plus ordinal slots for lists (item1..n). Each template and each staging preset defines per-format layouts (Creatomate precedent: percent units and relative alignment; Code2Video: discrete anchor grid). Rules: (1) safe area = 5% margins plus 12% bottom in 9:16 for platform UI; (2) side-by-side characters stack vertically or overlap with larger scale in 9:16, speaker gets the larger slot; (3) multi-column templates (comparison, 3 bullets) become single column; charts get a portrait variant; (4) camera framing is per-format: target slot + zoom, so 9:16 crops tighter on the speaker; (5) text sizes come from fitText with min/max font and max lines from the manifest; overflow means shorten/split, not shrink below min; (6) captions: 16:9 bottom-third, 9:16 lower-middle above the UI zone; (7) backgrounds are authored wider than 16:9 with a focal point so both crops work; (8) validate every shot in both formats and fail on overlap or out-of-safe-area.

## Prompting lessons

- Never let the LLM invent ids: give it a compact catalog menu (id, tags, one-line guidance) per kind and validate output with a JSON schema/enum; on error return the exact failing path and retry (Code2Video-style scoped repair).
- Pipeline in stages: outline (hook, beats, ending) -> script -> storyboard per scene in parallel with shared cast/style context -> validate -> repair. TheoremExplainAgent reports agentless generation breaks beyond about 20 s.
- Narration budget: about 130-150 wpm (about 2.2-2.5 words/s), slower (about 120-130) for technical content; 90 s is about 220 words, 120 s about 290, 180 s about 430 (guides at framejam.ai and pexo.ai; heuristics, not standards).
- One idea per scene: 5-15 s, 12-45 words, sentences at most 15 words; hook of 20-25 words in first 5-10 s; end with a payoff or CTA.
- Make the LLM pick the visual from the narration: each shot must contain at least one beat tied to a spoken word (reveal, point, expression change), with visuals matching or slightly preceding the word.
- Enforce variety in the validator, not the prompt: no same template twice in a row, no more than N consecutive talking-head shots, cap per-template usage, require a different background or camera move every 2 scenes.
- Show, don't tell: prefer chart/diagram/prop shots when the line states numbers, lists or processes; use characters for opinions, jokes, dialogue.
- Estimate duration from words but replace with TTS truth; if audio is more than 15% off target, re-prompt to trim/expand specific scenes only.
- Use a critic pass on rendered keyframes (VLM or heuristic checks) for overflow/overlap; Code2Video's critic improved layout, so budget one automated pass and keep it optional.
- Dialogue cartoons: cap line length (at most 20 words), alternate speakers, give reaction shots and non-speaking idle behaviors.

## Style tokens checklist

- Palette: 1 background, 1 ink, 1 primary, 1 accent, 1 neutral; 5-6 slots total, 60/30/10 usage; contrast at least 4.5:1 for text
- Typography: one display + one body family (OFL), fixed type scale per format, min body size about 48 px at 1080p, max 2 lines for titles
- Easing: default easeOutCubic for enters, easeInOut for moves; springs (damping about 12-18, stiffness about 100-180) for pops
- Overshoot 5-10% on pop-ins; anticipation (small counter-move, 3-6 frames) before big moves
- Stagger list items 4-8 frames apart; enter from 20-40 px offset plus fade, never pure fade
- Secondary motion: 1-2 degree head sway, breathing, follow-through on props and arms
- Idle always on: blink 2-5 s, no frozen frames; hold a pose at most about 3 s without micro-movement
- Parallax backgrounds with 2-4 layers at 0.2-0.6x camera speed; slow camera drift (1-3% scale over shot)
- Transitions 8-15 frames; no more than 2 transition types per video; transition on scene change only
- Margins: 5% safe area, 9:16 extra bottom 12%; text never touches edges
- Finish: subtle grain (2-4% opacity), soft vignette, flat shadows; consistent stroke width and corner radius across assets
- Audio: music ducked 12-18 dB under voice, SFX on key reveals, pad 0.3-0.5 s of silence at scene boundaries
- Pacing: shot change at least every 4-8 s, with a visual event at least every 2-3 s
- Determinism: seeded random for idle/blink so renders are reproducible

## Asset sources and licenses

- **Lucide** [icons (SVG)] license: ISC, plus MIT for Feather-derived icons; redistributable in repo: yes, keep license notice; attribution: Keep license text in repo; no on-screen credit.; https://github.com/lucide-icons/lucide/blob/main/LICENSE - npm lucide-static 1.84.0 ISC (modified 2026-11-29).
- **Phosphor Icons** [icons, 6 weights incl. duotone] license: MIT; redistributable in repo: yes; attribution: Keep license text.; https://github.com/phosphor-icons/core - @phosphor-icons/core 2.1.1 (last npm modify 2024-03-29, so slow-moving).
- **Tabler Icons** [icons (6,581 icons)] license: MIT; redistributable in repo: yes; attribution: Keep license text.; https://github.com/tabler/tabler-icons - @tabler/icons 3.54.0.
- **Material Symbols** [icons] license: Apache-2.0; redistributable in repo: yes with NOTICE; attribution: Keep Apache notice.; https://github.com/google/material-design-icons - Third-party logos excluded.
- **Noto Emoji** [emoji SVG/PNG, fonts] license: Fonts SIL OFL 1.1; images and tools Apache-2.0; redistributable in repo: yes; attribution: Keep notices.; https://github.com/googlefonts/noto-emoji - Animated Lottie variants not verified here.
- **Twemoji (jdecked fork)** [emoji graphics] license: Graphics CC-BY 4.0; code MIT; redistributable in repo: yes; attribution: Required, but a README/About mention is accepted by the project.; https://github.com/jdecked/twemoji - v17.0.3 mentioned on repo.
- **OpenMoji** [emoji] license: CC BY-SA 4.0 (share-alike); redistributable in repo: only if derived works are also CC BY-SA; attribution: Required; https://openmoji.org/about/ - AVOID: share-alike trap for any modified emoji/derived video assets.
- **Open Peeps** [modular hand-drawn people (SVG/PNG, Figma)] license: CC0; redistributable in repo: yes; attribution: None required; https://www.openpeeps.com/ - Static busts/figures, not rigged for limb animation; useful for portrait cards, cameo avatars and style reference.
- **Open Doodles** [illustrations] license: CC0 (per author's launch post); redistributable in repo: yes; attribution: None required; https://uxdesign.cc/open-doodles-5341a677f20c - Source files hosted on Dropbox per directories; counts vary by source.
- **Humaaans** [mix-and-match people] license: Site says CC0; one roundup says free-for-commercial, not formally CC0; redistributable in repo: unverified; check license text before committing; attribution: None per site; https://www.humaaans.com/ - Conflict between sources, so treat as optional.
- **unDraw** [illustrations] license: Custom: free use, but bundling/redistribution as packs and AI/ML training use are prohibited; redistributable in repo: NO; attribution: None; https://undraw.co/license - EXCLUDE from public repo.
- **DiceBear styles** [generated avatars] license: Per style: 44 CC0, 14 CC BY 4.0, 1 MIT, 4 artist terms (Avataaars, Bottts families); redistributable in repo: CC0 styles yes; CC BY with credit; artist-terms styles avoid; attribution: For CC BY styles; https://www.dicebear.com/licenses/ - Use only CC0 styles for cameo faces.
- **Kenney** [CC0 game asset packs (backgrounds, UI, shapes, some characters)] license: CC0; redistributable in repo: yes (check pack license file); attribution: Optional; https://kenney.nl/support - Redistribution not explicitly addressed on page; CC0 normally allows it.
- **OpenGameArt.org** [mixed assets] license: Mixed (CC0, CC-BY, CC-BY-SA, GPL); redistributable in repo: only CC0/CC-BY items; attribution: Per item; https://opengameart.org/ - FAQ fetch failed (403), so licence mix unverified; filter strictly to CC0.
- **Poly Haven** [CC0 textures/HDRIs/models (paper, wall, grain textures)] license: CC0; redistributable in repo: yes; attribution: Optional; https://polyhaven.com/license - Mostly photoreal; use only for paper/grain overlays, keep file sizes small.
- **Fontsource / Google Fonts via @remotion/google-fonts** [fonts] license: Mostly SIL OFL 1.1, some Apache-2.0, Ubuntu Font License; packaging MIT; redistributable in repo: yes (OFL permits bundling; do not sell fonts alone); attribution: Keep OFL text; https://github.com/fontsource/fontsource - @remotion/google-fonts 4.0.547 MIT. Prefer fontsource npm packages for offline, version-pinned fonts.
- **Rhubarb Lip Sync** [tool: audio -> mouth-shape cues (A-H,X)] license: MIT (bundled CMU Sphinx model BSD-style); redistributable in repo: binary: no, just document install; attribution: Output data belongs to user; https://github.com/DanielSWolf/rhubarb-lip-sync - v1.14.0 released 2025-04-03; macOS zip exists but native arm64 build unverified; English PocketSphinx or language-independent recognizer. Alternative: derive visemes from TTS phoneme timings (researcher 2).
- **Rive / DragonBones / Lottie (rejected as rig formats)** [runtimes] license: Rive runtime MIT but editor proprietary and .riv binary; DragonBones MIT runtime; lottie-web MIT; redistributable in repo: n/a; attribution: n/a; https://github.com/rive-app/rive-wasm - Spine licensing unverified. Our code-authored rig avoids all editors.

## Prior art

### Remotion (what it is, requested first) (Source-available (LICENSE.md, not OSI). Free for individuals, for-profit orgs up to 3 employees, non-profits; companies above that need a paid Company License. Fine for this hobby use. npm remotion 4.0.547 (modified 2026-11-24). @remotion/layout-utils, google-fonts, noise, paths are MIT; @remotion/transitions and @remotion/lottie say SEE LICENSE IN LICENSE.md (verified via npm view).)
- https://www.remotion.dev/docs/studio
- Remotion is a React/TypeScript framework where a video is a component: you write scenes as React code, time them with frame numbers (interpolate/spring/Sequence), preview in Remotion Studio (a local web UI on port 3000 with timeline), and render to MP4 via headless Chrome frame capture plus ffmpeg. calculateMetadata() lets props (e.g. audio length) set durationInFrames/fps/width/height at render time.
- **Architecture:** Props (JSON) -> React composition -> Chrome Headless Shell screenshots each frame -> ffmpeg encode. Chrome Headless Shell is auto-downloaded on first render; macOS arm64 is supported. Shared-memory capture for Apple Silicon since v4.0.534.
- **Lessons:** Studio gives the preview/review UI for free, so the CLI-first plan needs no custom web UI. | calculateMetadata is the right hook to size a composition from TTS audio duration. | layout-utils (fitText, fitTextOnNLines, fillTextBox, measureText) solves text overflow deterministically. | Official Agent Skills (remotion-dev/skills, install: npx remotion skills add) teach agents Remotion APIs; useful for the build phase, not required at runtime.
- **Pitfalls:** Per-frame React rendering is slow for heavy SVG scenes; keep node counts low. | Licence terms matter if the project ever becomes a company product; HyperFrames (Apache-2.0) is the fallback.

### Remotion Agent Skills (prompt-to-video) (Not verified.)
- https://www.remotion.dev/docs/ai/skills
- 13+ rule-pack skills for Claude Code/Cursor/Codex covering composition, animation, captions, rendering, studio. Docs suggest prompts like 'Make a promo video for a record store'. Install: npx remotion skills add, npx skills add remotion-dev/skills, or gh skill install remotion-dev/skills. Release date not stated on the page; third-party posts date the launch to January 2026 (unverified).
- **Architecture:** LLM writes arbitrary React code directly (no constrained schema).
- **Lessons:** Free-form code generation works for short promos but is the opposite of our design: unconstrained code means hallucinated APIs, unpredictable layout, no catalog guarantee. Our constrained JSON is the safer direction.
- **Pitfalls:** Third-party guides disagree on install commands; use the official docs page.

### HyperFrames (HeyGen) (Apache-2.0, no per-render fees. npm hyperframes 0.10.0, modified 2026-11-30 (npm view). Star counts conflict between sources (repo page 92.9k vs a 2026-09 article 47.9k): treat popularity as unverified. Released mid-April 2026 per press write-ups.)
- https://github.com/heygen-com/hyperframes
- HTML-to-MP4 for agents: HTML with data-start/data-duration/data-track-index; seekable animations (GSAP, CSS, Lottie, Three.js); Puppeteer seeks frames deterministically, ffmpeg encodes. Has skills, CLI (hyperframes init/preview/render) and a desktop Studio.
- **Architecture:** HTML composition -> headless Chrome frame seek -> ffmpeg.
- **Lessons:** Credible licence-clean alternative renderer; same IR could target it later. | Data-attribute timing (start/duration/track) is a good minimal clip model.
- **Pitfalls:** Very young (0.x) API; expect breaking changes.

### Code2Video (showlab) (MIT; ~2.5k stars; ICML 2026 acceptance noted on README.)
- https://github.com/showlab/Code2Video
- Knowledge point -> Manim video via Planner (storyboard), Coder (Manim code, auto-debug), Critic (VLM layout refinement). Paper claims ~40% improvement over direct code generation.
- **Architecture:** Planner -> storyboard JSON -> Coder -> Manim -> Critic loop.
- **Lessons:** Discretize the canvas into a 6x6 grid of anchor points so the LLM picks named slots instead of coordinates (direct precedent for our stage slots). | ScopeRefine: repair at line, then block, then full regeneration level. | Parallelize per-section generation with a shared asset library for consistency.
- **Pitfalls:** Needs paid LLM APIs and Manim 0.19 install; math-centric visuals, no characters. | Layout errors (overlap, out-of-bounds) were the main failure mode that the critic addressed.

### TheoremExplainAgent (TIGER-AI-Lab) (MIT.)
- https://github.com/TIGER-AI-Lab/TheoremExplainAgent
- Planner -> scene outline -> Manim code agent, optional RAG over Manim docs, Kokoro TTS narration; benchmark of 240 theorems; ACL 2025 oral.
- **Architecture:** Multi-stage planner with per-scene code agent.
- **Lessons:** Paper reports an agentless approach fails beyond about 20 s while the agentic pipeline reaches up to 10 min: long videos need a plan-then-per-scene pipeline. | Uses Kokoro TTS, matching our local-TTS decision.
- **Pitfalls:** Visual and timing errors dominate; sync of voice to animation is a recurring weak point.

### Manimator (Unverified.)
- https://github.com/Daryl-GSJ/awesome-code-generated-video
- Paper/PDF -> Markdown scene plan -> Manim (open loop, no video feedback), per a curated list. Own repo URL not verified.
- **Architecture:** Scene plan -> Manim.
- **Lessons:** Open-loop generation without rendering feedback is the weak variant; add a validation pass.
- **Pitfalls:** Unverified details.

### MoneyPrinterTurbo (MIT; ~146.7k stars, 1,303 commits (repo page, fetched 2026-11).)
- https://github.com/harry0703/MoneyPrinterTurbo
- Topic -> LLM script + keywords -> Pexels/Pixabay stock clips -> TTS (Edge TTS free etc.) -> subtitles -> music -> 9:16/16:9/1:1 render; WebUI, API, CLI.
- **Architecture:** Linear pipeline, stock footage matching, MoviePy/ffmpeg style assembly.
- **Lessons:** Shows demand for one-command topic->video and for both aspect ratios. | Free path exists (Edge TTS, free stock keys, local LLM).
- **Pitfalls:** Visuals are generic stock clips: repetitive, weakly tied to script. Our catalog + word-anchored cues is the counter.

### ShortGPT (MIT; one 2026 comparison reports no commit since 2025-02-10 (stale).)
- https://github.com/RayVentura/ShortGPT
- Automates short-form video with LLM script, TTS, stock/background footage, editing JSON-ish engine.
- **Architecture:** Pipeline engine with editing schema.
- **Lessons:** Treat as unmaintained reference only.
- **Pitfalls:** Stale dependencies.

### Revideo (MIT; 4.3k stars, 1,143 commits.)
- https://github.com/redotvideo/revideo
- TypeScript video engine forked from Motion Canvas; headless-browser renderVideo(), parallel workers, React Player, parameterized videos.
- **Architecture:** Generator-based scenes -> headless Chrome -> ffmpeg.
- **Lessons:** MIT alternative to Remotion; Motion Canvas style generators give natural 'wait for cue' timing.
- **Pitfalls:** Smaller ecosystem than Remotion; freshness of last commit unverified.

### Motion Canvas (MIT; 20.6k stars.)
- https://github.com/motion-canvas/motion-canvas
- TypeScript vector animation library with generator-function scenes, signals, editor UI, built for voice-over sync.
- **Architecture:** Scenes as generators; timeline editor.
- **Lessons:** Generator/thread model (yield waits, all(), sequence()) maps well onto beat cues.
- **Pitfalls:** Imperative scenes are harder for an LLM to author than declarative JSON.

### editly (Verify LICENSE (not captured this pass).)
- https://github.com/mifi/editly
- Declarative JSON5 edit spec -> ffmpeg (clips with layers, transitions, audio).
- **Architecture:** clips[] each with layers[], defaults block, clip.transition, per-layer start/stop.
- **Lessons:** Defaults block plus per-layer overrides keeps JSON small.
- **Pitfalls:** Canvas/GL layers are weak for character animation.

### Facebook Animated Drawings (MIT; archived 2025-09-03 (read-only).)
- https://github.com/facebookresearch/AnimatedDrawings
- Rigs a child's drawing via joint config (char_cfg.yaml) and retargets BVH mocap onto it.
- **Architecture:** Segmentation + joint config + retargeting.
- **Lessons:** Joint-config-as-data plus retarget config is a clean pattern for code-authored rigs.
- **Pitfalls:** Archived; ML detection not needed for us.

### Commercial analogs (Vyond, Powtoon, Animaker, VideoScribe, Kurzgesagt-style) (Proprietary; taxonomy only.)
- https://product.vyond.com/new-content-in-the-vyond-studio/
- Vyond ships styles (Business Friendly, Whiteboard, Contemporary, Storybook added 2026-03), each with characters, hundreds of actions, emotions, props, backgrounds, templates, music/SFX. Content packs are themed (household, legal, UK). Other vendors not fetched.
- **Architecture:** Asset library plus timeline editor.
- **Lessons:** Content is grouped by style first, then theme packs; action tags (cashier, medical) and per-style props.
- **Pitfalls:** Do not copy assets or character designs.

### Other relevant papers (named in awesome list, details unverified) (Unverified.)
- https://github.com/Daryl-GSJ/awesome-code-generated-video
- Lists Code2Video-Compass (Remotion/HTML/SVG tasks), OmniLottie, LottieGPT, VAnim (SVG), Keyframer (CHI 2024).
- **Architecture:** Various.
- **Lessons:** Research trend: LLM-authored SVG/HTML/Lottie rather than pixels.
- **Pitfalls:** Unverified.

## Schema patterns

- **OpenTimelineIO** https://github.com/AcademySoftwareFoundation/OpenTimelineIO: Timeline > Stack > Track > Clip/Gap/Transition with TimeRange; gaps instead of absolute positions keep edits composable. | Markers, effects and free-form metadata dicts allow extension; Apache-2.0. | Remotion Studio documents OTIO import/export, so mapping our timed IR to OTIO is an easy interop later.
- **Lottie** https://github.com/airbnb/lottie-web: Compact JSON layers with keyframes, in/out points and parent links; good model for our resolved timed output, but too low level for LLM authoring. | LLM-oriented Lottie work exists (OmniLottie, LottieGPT per awesome list), but unverified.
- **editly** https://github.com/mifi/editly: clips[] with layers[], a defaults block, per-clip transitions: small and LLM-friendly. | Per-layer start/stop inside a clip equals our beats inside a shot.
- **Shotstack** https://shotstack.io/docs/guide/getting-started/core-concepts/: timeline.tracks[].clips[] with start/length; values can be 'auto' or 'end' so durations resolve at render. | Warns that overlapping clips on one track flicker: validate overlaps. | merge fields enable templates.
- **Creatomate RenderScript** https://creatomate.com/docs/json/introduction: elements[] with time/duration, percent units for responsive sizing, nested compositions with own timeline. | Percent and alignment based layout is the model for our slots.
- **Remotion props and calculateMetadata** https://www.remotion.dev/docs/dynamic-metadata: Props are plain JSON; calculateMetadata async returns durationInFrames, fps, width, height and props. | Recommended over delayRender for sizing from media, and runs once rather than per render worker.
- **Motion Canvas** https://github.com/motion-canvas/motion-canvas: Generator scenes with named waits and threads; cues align with narration. | Not declarative, so use only as inspiration for beat semantics.

## Risks

- Hidden licence: Remotion is source-available; free for individuals and companies of 3 or fewer employees, but this must be rechecked if the project changes hands or becomes a business. HyperFrames (Apache-2.0, 0.x) is the fallback; keep the IR renderer-agnostic.
- Code-authored rigs are the biggest effort and the largest quality risk: expect weeks of tuning poses, IK and mouth sprites. Start with one character and a mascot, and ship explainers (no characters) first.
- LLM-generated cartoon acting will feel repetitive without an enforced variety budget and a curated library of actions.
- Lip-sync quality: Rhubarb is English-leaning and maintenance cadence unclear (last release 2025-04-03); fallback is TTS phoneme timings.
- Text overflow and orientation conflicts: portrait layouts need separately authored variants for charts and comparisons.
- Licence traps: unDraw (no bundling, no AI use), OpenMoji (CC BY-SA), DiceBear artist-terms styles, Humaaans (conflicting statements). Record every asset's licence in the manifest and generate credits automatically.
- Rendering speed on a laptop: 3 min at 30 fps is 5,400 frames per format; heavy SVG filters (blur, shadows) slow Chrome capture. Budget caching and a draft-quality preview mode.
- Star counts and release dates quoted by third parties conflict (HyperFrames 47.9k vs 92.9k); do not base decisions on popularity numbers.

## Unverified

- Remotion Agent Skills launch date (third parties say January 2026; official page gives no date).
- Humaaans actual license text (site says CC0; another roundup says free-for-commercial only).
- Manimator repository URL, licence and activity.
- editly licence and last release (page fetch did not state them).
- Rhubarb native macOS arm64 binary (v1.14.0 ships a macOS zip; arch not stated).
- OpenGameArt licence mix (FAQ returned 403).
- Spine licence terms, VideoScribe/Doodly/Powtoon/Animaker catalog details, Kurzgesagt-specific style analysis (not fetched).
- Noto emoji animated Lottie licence/location.
- Remotion @remotion/transitions presentation list and @remotion/lottie behaviour (docs pages returned partial or 404); verify against package typings during build.
- ShortGPT activity beyond one comparison article's claim of no commit since 2025-02-10.
- Exact Remotion Company License price.


# Research: render engines

> Exported from the 2026-11-30 research pass (web research by an agent; claims are as verified as the cited sources, see the unverified list).

## Recommendation

- **Primary:** Remotion 4.0.x (pin an exact version, currently 4.0.547) with TypeScript/React in a Node (pnpm) monorepo. Characters as layered-SVG React puppets; storyboard JSON compiled to a frame-indexed timeline; render via @remotion/renderer; ffmpeg only for final loudness normalisation and faststart.
- **Fallback:** HyperFrames (Apache-2.0, HTML + GSAP, built-in Kokoro TTS) behind the same renderer-agnostic resolved-timeline JSON; if performance later matters more than convenience, a custom @napi-rs/canvas + ffmpeg renderer as a v2 backend.
- **Rationale:** Remotion is the only candidate that scores high on every axis we need: explicit licence coverage for individuals, active weekly releases, deterministic frame-based model, Studio with timeline and zod-driven props editor (our review step), calculateMetadata for data-driven duration, frame-exact audio with per-frame volume callbacks, DOM-grade text/diagram layout for both 16:9 and 9:16, and an official agent-skills pack so LLM-assisted development is reliable. Its weaknesses (CPU-bound Chrome capture, custom licence, v5 breaking changes) are tolerable for a hobby tool: a 3-minute video rendering in minutes is acceptable, and the licence risk is mitigated by keeping the LLM-facing storyboard format and the resolved timeline independent of Remotion so HyperFrames or a Skia renderer can replace it. HyperFrames is the strongest fallback (Apache-2.0, ~3x slower on macOS, pre-1.0). Revideo/Motion Canvas lose on programming model and maintenance; Manim, Rive-only, Lottie-only and DCC tools are not full engines for this problem.
- **License caveats:** Remotion licence: free for individuals and orgs up to 3 people; your being employed elsewhere is not relevant if the work is not done for the employer or its team. Personal sharing of videos is fine. Do not vendor, fork-and-redistribute or sublicense Remotion code; just depend on it via npm and license your own repo separately (the LICENSE.md prohibits copying/modifying Remotion code for the purpose of selling or relicensing derivatives). Remotion 5.0 (unreleased) counts contractors toward headcount and requires telemetry only for company-license customers; stay on exact-pinned 4.0.x until you choose to migrate. Remotion sub-packages with 'Remotion License' (renderer, bundler, cli, transitions, lottie, rive, media) share the same terms; captions, paths, shapes, layout-utils, media-utils, noise, motion-blur, google-fonts and install-whisper-cpp are MIT. Verify LICENSE.md again before any monetisation or if you ever incorporate. Third-party licences still to track: GSAP (if HyperFrames fallback) is a free-but-not-OSS licence; resvg is MPL-2.0; cairosvg is LGPL-3.0; Rive Marketplace/Lottie assets are per-file (often CC BY).

### API notes

- Packages: remotion, react, react-dom, @remotion/cli, @remotion/bundler, @remotion/renderer, @remotion/zod-types, zod (Remotion 4.0.547 depends on zod 4.6.7), @remotion/media (Audio/Video, uses mediabunny), @remotion/transitions (TransitionSeries), @remotion/paths, @remotion/shapes, @remotion/layout-utils (fitText/measureText), @remotion/google-fonts or local @font-face with delayRender, @remotion/captions, @remotion/noise, @remotion/motion-blur, optionally @remotion/lottie, @remotion/rive, @remotion/install-whisper-cpp (not needed if we derive timing from TTS). Keep all @remotion/* versions identical and exact-pinned.
- Programmatic flow (documented): import { bundle } from '@remotion/bundler'; const serveUrl = await bundle({ entryPoint: path.resolve('./src/index.ts') }); import { selectComposition, renderMedia, ensureBrowser } from '@remotion/renderer'; await ensureBrowser(); const composition = await selectComposition({ serveUrl, id: 'Landscape', inputProps }); await renderMedia({ composition, serveUrl, codec: 'h264', outputLocation: 'out/x.mp4', inputProps, onProgress }). Bundle ONCE and reuse the serveUrl for both formats and all renders. In v5, bundle/selectComposition/getCompositions take option objects and inputProps becomes mandatory on selectComposition (already do this now).
- renderMedia options we care about: concurrency (number | '50%' | null; default half of threads capped at 8), codec, crf (software only), videoBitrate (e.g. '8M' for hardware), hardwareAcceleration ('disable' | 'if-possible' | 'required'; default disable; VideoToolbox on macOS from v4.0.228/236), x264Preset, imageFormat ('jpeg' fastest), audioCodec, pixelFormat, muted, enforceAudioTrack, frameRange (cheap preview of a single scene), timeoutInMilliseconds (delayRender timeout, default 30000), offthreadVideoCache, chromiumOptions, logLevel. Use hardwareAcceleration for draft/preview renders and software x264 with crf 18-20 for finals.
- Data-driven duration: define <Composition id='Landscape' width={1920} height={1080} fps={30} schema={StoryboardSchema} defaultProps=... calculateMetadata={async ({props}) => ({ durationInFrames: props.timeline.totalFrames, props })} /> and a sibling 'Portrait' (1080x1920). calculateMetadata may also return width/height/fps/defaultOutName, so one component can serve both formats. It runs once per render, can be async, supports abortSignal.
- Recommended architecture: (1) LLM emits constrained storyboard JSON referencing catalog IDs only (validate with zod/JSON Schema, auto-repair loop); (2) a 'timeline compiler' step synthesises TTS per line, measures WAV durations (ffprobe/Mediabunny), computes beat/frame placement, viseme tracks, music ducking envelopes and scene durations, producing a RESOLVED TIMELINE JSON (absolute frame numbers, asset paths, format-independent semantic slots); (3) Remotion composition is a dumb interpreter of the resolved timeline: <Sequence from durationInFrames> per scene, templates and characters read props only. The renderer-agnostic contracts are the storyboard schema and the resolved timeline schema; anything Remotion-specific stays in the interpreter package.
- Preview/review: npx remotion studio shows both compositions, scrub, edit props via schema; pass inputProps via --props=file.json to CLI. @remotion/player can later embed the same components in a custom web UI.
- Audio: use <Audio> from @remotion/media inside <Sequence from={frame}>; volume={(f) => ...} or interpolate() for fades/ducking computed from the resolved timeline's dialogue spans; pass staticFile() or absolute HTTP URLs served from the bundle's public dir (copy per-run assets into a run-specific public/ or pass via publicDir to bundle()). Do final loudness normalisation with ffmpeg loudnorm and +faststart in a post step.
- Characters (v1): SVG puppet components (body, head, brows, eyes, mouth viseme set of ~8 shapes, hands, poses); expression/pose/viseme chosen as pure functions of frame from the resolved timeline; blink/idle sway via seeded noise (@remotion/noise or remotion random()). Lottie/Rive can be added later through @remotion/lottie and @remotion/rive without changing the storyboard schema.
- Transitions and camera: @remotion/transitions TransitionSeries (fade, slide, wipe, flip, clockWipe, iris) shortens total duration by overlap, so the timeline compiler must account for it; implement camera moves as a wrapper component applying transform from a frame-based easing function.

### Gotchas

- Frame purity is mandatory: no CSS transitions/animations, no Math.random/Date.now, no setTimeout-driven state; use useCurrentFrame(), interpolate(), spring(), remotion random(). Concurrent Chrome tabs make violations show up as flicker.
- Fonts: load via @remotion/google-fonts with explicit weights/subsets (v5 will throw without them) or local @font-face wrapped in delayRender/continueRender; do not call delayRender at module scope; default 30 s timeout; reduce concurrency or raise timeoutInMilliseconds if fonts time out under load.
- hardwareAcceleration (VideoToolbox) does not accelerate Chrome frame capture, only encoding, and cannot be combined with crf; the bottleneck for flat SVG scenes is Chrome, so budget minutes per video. Run npx remotion benchmark early to choose concurrency (default half the threads, cap 8).
- Expensive effects (SVG filters, CSS blur, drop-shadow, large masks) slow renders; pre-render textures/shadows to static assets and keep layered-SVG puppets simple (fewer nodes, no filters).
- Long compositions (5400 frames): keep scene components lazy via <Sequence> (they unmount outside their range), memoise heavy computations, cap media cache sizes, consider --disallow-parallel-encoding if memory pressure, place the bundle in a persistent directory (a $TMPDIR bundle vanished mid-render in one issue report) and avoid copying large public/ folders into every bundle.
- Props are serialised as JSON: functions, classes, and large binary data do not survive. Pass paths and IDs, not blobs; keep the resolved timeline under a few MB or read it from staticFile().
- Node 26 is not documented as supported (stated minimum is Node 16); to be safe use an LTS (Node 22/24) via a version manager if any native-module or Chrome issue appears; pin with .nvmrc/engines.
- First render downloads Chrome Headless Shell (pinned, 158.x) into node_modules/.remotion; run ensureBrowser() or npx remotion browser ensure during setup, and note the pinned Chrome changes with Remotion versions.
- Remotion 5.0 is planned with breaking changes (option-object signatures, schema validation errors thrown, WebGL/WebGPU on by default, premount default, six discontinued packages). Do not use floating ^ ranges for remotion packages.
- Chrome-based rendering is not bit-identical across machines/Chrome versions; determinism here means 'same frame number gives same image on a given setup'. Use a pinned Remotion version and fixed fonts committed to the repo.
- Transitions overlap scenes, which shortens total duration; narration lines that span a transition boundary need explicit handling in the compiler.
- Do not let the LLM write React code at video-generation time; constrain it to JSON referencing catalog IDs and validate before rendering. LLM-written components are for development time only.

## Candidates

### Remotion (React -> headless Chrome Headless Shell -> ffmpeg) (fit score 9/10)
- **license:** Source-available, custom LICENSE.md (npm field 'SEE LICENSE IN LICENSE.md'). Free License: individuals (personal or commercial), for-profit organizations of up to 3 people, non-profits, evaluators. Company License needed otherwise: Creators $25/seat/mo, Automators $0.01/render with $100/mo minimum, Enterprise from $500/mo. Cannot copy/modify Remotion code to sell, rent, relicense or sublicense derivatives. Remotion 5.0 (NOT yet released; v5 migration page says 'not yet released') adds: contractors count toward team size, company license bound to new T&Cs, mandatory telemetry for Company-License customers. Sub-packages: MIT for captions, paths, shapes, layout-utils, media-utils, noise, motion-blur, google-fonts, zod-types, install-whisper-cpp; Remotion License for renderer, bundler, cli, transitions, lottie, rive, media.
- **hobbyVerdict:** COVERED. Remotion's license FAQ says free for 'an individual, whether for personal or commercial use'; the criterion is organisational headcount, not other employment. A solo hobbyist is an individual, so being employed elsewhere is irrelevant as long as the project is not done for the employer (it is not). Sharing rendered videos publicly is fine (you keep rights to produced videos). Keep your own repo under your own license and depend on Remotion via npm; do not vendor or republish modified Remotion source. The license text does not restrict publishing a repo that merely depends on Remotion, but this is not stated explicitly (unverified). Re-check if you ever form a company with 4+ people or add contractors (counted from v5).
- **maintenance:** Extremely active: v4.0.547 published 2026-11-24 (GitHub release and npm), releases roughly weekly. Remotion 5.0 is planned with breaking changes (Mediabunny replaces media-parser/getVideoMetadata, WebGL/WebGPU on by default, bundle()/selectComposition() option-object signatures, loadFont requires explicit weights/subsets, schema validation errors throw). Ships official agent skills (npx remotion skills add / npx skills add remotion-dev/skills, 13+ skills) and llms/agent docs.
- **renderApproach:** Each frame is a React render in Chrome tabs: frame = f(useCurrentFrame()). Parallel tabs capture JPEG/PNG, then ffmpeg (bundled compositor) encodes and mixes audio. Node flow: @remotion/bundler bundle() -> @remotion/renderer selectComposition() -> renderMedia(). Same components power Remotion Studio and @remotion/player.
- **characterRigSupport:** No built-in rig system. Best fit: layered inline-SVG puppet React components (swappable mouth/eye/pose layers chosen from frame and viseme timeline; transforms via interpolate/spring). Also @remotion/lottie (lottie-web, frame-driven) and @remotion/rive (RemotionRiveCanvas) for pre-made rigs; Rive state-machine input driving from frame number is not documented on the pages I could read (unverified).
- **textVectorLayout:** Full browser layout engine: HTML/CSS/flexbox, SVG, canvas, web fonts. @remotion/layout-utils (fitText, measureText, fillTextBox) for text fitting, @remotion/paths and @remotion/shapes for vector work, @remotion/google-fonts for fonts. Best text and layout quality of all options; responsive CSS makes 16:9/9:16 adaptation straightforward.
- **audioSync:** <Audio>/<Video> (the @remotion/media variants using Mediabunny are preferred) are placed in <Sequence>s at frame offsets; the volume prop accepts a number or per-frame function/interpolate() for ducking and fades. Audio is mixed at render time and is frame-exact because everything is placed by frame number. Durations: compute from WAV length (ffprobe or Mediabunny) and pass into calculateMetadata or a precomputed resolved timeline. @remotion/captions + install-whisper-cpp (MIT) provide word-level timing if needed.
- **previewDx:** Excellent: Remotion Studio (npx remotion studio, port 3000) with timeline, scrubbing, hot reload, props editor generated from zod schema (and since v4.0.516 inferred from defaultProps), render-from-Studio, OpenTimelineIO import/export. Remotion Studio currently depends on zod 4.6.7. @remotion/player for embedding live preview in a custom web UI later.
- **multiFormatSupport:** Register two <Composition>s (e.g. Landscape 1920x1080 and Portrait 1080x1920) pointing at the same component with a format prop, or one composition whose calculateMetadata returns width/height from props (calculateMetadata can return durationInFrames, fps, width, height, props, defaultOutName). Templates read useVideoConfig() and switch layout by orientation.
- **renderSpeedAppleSilicon:** No official benchmark. Third-party (nihardaily.com) on M2 8-core, 1080p30, trivially simple title scene (Node 22): 10 s video in 6.35 s, 30 s in 13.27 s (~68 fps). Real SVG-heavy scenes will be several times slower; my ESTIMATE (unverified) is 10-30 fps, i.e. 5400 frames for a 3-minute video in roughly 3-9 minutes. Default concurrency = half of CPU threads capped at 8; use npx remotion benchmark to tune. hardwareAcceleration:'if-possible' uses VideoToolbox (since v4.0.228 ProRes, v4.0.236 H.264/H.265) but only speeds encoding, not Chrome frame capture, and is incompatible with crf (use videoBitrate, e.g. 8M).
- **installMacArm64:** npx create-video@latest (scaffold has ~866 MB node_modules per one comparison). Chrome Headless Shell (pinned, 158.0.8127.2 as of v4.0.540) auto-downloads to node_modules/.remotion/chrome-headless-shell/ on first render, or run npx remotion browser ensure / ensureBrowser(); mac-arm64 is fully supported. A search snippet states macOS 15+ is required (your Darwin 25.6 is fine). Node: stated minimum Node 16 / Bun 1.0.3; Node 26 is NOT explicitly documented as supported, but a user reported create-video running on Node 26.13.0 (Windows) in issue #12855 (so likely OK; verify at install time).
- **llmCodegenFit:** Very high. React/TS is the most LLM-fluent stack, Remotion has an official skills pack and agent docs, and a huge public corpus. Risk: LLMs produce non-deterministic patterns (CSS transitions, Math.random, wall clock). Mitigate by never letting the LLM write components: it only emits catalog-constrained storyboard JSON; humans/LLM-assisted dev write the components once.
- **scoreReason:** Only option that is simultaneously license-safe for a hobbyist, mature, actively maintained, previewable with a props editor, frame-exact with audio, strong at text/vector layout, and the most LLM-friendly. Loses a point for custom license risk and CPU-bound speed.
- **Strengths:**
  - License explicitly covers solo hobbyists, including public sharing of videos
  - Studio gives timeline, scrubbing, hot reload and zod-driven props editing for the storyboard review step with no UI work
  - Same React components for preview and final render; frame-exact audio placement and volume callbacks for ducking
  - calculateMetadata gives data-driven duration (5400 frames is routine)
  - Browser layout engine plus SVG gives best text/diagram/chart quality; excellent 16:9 + 9:16 adaptation with CSS
  - Official packages for captions, transitions (TransitionSeries), paths, shapes, noise, motion-blur, google-fonts, lottie, rive
  - Weekly releases and an official agent-skills pack
- **Weaknesses:**
  - Not OSS: license can tighten (v5 counts contractors, mandatory telemetry for company customers); only matters if you grow beyond an individual
  - Heavy install (Chrome Headless Shell download, large node_modules, webpack bundler)
  - Frame capture via Chrome is CPU-bound; SVG filters, blur and drop-shadow are slow
  - Must be strictly frame-pure (no CSS transitions/animations; use random() from remotion)
  - v5 will break APIs (pin exact version, upgrade deliberately)
  - Node 26 support not explicitly documented
- **Sources:** https://www.remotion.dev/license, https://raw.githubusercontent.com/remotion-dev/remotion/main/LICENSE.md, https://www.remotion.dev/docs/license/faq.md, https://github.com/remotion-dev/remotion/pull/3750, https://www.remotion.dev/docs/5-0-migration.md, https://api.github.com/repos/remotion-dev/remotion/releases/latest, https://www.remotion.dev/docs/ssr-node.md, https://www.remotion.dev/docs/renderer/render-media.md, https://www.remotion.dev/docs/hardware-acceleration.md, https://www.remotion.dev/docs/calculate-metadata.md, https://www.remotion.dev/docs/composition.md, https://www.remotion.dev/docs/miscellaneous/chrome-headless-shell.md, https://www.remotion.dev/docs/flickering.md, https://www.remotion.dev/docs/audio/volume.md, https://www.remotion.dev/docs/studio/, https://www.remotion.dev/docs/ai/skills, https://www.remotion.dev/docs/performance.md, https://nihardaily.com/posts/remotion-vs-hyperframes-we-timed-renders-and-priced-both, https://github.com/remotion-dev/remotion/issues/12855, npm registry (npm view remotion / @remotion/* version license time.modified, run 2026-11-30)

### HyperFrames (HeyGen; HTML + GSAP -> headless Chrome -> ffmpeg) (fit score 7/10)
- **license:** Apache-2.0 (npm 'hyperframes' and GitHub SPDX). GSAP used by its compositions is under GSAP 'Standard no-charge' license (not OSS): free for commercial/personal use incl. all plugins; forbids building visual animation-builder tools competing with Webflow; AI-generated GSAP code explicitly allowed.
- **hobbyVerdict:** Fully fine: no thresholds, no per-render fees, no telemetry requirement found. Safest licence of the browser-based options.
- **maintenance:** New and very active: repo created 2026-03-10, pushed 2026-11-30 (today), npm hyperframes 0.10.0 modified 2026-11-30, ~92.9k GitHub stars (GitHub API as read via fetch; one third-party blog quoted 47.9k in Sept 2026), 8k+ commits. Pre-1.0 so API churn is likely.
- **renderApproach:** Composition = plain HTML with data attributes (data-composition-id, data-width, data-height, data-duration, data-start, data-track-index) and a PAUSED GSAP timeline registered on window.__timelines. Engine seeks frame-by-frame (time = floor(frame)/fps) via adapters (GSAP, CSS animations, Lottie, Three.js, Anime.js, WAAPI), captures with Chrome and encodes with ffmpeg. BeginFrame capture is Linux-only; macOS uses Page.captureScreenshot (slower, same pixels).
- **characterRigSupport:** Same as Remotion in principle: layered SVG/HTML puppets driven by GSAP timelines, or Lottie adapter. No rig or lip-sync system of its own; a catalog of 450+ blocks is oriented to product demos, captions and social content, not cartoon casts.
- **textVectorLayout:** Browser HTML/CSS/SVG (same quality as Remotion). No React component model or typed props, so reusable parameterised templates are less structured (data-composition-variables and data-var-* bindings exist).
- **audioSync:** <audio> with data-start, data-duration, data-media-start, loop; automatic music ducking under narration plus 'voiceover carve'; built-in local TTS (hyperframes tts using Kokoro-82M) and transcribe (word-level timestamps). Audio mixed at render.
- **previewDx:** npx hyperframes preview (hot reload), a browser Studio editor with timeline editing, lint/check/snapshot commands, --json output for agents; separate Studio desktop app (free/pro plans).
- **multiFormatSupport:** Presets landscape 1920x1080, portrait 1080x1920, square, 4K; vertical safe-zone checking. Each composition has fixed data-width/height, so you generate HTML per orientation (or use CSS variables/variables).
- **renderSpeedAppleSilicon:** Third-party on M2 8-core 1080p30, trivial title scene: 10 s video in 16.18 s, 30 s in 39.93 s (~22 fps vs Remotion ~68 fps, i.e. ~3x slower). Extrapolation: 5400 frames at ~22 fps is ~4 minutes minimum for trivial scenes; real scenes slower. Flags: --fps, --quality (draft/looks CRF16/delivery), --workers, --gpu.
- **installMacArm64:** Node 22.19+ and ffmpeg required (you have Node 26 and ffmpeg 9). npx hyperframes init; needs pinned chrome-headless-shell via npx hyperframes browser ensure (auto on macOS per docs; unverified in detail for Apple Silicon).
- **llmCodegenFit:** Very high for free-form generation (plain HTML + GSAP, 21 agent skills for Claude Code, lint step). But we want the LLM constrained to a catalog, so we would build a storyboard-to-HTML generator ourselves; that is straightforward but loses typed React components.
- **scoreReason:** Excellent licence and agent-first DX, but young, slower on macOS, and weaker for a strongly typed template/component catalog. Best fallback if Remotion's licence becomes an issue.
- **Strengths:**
  - Apache-2.0 with no thresholds
  - Built-in Kokoro TTS, transcription, captions, ducking, preview, lint, and agent skills
  - Deterministic seek-based design with documented determinism rules
  - No bundler or build step
  - Natural escape hatch if Remotion's license ever becomes a problem
- **Weaknesses:**
  - Pre-1.0 and only 8 months old; API will churn
  - About 3x slower than Remotion on Apple Silicon (screenshot capture path, no BeginFrame on macOS)
  - No typed props/zod props editor; harder to build a structured template library than with React components
  - Cross-machine pixel reproducibility needs Docker (not available here)
  - Tied to GSAP's non-OSS licence for its default animation path
  - No real character-rig concept
- **Sources:** https://github.com/heygen-com/hyperframes, https://api.github.com/repos/heygen-com/hyperframes, https://hyperframes.heygen.com/concepts/determinism.md, https://hyperframes.heygen.com/reference/html-schema.md, https://hyperframes.heygen.com/guides/voice-and-audio.md, https://hyperframes.heygen.com/packages/cli.md, https://hyperframes.heygen.com/guides/rendering.md, https://github.com/heygen-com/hyperframes/issues/8888, https://nihardaily.com/posts/remotion-vs-hyperframes-we-timed-renders-and-priced-both, https://gsap.com/standard-license/, npm registry: hyperframes 0.10.0 Apache-2.0, gsap 3.15.1

### Revideo (midrender/revideo, fork of Motion Canvas) (fit score 5/10)
- **license:** MIT
- **hobbyVerdict:** Unrestricted.
- **maintenance:** Patchy. @revideo/core 0.10.4 on 2025-02-24, then alpha tags in April 2025, then a revival: 0.11.0 on 2026-07-10 and last commit 2026-07-15 (docs: RELEASING.md). GitHub org moved to 'midrender' (commercial product Midrender). ~4.2k stars, 1,143 commits. Long dormancy means higher abandonment risk.
- **renderApproach:** TSX scenes written as generator functions with signals (Motion Canvas model); headless render via renderVideo() using Puppeteer/Chromium, parallel workers, ffmpeg; has Player React component for embedding preview.
- **characterRigSupport:** Canvas 2D scene graph with Img/Video/Audio/Txt/Rect/Layout nodes and SVG-ish nodes; no rig system. Layered puppets would have to be built from nodes; imperative generator timelines are awkward for data-driven staging.
- **textVectorLayout:** Own canvas layout (flexbox-like Layout nodes), code blocks, LaTeX; decent but less capable than browser HTML/CSS for rich text, charts and diagrams.
- **audioSync:** Audio and Video components with audio export; helper mergeAudioWithVideo(); frame-accurate claimed. Narration-driven timing is possible (Motion Canvas was designed for voiceover sync).
- **previewDx:** Motion Canvas editor (timeline, scene hot reload), good for hand-authored animation; no zod props editor equivalent.
- **multiFormatSupport:** Supported via project variables and resolution settings; parameterised videos documented.
- **renderSpeedAppleSilicon:** unverified (no benchmark found).
- **installMacArm64:** npm; needs Chrome/Chromium for headless render (puppeteer). Not verified on Node 26.
- **llmCodegenFit:** Medium: generator-based imperative code with signals is less common in training data and is stateful/order-dependent; poor match for constrained JSON-to-scene compilation.
- **scoreReason:** Good licence, but maintenance risk and the generator programming model are a poor fit for a JSON-driven template/character catalog.
- **Strengths:**
  - MIT
  - Purpose-built for voiceover-synced vector animation
  - Headless API plus editor
- **Weaknesses:**
  - Dormant from spring 2025 to July 2026, small team, commercial pivot
  - Imperative generator model fights data-driven duration and template catalogs
  - Smaller ecosystem than Remotion; weaker text/layout than DOM
- **Sources:** https://github.com/midrender/revideo, https://api.github.com/repos/redotvideo/revideo, https://midrender.com/revideo/docs, npm registry: @revideo/core 0.11.0 (2026-07-10), MIT

### Motion Canvas (motion-canvas/motion-canvas) (fit score 3/10)
- **license:** MIT
- **hobbyVerdict:** Unrestricted.
- **maintenance:** Effectively stalled: npm @motion-canvas/core latest 3.17.2 dated 2025-02-16; GitHub commits show Feb 2025 features and only a docs-domain commit on 2026-07-02. ~20.6k stars.
- **renderApproach:** TypeScript generator scenes on a custom 2D canvas renderer; renders in the browser editor (image sequence / ffmpeg plugin); no first-class headless programmatic API (that is what Revideo added).
- **characterRigSupport:** No rig support; node tree only.
- **textVectorLayout:** Custom canvas layout, LaTeX, code; limited vs DOM.
- **audioSync:** Voiceover sync is the headline feature (audio in the editor with offset editing), but final audio mux is manual.
- **previewDx:** Very good editor with timeline.
- **multiFormatSupport:** Resolution configurable per project; no first-class dual-format workflow.
- **renderSpeedAppleSilicon:** unverified
- **installMacArm64:** npm; browser-based.
- **llmCodegenFit:** Medium-low (generators/signals).
- **scoreReason:** Superseded by Revideo for headless use and stale on npm; not suited to programmatic pipelines.
- **Strengths:**
  - MIT
  - Great hand-authoring editor
- **Weaknesses:**
  - No headless render in core
  - Stale releases
  - Imperative model
- **Sources:** https://github.com/motion-canvas/motion-canvas, https://api.github.com/repos/motion-canvas/motion-canvas/commits?per_page=3, npm registry: @motion-canvas/core 3.17.2 (2025-02-16), MIT

### Other new agent/JSON-video frameworks: Helios, VideoFlow, Rendervid (fit score 3/10)
- **license:** Helios: Elastic License 2.0 (source-available; no resale as hosted service). VideoFlow: Apache-2.0 core. Rendervid: 'FlowHunt Attribution License' (custom; attribution).
- **hobbyVerdict:** Helios ELv2 and VideoFlow Apache-2.0 are fine for hobby; Rendervid requires attribution under a bespoke licence (read before use).
- **maintenance:** All young. Helios: beta, monthly releases since Aug 2026, 137 stars, 5,308 commits. VideoFlow: published Aug 2026, popularity unverified. Rendervid: 72 stars, 188 commits.
- **renderApproach:** Helios: CDP virtual time, drives native CSS/GSAP/WAAPI, claims 1.75x faster than a competitor on M3 Pro (vendor benchmark), experimental native Skia renderer. VideoFlow: portable VideoJSON with browser (WebCodecs), server (Playwright/Chromium) and DOM renderers. Rendervid: JSON templates + React components with headless browser + ffmpeg.
- **characterRigSupport:** None in any of them.
- **textVectorLayout:** DOM-based (Helios, Rendervid) or its own layers (VideoFlow).
- **audioSync:** Helios: multiple audio tracks, volume; Rendervid: audio layer with fades; VideoFlow: not documented in what I read.
- **previewDx:** Helios and VideoFlow have preview/DOM renderers; maturity unverified.
- **multiFormatSupport:** VideoFlow VideoJSON is resolution-agnostic (em units = 1% of project width); others unverified.
- **renderSpeedAppleSilicon:** Helios vendor claim only; unverified independently.
- **installMacArm64:** Node 18+ plus headless Chromium (Helios).
- **llmCodegenFit:** VideoFlow/Rendervid JSON is attractive for LLMs, but these are tiny projects; our catalog-constrained JSON already provides this layer.
- **scoreReason:** Interesting but too immature to bet the project on; valuable only as design inspiration.
- **Strengths:**
  - VideoFlow's resolution-agnostic JSON idea is worth copying for our storyboard schema
  - Helios shows virtual-time rendering of plain CSS is possible
- **Weaknesses:**
  - Immature, small communities, bus-factor and API-stability risk
  - None has a rig/lip-sync story
- **Sources:** https://www.heliosrender.com/, https://github.com/BintzGavin/helios, https://videoflow.dev/blog/one-json-three-renderers-videoflow-lifecycle, https://github.com/QualityUnit/rendervid

### Custom browser-less Node renderer (@napi-rs/canvas or skia-canvas + @resvg/resvg-js + own scene graph + ffmpeg pipe) (fit score 5/10)
- **license:** @napi-rs/canvas 1.2.1 MIT (2026-11-25); skia-canvas 4.0.1 MIT (2026-11-15); @resvg/resvg-js 2.6.2 MPL-2.0 (2026-01-28; file-level copyleft, fine as a dependency).
- **hobbyVerdict:** Unrestricted.
- **maintenance:** Both canvas libraries actively released in Nov 2026. @napi-rs/canvas (Brooooooklyn/canvas): ~2.4k stars, 1,463 commits, prebuilt darwin-arm64 binaries.
- **renderApproach:** Own TypeScript scene graph + tween engine (seeded, frame-pure) drawing to a Skia canvas per frame, raw RGBA piped to ffmpeg (-f rawvideo) with audio mixed by ffmpeg filter graph. @napi-rs/canvas also ships Skottie (LottieAnimation class) for Lottie playback, a GlobalFonts API and an @napi-rs/webcodecs integration for encoding.
- **characterRigSupport:** You build it: load layered SVG parts (resvg or Skia SVG), parent/child transforms, viseme swap; or play Lottie through Skottie. Everything deterministic and fast, but every feature (text wrapping, charts, diagrams, easing, transitions) is written by us.
- **textVectorLayout:** Canvas text only: no CSS layout, no rich text wrapping, no bidi/complex shaping guarantees (unverified); we would need our own layout (e.g. Yoga) for templates.
- **audioSync:** Excellent and simple: we own the timeline in frames; mix via ffmpeg amix/sidechaincompress (ducking) with offsets computed from the resolved storyboard.
- **previewDx:** None: would need a custom preview server (canvas in browser mirroring the same scene graph) or low-res preview renders; large extra build effort.
- **multiFormatSupport:** Whatever we implement; a layout engine is required for adaptive templates.
- **renderSpeedAppleSilicon:** Likely the fastest option (no Chrome, GPU-less Skia raster is fast; plausibly 60-200+ fps for vector scenes), but I found no benchmark: unverified estimate.
- **installMacArm64:** npm install with prebuilt binaries; no browser needed. Easiest runtime footprint.
- **llmCodegenFit:** Medium: LLM writes our own bespoke API poorly unless well documented; but storyboard JSON generation is unaffected.
- **scoreReason:** Great performance and control but rebuilds everything Remotion gives for free; a poor v1 trade for a hobbyist, a viable v2 optimisation behind the same storyboard JSON.
- **Strengths:**
  - Fastest and lightest runtime
  - Full determinism and control
  - Skottie Lottie playback built into @napi-rs/canvas
  - Pure ffmpeg audio mixing
- **Weaknesses:**
  - Months of work to reach Remotion-level layout, text, preview and templates
  - No Studio-style scrubbing/props editor
  - Text layout and font shaping weak
- **Sources:** https://github.com/Brooooooklyn/canvas, https://github.com/Brooooooklyn/canvas/blob/HEAD/example/lottie-to-video.ts, npm registry: @napi-rs/canvas 1.2.1 MIT, skia-canvas 4.0.1 MIT, @resvg/resvg-js 2.6.2 MPL-2.0

### Python custom renderer (skia-python / pycairo / cairosvg / Pillow + own scene graph) and Manim Community Edition (fit score 3/10)
- **license:** skia-python BSD (latest PyPI info I could read: v144.1, upload date 'December 2024' was inferred and is unverified); cairosvg 2.9.1 LGPL-3.0-or-later (2026-09-07); pycairo LGPL/MPL (unverified); Manim CE 0.22.1 MIT (2026-10-27, requires Python >=3.11, deps pycairo, manimpango, moderngl).
- **hobbyVerdict:** Fine licence-wise (LGPL used as a library).
- **maintenance:** Manim CE: active, 'Beta', major refactor in progress. cairosvg: active. skia-python: recency unverified.
- **renderApproach:** Python scene graph drawing frames with Skia/Cairo, piped to ffmpeg; Manim renders mathematical Mobjects with Cairo or OpenGL to mp4 (including its own LaTeX dependency).
- **characterRigSupport:** None in Manim (not designed for characters; SVGMobject morphing only). Custom Python could do layered SVG puppets, same as Node.
- **textVectorLayout:** Manim: excellent math/LaTeX, graphs, diagrams; weak for general templates (bullets, cards), no layout engine. Cairo/Skia: low-level.
- **audioSync:** Manim has add_sound but no first-class timeline sync; custom pipeline would rely on ffmpeg.
- **previewDx:** Manim: low-quality preview renders or IPython; no Studio. Custom: none.
- **multiFormatSupport:** Manim supports changing frame size, but scenes are authored in fixed coordinates (frame_width/height); every scene needs manual adaptation.
- **renderSpeedAppleSilicon:** Manim Cairo renderer is slow (typically several seconds per second of video; unverified); skia-python unverified.
- **installMacArm64:** Needs Python 3.11+ (system python is 3.9.6; Homebrew 3.12 exists), pycairo/pango build deps, LaTeX for MathTex; heavy install, no uv installed.
- **llmCodegenFit:** Manim is well-known to LLMs (lots of training data) but generated code frequently breaks across versions; custom Python is the same as Node custom.
- **scoreReason:** Wrong tool for a mixed explainer+cartoon template catalog; Python adds environment friction on this machine without compensating strengths.
- **Strengths:**
  - Manim unmatched for math and algorithm explainers
  - Python ecosystem for TTS/audio
- **Weaknesses:**
  - Manim unsuited to cartoon characters and generic templates
  - Split toolchain if TTS/LLM code is TypeScript
  - Slow renders and heavy install
- **Sources:** https://pypi.org/pypi/manim/json, https://api.github.com/repos/ManimCommunity/manim/releases/latest, https://pypi.org/pypi/cairosvg/json, https://pypi.org/pypi/skia-python/json

### Rive as a character runtime (rive-app/canvas, rive-render, @remotion/rive) (fit score 5/10)
- **license:** Rive runtimes MIT (npm @rive-app/canvas 2.55.1, 2026-11-23). Editor is a SaaS: free plan exists, paid Cadet $9 / Voyager $32 / Enterprise $120 per seat per month per one source; sources conflict on whether free-plan .riv export carries a splash screen or requires a paid plan (verify at rive.app/pricing). Rive Marketplace files reportedly CC BY 4.0 per a single source (verify per file). rive-render (third-party headless renderer): Apache-2.0.
- **hobbyVerdict:** Runtime is free; authoring characters needs the Rive editor (free/paid terms unclear) and cannot be done by an LLM. Optional, not v1.
- **maintenance:** Runtime active (Nov 2026). breakawaydata/rive-render: tiny (5 stars, 40 commits), C++ with Metal/Vulkan, needs Clang, Python 3, glslangValidator and Xcode Metal Toolchain to build; immature.
- **renderApproach:** Browser WASM runtime inside Remotion (@remotion/rive, Remotion-licensed) or headless C++ rive-render with state machine inputs (number/boolean/trigger) to PNG/MP4/WebM.
- **characterRigSupport:** Best-in-class runtime for rigs: bones/meshes, state machines with inputs, so visemes can be a numeric input per frame. But frame-exact deterministic stepping in headless mode and input scripting depend on the wrapper; not verified in Remotion.
- **textVectorLayout:** N/A (character layer only).
- **audioSync:** Not applicable; sync by driving state machine input from the frame timeline.
- **previewDx:** Rive editor for authoring.
- **multiFormatSupport:** Artboards are resolution-independent vectors; layout by host.
- **renderSpeedAppleSilicon:** unverified
- **installMacArm64:** Remotion path: just npm. rive-render: source build with Metal toolchain.
- **llmCodegenFit:** LLM cannot author .riv files; only parameterise them.
- **scoreReason:** Great optional character runtime for v2 (via @remotion/rive); not a render engine, and layered SVG puppets are cheaper and LLM/code-friendly for v1.
- **Strengths:**
  - Professional rigs and state machines
  - MIT runtimes
  - Usable inside Remotion
- **Weaknesses:**
  - Authoring bottleneck: needs the Rive editor and hand-made characters
  - Licensing/export terms of editor unclear
  - Headless route immature
- **Sources:** https://github.com/breakawaydata/rive-render, https://www.remotion.dev/docs/rive.md, https://rive.app/docs/runtimes/getting-started, https://www.exodeui.com/questions/is-rive-free-for-commercial-use/, npm registry: @rive-app/canvas 2.55.1 MIT

### Lottie as a character/animation runtime (lottie-web, @lottiefiles/dotlottie-web, Skottie via @napi-rs/canvas) (fit score 6/10)
- **license:** lottie-web 5.13.0 MIT (last npm publish 2025-05-21, quiet); @lottiefiles/dotlottie-web 0.83.2 MIT (2026-11-12). Skottie is part of Skia (BSD) exposed as LottieAnimation in @napi-rs/canvas (MIT).
- **hobbyVerdict:** Free. Individual Lottie asset licences (LottieFiles etc.) vary: check per asset.
- **maintenance:** dotlottie-web active; lottie-web slow.
- **renderApproach:** Frame-seekable: @remotion/lottie (docs page not retrievable, details unverified) inside Remotion; or Skottie in Node without a browser (seek by frame, render to canvas); puppeteer-lottie (older).
- **characterRigSupport:** Timeline animations only: no state machines or inputs. Lip-sync would be done by composing pre-exported clips or swapping layered assets; Lottie is better for icons/effects/transitions/stickers than rigged speaking characters.
- **textVectorLayout:** N/A beyond what the file contains; text rendering support varies by renderer.
- **audioSync:** None built in; place by frame.
- **previewDx:** Depends on host.
- **multiFormatSupport:** Vector, scale to fit; each file has fixed artboard aspect.
- **renderSpeedAppleSilicon:** Skottie is fast; unverified numbers.
- **installMacArm64:** npm only.
- **llmCodegenFit:** LLM can select Lottie assets from catalog; cannot author them well.
- **scoreReason:** Useful as a secondary prop/effect layer inside the chosen engine, not a primary rig system.
- **Strengths:**
  - Large free asset ecosystem for icons and effects
  - Headless possible with Skottie, no browser
- **Weaknesses:**
  - No state machine or viseme input
  - Feature coverage differs by renderer (expressions, effects)
- **Sources:** https://github.com/Brooooooklyn/canvas, npm registry: lottie-web 5.13.0, @lottiefiles/dotlottie-web 0.83.2

### Heavy tools: Synfig, OpenToonz, Blender Grease Pencil, Godot headless (fit score 2/10)
- **license:** Synfig GPL (v1.5.5 released 2026-03-16; GPL version unverified); Godot MIT; Blender GPL; OpenToonz licence/version unverified in this pass.
- **hobbyVerdict:** Free, but wrong shape: GUI-centric DCC tools. DISMISS for v1.
- **maintenance:** Synfig 1.5.5 (Mar 2026). Others not checked in this pass.
- **renderApproach:** Godot Movie Maker mode (--write-movie) gives fixed-frame-rate offline rendering to OGV, AVI (MJPEG) or PNG sequence + WAV, then ffmpeg; Synfig has a CLI renderer; Blender renders via CLI/Python.
- **characterRigSupport:** Strong (skeletal rigs, mesh deform) but authoring is in GUI tools; no LLM-friendly data-to-scene path.
- **textVectorLayout:** Weak for templates/text layout compared to DOM.
- **audioSync:** Godot records audio in Movie Maker mode; others weak.
- **previewDx:** Own editors; not tied to our storyboard JSON.
- **multiFormatSupport:** Manual per-project.
- **renderSpeedAppleSilicon:** unverified
- **installMacArm64:** Large application installs.
- **llmCodegenFit:** Low-medium (GDScript/Blender Python possible but verbose, large API surface).
- **scoreReason:** Dismiss; maybe revisit Godot only if skeletal mesh rigs become essential.
- **Strengths:**
  - Godot's deterministic movie mode and 2D rigs could be a v3 route if bones/mesh deform becomes critical
- **Weaknesses:**
  - Heavy
  - No browser-grade text/layout
  - Poor fit with constrained JSON-to-template architecture
- **Sources:** https://docs.godotengine.org/en/stable/tutorials/animation/creating_movies.html, https://api.github.com/repos/synfig/synfig/releases/latest

### Hosted/paid video APIs (Shotstack, Creatomate, JSON2Video) (fit score 1/10)
- **license:** Proprietary SaaS; per-minute or per-render pricing (not verified in this pass).
- **hobbyVerdict:** Out of scope: user wants local and free.
- **maintenance:** n/a
- **renderApproach:** Cloud JSON-to-video.
- **characterRigSupport:** None relevant.
- **previewDx:** n/a
- **renderSpeedAppleSilicon:** n/a
- **installMacArm64:** n/a
- **llmCodegenFit:** n/a
- **scoreReason:** Excluded by requirements (local, free).
- **Strengths:**
  - JSON templates are conceptually similar to our storyboard
- **Weaknesses:**
  - Paid, cloud-only, vendor lock-in, no custom rigged characters
- **Sources:** https://www.remotion.dev/docs/license/faq.md

## Unverified

- Whether Remotion 4.0.547 officially supports Node 26 (only evidence is a user report in issue #12855 of create-video running on Node 26.13.0 on Windows; the docs state minimum Node 16).
- macOS 15+ requirement for Remotion appeared only in a search-result summary; the system-requirements doc page could not be fetched. Your Darwin 25.6 machine would satisfy it.
- Exact real-world render speed of an SVG-heavy cartoon scene on this Mac: only a trivial 1080p title benchmark (68 fps Remotion vs 22 fps HyperFrames on M2) exists; the 3-9 minute estimate for 3 minutes is my extrapolation.
- Whether the Remotion license explicitly allows a publicly hosted repo that depends on Remotion: it says individuals are free and videos are yours; no explicit statement on repos was read.
- Final text and thresholds of Remotion 5.0 license (only the PR 3750 description and migration notes were read: contractors count; telemetry mandatory for company customers; 5.0 release date unknown).
- Whether @remotion/rive can drive Rive state-machine inputs deterministically frame-by-frame, and whether @remotion/lottie supports all Lottie features (the lottie doc page 404d).
- Rive editor free-plan export terms (sources conflict between a splash screen on free export and paid-only export) and whether marketplace files are CC BY 4.0.
- rive-render maturity (5 stars, 40 commits) and its determinism; whether it supports Node 26.
- skia-python recency (PyPI summary said v144.1; upload date not clearly read), pycairo license, OpenToonz/Blender status; Synfig licence version.
- HyperFrames: exact macOS arm64 Chrome acquisition behaviour (docs say standard conventions; hyperframes browser ensure is cited), star-count discrepancy (GitHub API 92.9k vs a blog 47.9k), and real-world render speed beyond the single M2 benchmark.
- Helios, VideoFlow, Rendervid maturity beyond repo/home-page claims (vendor benchmark only).
- Hosted API (Shotstack/Creatomate/JSON2Video) pricing: not researched, out of scope.
- Revideo and Motion Canvas render speed and Node 26 compatibility.


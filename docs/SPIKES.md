# Spikes

Every spike has a script under `spikes/`, explicit pass/fail numbers, a fallback and a dated result here.
Status: `not run` / `pass` / `fail (fallback adopted)`. A failed spike changes `DECISIONS.md` before dependent code is written.

| Id | Question | Pass criteria | Fallback if it fails | Status |
|---|---|---|---|---|
| SP1 | Does Remotion 4.0.547 run on Node 26.12 with pnpm workspaces, fontsource fonts, Studio and local port binding? | Two MP4s (1920x1080 and 1080x1920, 60 frames, h264), the imported font demonstrably used, Studio answers on localhost, no engine or native-module errors | Node 24 LTS via a version manager (needs approval); Chrome Headless Shell vs installed Chrome decided here | **pass** (2026-11-30) |
| SP2 | Render throughput on a synthetic SVG-heavy composition (2 puppet-like groups of ~100 nodes, 200-node background, captions), concurrency 2/4/6/8, jpeg 95/80 vs png | Extrapolated 5400-frame final <= 12 min and draft <= 5 min at best concurrency | Bake layers to PNG, cut node counts, simpler backgrounds | **pass** (2026-11-30): pinned Headless Shell final 0.7 min / draft 0.6 min; installed Chrome only 6.2 / 6.0 min (draft would fail) |
| SP3 | ffmpeg stem mix + two-pass loudnorm + mux sync on synthetic audio (no network) | 3-minute synthetic mix integrated -14 +/- 0.5 LU, true peak <= -1.5 dBTP, loudnorm `normalization_type` linear, abs(video - audio duration) <= 1 frame after mux | Plain gain + `alimiter` instead of linear loudnorm | **pass** (2026-11-30) |
| SP4 | Structured outputs on a full-size synthetic catalog schema (needs API key, <= $3) | No 400; 20/20 outputs parse; >= 95% pass catalog-ref validation; calls 2+ read >= 90% of the static prefix from cache; `fallbacks:"default"` accepted together with `output_config.format` and streaming | SDK refusal-fallback middleware; schema demotions (per-kind enums, post-parse id validation) | not run |
| SP5 | Kokoro install, real-time factor and timing (needs download approval, ~1-2 GB + 327 MB) | RTF <= 0.5 on cpu or mps; median first-phone onset within 60 ms of waveform energy onset; `len(dur) = len(ps)+2` on >= 99% of lines | Proportional timing + energy-driven visemes | not run |

## Results

Newest first. Script: `pnpm spike:mix` (`spikes/sp3-mix/run.ts`); raw numbers land in `.ideareel/spikes/mix/result.json` (gitignored).

### 2026-11-30 - SP2 render throughput: PASS with the pinned Headless Shell (~9x faster than installed Chrome)

Headless Shell run (owner approved the 140 MB download: `remotion browser ensure`, 459 MB extracted into `packages/renderer/node_modules/.remotion`,
Chrome Headless Shell 158.0.8127.2). Same scene, same machine, `pnpm spike:throughput -- --browser shell --concurrency 1,2,4,8`:

| Variant | fps | 5400 frames |
|---|---|---|
| 1 / 2 / 4 / 8 tabs (jpeg95) | 21.7 / 41.8 / 77.2 / 105.7 | 4.2 / 2.2 / 1.2 / 0.9 min (naive) |
| jpeg80 / png at 8 tabs | 104.0 / 105.3 | 0.9 min (image format still irrelevant) |
| two-point fit at 8 tabs | **7.5 ms/frame (134 fps)**, 0.6 s start-up | **0.7 min (about 42 s)** |
| portrait at 8 tabs | 103.4 | 0.9 min |
| stress (3x nodes) at 8 tabs | 94.3 | 1.0 min |
| DRAFT (scale 0.5 + VideoToolbox) at 8 tabs, fit | 6.2 ms/frame | **0.6 min** |

Verdict: **PASS** (final <= 12 min: 0.7 min; draft <= 5 min: 0.6 min). The Headless Shell scales almost linearly with tabs (the installed Chrome did not), so the
~65 ms floor below was Chrome's new-headless capture mode, not our scene. SP1 also passes on the shell (`pnpm spike:remotion -- --studio`, default `--browser shell`).
Expect ~1 min per format for a 3-minute video, i.e. about 2 minutes for both. `render.browserExecutable: null` now means "use the pinned Headless Shell".

#### Earlier run with the installed Chrome 158 (new-headless, `chrome-for-testing` mode): final pass, draft fail

Scripts: `pnpm spike:throughput` (matrix, two-point fit) and `node packages/renderer/spikes/sp2/gl.ts` (GL backend sweep); outside the sandbox.
Machine: Apple M4 Pro, 14 logical CPUs, 24 GB RAM, Node 26.12.0. Scene: layered SVG background + 2 puppet-like characters (~100 nodes each) +
template card + karaoke captions; measured 1371 DOM nodes at density 3. 300-frame samples, `colorSpace: 'bt709'`, x264 crf 18.

| Variant | fps | 5400 frames |
|---|---|---|
| jpeg80, 1 tab | 15.7 | 5.7 min |
| jpeg80, 2 tabs (best sampled in the matrix) | 14.2 | 6.3 min; two-point fit 68 ms/frame, 0.7 s start-up -> **6.2 min** |
| jpeg95 / png, 2 tabs | 13.8 / 13.9 | 6.5 min |
| 4 / 6 / 8 tabs | 11.0 / 10.3 / 10.1 | 8.2 / 8.7 / 8.9 min (MORE tabs = slower) |
| portrait 1080x1920, 2 tabs | 14.1 | 6.4 min |
| stress: 3x node counts, 2 tabs | 14.1 | 6.4 min (node count does not matter) |
| DRAFT: scale 0.5 + VideoToolbox, 2 tabs | 14.1; fit 67 ms/frame | **6.0 min** (half resolution does not help) |
| Chrome `gl`: null / angle / swiftshader / swangle | same / same / same / 5.4-6.9 (2-3x worse) | no GL backend helps |

Verdict: **FINAL passes** (<= 12 min). **DRAFT fails** (<= 5 min).

Findings:

1. **A fixed ~63-68 ms per-frame floor** that does not depend on resolution, scene complexity, image format, VideoToolbox or GL backend, and
   does not scale with tabs. That is the signature of vsync-paced screenshot capture in full Chrome's *new headless* mode (the `chrome-for-testing`
   mode needed to drive a normal installed Chrome). Published numbers for Remotion's pinned **Chrome Headless Shell** on a slower M2 are ~68 fps on a trivial
   scene, so the Headless Shell may be several times faster. **Not measured yet: it needs a download the owner has not approved.**
2. Consequence: richer scenes are free in render time (no need for the "cut nodes / bake layers" fallback); expect ~6 min per 3-minute format per video
   with installed Chrome (two formats = ~12 min).
3. Concurrency: use **1-2 tabs**; Remotion's default (half of 14 threads, capped at 8) would be ~30% slower here. `render.concurrency` default becomes 2.
4. If Headless Shell does not help: draft mode could render every other frame (15 fps composition clock), at the cost of interpreter complexity.

### 2026-11-30 - SP1 Remotion on Node 26 + installed Chrome: PASS

Script: `pnpm spike:remotion -- --studio` (`packages/renderer/spikes/sp1/`); must run OUTSIDE the Claude Code sandbox (local port binding +
a real Chrome process). Colour experiment: `node packages/renderer/spikes/sp1/color.ts`.

| Check | Result |
|---|---|
| Node / Remotion | Node v26.12.0, Remotion 4.0.547, React 19.3.1 (exact-pinned); `@remotion/bundler` bundle in 0.9-3.7 s (rspack) |
| Chrome | Installed Google Chrome 158.0.8127.37 works with `chromeMode: 'chrome-for-testing'` + `browserExecutable`. (Remotion's pinned Headless Shell is 158.0.8127.2, same major.) `headless-shell` mode was not needed or tried. No download. |
| Renders | Landscape 1920x1080 and Portrait 1080x1920, 60 frames each, h264 `yuv420p`, no audio track, ~5 s each including Chrome start (concurrency 2) |
| Font | fontsource Fredoka imported via CSS: Fredoka vs `sans-serif` stills differ (PSNR 17.7 dB), so the woff2 is really used |
| Studio | `remotion studio ... --no-open` answers HTTP 200 "Remotion Studio" |
| ffmpeg mux | video copied + AAC audio muxes cleanly |
| pnpm 12 build-script gate | only `esbuild` flagged; **denied** (`allowBuilds: {esbuild: false}`); the native binary works without its install script |

Findings that change the design (recorded in `DECISIONS.md`):

1. **Always pass `colorSpace: 'bt709'` to `renderMedia`.** The default JPEG capture produced `yuvj420p`, full range, `bt470bg` (BT.601) with no
   transfer/primaries tags. With `colorSpace: 'bt709'`: `yuv420p`, `tv` range, `bt709` space/transfer/primaries, no extra cost
   (PNG capture is slower and needs the same flag). So the mux can still copy video (`-c:v copy`).
2. Remotion props must be a `type` alias, not an `interface` (interfaces are not assignable to `Record<string, unknown>`).
3. Root tsconfig excludes `packages/renderer`; the renderer has its own tsconfig (DOM lib + `react-jsx`), and `pnpm typecheck` runs both.
4. Node 26.12 is fine for Remotion (undocumented upstream but proven here), so `.nvmrc` stays 26.12.0.

### 2026-11-30 - SP3 ffmpeg mix + loudnorm + mux: PASS

Setup: 180 s synthetic programme (5400 frames = 8,640,000 samples per channel, 1600 samples per frame): 28 speech-like narration
lines (levels around -20 dBFS, +/-3 dB), a stereo music pad at -28 dBFS stem level ducked -8 dB under speech by a Node-computed
envelope (70 breakpoints: 5-frame pre-roll, 12-frame release, gaps < 24 frames merged), SFX pops peaking -12 dBFS. Stems are raw
f32le built in Node (2.2 s); ffmpeg 9.0.2 graph from `docs/design/02-audio-timeline.md` section 5; total spike runtime 17 s.

| Check | Result |
|---|---|
| Final MP4 integrated loudness | -14.0 LUFS (target -14 +/- 0.5) |
| Final MP4 true peak | -1.7 dBTP (SP3 criterion <= -1.5; QA gate <= -1.0) |
| loudnorm pass 2 `normalization_type` | `linear` |
| abs(video - audio duration) | 0.00 frames; video has exactly 5400 frames |
| loudnorm output sample rate | 192 kHz (confirmed; always follow with `aresample=48000`) |
| `amultiply` fallback | works (sine x 0.5 envelope = -6 dB) |

Findings that change the design (recorded in `DECISIONS.md`):

1. **Linear loudnorm needs an adaptive pre-limiter.** With a fixed pre-limiter ceiling (-6 dBFS) the measured peak-to-loudness ratio was
   15.7 dB, so reaching -14 LUFS would exceed the true-peak target; ffmpeg then silently fell back to `dynamic` mode. Fix: after pass 1
   compute `ceiling_dBFS = TP_target - (-14 - I_measured) - 0.4`, clamp `alimiter limit` to [0.0625, 0.5], re-measure, then run pass 2.
2. **AAC adds about 0.5 dB of true peak** (master WAV -1.8 -> final MP4 -1.3). Master target is now -2.1 dBTP so the final lands near -1.7.
3. Synthetic speech here is a stand-in: real Kokoro audio changes PLR and LRA, so the adaptive step and the plain-gain fallback both
   stay in the real implementation (M1) and are re-checked in M3 with real voice.

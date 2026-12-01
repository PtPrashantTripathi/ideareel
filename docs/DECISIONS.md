# Decisions

Dated record of settled decisions. A failed spike (see `SPIKES.md`) must update this file BEFORE any dependent
code is written. Full specs live in `docs/design/` (exported from the research and design passes of 2026-11-30).

## Confirmed by the owner (2026-11-30)

- v1 covers BOTH narrated explainers AND character cartoons from ONE shared scene format.
- Claude writes the script/storyboard; voice is FREE and LOCAL; narration is English only.
- BOTH 16:9 (1920x1080) and 9:16 (1080x1920) from day one, 30 fps.
- Personal hobby project; videos may be shared online -> no non-commercial (NC), share-alike (SA) or unclear-license assets.
- Local git repo only, no remote; commits only when the owner asks.
- Interface: command line AND a small local web page (prompt box -> progress -> review -> player) in v1.
- The tech stack was left to us (no language preference).

## Stack

| Area | Decision |
|---|---|
| Toolchain | pnpm 12 workspaces, TypeScript strict + ESM. Node runs `.ts` directly (type stripping); `tsc` only typechecks. `.nvmrc` = 26.12.0 provisionally (spike SP1 decides; fallback Node 24 via a version manager, needs approval). |
| Renderer | Remotion, every `remotion`/`@remotion/*` EXACT-pinned to one version (4.0.547 at design time; Remotion 5 will break APIs). Landscape + Portrait Compositions from one interpreter; Studio is the review UI. Fallback renderer (not built in v1): HyperFrames (Apache-2.0) or a custom canvas renderer, via the same timeline JSON. |
| LLM | `@anthropic-ai/sdk`, `bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator`, effort `high`, adaptive thinking (always on), streaming, structured outputs, prompt caching, `stop_reason` handling first. `claude-sonnet-5-5` is a config switch. Server-side fallbacks stay `off` until SP4 proves they work with structured outputs + streaming. |
| Voice | Kokoro-82M (Apache-2.0) in a Python 3.12 venv worker (`~/.ideareel/venv`, JSON lines over stdio) for native word/phoneme times; macOS `say` for dev/tests only (final renders refuse it). Config default is `say` until M3. |
| Audio | 48 kHz; music ducked by an envelope computed in Node; `amix normalize=0`; two-pass loudnorm to -14 LUFS, true peak <= -1.5; AAC 192k. This machine's ffmpeg has NO libass/freetype/drawtext -> Remotion draws captions; SRT/VTT + mov_text soft subs are also written. |
| Characters | Code-authored pencil-style stick figures drawn as SVG paths (React): joint-angle poses, 9 mouth shapes (A-H + X), seeded pencil wobble. Two bald characters, Alex and Sam (names chosen by the owner; they were Juno and Kai during development). Front view only in v1. |
| Catalog | YAML manifests with SPDX licenses + allow-list; Lucide icons; fontsource OFL fonts; procedural backgrounds/props/audio; `credits.txt` per video. |
| Responsive | Storyboard names slots; each template resolves per format; safe area 5% (+12% bottom in 9:16); text sized by `fitText`; every shot checked in both formats. |

## Contract reconciliation (integrator, 2026-11-30)

| Topic | Decision |
|---|---|
| Narration text | One `Line.text` (captions AND TTS source) with inline `{#aN}` markers. No separate `spoken`, no `say[]` overrides. Pronunciation via `pronunciations.yaml` + deterministic rules. |
| Beat anchoring | Inline markers; `Beat = {at: a1..a8 \| start \| end, sync: lead \| on \| after}`. One shared `parseAnchors` in `@ideareel/contracts`. |
| Beat vocabulary | v1 acts: reveal, emphasize, pose, expr, look, emote, point, sfx, camera. Targets: one flat catalog-generated `TargetId` enum, 1-based (item2, bar3, node1, host, visual). Deferred: hide, hold, move, face, spawn, countUp (automatic on reveal), sit. |
| Beat lead | Lead frames live in the catalog's `beat_actions.yaml`; the compiler applies the lead exactly once; timeline beat frames are final; the interpreter does no lead math. |
| Sparse beats | `at` required on every beat; the compiler synthesizes `reveal` beats for ordinal targets (items, bars, nodes, events) that lack one (>= 6 frames apart, info diag). |
| Timeline shape | Nested `scenes[].shots[]`; fields `from`/`frames`; `seed` = key prefix; `cast[]` included; `visemes` top-level per cast id; format keys `landscape`/`portrait` (CLI also accepts `16:9`/`9:16`). |
| Transitions | Scene boundaries only (`Scene.transition_in`, `tr.cut` allowed); shots inside a scene are hard cuts; at most two non-cut transition types per video. |
| Captions/visemes | Visemes: per-cast keyframes (lead + smoothing applied, hold until next key). Captions: `{words[], cues[format] with lines[] and w:[first,last]}`. |
| Preview audio | `audio.previewMix` = wav relative to `work/public`; final renders are muted; the master wav is muxed by ffmpeg. |
| Constants | The catalog owns numbers (caption limits landscape 2x42 / portrait 3x26, template timing, transition frames 8-15 default 10). Compiler config keeps algorithm constants only. |
| Template ids | `tpl.dialogue_two_shot`, `tpl.dialogue_solo`, `tpl.reaction`, `tpl.narrator_mascot`, ... Manifest slot kinds are the single source; Claude fields are flat, required, with sentinels. |
| Asset ids | Dotted lowercase `[a-z0-9._]`, max 48 chars. Closed vocabularies are bare lowercase enums. The LLM sees pose `talk`; the rig alternates `talk_a/talk_b` itself. |
| Voices | `voice.*` catalog entries hold `VoiceSpec {kokoro:{voice,speed}, say:{voice,rate}, gainDb}`; characters list `voices.allowed`. No pitch shifting or blends in v1. |
| Fit loop | The compiler emits measurements only (FitReport); the planner decides which scenes to trim/expand. |
| Shared code | `@ideareel/contracts` owns both contracts, `parseAnchors`, `splitDisplayWords`, hashing, frame helpers. `@ideareel/catalog` owns ids, manifests, vocabularies, tokens. |
| Locations | Repo `.ideareel/cache/{llm,tts,pcm,align,bundle,vr,bench}`; home `~/.ideareel/{venv,hf,voice.lock.json,user-assets,setup-log.jsonl}`; projects `videos/<yyyymmdd-slug>/`; nothing in `$TMPDIR` (a bundle vanished mid-render in a reported issue). |
| Text fit | No Node-side font metrics. Validators use manifest limits (minimum across formats), proven in Chrome by `assets verify-limits` and per shot by `check`. |
| Actor state | The storyboard states every actor (slot, pose, expr, facing) in every shot; the compiler only resolves `facing:auto`, view (front-only) and look defaults. |
| Pauses | `pause_after_ms` in {0, 250, 500, 800, 1200}; across shot/scene boundaries the compiler enforces holdOut + transition + holdIn (`GAP_EXTENDED` diag). |
| Music | The catalog owns `MoodId` and music/sfx manifests; the audio package's sha256-keyed audio index adds measured LUFS/peak/onset. v1 music is procedural + a bring-your-own folder. |

## Operational decisions

- 2026-12-01: **the repository root is `/Users/ptripathi/.personal/hobby/`** (moved up from `hobby/ideareel/` at the owner's request); the older design docs still mention the old path. Remote `origin` = `git@github.com:PtPrashantTripathi/ideareel.git` (not pushed yet).
- 2026-12-01: twice the `dist/` folders inside `node_modules/` vanished (cause unknown, not ours); `pnpm install --frozen-lockfile --force` repairs it.
- 2026-11-30: `git init` had to run outside the Claude Code sandbox (the sandbox blocks writing `.git/config` and
  `.git/hooks`). No commits yet; no remote.
- 2026-11-30: the env template is `env.example` (no leading dot) because the assistant's permission settings block
  writing `.env*` paths. Copy it with `cp env.example .env`; `.env` is gitignored.
- 2026-11-30: `ideareel.config.json` ships `llm.fallbacks: "off"` and `voice.engine: "say"`; both change after SP4 / M3.
- 2026-11-30: **TypeScript is pinned to 6.0.3, not 7.0.2.** `typescript-eslint` 8.74 refuses TypeScript 7 ("does not support TS 7.0";
  tracking support for >= 7.1). TypeScript 6.0.3 typechecks and lints cleanly. Revisit when typescript-eslint supports TS 7.1+.
- 2026-11-30: **The pnpm store is project-local** (`storeDir: .pnpm-store`, `cacheDir: .pnpm-cache` in `pnpm-workspace.yaml`, both
  gitignored). pnpm 12 reads these from the workspace file, so plain `pnpm install` works and also stays inside the Claude Code sandbox.
- 2026-11-30: installed tooling versions (exact-pinned): vitest 5.1.2, eslint 10.16.0, typescript-eslint 8.74.0, fast-check 4.11.0,
  @types/node 26.6.11, zod 4.6.7, commander 15.1.0. Node runs `.ts` workspace packages through pnpm symlinks (`ideareel doctor` proves it).
- 2026-11-30 (SP3): **Mastering recipe settled.** Master `loudnorm` target is I = -14 LUFS, **TP = -2.1 dBTP** (AAC adds ~0.5 dB, so the
  final MP4 lands near -1.7; the QA gate still fails only above -1.0). The pre-limiter ceiling is **adaptive**: after pass 1,
  `ceiling_dBFS = TP_target - (-14 - I_measured) - 0.4`, clamped to `alimiter limit` in [0.0625, 0.5], re-measure, then pass 2 with
  `linear=true`. Without this, ffmpeg silently falls back to dynamic loudnorm. Fallback (unchanged): plain `volume` gain + `alimiter`.
  Always finish with `aresample=48000,apad=whole_len=N,atrim=end_sample=N` (loudnorm outputs 192 kHz; the master must be exactly N samples).
- 2026-11-30 (SP1): **Node 26.12 stays** (Remotion 4.0.547 renders fine). **Chrome: the installed Google Chrome**
  (`/Applications/Google Chrome.app`, 158.0.8127.37) via `browserExecutable` + `chromeMode: 'chrome-for-testing'`; no Headless Shell download.
  Because Chrome auto-updates, golden stills record the Chrome version and are refreshed deliberately after a bump.
  **`renderMedia` always gets `colorSpace: 'bt709'`** (default JPEG capture yields yuvj420p/full-range/bt470bg). Render/Studio/web commands need an
  unsandboxed run (local port binding). pnpm 12 gates dependency build scripts: `esbuild` is denied (`allowBuilds`), its native binary works.
- 2026-11-30 (SP2, supersedes the SP1 browser choice above): **the renderer browser is Remotion's pinned Chrome Headless Shell**
  (`chromeMode: 'headless-shell'`, no `browserExecutable`; 140 MB download via `ideareel setup browser`, owner-approved). It renders the same heavy
  scene ~9x faster than the installed Chrome (134 fps vs 14.6 fps; a 3-minute video takes ~42 s per format instead of 6.2 min). The installed Google
  Chrome stays a documented fallback (`render.browserExecutable` = its path -> `chromeMode: 'chrome-for-testing'`), because new-headless capture has a
  fixed ~65 ms/frame floor and does not scale with tabs. Use Remotion's default concurrency (half the threads, capped at 8: 105 fps at 8 tabs).
  Scene complexity, resolution and image format barely move render time, so visual richness is not constrained by render speed. Goldens record the browser version.
- 2026-11-30: `ffmpeg -filters` flag columns differ by version (3 chars before ffmpeg 9, 2 chars in 9.0.2); `doctor` recognises filters
  by their `A->A` I/O signature instead of the flag column.

## M1 integration notes (2026-11-30)

M1 (hand-written storyboard to two MP4s) is done: `fixtures/golden/explainer-90s` (247 words, 6 scenes) goes `new` -> `voice` -> `compile` ->
`check` -> `render` and produces `golden-bill.16x9.mp4` (1920x1080) and `.9x16.mp4` (1080x1920): 86.2 s, 2585 frames, H.264 yuv420p bt709, AAC 48 kHz,
-14.0 LUFS, true peak -2.4 dBTP, A/V drift 0.00 frames, all 14 final-file gates pass (the `dev-voice` gate is bypassed with `--allow-dev-voice`
because the voice is macOS `say`). Both pictures render in about 20 s each (130 fps); the whole `render` command takes about 55 s. Editing one line
makes `voice` print `synthesized 1, cached 19`; recompiling is byte-identical; the second format needs no synthesis or compile.

What the two build agents changed relative to `docs/design/` (all accepted):

- **Compiler.** Across every shot or scene boundary the gap is at least hold-out + transition + hold-in, so an authored pause can be stretched
  (reported as the info diag `GAP_EXTENDED`); there is no "continuous cut" case, so every line sits inside exactly one shot. `ResolvedShot.contentFrom/contentTo`
  are the SPOKEN span `[first line start, last line end)`, not the non-overlap window (the renderer computes that from the transitions: `settledFrame`).
  `start`/`end` anchors resolve to `contentFrom` / `contentTo - 1`. A camera beat travels as `{ref: move id, target: focus}` (the beat schema has no move/focus
  fields). The final shot ends 30 frames after the last word. Ordinal items with no authored reveal get reveals spread over the speech, at least 6 frames
  apart (`src: 'spread'`). Caption cues come from a two-stage segmenter (hard breaks, then the fewest balanced cues that fit the format's lines x characters);
  adjacent cues may touch. Words of a line can overlap by one frame, so the active karaoke word is "the last word with `from <= frame`".
- **Audio.** The adaptive pre-limiter is iterative (up to 4 secant steps), because the single SP3 step left loudnorm in dynamic mode on a speech-like signal
  whose peaks are 16.8 dB above its loudness. The utterance cache key hashes the engine fingerprint, the voice's synthesis parameters (not `gainDb`), the clean
  display text, the spoken text, the seed and a processing version; one flat cache `<repo>/.ideareel/cache/pcm/<key>.f32 + .json`. `say` gets its text on stdin.
  VTT text is entity-escaped. `say` only works outside the Claude Code sandbox (inside it exits 0 with an empty file; the engine detects that and says so).
- **`AudioPlan.master`** stays `{lufs: -14, tp: -1.5}`: the delivered ceiling of the final file. The master WAV aims at -2.1 dBTP so the AAC file lands below it
  (measured -2.4 on the golden video); the audio package uses its own constants and does not read the plan field.
- **Renderer, known gaps.** `camera` beats (a camera move in the middle of a shot) are compiled but not drawn yet: only the shot's own camera move is
  (M5). The timeline has no viseme data beyond a stub (M4).
- **Chrome tile-seam noise.** About one render in a hundred of the SAME frame in a fresh browser differs from another by up to ~30 levels on the one-pixel
  lines where Chrome's 256 px raster tiles meet (columns/rows 254k + 1), with our code unchanged and an idle machine; more often while vitest runs.
  It is below visibility (PSNR about 83 dB; one frame, one pixel line) and survives JPEG + H.264. The purity test therefore ignores those lines and requires
  every other pixel to match exactly (and tests its own comparator). The earlier "byte-identical PNG" wording in the plan is relaxed accordingly.
- **CLI.** Stage commands refuse stale inputs by modification time (`facts.json` older than `storyboard.json`, `timeline.json` older than `facts.json`) and name the
  command to run. A development voice (`say`, `fake`) fails the `dev-voice` QA gate unless `--allow-dev-voice`; the real voice arrives in M3. `render` re-masters
  once with a lower limiter ceiling if the loudness or true-peak gate fails.
- **Golden fixture length.** 247 words give 86.2 s with `say` (3.4 words/s) and fake facts give 92 s; Kokoro is slower (about 2.7 words/s), so expect about 105 s and
  re-baseline the fixture and the compiler snapshot in M3.

## M2 notes (2026-12-01)

- **Planner** = deterministic core (briefs, word budgets, wire schemas generated from the catalog, digest, parsing, validators L5-L8, autofix, assembly, storyboard.md) + model layer
  (`LlmClient` live/replay/scripted/mock, cost cap, scoped repair, revise/restage/refit). Everything is tested offline; the live client is verified against the real SDK typings and a fake
  transport, NOT against the API. `@anthropic-ai/sdk` 1.14.0 is installed (owner approved). Verified from the docs: `output_config.format`, `output_config.effort`, 1h cache breakpoints before 5m,
  512-token minimum, fallback beta header, pricing.
- **Variety rules scale with the catalog**; the hand-written explainer golden (4 bullets scenes in a row, long single shots) predates them and is validated against an "era view" of the catalog.
  `fixtures/demo` is a planner-compliant sample that `--llm mock` plays back.
- **Web page** = pure router + thin node:http adapter; token cookie, Host/Origin checks, content-type for writes, real-path containment, command whitelist (argv only). Checked by hand: 401/403/302 with curl,
  and the page driving make (demo) -> review -> edit one line (voice synthesized 1, cached 18) -> render -> players.
- **Not done yet**: `doctor --llm/--schema`, `validate` with planner layers + storyboard.md, `preview`/Studio, the M1 audit workflow (stopped by the restart; resumable), first live run (needs the owner's key and go-ahead).

## M3 / M4 notes (2026-12-01)

- **Voice.** Kokoro-82M (Apache-2.0) runs in a Python worker (`python/voice-worker`, JSON lines) from a venv in `~/.ideareel/venv`; the model is read from a local folder (`~/.ideareel/models/Kokoro-82M`, kept in `voice.lock.json`) because
  Hugging Face downloads failed (403). MPS device, real-time factor about 0.036. Native token timestamps are mapped to the display words. Eight voices in `voices.yaml`; the owner chose `voice.narrator_f` (af_heart) as narrator.
  Chatterbox (MIT) was suggested as a possible second engine; deferred until the owner has heard Kokoro for a while.
- **Characters.** Stick figures drawn in code in the pencil-and-ink style of the owner's reference (`.ideareel/stick-figure/sample.jpg`, kept out of git). Decisions after owner review: legs about as long as the body; **no hair** (a swoosh of hair was drawn and
  rejected; both characters are bald), so the only variant axis is sunglasses; Sam wears sunglasses by default. The owner chose the names Alex (no sunglasses) and Sam (sunglasses).
- **Contracts/compiler.** Actor slots (`left`, `right`, `host`, `center`) are legal beat targets and camera focus; `checkStage` validates actors, cast variants and actor beats; `buildVisemes` replaces the viseme stub; `COMPILER_VERSION` is `compiler/2`; `visemeLeadFrames` defaults to 1.
- **Planner.** `PROMPT_VERSION` `ideareel-planner/3`; closed vocabularies for pose, expression, emote and look; a third few-shot (dialogue + reaction). Known gaps: `L5_NO_NARRATOR` still needs a narrator-role cast member; no validator makes `mixed` style require two characters.

## Short-video look (2026-12-01)

Prompted by the owner's reference short (a narrated 9:16 story with a visual gag every few seconds). Added: storyboard `meta.captions: "pop"` (big outlined words, three at a time, a spoken word tinted with the accent colour,
centred under the picture; portrait content grows downwards); camera moves `cam.push`, `cam.punch`, `cam.pan_left`, `cam.pan_right`; screen templates `tpl.chat`, `tpl.inbox`, `tpl.roster` (rows are the items
of the shot, written "Left | Right"). `fixtures/golden/short` is a test storyboard on the same premise as the reference, in our own words, for checking the pipeline only (not for publishing).
The planner's variety rules now see six camera moves, so the older goldens are validated against a two-camera view in tests; the digest token budget is 10000. Not done: office backgrounds, more characters (hair, clothes), more sound effects.

## Verification debt (claims the integrator flagged; each is owned by a spike)

| Claim | Owner |
|---|---|
| Remotion 4.0.547 works on Node 26.12 (not documented); Studio props editor with `z.custom`, `--props` hot reload, `@remotion/media` Audio from `staticFile` | SP1 |
| 5400-frame render time (only a trivial 68 fps title benchmark exists); node/memory budgets | SP2 |
| ffmpeg mix graph, `loudnorm` linear mode, raw f32 3-input graph, mux sync | SP3 |
| Structured-output complexity limits (no documented numbers found), fallbacks + structured outputs + streaming + adaptive thinking on `client.beta.messages`, cache reads, cost model ($1-1.5 per 90 s video is a model, not a measurement) | SP4 |
| Kokoro RTF, token->word timing offsets, `len(dur) = len(ps)+2`, CPU vs MPS determinism | SP5 |
| Latest-npm combination (TypeScript 7, vitest 5, React 19.3, pnpm 12 build-script gating) | M0 install test; fallback TypeScript 5.9 |
| Remotion license text | re-read in M0, dated note in `LICENSES.md` |
| `@remotion/transitions` presentations beyond fade/wipe/slide | M5 (verify against typings) |
| A Google Chrome app exists at `/Applications/Google Chrome.app` (the research assumed none) | SP1 decides pinned Headless Shell vs `browserExecutable` |

## Milestones

M0 scaffold + spikes -> M1 hand-written storyboard to two MP4s -> M2 Claude planner (`make`) -> M2b local web page ->
M3 Kokoro voice -> M4 stick-figure rig (owner reviews character sheet; done) -> M5 explainer breadth + audio beds (owner reviews gallery)
-> M6 Bolt + two-character cartoons -> M7 hardening, revise loop, docs. Details and acceptance numbers: `docs/design/`.

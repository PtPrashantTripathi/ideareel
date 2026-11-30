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
| LLM | `@anthropic-ai/sdk`, `claude-opus-5-5`, effort `high`, adaptive thinking (always on), streaming, structured outputs, prompt caching, `stop_reason` handling first. `claude-sonnet-5-5` is a config switch. Server-side fallbacks stay `off` until SP4 proves they work with structured outputs + streaming. |
| Voice | Kokoro-82M (Apache-2.0) in a Python 3.12 venv worker (`~/.ideareel/venv`, JSON lines over stdio) for native word/phoneme times; macOS `say` for dev/tests only (final renders refuse it). Config default is `say` until M3. |
| Audio | 48 kHz; music ducked by an envelope computed in Node; `amix normalize=0`; two-pass loudnorm to -14 LUFS, true peak <= -1.5; AAC 192k. This machine's ffmpeg has NO libass/freetype/drawtext -> Remotion draws captions; SRT/VTT + mov_text soft subs are also written. |
| Characters | Code-authored layered-SVG puppets (React): 2-bone IK arms, 9 mouth shapes (A-H + X), seeded idle. Juno (human-ish) + Bolt (robot mascot). Front view only in v1. |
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
- 2026-11-30: `ffmpeg -filters` flag columns differ by version (3 chars before ffmpeg 9, 2 chars in 9.0.2); `doctor` recognises filters
  by their `A->A` I/O signature instead of the flag column.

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
M3 Kokoro voice -> M4 Juno rig (owner reviews character sheet) -> M5 explainer breadth + audio beds (owner reviews gallery)
-> M6 Bolt + two-character cartoons -> M7 hardening, revise loop, docs. Details and acceptance numbers: `docs/design/`.

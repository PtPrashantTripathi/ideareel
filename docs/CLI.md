# CLI

```bash
pnpm ideareel <command> [options]       # Node runs the TypeScript directly; there is no build step
```

Every command that works on a video takes `-p, --project <slug|path>` (default: the most recently modified project) and `--json`
(machine-readable JSON-lines events on stdout instead of human text; the web page uses this).

## Making a video from an idea (M2)

| Command | What it does |
|---|---|
| `make "<idea>" [--seconds N] [--style S] [--formats F] [--engine E] [--slug S] [--llm live\|replay\|mock] [--model ID] [--max-cost USD] [--yes] [--render]` | The planner writes the script and scenes, then `voice`, `compile` and up to two length-fit rewrites; stops at the review gate (`storyboard.md`, event `review`). `--yes` only approves the spend confirmation (above `confirmAboveUsd`); `--render` continues through render |
| `plan "<idea>" [--stop-after script\|stage]` | Only the planning part: `storyboard.json`, `storyboard.md`, `report.json`, `llm.jsonl`, `script.json`, `brief.json` |
| `web [--port N] [--llm mode]` | The local page (127.0.0.1 only). Prints a private link containing a one-time key; the page runs the same CLI commands |

`--llm live` needs `ANTHROPIC_API_KEY` (from `.env`, loaded by the CLI at start-up, or the shell); every live answer is also recorded in `.ideareel/cache/llm/`, so an identical
request is free. `--llm replay` answers only from that cache. `--llm mock` plays back the built-in sample storyboard (`fixtures/demo`) with no key and no network: use it to try the
flow (the video is about the sample, not your idea; `IDEAREEL_LLM=mock` sets it for everything, including `web`). Exit codes: 3 model refusal, 4 length not fitted, 5 cost cap, 2 the
storyboard still has errors (it is written anyway: edit it, then run `voice`, `compile`, `render`).

## Voice, models and setup (M3)

| Command | What it does |
|---|---|
| `voice --samples [--engine kokoro]` | One sample WAV per catalog voice in `.ideareel/samples/`, to listen to before choosing (no project needed) |
| `setup voice [--yes] [--model-dir DIR]` | One-time Kokoro install: a Python venv in `~/.ideareel/venv` and the model in `~/.ideareel/models/Kokoro-82M` (about 1-2 GB, asks first). `--model-dir` uses a local clone instead of downloading; moving the folder and re-running re-points the lock |
| `models` | Lists the model names the `ANTHROPIC_API_KEY` is allowed to use (useful behind a gateway) |

Kokoro is the default voice engine (`ideareel.config.json` `voice.engine`); the narrator is `voice.narrator_f` (af_heart). Mastering starts at a true-peak ceiling of -0.8 dB and retries at -1.8.

## Short-video look

Set `"captions": "pop"` in the storyboard `meta` for big centred words instead of the bottom plate (9:16 shorts). New templates: `tpl.chat`, `tpl.inbox`, `tpl.roster` (rows written `"Name | text"` in the `items` slot). New camera moves: `cam.push`, `cam.punch`, `cam.pan_left`, `cam.pan_right`.
Try it: `pnpm ideareel new walter --from fixtures/golden/short/storyboard.json`, then `voice`, `compile`, `check`, `render`.

## Characters (M4)

Two original, bald, pencil-style stick figures (`char.alex`, `char.sam`) are drawn in code by `packages/renderer/src/engine/rig.ts` (joint-angle poses, 8 expressions, mouth shapes A-H/X driven
by the compiler's viseme tracks, a wobble that is a pure function of (actor, frame)). There are no files to download. A storyboard cast member names a `char` and a `variant`; a shot's
`layout.actors` puts them in slots and beats (`pose`, `expr`, `look`, `emote`) direct them. Templates: `tpl.host` (one character beside text), `tpl.dialogue_two` (two face each other, the speaker talks),
`tpl.reaction` (one large close-up). The planner may only pick poses, expressions and emotes from the catalog lists.

## Commands in M1 (hand-written storyboard to two MP4s)

| Command | What it does | Reads | Writes |
|---|---|---|---|
| `doctor` | Read-only environment checks (Node, pnpm, ffmpeg filters, Chrome, `say`, workspace links). Never installs or downloads | | |
| `new <slug> --from <storyboard.json>` | Create `videos/<yyyymmdd-slug>/` holding a copy of the storyboard | the file | `project.json`, `storyboard.json` |
| `validate` | Storyboard against the catalog, layers L1-L5 (schema, ids, anchors, slots, limits). Exit 2 on errors | `storyboard.json` | `report.json` |
| `voice [--engine say\|kokoro\|fake]` | Synthesize every line. One storyboard line = one cached utterance, so editing one line synthesizes exactly one. Prints `synthesized N, cached M` | `storyboard.json` | `facts.json`, `voice.json` |
| `compile` | The pure timeline compiler: line, shot and scene lengths from the audio, transitions, word-anchored beats, ducking, captions per format. Prints the fit report. Exit 4 if outside 60-180 s | `storyboard.json`, `facts.json` | `timeline.json`, `report.json` |
| `check [--formats both] [--no-contact-sheet]` | Render the settled frame of every shot in every format and fail on overflow, overlap, unknown targets or missing fonts. Exit 7 on any issue | `timeline.json` | `work/check/<format>/*.png`, contact sheets, `work/check/report.json` |
| `render [--formats both] [--draft] [--allow-dev-voice]` | Muted picture per format (Remotion), stems and the mastered audio (-14 LUFS), mux, SRT/VTT, `credits.txt`, then the final-file QA gates | `timeline.json` | `out/<name>.16x9.mp4`, `.9x16.mp4`, `.srt`, `.vtt`, `credits.txt`, `out/qa.*.json` |
| `qa [--formats both] [--allow-dev-voice]` | Run the final-file gates again on the videos in `out/`. Exit 7 when any gate fails | `out/*.mp4` | `out/qa.*.json` |
| `status` | Which stages exist and which are stale (a derived file older than its input) | | |
| `setup browser [--yes]` | Download Remotion's pinned Chrome Headless Shell (about 140 MB). Asks first | | `packages/renderer/node_modules/.remotion` |

Planned (later milestones): `plan [--revise|--restage|--refit]`, `preview`, `clean`, `review --vision`, `setup assets`, `assets build|verify-limits|licenses|gallery`, `doctor --llm|--schema`.

### Typical session

```bash
pnpm ideareel new golden --from fixtures/golden/explainer-90s/storyboard.json
pnpm ideareel voice  -p golden --engine say      # synthesized 31, cached 0
pnpm ideareel compile -p golden                  # ... 2700 frames = 90.0 s
pnpm ideareel check  -p golden                   # layout check in both formats
pnpm ideareel render -p golden --allow-dev-voice # both MP4s + QA gates
# edit one line in videos/<date>-golden/storyboard.json, then:
pnpm ideareel voice -p golden && pnpm ideareel compile -p golden && pnpm ideareel render -p golden
#   voice prints "synthesized 1, cached 30"
```

`render` refuses to run on a stale input (`facts.json` older than `storyboard.json`, or `timeline.json` older than `facts.json`) and says which
command to run. A development voice (macOS `say`, `fake`) fails the `dev-voice` gate unless `--allow-dev-voice` is given: those voices are for
drafts and tests, the real voice arrives in M3.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | ok |
| 1 | unexpected error |
| 2 | the storyboard needs attention (validation or compile errors) |
| 3 | the model refused (planner, M2) |
| 4 | the duration could not be fitted: outside 60-180 s |
| 5 | cost cap reached (planner, M2) |
| 6 | environment or a prerequisite is missing (no browser, no `facts.json`, Kokoro not set up, a stale input) |
| 7 | a QA or layout gate failed |
| 8 | approval required: a `setup` command needs an explicit yes (`--yes` when there is no terminal) |
| 130 | interrupted |

## Project directory

```
videos/<yyyymmdd-slug>/            (gitignored)
  project.json                     slug, creation time, where the storyboard came from
  storyboard.json                  THE editable file
  facts.json                       line id -> audio facts (cache key, pcm path, word times in samples)
  voice.json                       which engine produced facts.json (render uses it for the dev-voice gate)
  timeline.json                    the ResolvedTimeline: integer frames, final beat frames, per-format caption cues
  report.json                      latest validation / compile diagnostics
  work/                            audio stems and master, muted video, check stills, worker job files
  out/                             <name>.16x9.mp4 .9x16.mp4 .srt .vtt credits.txt qa.*.json
```

Caches live in the repository's `.ideareel/cache/` (never `$TMPDIR`), content-addressed and written atomically:
`pcm/<key>.f32 + .json` (one synthesized line), `bundle/<hash>/` (the Remotion bundle, rebuilt only when renderer sources change).

## Final-file QA gates

Run by `render` and `qa` on every MP4: duration (60-180 s; warn more than 15% off the ask, fail more than 25%), container and stream facts
(size, 30 fps, frame count equals the timeline, H.264 yuv420p bt709, AAC 48 kHz, faststart), loudness (-14 LUFS, fail more than 1 LU off),
true peak (fail above -1.0 dBTP; `render` re-masters once with a lower limiter ceiling first), audio/video sync within one frame, black frames
(more than 1 s fails), frozen frames (12 s or more fails), silence (more than 40% of the programme fails), captions parse, and the
development-voice gate.

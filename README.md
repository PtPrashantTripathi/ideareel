# ideareel

Type an idea, get a finished **60–180 second 2D animated video** in 16:9 and/or 9:16.
Claude writes the script and storyboard from a catalog of prebuilt things (characters, backgrounds,
props, scene templates, transitions, music and SFX); a deterministic pipeline turns that plus a free
local voice into video. Narrated explainers and character cartoons share one scene format.

> **Status: M1 (walking skeleton).** A hand-written storyboard already becomes two finished videos (16:9 and 9:16) with captions, a
> mastered audio track and QA gates. The Claude planner (`make "<idea>"`), the web page and the real voice are the next milestones;
> see `docs/DECISIONS.md` for the plan and `docs/SPIKES.md` for the measured numbers.

```
idea -> ask parser -> Claude script -> Claude per-scene staging -> validators/repair -> storyboard.json
     -> local TTS (Kokoro) -> timeline compiler -> timeline.json -> ffmpeg audio master
     -> Remotion render (per format, muted) -> ffmpeg mux -> QA gates + credits.txt
```

## Quickstart (will grow as milestones land)

```bash
pnpm install
pnpm ideareel doctor                       # read-only environment checks
pnpm ideareel setup browser                # one-time: Remotion's Chrome Headless Shell (~140 MB, asks first)
pnpm catalog:build                         # generate the procedural music/SFX the videos use
pnpm verify                                # catalog build, typecheck, lint, unit tests, size gate

# the golden example: a hand-written storyboard -> two MP4s (16:9 and 9:16) in about a minute
pnpm ideareel new demo --from fixtures/golden/explainer-90s/storyboard.json
pnpm ideareel voice  -p demo --engine say  # macOS voice for drafts; the real voice arrives in M3
pnpm ideareel compile -p demo
pnpm ideareel check  -p demo               # layout check of every shot in both formats (+ contact sheets)
pnpm ideareel render -p demo --allow-dev-voice
# -> videos/<date>-demo/out/demo.16x9.mp4, demo.9x16.mp4, .srt, .vtt, credits.txt
```

Every command is documented in `docs/CLI.md`. Edit `videos/<date>-demo/storyboard.json`, re-run `voice`, `compile`, `render`:
only the lines you changed are re-synthesized.

Planned: `pnpm ideareel make "how a bill becomes law" --seconds 90 --formats both` and `pnpm ideareel web`
(a small local page with a prompt box, progress, review and player).

Requirements: macOS on Apple Silicon, Node >= 24 (see `.nvmrc`), pnpm 12, ffmpeg. Later milestones add
Python 3.12 (Kokoro voice worker, `ideareel setup voice`) and an `ANTHROPIC_API_KEY` (`cp env.example .env`).

## Licenses

- Code: MIT (`LICENSE`). Original characters, backgrounds, props and procedural audio: CC0 1.0 (`LICENSE-ASSETS`).
- Third-party assets keep their own licenses; `THIRD_PARTY_LICENSES.md` is generated from the catalog.
- **Remotion** is source-available, not open source: it is free for individuals, non-profits and for-profit
  companies with up to 3 people; larger companies need a paid Company License. This repo only *depends on* Remotion
  through npm (it never vendors or redistributes it). Anyone running this project is responsible for complying with
  Remotion's terms. Re-read https://github.com/remotion-dev/remotion/blob/main/LICENSE.md before monetizing or
  sharing the repo, and note that Remotion 5 changes the terms. Last checked: see `docs/LICENSES.md`.
- Voices: Kokoro (Apache-2.0). macOS `say` audio is Apple-licensed and for development/tests only.
- Platforms may require disclosing synthetic or AI-generated media; check before uploading.

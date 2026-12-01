# ideareel

Type an idea, get a finished **60–180 second 2D animated video** in 16:9 and/or 9:16.
Claude writes the script and storyboard from a catalog of prebuilt things (characters, backgrounds,
props, scene templates, transitions, music and SFX); a deterministic pipeline turns that plus a free
local voice into video. Narrated explainers and character cartoons share one scene format.

> **Status: M2-M4 (planner, web page, natural voice, stick-figure characters).** A storyboard, hand-written or planned by Claude from an idea, becomes two finished videos (16:9 and 9:16)
> with captions, a mastered audio track and QA gates, from the CLI or the local page. The planner has run live against the owner's gateway (about $0.14-0.39 per video). The voice is
> Kokoro (local, free). Two bald pencil-style stick-figure characters act in `tpl.host`, `tpl.dialogue_two` and `tpl.reaction` scenes (`fixtures/golden/cartoon`).
> See `docs/DECISIONS.md` for the plan and `docs/SPIKES.md` for the measured numbers.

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
pnpm ideareel voice  -p demo --engine say  # macOS voice for drafts (Kokoro is the default engine once `setup voice` has run)
pnpm ideareel compile -p demo
pnpm ideareel check  -p demo               # layout check of every shot in both formats (+ contact sheets)
pnpm ideareel render -p demo --allow-dev-voice
# -> videos/<date>-demo/out/demo.16x9.mp4, demo.9x16.mp4, .srt, .vtt, credits.txt
```

Every command is documented in `docs/CLI.md`. Edit `videos/<date>-demo/storyboard.json`, re-run `voice`, `compile`, `render`:
only the lines you changed are re-synthesized.

From an idea (needs `ANTHROPIC_API_KEY` in `.env`: `cp env.example .env`, then add your key; or add `--llm mock` to try the flow without a key):

```bash
pnpm ideareel make "how a bill becomes law" --seconds 90 --engine say      # script, scenes, voice, timeline; stops for review
pnpm ideareel render -p how-a-bill-becomes-law --allow-dev-voice           # the two MP4s
pnpm ideareel web                                                          # the same thing as a small local page (prints a private link)
```

A character cartoon: `pnpm ideareel new cartoon --from fixtures/golden/cartoon/storyboard.json`, then `voice`, `compile`, `check`, `render` as above.
Listen to every voice first with `pnpm ideareel voice --samples --engine kokoro`; the pencil character sheet is `node tools/character-sheet.ts` (writes `.ideareel/character-sheet.svg`).

Requirements: macOS on Apple Silicon, Node >= 24 (see `.nvmrc`), pnpm 12, ffmpeg, Python 3.12 for the Kokoro voice (`pnpm ideareel setup voice`, optionally
`--model-dir <local Kokoro-82M clone>`), and an `ANTHROPIC_API_KEY` (`cp env.example .env`) for `make`.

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

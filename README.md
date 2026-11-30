# ideareel

Type an idea, get a finished **60–180 second 2D animated video** in 16:9 and/or 9:16.
Claude writes the script and storyboard from a catalog of prebuilt things (characters, backgrounds,
props, scene templates, transitions, music and SFX); a deterministic pipeline turns that plus a free
local voice into video. Narrated explainers and character cartoons share one scene format.

> **Status: M0 (scaffold + de-risk spikes).** The pipeline is not built yet; see `docs/SPIKES.md` for
> spike results and the milestone plan in `docs/DECISIONS.md`.

```
idea -> ask parser -> Claude script -> Claude per-scene staging -> validators/repair -> storyboard.json
     -> local TTS (Kokoro) -> timeline compiler -> timeline.json -> ffmpeg audio master
     -> Remotion render (per format, muted) -> ffmpeg mux -> QA gates + credits.txt
```

## Quickstart (will grow as milestones land)

```bash
pnpm install
pnpm ideareel doctor        # read-only environment checks
pnpm verify                 # catalog build, typecheck, lint, unit tests, size gate
```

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

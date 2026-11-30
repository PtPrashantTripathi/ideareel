# Design source material

Exported on 2026-11-30 from the research and design workflows that produced the approved plan. Read these before
changing architecture; `../DECISIONS.md` is the short, current list of settled decisions.

Reading order:

1. `04-integration.md` - the integrator's reconciliation: contract conflicts and how each was resolved, final contracts,
   repo layout, CLI, QA gates, milestone plan with verification commands. **Authoritative where it disagrees with 01-03.**
2. `01-planner-storyboard.md` - Specialist A: storyboard schema, Claude planner stages, prompts, validators, repair, cost.
3. `02-audio-timeline.md` - Specialist B: TTS adapter and Python worker protocol, timing and visemes, timeline compiler, mix and master.
4. `03-renderer-catalog-characters.md` - Specialist C: Remotion interpreter, template families, character rig (Juno, Bolt), catalog, style, performance.
5. `research-*.md` - the evidence: render engines, voice/audio stack, prior art + assets + schema patterns (with sources and "unverified" lists).

Caveats:

- Specialist docs (01-03) were written in parallel before reconciliation; where a field name or id differs from
  `04-integration.md`, `04-integration.md` wins (for example one `Line.text` instead of `text` + `spoken`, inline `{#aN}` anchors,
  C's template ids).
- Numbers marked estimated or unverified (cost per video, render speed, Kokoro timing) are hypotheses owned by the spikes in `../SPIKES.md`.
- `../../tools/export-design.sh` records how these files were generated from Claude Code's workflow journals.

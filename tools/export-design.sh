#!/usr/bin/env bash
# One-off export of the 2026-11-30 research + design workflow results into docs/design/*.md.
# The sources are Claude Code's workflow journals (kept under ~/.claude, outside this repo). This script is
# provenance for how docs/design/ was produced, not part of the build; re-run it only if you still have the journals.
set -euo pipefail

BASE="${CLAUDE_PROJECT_DIR:-$HOME/.claude/projects/-Users-ptripathi--personal-hobby/489604c4-811c-49ce-886c-1356f7d2cb4f/subagents/workflows}"
RESEARCH="$BASE/wf_0e87afba-746/journal.jsonl"
DESIGN="$BASE/wf_37914005-bc5/journal.jsonl"
OUT="${1:-docs/design}"
mkdir -p "$OUT"

# ---------------------------------------------------------------- specialist specs (planner / audio / renderer)
read -r -d '' SPEC_MD <<'JQ' || true
def bullets: (. // []) | map("- " + .) | join("\n");
"# " + .area + "\n\n> Exported verbatim from the 2026-11-30 design pass (specialist output BEFORE integrator reconciliation; docs/DECISIONS.md and 04-integration.md record what changed).\n\n## Summary\n\n" + .summary +
"\n\n## Decisions\n\n" + ([.decisions[] | "### " + .decision + "\n- **Choice:** " + .choice + "\n- **Why:** " + .rationale + (if .rejected then "\n- **Rejected:** " + .rejected else "" end)] | join("\n\n")) +
"\n\n## Contracts\n\n" + .contracts +
"\n\n## Design\n\n" + .design +
"\n\n## Algorithms\n\n" + .algorithms +
"\n\n## Files and packages\n\n" + (.filesAndPackages | bullets) +
"\n\n## Testing\n\n" + (.testing | bullets) +
"\n\n## Milestone slices\n\n" + ([.milestoneSlices[] | "### " + .milestone + "\n\nWork:\n" + (.work | bullets) + "\n\nAcceptance:\n" + (.acceptance | bullets)] | join("\n\n")) +
"\n\n## Spikes\n\n" + ([.spikes[] | "### " + .question + "\n- **How:** " + .how + "\n- **Pass:** " + .passCriteria + "\n- **If it fails:** " + .fallbackIfFail] | join("\n\n")) +
"\n\n## Risks\n\n" + ([.risks[] | "- [" + (.severity // "?") + "] " + .risk + " - " + .mitigation] | join("\n")) +
"\n\n## Interface requests to other areas\n\n" + (.interfaceRequestsToOtherAreas | bullets) +
"\n\n## Open questions for the owner\n\n" + (.openQuestionsForUser | bullets) + "\n"
JQ

spec() { jq -r --arg id "$1" "select(.type==\"result\" and .agentId==\$id) | .result | $SPEC_MD" "$DESIGN" > "$OUT/$2"; }
spec a3662bd3018694676 01-planner-storyboard.md
spec a42a613f739d56be6 02-audio-timeline.md
spec afd575ef3f3b814cd 03-renderer-catalog-characters.md

# ---------------------------------------------------------------- integrator
read -r -d '' FINAL_MD <<'JQ' || true
def bullets: (. // []) | map("- " + .) | join("\n");
"# Integration: reconciled architecture, repo layout, CLI, QA, milestones\n\n> Exported from the integrator's output of the 2026-11-30 design pass. This is the authoritative reconciliation of the three specialist specs.\n\n## Architecture summary\n\n" + .architectureSummary +
"\n\n## Contract conflicts and decisions\n\n" + ([.contractConflicts[] | "### " + .topic + "\n- **Positions:** " + (.positions // "-") + "\n- **Decision:** " + .decision + "\n- **Why:** " + .why] | join("\n\n")) +
"\n\n## Final contracts\n\n```text\n" + .contractsFinal + "\n```" +
"\n\n## Repo layout\n\n```text\n" + .repoLayout + "\n```" +
"\n\n## Pipeline and CLI\n\n" + .pipelineAndCli +
"\n\n## QA and testing\n\n" + .qaAndTesting +
"\n\n## Compliance and hygiene\n\n" + .complianceAndHygiene +
"\n\n## Docs plan\n\n" + (.docsPlan | bullets) +
"\n\n## Milestones\n\n" + ([.milestones[] | "### " + .id + " - " + .title + "\n\nDeliverables:\n" + (.deliverables | bullets) + "\n\nAcceptance:\n" + (.acceptance | bullets) + "\n\nVerification:\n" + (.verification | map("- `" + . + "`") | join("\n"))] | join("\n\n")) +
"\n\n## First implementation session\n\n" + .firstSessionScope +
"\n\n## Approvals needed from the owner\n\n" + (.approvalsNeededFromUser | bullets) +
"\n\n## Claims to distrust (verification debt)\n\n" + (.claimsToDistrust | bullets) +
"\n\n## Gaps found\n\n" + (.gaps | bullets) +
"\n\n## Deferred out of v1\n\n" + (.overScopeToDefer | bullets) +
"\n\n## Risks\n\n" + ([.risks[] | "- [" + (.severity // "?") + "] " + .risk + " - " + .mitigation] | join("\n")) +
"\n\n## Decisions for the owner\n\n" + ([.decisionsForUser[] | "- **" + .question + "**\n  - Options: " + (.options | join(" | ")) + "\n  - Recommendation: " + .recommendation + "\n  - Why: " + .why] | join("\n")) + "\n"
JQ
jq -r --arg id a83b0bb4e41675732 "select(.type==\"result\" and .agentId==\$id) | .result | $FINAL_MD" "$DESIGN" > "$OUT/04-integration.md"

# ---------------------------------------------------------------- research (three reports)
read -r -d '' ENGINES_MD <<'JQ' || true
def bullets: (. // []) | map("- " + .) | join("\n");
def field($k): if .[$k] then "- **" + $k + ":** " + (.[$k] | tostring) else empty end;
"# Research: render engines\n\n> Exported from the 2026-11-30 research pass (web research by an agent; claims are as verified as the cited sources, see the unverified list).\n\n## Recommendation\n\n- **Primary:** " + .recommendation.primary + "\n- **Fallback:** " + .recommendation.fallback + "\n- **Rationale:** " + .recommendation.rationale + "\n- **License caveats:** " + .recommendation.licenseCaveats +
"\n\n### API notes\n\n" + (.recommendation.apiNotes | bullets) + "\n\n### Gotchas\n\n" + (.recommendation.gotchas | bullets) +
"\n\n## Candidates\n\n" + ([.engines[] | "### " + .name + " (fit score " + (.score | tostring) + "/10)\n" + ([field("license"), field("hobbyVerdict"), field("maintenance"), field("renderApproach"), field("characterRigSupport"), field("textVectorLayout"), field("audioSync"), field("previewDx"), field("multiFormatSupport"), field("renderSpeedAppleSilicon"), field("installMacArm64"), field("llmCodegenFit"), field("scoreReason")] | join("\n")) + "\n- **Strengths:**\n" + (.strengths | map("  - " + .) | join("\n")) + "\n- **Weaknesses:**\n" + (.weaknesses | map("  - " + .) | join("\n")) + "\n- **Sources:** " + ((.sources // []) | join(", "))] | join("\n\n")) +
"\n\n## Unverified\n\n" + (.unverified | bullets) + "\n"
JQ
jq -r --arg id a7a23dee93aa0fb14 "select(.type==\"result\" and .agentId==\$id) | .result | $ENGINES_MD" "$RESEARCH" > "$OUT/research-render-engines.md"

read -r -d '' AUDIO_MD <<'JQ' || true
def bullets: (. // []) | map("- " + .) | join("\n");
def field($k): if .[$k] then "- **" + $k + ":** " + (.[$k] | tostring) else empty end;
def opts: map("### " + .name + "\n- **License:** " + .license + "\n- **Summary:** " + .summary + (if .install then "\n- **Install:** " + .install else "" end) + "\n- **Verdict:** " + .verdict + "\n- **Sources:** " + ((.sources // []) | join(", "))) | join("\n\n");
"# Research: free local voice and audio stack\n\n> Exported from the 2026-11-30 research pass.\n\n## Recommended defaults\n\n- **TTS default:** " + .recommended.ttsDefault + "\n- **TTS fallback:** " + .recommended.ttsFallback + "\n- **Zero-install dev:** " + .recommended.ttsZeroInstallDev + "\n- **Alignment:** " + .recommended.alignment + "\n- **Lip-sync:** " + .recommended.lipSync + "\n- **Music/SFX:** " + .recommended.musicSfxStrategy + "\n- **Mix:** " + .recommended.mixRecipe + "\n\n### First-run downloads\n\n" + (.recommended.firstRunDownloads | bullets) +
"\n\n## Mixing recipe\n\n" + .mixingRecipe + "\n\n## Captions\n\n" + .captions + "\n\n## Pipeline hygiene\n\n" + (.pipelineHygiene | bullets) + "\n\n## Gotchas\n\n" + (.gotchas | bullets) +
"\n\n## Text-to-speech candidates\n\n" + ([.tts[] | "### " + .name + "\n" + ([field("codeLicense"), field("weightsLicense"), field("outputUseTerms"), field("quality"), field("speedAppleSilicon"), field("install"), field("modelSizeAndCache"), field("voices"), field("languages"), field("controls"), field("timestamps"), field("longForm"), field("verdict")] | join("\n")) + "\n- **Sources:** " + ((.sources // []) | join(", "))] | join("\n\n")) +
"\n\n## Alignment options\n\n" + (.alignment | opts) + "\n\n## Lip-sync options\n\n" + (.lipSync | opts) + "\n\n## Music and SFX options\n\n" + (.musicSfx | opts) + "\n\n## Unverified\n\n" + (.unverified | bullets) + "\n"
JQ
jq -r --arg id a8bb89a78d47b8c03 "select(.type==\"result\" and .agentId==\$id) | .result | $AUDIO_MD" "$RESEARCH" > "$OUT/research-voice-audio.md"

read -r -d '' PRIOR_MD <<'JQ' || true
def bullets: (. // []) | map("- " + .) | join("\n");
"# Research: prior art, catalog and assets, schema patterns\n\n> Exported from the 2026-11-30 research pass.\n\n## Catalog taxonomy\n\n" + .catalogTaxonomy + "\n\n## Character rig design\n\n" + .rigDesign + "\n\n## Starter catalog\n\n" + .starterCatalog + "\n\n## Manifest fields\n\n" + (.manifestFields | bullets) +
"\n\n## Proposed IR (research version; superseded by 04-integration.md)\n\n" + .proposedIR + "\n\n## Responsive staging\n\n" + .responsiveStaging + "\n\n## Prompting lessons\n\n" + (.promptingLessons | bullets) + "\n\n## Style tokens checklist\n\n" + (.styleTokensChecklist | bullets) +
"\n\n## Asset sources and licenses\n\n" + ([.assetSources[] | "- **" + .name + "** [" + .kind + "] license: " + .license + "; redistributable in repo: " + .redistributableInRepo + "; attribution: " + (.attribution // "-") + "; " + .url + (if .notes then " - " + .notes else "" end)] | join("\n")) +
"\n\n## Prior art\n\n" + ([.priorArt[] | "### " + .name + " (" + (.license // "license unverified") + ")\n- " + .url + "\n- " + .whatItDoes + "\n- **Architecture:** " + (.architecture // "-") + "\n- **Lessons:** " + ((.lessons // []) | join(" | ")) + "\n- **Pitfalls:** " + ((.pitfalls // []) | join(" | "))] | join("\n\n")) +
"\n\n## Schema patterns\n\n" + ([.schemaPatterns[] | "- **" + .name + "** " + (.url // "") + ": " + (.takeaways | join(" | "))] | join("\n")) +
"\n\n## Risks\n\n" + (.risks | bullets) + "\n\n## Unverified\n\n" + (.unverified | bullets) + "\n"
JQ
jq -r --arg id a701c0defb807bc32 "select(.type==\"result\" and .agentId==\$id) | .result | $PRIOR_MD" "$RESEARCH" > "$OUT/research-prior-art-assets.md"

echo "exported to $OUT:"
ls -la "$OUT"

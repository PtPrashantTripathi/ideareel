// @ideareel/planner core: the deterministic half of the planner (docs/design/m2-interfaces.md section 2). Briefs and word budgets,
// wire schemas and the catalog digest generated from the catalog, parsing and validating model output, deterministic repairs,
// storyboard assembly and storyboard.md. No LLM, no network, no Anthropic SDK, no environment access anywhere below this file.
export type {
  ActorWire,
  BeatWire,
  Brief,
  Calibration,
  HoldMs,
  IdKind,
  IdPath,
  ItemWire,
  LayoutWire,
  PauseMs,
  PlannerDiag,
  PlannerSchemas,
  PropWire,
  Provenance,
  SceneBodyWire,
  SceneContext,
  ScriptSceneWire,
  ScriptWire,
  ShotWire,
  SlotLimit,
  StyleName,
  TemplateSpec,
  ToneName,
  Vocab,
  WireLine,
  WordBudget,
} from './types.ts';

// brief
export { parseAsk, wordBudget } from './brief.ts';
export type { AskInput } from './brief.ts';

// schemas, digest, lint
export { buildPlannerSchemas } from './schemas.ts';
export { DEFAULT_LINT_LIMITS, lintSchema } from './lint.ts';
export type { LintLimits, LintStats } from './lint.ts';
export { buildDigest } from './digest.ts';
export { buildTemplateSpecs, buildVocab, catalogFacts, compressTargets, templateSpecOf } from './vocab.ts';

// parsing model output
export { parseSceneJson, parseScriptJson } from './parse.ts';

// validation
export { validatePlan, validateSceneBody, validateScript } from './validate.ts';
export { FINDING_CODES, layerOf } from './codes.ts';
export type { FindingCode } from './codes.ts';
export { formatRepairErrors } from './repair-format.ts';

// deterministic repairs, assembly, rendering
export { autofixScene, autofixScript } from './autofix.ts';
export { assembleStoryboard, calibrationFromFit, sceneContextFor, sceneHash, storyboardToWire } from './assemble.ts';
export { renderAnchoredLine, renderStoryboardMarkdown } from './markdown.ts';

export * from './constants.ts';
export { estimateTokens } from './util.ts';

// @ideareel/planner - turns an idea into a storyboard. The deterministic core (briefs and word budgets, wire schemas and the catalog
// digest generated from the catalog, parsing and validating model output, autofix, assembly, storyboard.md) lives in ./core and has no
// model access. Everything that talks to a model goes through the LlmClient seam (live, replay and scripted implementations), so the
// whole pipeline is testable offline. This is the only package allowed to import @anthropic-ai/sdk, and it does so lazily (llm/live.ts).
export const PACKAGE_NAME = '@ideareel/planner' as const;

export * from './core/index.ts';

// the planner
export { plan } from './plan.ts';
export { restage, revise } from './revise.ts';
export type { RestageOptions, ReviseOptions } from './revise.ts';
export { decideFit, refit } from './fit.ts';
export type { FitDecision, FitEdit, FitScene } from './fit.ts';
export type { PlanEvent, PlanOptions, PlanResult, PlanStatus } from './types.ts';
export { PROMPT_VERSION } from './prompts/version.ts';

// the model seam
export type { CacheTtl, LlmBlock, LlmClient, LlmEffort, LlmRequest, LlmResponse, LlmStage, LlmStopReason, LlmUsage } from './llm/client.ts';
export { CostCapError, PlanFailedError, RefusalError } from './llm/errors.ts';
export { PRICING, PRICING_CHECKED_ON, estimateCostUsd } from './llm/pricing.ts';
export { CostTracker } from './llm/usage.ts';
export { ReplayMissError, createReplayClient } from './llm/replay.ts';
export type { ReplayClientOptions } from './llm/replay.ts';
export { createScriptedClient } from './llm/scripted.ts';
export type { ScriptedCall, ScriptedClient, ScriptedHandler, ScriptedReply } from './llm/scripted.ts';
export { createStoryboardMock } from './llm/mock.ts';
export { createLiveClient } from './llm/live.ts';
export type { LiveClientOptions } from './llm/live.ts';

// project files
export { LlmLog, projectFiles, readStoryboard } from './store/index.ts';
export type { LlmLogRow, PlanReport, ProjectFiles } from './store/index.ts';

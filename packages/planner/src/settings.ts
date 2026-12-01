// Fixed behaviour of the planner's LLM stages (docs/design/01 sections 7 and algorithm E). Not user configuration: changing any of
// these changes cost or cache behaviour, so they live in one place.

/** max_tokens per route (thinking counts against it). A truncated answer is retried once with double the limit. */
export const MAX_TOKENS = { script: 32_000, stage: 24_000 } as const;

/** Model calls the script stage makes at most: the first answer and one re-call with the error list. */
export const MAX_SCRIPT_ATTEMPTS = 2;

/** FIX calls per scene at most (attempt 2 carries the errors that remain after attempt 1). */
export const MAX_SCENE_ATTEMPTS = 2;

/** Global validate-and-repair passes; after the last one the remaining variety findings become warnings. */
export const MAX_REPAIR_PASSES = 2;

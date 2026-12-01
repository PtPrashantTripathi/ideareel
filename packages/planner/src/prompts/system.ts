import type { PlannerSchemas } from '../core/index.ts';
import type { LlmBlock } from '../llm/client.ts';
import { renderFewShots } from './fewshot.ts';
import { SCRIPT_SYSTEM_RULES, STAGE_SYSTEM_RULES } from './rules.ts';

// The system prompt of each route, as cache-marked blocks (docs/design/01 "Caching layout"):
//   block 0  the rules (+ the few-shot examples for staging), 1 h   -> breakpoint 1, never changes between catalogs;
//   block 1  the catalog digest, 1 h                                 -> breakpoint 2, a catalog change rewrites only this one.
// Breakpoint 3 (5 min) is the end of the run context in the user message. The script call has its own route (its own output schema
// and the LIGHT digest), so it has its own prefix. Both blocks are static: no timestamps, ids or run data.

/** System blocks of the script call: the rules and the light digest (templates, backgrounds, voices, moods, transitions). */
export function scriptSystemBlocks(schemas: PlannerSchemas): LlmBlock[] {
  return [
    { text: SCRIPT_SYSTEM_RULES, cache: '1h' },
    { text: schemas.digest.light, cache: '1h' },
  ];
}

/** System blocks of every staging call (STAGE, REWRITE, FIX): the rules, two examples and the full digest. */
export function stageSystemBlocks(schemas: PlannerSchemas): LlmBlock[] {
  return [
    { text: `${STAGE_SYSTEM_RULES}\n\n${renderFewShots()}`, cache: '1h' },
    { text: schemas.digest.full, cache: '1h' },
  ];
}

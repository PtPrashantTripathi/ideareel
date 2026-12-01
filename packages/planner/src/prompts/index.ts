// Prompts: the frozen system text, two few-shot scene examples and the user-message builders.
export { PROMPT_VERSION } from './version.ts';
export { SCRIPT_SYSTEM_RULES, STAGE_SYSTEM_RULES } from './rules.ts';
export { FEW_SHOTS, renderFewShots } from './fewshot.ts';
export type { FewShot } from './fewshot.ts';
export { scriptSystemBlocks, stageSystemBlocks } from './system.ts';
export { buildRunContext, buildSceneTask, buildScriptFixTask, buildScriptTask, formatLine } from './messages.ts';
export type { Neighbour, SceneFacts, SceneTask, ScriptFixInput } from './messages.ts';

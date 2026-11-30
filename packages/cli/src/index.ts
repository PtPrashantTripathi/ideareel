// @ideareel/cli - the only package that may read process.env and the only one allowed to import every other package.
export { ConfigSchema, deepMerge, loadConfig, repoRootFrom } from './config.ts';
export type { Config } from './config.ts';
export { defaultRunner, formatChecks, parseFfmpegNames, parseSayVoices, runDoctor } from './doctor.ts';
export type { Check, CheckStatus, RunResult, Runner } from './doctor.ts';

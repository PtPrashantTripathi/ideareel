import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

// Configuration precedence (highest first): CLI flag > IDEAREEL_* env > project ideareel.config.json
// > ~/.ideareel/config.json > built-in defaults. M0 implements the file + env layers; flags arrive with the commands.
// Secrets are NOT configuration: ANTHROPIC_API_KEY comes from the shell or .env and is never stored here or logged.

export const ConfigSchema = z.object({
  llm: z.object({
    model: z.string().min(1),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']),
    maxCostUsd: z.number().positive(),
    confirmAboveUsd: z.number().nonnegative(),
    concurrency: z.number().int().min(1).max(8),
    /** "off" until spike SP4 proves server-side fallbacks work with structured outputs + streaming. */
    fallbacks: z.enum(['off', 'default']),
  }),
  voice: z.object({
    engine: z.enum(['kokoro', 'say']),
    device: z.enum(['auto', 'cpu', 'mps']),
  }),
  render: z.object({
    final: z.object({
      crf: z.number().int().min(0).max(51),
      preset: z.string().min(1),
      imageFormat: z.enum(['jpeg', 'png']),
      jpegQuality: z.number().int().min(1).max(100),
    }),
    draft: z.object({
      scale: z.number().min(0.1).max(1),
      hardwareAcceleration: z.enum(['disable', 'if-possible', 'required']),
      videoBitrate: z.string().min(1),
    }),
    concurrency: z.union([z.literal('auto'), z.number().int().min(1)]),
    browserExecutable: z.string().min(1).nullable(),
  }),
  captions: z.object({
    burnIn: z.boolean(),
    style: z.enum(['plate', 'outline', 'karaoke']),
    softSubs: z.boolean(),
  }),
  duration: z
    .object({
      minS: z.number().positive(),
      maxS: z.number().positive(),
      defaultS: z.number().positive(),
      tolerance: z.number().min(0).max(1),
    })
    .refine((d) => d.minS < d.maxS && d.defaultS >= d.minS && d.defaultS <= d.maxS, {
      message: 'duration must satisfy minS < maxS and minS <= defaultS <= maxS',
    }),
});

export type Config = z.infer<typeof ConfigSchema>;

/** Repo root, derived from this file's location (packages/cli/src/config.ts -> three levels up). */
export function repoRootFrom(metaUrl: string = import.meta.url): string {
  return path.resolve(path.dirname(fileURLToPath(metaUrl)), '..', '..', '..');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Deep-merge plain objects; arrays and scalars in `override` replace; `undefined` is skipped. */
export function deepMerge<T>(base: T, override: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return (override === undefined ? base : override) as T;
  }
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    out[key] = key in out ? deepMerge(out[key], value) : value;
  }
  return out as T;
}

export interface LoadedConfig {
  config: Config;
  /** Files and env overrides that contributed, lowest precedence first. */
  sources: string[];
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function loadConfig(opts: { root: string; home?: string; env?: NodeJS.ProcessEnv }): LoadedConfig {
  const { root } = opts;
  const home = opts.home ?? homedir();
  const env = opts.env ?? process.env;
  const sources: string[] = [];

  const projectFile = path.join(root, 'ideareel.config.json');
  if (!existsSync(projectFile)) throw new Error(`missing ${projectFile}`);
  let merged: unknown = readJson(projectFile);
  sources.push(projectFile);

  // ~/.ideareel/config.json is a user-level override of the project defaults.
  const userFile = path.join(home, '.ideareel', 'config.json');
  if (existsSync(userFile)) {
    merged = deepMerge(merged, readJson(userFile));
    sources.push(userFile);
  }

  const envOverride: Record<string, unknown> = {};
  if (env.IDEAREEL_MODEL) {
    envOverride.llm = { ...(isPlainObject(envOverride.llm) ? envOverride.llm : {}), model: env.IDEAREEL_MODEL };
    sources.push('env:IDEAREEL_MODEL');
  }
  if (env.IDEAREEL_MAX_COST) {
    const cost = Number(env.IDEAREEL_MAX_COST);
    if (!Number.isFinite(cost) || cost <= 0) throw new Error('IDEAREEL_MAX_COST must be a positive number');
    envOverride.llm = { ...(isPlainObject(envOverride.llm) ? envOverride.llm : {}), maxCostUsd: cost };
    sources.push('env:IDEAREEL_MAX_COST');
  }
  merged = deepMerge(merged, envOverride);

  const parsed = ConfigSchema.safeParse(merged);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    throw new Error(`invalid configuration: ${issues}`);
  }
  return { config: parsed.data, sources };
}

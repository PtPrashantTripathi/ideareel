import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { StoryboardSchema, type Storyboard } from '@ideareel/contracts';
import type { Brief, PlannerDiag, ScriptWire } from '../core/index.ts';
import type { PlanStatus } from '../types.ts';
import { writeFileAtomic, writeJsonAtomic } from './files.ts';

// The planner's files in a project directory (videos/<slug>/), docs/design/m2-interfaces.md "Persisted files per project".
// storyboard.json is the ONE hand-editable artifact; brief.json, script.json, storyboard.md and report.json are derived and
// rewritten by the planner; llm.jsonl is the append-only call log (store/llm-log.ts). Every write is atomic (temp + rename).

export interface ProjectFiles {
  dir: string;
  brief: string;
  script: string;
  storyboard: string;
  markdown: string;
  report: string;
  llmLog: string;
}

export function projectFiles(dir: string): ProjectFiles {
  return {
    dir,
    brief: path.join(dir, 'brief.json'),
    script: path.join(dir, 'script.json'),
    storyboard: path.join(dir, 'storyboard.json'),
    markdown: path.join(dir, 'storyboard.md'),
    report: path.join(dir, 'report.json'),
    llmLog: path.join(dir, 'llm.jsonl'),
  };
}

/** report.json written by the planner: what ran, how it ended and every finding that remains. */
export interface PlanReport {
  stage: 'plan' | 'revise' | 'restage' | 'fit';
  status: PlanStatus;
  diags: PlannerDiag[];
  costUsd: number;
  calls: number;
}

export const writeBrief = (files: ProjectFiles, brief: Brief): void => writeJsonAtomic(files.brief, brief);
export const writeScript = (files: ProjectFiles, script: ScriptWire): void => writeJsonAtomic(files.script, script);
export const writeStoryboard = (files: ProjectFiles, storyboard: Storyboard): void => writeJsonAtomic(files.storyboard, storyboard);
export const writeMarkdown = (files: ProjectFiles, markdown: string): void => writeFileAtomic(files.markdown, markdown.endsWith('\n') ? markdown : `${markdown}\n`);
export const writeReport = (files: ProjectFiles, report: PlanReport): void => writeJsonAtomic(files.report, report);

/** Read and structurally validate the project's storyboard.json, with a message that says what to do when it is missing or broken. */
export function readStoryboard(files: ProjectFiles): Storyboard {
  if (!existsSync(files.storyboard)) throw new Error(`no storyboard at ${files.storyboard}: run the plan first`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(files.storyboard, 'utf8'));
  } catch (error) {
    throw new Error(`${files.storyboard} is not valid JSON (${(error as Error).message}); fix the file or run the plan again`);
  }
  const parsed = StoryboardSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(`${files.storyboard} is not a storyboard: ${first?.path.join('.') || '(root)'}: ${first?.message ?? 'invalid'}. Fix the file (ideareel validate lists every problem).`);
  }
  return parsed.data;
}

/** script.json as the planner last wrote it, or null when there is none (or it is unreadable: it is derived data, never an error). */
export function readScript(files: ProjectFiles): ScriptWire | null {
  if (!existsSync(files.script)) return null;
  try {
    return JSON.parse(readFileSync(files.script, 'utf8')) as ScriptWire;
  } catch {
    return null;
  }
}

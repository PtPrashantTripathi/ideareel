import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { hasErrors, validateStoryboard } from '@ideareel/contracts/validate';
import type { Storyboard } from '@ideareel/contracts';
import { formatDiags, type Context } from '../context.ts';
import { createProject, readJson, resolveProject, writeJsonAtomic, type ProjectPaths } from '../project.ts';

// Commands that only touch project files and the catalog: new, validate, status.

export function runNew(ctx: Context, slug: string, from: string): ProjectPaths {
  if (!existsSync(from)) throw new Error(`storyboard file not found: ${from}`);
  const project = createProject(ctx.repoRoot, slug, from);
  ctx.say(`created ${path.relative(ctx.repoRoot, project.root)} from ${from}`);
  ctx.event({ event: 'created', project: project.root });
  return project;
}

export interface ValidateOutcome {
  ok: boolean;
  errors: number;
  warnings: number;
}

/** L1-L5 validation of storyboard.json. Writes report.json. Exit code 2 (via the caller) when errors remain. */
export function runValidate(ctx: Context, project: ProjectPaths): ValidateOutcome {
  const raw = readJson<unknown>(project.storyboard);
  const result = validateStoryboard(raw, ctx.view());
  writeJsonAtomic(project.report, { stage: 'validate', ok: result.ok, diags: result.diags });

  const errors = result.diags.filter((d) => d.level === 'error').length;
  const warnings = result.diags.filter((d) => d.level === 'warn').length;
  if (result.storyboard) {
    const sb: Storyboard = result.storyboard;
    const shots = sb.scenes.reduce((n, s) => n + s.shots.length, 0);
    const lines = sb.scenes.reduce((n, s) => n + s.shots.reduce((m, sh) => m + sh.lines.length, 0), 0);
    ctx.say(`validate ${project.slug}: ${sb.scenes.length} scenes, ${shots} shots, ${lines} lines`);
  }
  for (const line of formatDiags(result.diags)) ctx.say(line);
  ctx.say(hasErrors(result.diags) ? `FAILED: ${errors} error(s), ${warnings} warning(s)` : `ok: no errors${warnings ? `, ${warnings} warning(s)` : ''}`);
  ctx.event({ event: 'validate', ok: result.ok, errors, warnings, diags: result.diags });
  return { ok: result.ok, errors, warnings };
}

const mtime = (file: string): number | null => (existsSync(file) ? statSync(file).mtimeMs : null);

export interface StageStatus {
  stage: string;
  file: string;
  state: 'missing' | 'fresh' | 'stale';
  detail: string;
}

/** Stage freshness by modification time: a derived file older than its input is stale (the next stage should be re-run). */
export function projectStatus(project: ProjectPaths): StageStatus[] {
  const outFiles = existsSync(project.out) ? readdirSync(project.out).filter((f) => f.endsWith('.mp4')) : [];
  const newestOut = outFiles.map((f) => statSync(path.join(project.out, f)).mtimeMs).sort((a, b) => b - a)[0] ?? null;
  const rows: { stage: string; file: string; t: number | null; after: number | null }[] = [
    { stage: 'storyboard', file: project.storyboard, t: mtime(project.storyboard), after: null },
    { stage: 'voice (facts)', file: project.facts, t: mtime(project.facts), after: mtime(project.storyboard) },
    { stage: 'compile (timeline)', file: project.timeline, t: mtime(project.timeline), after: mtime(project.facts) },
    { stage: 'render (mp4)', file: project.out, t: newestOut, after: mtime(project.timeline) },
  ];
  return rows.map((r) => {
    if (r.t === null) return { stage: r.stage, file: path.basename(r.file), state: 'missing', detail: 'not produced yet' };
    if (r.after !== null && r.t < r.after) return { stage: r.stage, file: path.basename(r.file), state: 'stale', detail: 'older than its input: re-run this stage' };
    return { stage: r.stage, file: path.basename(r.file), state: 'fresh', detail: outFiles.length > 0 && r.stage.startsWith('render') ? `${outFiles.length} mp4` : '' };
  });
}

export function runStatus(ctx: Context, project: ProjectPaths): StageStatus[] {
  const rows = projectStatus(project);
  ctx.say(`project ${project.slug} (${path.relative(ctx.repoRoot, project.root)})`);
  for (const r of rows) ctx.say(`  ${r.state.padEnd(7)} ${r.stage.padEnd(20)} ${r.detail}`.trimEnd());
  ctx.event({ event: 'status', project: project.root, stages: rows });
  return rows;
}

export { resolveProject };

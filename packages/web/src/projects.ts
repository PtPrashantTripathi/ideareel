import { readdirSync } from 'node:fs';
import path from 'node:path';
import { FPS } from '@ideareel/contracts';
import { isPlainDirectory, mtimeOf, readTextInside, realDirectory } from './fsx.ts';
import { listMedia } from './media.ts';
import type { ProjectDetail, ProjectSummary, StageState } from './types.ts';
import { isRecord } from './util.ts';

// Read-only view of `videos/<slug>/`: which projects exist, what state each stage is in, and the files the page shows. Nothing here
// writes (the only write the page can cause is the line edit in lines.ts) and nothing here knows how a stage is produced.

/** `yyyymmdd-name` as the CLI creates them, or a bare name. A bare name may not start with a hyphen (it would look like an option in argv). */
const DATED_SLUG = /^[0-9]{8}-[a-z0-9-]{1,48}$/;
const PLAIN_SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/;

/** Storyboards, reports and timelines are tens to a few hundred KB; anything near this size is not one of ours. */
const MAX_JSON_BYTES = 8 * 1024 * 1024;

export const isProjectSlug = (slug: string): boolean => DATED_SLUG.test(slug) || PLAIN_SLUG.test(slug);

/**
 * The real path of `videos/<slug>`, or null. The slug must have the shape above and name a real directory (not a symlink) directly
 * under the real `videos/` directory, so neither a crafted slug nor a symlink can point the server anywhere else.
 */
export function resolveProjectDir(repoRoot: string, slug: string): string | null {
  if (!isProjectSlug(slug)) return null;
  const base = realDirectory(path.join(repoRoot, 'videos'));
  if (base === null) return null;
  const dir = path.join(base, slug);
  return isPlainDirectory(dir) ? dir : null;
}

function readJson(dir: string, name: string): unknown {
  const text = readTextInside(dir, MAX_JSON_BYTES, name);
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

const asRecord = (value: unknown): Record<string, unknown> | null => (isRecord(value) ? value : null);

// ---------------------------------------------------------------- stage freshness

/** A derived file is stale when it is older than the file it was derived from; this is `projectStatus` of the CLI, by modification time. */
const stateOf = (produced: number | null, input: number | null): StageState => {
  if (produced === null) return 'missing';
  return input !== null && produced < input ? 'stale' : 'fresh';
};

function newestMp4(dir: string): number | null {
  const out = path.join(dir, 'out');
  let names: string[];
  try {
    names = readdirSync(out).filter((name) => name.endsWith('.mp4'));
  } catch {
    return null;
  }
  const times = names.map((name) => mtimeOf(path.join(out, name))).filter((t): t is number => t !== null);
  return times.length === 0 ? null : Math.max(...times);
}

function stagesOf(dir: string): ProjectSummary['stages'] {
  const storyboard = mtimeOf(path.join(dir, 'storyboard.json'));
  const facts = mtimeOf(path.join(dir, 'facts.json'));
  const timeline = mtimeOf(path.join(dir, 'timeline.json'));
  return {
    storyboard: stateOf(storyboard, null),
    voice: stateOf(facts, storyboard),
    compile: stateOf(timeline, facts),
    render: stateOf(newestMp4(dir), timeline),
  };
}

// ---------------------------------------------------------------- summaries

interface LoadedProject {
  storyboard: Record<string, unknown> | null;
  projectJson: Record<string, unknown> | null;
  timeline: Record<string, unknown> | null;
}

const loadProject = (dir: string): LoadedProject => ({
  storyboard: asRecord(readJson(dir, 'storyboard.json')),
  projectJson: asRecord(readJson(dir, 'project.json')),
  timeline: asRecord(readJson(dir, 'timeline.json')),
});

function totalFramesOf(timeline: Record<string, unknown> | null): number | null {
  const frames = timeline?.totalFrames;
  return typeof frames === 'number' && Number.isFinite(frames) && frames >= 0 ? frames : null;
}

function summarize(dir: string, slug: string, runId: string | null, loaded: LoadedProject): ProjectSummary {
  const meta = loaded.storyboard === null ? null : asRecord(loaded.storyboard.meta);
  const frames = totalFramesOf(loaded.timeline);
  const target = meta?.target_seconds;
  const title = meta?.title;
  const idea = meta?.idea;
  const createdAt = loaded.projectJson?.createdAt;
  return {
    slug,
    // a project that has no storyboard yet (a plan still running) is shown under its name rather than as an empty row
    title: typeof title === 'string' && title.trim() !== '' ? title : slug.replace(/^\d{8}-/, ''),
    idea: typeof idea === 'string' ? idea : '',
    createdAt: typeof createdAt === 'string' ? createdAt : null,
    targetSeconds: typeof target === 'number' && Number.isFinite(target) ? target : null,
    actualSeconds: frames === null ? null : frames / FPS,
    stages: stagesOf(dir),
    outputs: listMedia(dir).filter((f) => f.area === 'out' && f.name.endsWith('.mp4')).map((f) => f.name),
    runId,
  };
}

/** Every project, newest first (by `createdAt`, or the directory's modification time when project.json has none). */
export function listProjects(repoRoot: string, runIdOf: (slug: string) => string | null): ProjectSummary[] {
  const base = realDirectory(path.join(repoRoot, 'videos'));
  if (base === null) return [];
  let names: string[];
  try {
    names = readdirSync(base, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && isProjectSlug(entry.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  const rows = names.map((slug) => {
    const dir = path.join(base, slug);
    const summary = summarize(dir, slug, runIdOf(slug), loadProject(dir));
    const created = summary.createdAt === null ? Number.NaN : Date.parse(summary.createdAt);
    return { summary, sortKey: Number.isFinite(created) ? created : (mtimeOf(dir) ?? 0) };
  });
  rows.sort((a, b) => b.sortKey - a.sortKey || (a.summary.slug < b.summary.slug ? 1 : -1));
  return rows.map((row) => row.summary);
}

export function projectDetail(dir: string, slug: string, runId: string | null): ProjectDetail {
  const loaded = loadProject(dir);
  const frames = totalFramesOf(loaded.timeline);
  return {
    summary: summarize(dir, slug, runId, loaded),
    storyboard: loaded.storyboard,
    markdown: readTextInside(dir, MAX_JSON_BYTES, 'storyboard.md'),
    report: asRecord(readJson(dir, 'report.json')),
    timeline: frames === null ? null : { totalFrames: frames },
    files: listMedia(dir),
  };
}

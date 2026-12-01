import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// A "project" is one video's working directory: videos/<yyyymmdd-slug>/ (gitignored). Every artifact is a plain file so the
// whole pipeline is inspectable and any stage can be re-run: storyboard.json is the ONE hand-editable file; the rest is derived.
//
//   storyboard.json   the script and shots (edit this)
//   facts.json        per-line audio facts from the voice stage (line id -> UtteranceFacts)
//   timeline.json     the compiled ResolvedTimeline (what the renderer draws)
//   report.json       the latest validation / compile diagnostics
//   work/             stems, preview and master audio, check stills
//   out/              the final MP4s, captions and credits

export interface ProjectPaths {
  slug: string;
  root: string;
  projectJson: string;
  storyboard: string;
  facts: string;
  timeline: string;
  report: string;
  work: string;
  out: string;
}

export interface ProjectMeta {
  schema: 'ideareel.project/1';
  slug: string;
  createdAt: string;
  /** where storyboard.json came from (a file path, or "make" once the planner exists) */
  source: string;
}

export const projectsDir = (repoRoot: string): string => path.join(repoRoot, 'videos');

function pathsFor(root: string): ProjectPaths {
  return {
    slug: path.basename(root),
    root,
    projectJson: path.join(root, 'project.json'),
    storyboard: path.join(root, 'storyboard.json'),
    facts: path.join(root, 'facts.json'),
    timeline: path.join(root, 'timeline.json'),
    report: path.join(root, 'report.json'),
    work: path.join(root, 'work'),
    out: path.join(root, 'out'),
  };
}

const slugify = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

const dateStamp = (d = new Date()): string => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

/**
 * Resolve `-p`: an existing directory (relative or absolute), a project slug (newest `videos/*-slug` or exact name), or with no
 * argument the most recently modified project.
 */
export function resolveProject(repoRoot: string, arg?: string): ProjectPaths {
  if (arg && (arg.includes('/') || arg.startsWith('.')) && existsSync(path.resolve(arg))) return pathsFor(path.resolve(arg));
  const base = projectsDir(repoRoot);
  const dirs = existsSync(base)
    ? readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    : [];
  if (!arg) {
    const newest = dirs.map((d) => ({ d, t: statSync(path.join(base, d)).mtimeMs })).sort((a, b) => b.t - a.t)[0];
    if (!newest) throw new Error('no projects yet: create one with `ideareel new <slug> --from <storyboard.json>`');
    return pathsFor(path.join(base, newest.d));
  }
  const exact = dirs.find((d) => d === arg);
  if (exact) return pathsFor(path.join(base, exact));
  const match = dirs.filter((d) => d.replace(/^\d{8}-/, '') === slugify(arg)).sort().pop();
  if (match) return pathsFor(path.join(base, match));
  throw new Error(`no project "${arg}" (looked in ${base}); known: ${dirs.join(', ') || 'none'}`);
}

/** Create videos/<date>-<slug>/ holding a copy of a storyboard. Refuses to overwrite an existing project. */
export function createProject(repoRoot: string, slug: string, storyboardFile: string, now = new Date()): ProjectPaths {
  const clean = slugify(slug);
  if (!clean) throw new Error('slug must contain letters or digits');
  const root = path.join(projectsDir(repoRoot), `${dateStamp(now)}-${clean}`);
  if (existsSync(root)) throw new Error(`project already exists: ${root}`);
  mkdirSync(root, { recursive: true });
  const paths = pathsFor(root);
  writeFileSync(paths.storyboard, readFileSync(storyboardFile, 'utf8'));
  const meta: ProjectMeta = { schema: 'ideareel.project/1', slug: clean, createdAt: now.toISOString(), source: path.relative(repoRoot, path.resolve(storyboardFile)) };
  writeJsonAtomic(paths.projectJson, meta);
  return paths;
}

/** Create videos/<date>-<slug>/ with no storyboard yet (the planner writes it). A taken name gets -2, -3 ... so `make` never refuses on a repeated idea. */
export function createEmptyProject(repoRoot: string, slug: string, source: string, now = new Date()): ProjectPaths {
  const clean = slugify(slug) || 'video';
  let root = path.join(projectsDir(repoRoot), `${dateStamp(now)}-${clean}`);
  for (let n = 2; existsSync(root); n++) root = path.join(projectsDir(repoRoot), `${dateStamp(now)}-${clean.slice(0, 44)}-${n}`);
  mkdirSync(root, { recursive: true });
  const paths = pathsFor(root);
  const meta: ProjectMeta = { schema: 'ideareel.project/1', slug: path.basename(root).replace(/^\d{8}-/, ''), createdAt: now.toISOString(), source };
  writeJsonAtomic(paths.projectJson, meta);
  return paths;
}

/** A short file-system-safe name from the first words of an idea. */
export function slugFromIdea(idea: string): string {
  return slugify(idea.split(/\s+/).slice(0, 6).join(' '));
}

export function readJson<T>(file: string): T {
  if (!existsSync(file)) throw new Error(`missing ${file}`);
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

/** Atomic write (temp file + rename) so an interrupted run never leaves a half-written artifact. */
export function writeJsonAtomic(file: string, data: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(tmp, file);
}

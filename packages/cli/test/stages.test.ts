import { mkdtempSync, readFileSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { catalogView, loadCatalog } from '@ideareel/catalog';
import { ResolvedTimelineSchema, type Storyboard } from '@ideareel/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import type { Context } from '../src/context.ts';
import { CliError, EXIT } from '../src/errors.ts';
import { createProject, readJson, writeJsonAtomic, type ProjectPaths } from '../src/project.ts';
import { runCompile, runVoice, type VoiceRecord } from '../src/commands/stages.ts';

// The stage commands that need neither a browser nor ffmpeg: voice (fake engine) and compile, on the golden storyboard.
// A temporary repo root keeps the per-line cache and the project out of the real checkout.

const REPO = path.resolve(import.meta.dirname, '..', '..', '..');
const GOLDEN = path.join(REPO, 'fixtures', 'golden', 'explainer-90s', 'storyboard.json');
const catalog = loadCatalog();
const view = catalogView(catalog);

function testContext(repoRoot: string): Context & { lines: string[] } {
  const lines: string[] = [];
  return {
    repoRoot,
    home: path.join(repoRoot, 'home'),
    config: loadConfig({ root: REPO, home: repoRoot, env: {} }).config,
    json: false,
    catalog: () => catalog,
    view: () => view,
    say: (line) => void lines.push(line),
    event: () => undefined,
    lines,
  };
}

let root: string;
let ctx: ReturnType<typeof testContext>;
let project: ProjectPaths;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'ideareel-stages-'));
  ctx = testContext(root);
  project = createProject(root, 'golden', GOLDEN, new Date(2026, 10, 30));
});
afterEach(() => {
  process.exitCode = 0;
});

const lineCount = (sb: Storyboard): number => sb.scenes.reduce((n, s) => n + s.shots.reduce((m, sh) => m + sh.lines.length, 0), 0);
const storyboardOf = (): Storyboard => readJson<Storyboard>(project.storyboard);

/** Make `later` strictly newer than `earlier` (some filesystems only keep whole-second mtimes). */
function touchAfter(later: string, earlier: string): void {
  const t = new Date(statSync(earlier).mtimeMs + 2000);
  utimesSync(later, t, t);
}

describe('voice (fake engine)', () => {
  it('synthesizes every line once, then serves them all from the cache', async () => {
    const total = lineCount(storyboardOf());
    const first = await runVoice(ctx, project, { engine: 'fake' });
    expect(first).toEqual({ synthesized: total, cached: 0, lines: total });
    const second = await runVoice(ctx, project, { engine: 'fake' });
    expect(second).toEqual({ synthesized: 0, cached: total, lines: total });
    expect(ctx.lines.some((l) => l.includes(`synthesized 0, cached ${total}`))).toBe(true);
  });

  it('writes facts.json for every line and voice.json recording the engine', async () => {
    await runVoice(ctx, project, { engine: 'fake' });
    const facts = readJson<Record<string, { samples: number; words: unknown[] }>>(project.facts);
    const ids = storyboardOf().scenes.flatMap((s) => s.shots.flatMap((sh) => sh.lines.map((l) => l.id)));
    expect(Object.keys(facts).sort()).toEqual([...ids].sort());
    for (const f of Object.values(facts)) expect(f.samples).toBeGreaterThan(0);
    const record = readJson<VoiceRecord>(path.join(project.root, 'voice.json'));
    expect(record.engine).toBe('fake');
    expect(record.synthesized).toBe(ids.length);
    expect(record.voices).toContain('voice.narrator_f');
  });

  it('editing one line synthesizes exactly one line', async () => {
    const total = lineCount(storyboardOf());
    await runVoice(ctx, project, { engine: 'fake' });
    const edited = storyboardOf();
    const line = edited.scenes[1]!.shots[0]!.lines[0]!;
    line.text = `${line.text} Edited for the test.`;
    writeJsonAtomic(project.storyboard, edited);
    const again = await runVoice(ctx, project, { engine: 'fake' });
    expect(again).toEqual({ synthesized: 1, cached: total - 1, lines: total });
  });

  it('refuses an unknown engine and a storyboard with errors', async () => {
    await expect(runVoice(ctx, project, { engine: 'nope' })).rejects.toMatchObject({ exitCode: EXIT.environment });
    const broken = storyboardOf();
    broken.scenes[0]!.bg = 'bg.not_in_the_catalog';
    writeJsonAtomic(project.storyboard, broken);
    await expect(runVoice(ctx, project, { engine: 'fake' })).rejects.toMatchObject({ exitCode: EXIT.storyboard });
  });

  it('fails with an environment error (exit 6) when the Kokoro engine is not set up', async () => {
    await expect(runVoice(ctx, project, { engine: 'kokoro' })).rejects.toSatisfy((e: unknown) => e instanceof CliError && e.exitCode === EXIT.environment && /setup voice/.test(e.message));
  });
});

describe('compile', () => {
  it('needs facts.json first', () => {
    expect(() => runCompile(ctx, project)).toThrow(/facts\.json does not exist yet: run `ideareel voice/);
  });

  it('writes a valid, deterministic timeline.json from the golden storyboard', async () => {
    await runVoice(ctx, project, { engine: 'fake' });
    const outcome = runCompile(ctx, project);
    expect(outcome.errors).toBe(0);
    const timeline = ResolvedTimelineSchema.parse(readJson<unknown>(project.timeline));
    expect(timeline.scenes).toHaveLength(storyboardOf().scenes.length);
    expect(timeline.totalFrames).toBeGreaterThan(0);

    const first = readFileSync(project.timeline, 'utf8');
    runCompile(ctx, project);
    expect(readFileSync(project.timeline, 'utf8')).toBe(first); // recompiling is byte-identical
  });

  it('refuses stale facts: an edited storyboard must be re-voiced before compiling', async () => {
    await runVoice(ctx, project, { engine: 'fake' });
    const edited = storyboardOf();
    edited.meta.title = `${edited.meta.title} (edited)`;
    writeJsonAtomic(project.storyboard, edited);
    touchAfter(project.storyboard, project.facts);
    expect(() => runCompile(ctx, project)).toThrow(/facts\.json is older than its input: run `ideareel voice/);
  });
});

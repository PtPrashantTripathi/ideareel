import { mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GOLDEN, bodyJson, createHarness, errorCodeOf, everything, makeProject, removeTempDirs, startRun, tempDir, touch, writeFiles, type Harness } from './helpers.ts';

// Reading projects: the listing, one project in full, stage freshness (which must agree with the CLI's `status`), the files a project
// exposes, and what the server refuses to read (bad names, symlinks that lead out of the project).

let h: Harness;
beforeEach(() => {
  h = createHarness();
});
afterEach(() => {
  h.app.dispose();
  removeTempDirs();
});

const T = 1_700_000_000;

interface Summary {
  slug: string;
  title: string;
  idea: string;
  createdAt: string | null;
  targetSeconds: number | null;
  actualSeconds: number | null;
  stages: Record<string, string>;
  outputs: string[];
  runId: string | null;
}

async function summaryOf(slug: string): Promise<Summary> {
  const res = await h.get(`/api/projects/${slug}`);
  expect(res.status).toBe(200);
  return bodyJson(res).summary as Summary;
}

describe('GET /api/projects', () => {
  it('is empty when there are no projects, and when videos/ does not exist', async () => {
    expect(bodyJson(await h.get('/api/projects'))).toEqual({ projects: [] });
    rmSync(h.videos, { recursive: true });
    expect(bodyJson(await h.get('/api/projects'))).toEqual({ projects: [] });
  });

  it('summarises a project from its files', async () => {
    makeProject(h.root, '20261130-golden-bill', {
      'timeline.json': JSON.stringify({ totalFrames: 2585, fps: 30 }),
      'out/golden-bill.16x9.mp4': 'video',
      'out/golden-bill.9x16.mp4': 'video',
      'out/golden-bill.16x9.srt': 'captions',
    });
    const [project] = bodyJson(await h.get('/api/projects')).projects as Summary[];
    expect(project).toEqual({
      slug: '20261130-golden-bill',
      title: 'How a Bill Becomes Law',
      idea: 'how a bill becomes law',
      createdAt: '2026-11-30T10:24:45.939Z',
      targetSeconds: 90,
      actualSeconds: 2585 / 30,
      stages: { storyboard: 'fresh', voice: 'missing', compile: 'fresh', render: 'fresh' },
      outputs: ['golden-bill.16x9.mp4', 'golden-bill.9x16.mp4'],
      runId: null,
    });
  });

  it('lists the newest project first: by createdAt, or by directory time when project.json has none', async () => {
    const created = (iso: string): Record<string, string> => ({ 'project.json': JSON.stringify({ createdAt: iso }) });
    makeProject(h.root, '20261101-oldest', created('2026-11-01T08:00:00.000Z'));
    makeProject(h.root, '20261130-newest', created('2026-11-30T08:00:00.000Z'));
    makeProject(h.root, '20261115-middle', created('2026-11-15T08:00:00.000Z'));
    const noDate = makeProject(h.root, '20261120-no-created-at', { 'project.json': null });
    utimesSync(noDate, Date.UTC(2026, 10, 20) / 1000, Date.UTC(2026, 10, 20) / 1000);
    const slugs = (bodyJson(await h.get('/api/projects')).projects as Summary[]).map((p) => p.slug);
    expect(slugs).toEqual(['20261130-newest', '20261120-no-created-at', '20261115-middle', '20261101-oldest']);
  });

  it('shows a project that has no storyboard yet (a plan that is still running) under its name', async () => {
    makeProject(h.root, '20261130-half-done', { 'storyboard.json': null, 'project.json': null, 'brief.json': '{}' });
    const [project] = bodyJson(await h.get('/api/projects')).projects as Summary[];
    expect(project).toMatchObject({ slug: '20261130-half-done', title: 'half-done', idea: '', createdAt: null, targetSeconds: null, actualSeconds: null });
    expect(project?.stages).toEqual({ storyboard: 'missing', voice: 'missing', compile: 'missing', render: 'missing' });
  });

  it('falls back the same way for an unparsable or oddly shaped storyboard', async () => {
    makeProject(h.root, '20261130-garbage', { 'storyboard.json': '{ not json' });
    makeProject(h.root, '20261130-odd-meta', { 'storyboard.json': JSON.stringify({ meta: { title: 42, idea: ['x'], target_seconds: '90' } }) });
    makeProject(h.root, '20261130-array', { 'storyboard.json': '[1, 2]' });
    for (const slug of ['20261130-garbage', '20261130-odd-meta', '20261130-array']) {
      const summary = await summaryOf(slug);
      expect(summary, slug).toMatchObject({ title: slug.replace(/^\d{8}-/, ''), idea: '', targetSeconds: null });
    }
    expect(bodyJson(await h.get('/api/projects/20261130-garbage')).storyboard).toBeNull();
    expect(bodyJson(await h.get('/api/projects/20261130-array')).storyboard).toBeNull();
  });

  it('ignores everything under videos/ that is not a project directory', async () => {
    makeProject(h.root, '20261130-real');
    const outside = tempDir();
    writeFiles(outside, { 'storyboard.json': GOLDEN });
    mkdirSync(path.join(h.videos, 'Bad_Name'));
    mkdirSync(path.join(h.videos, '.hidden'));
    mkdirSync(path.join(h.videos, '-leading-hyphen'));
    writeFileSync(path.join(h.videos, 'notes.txt'), 'x');
    symlinkSync(outside, path.join(h.videos, '20261130-linked'));
    const slugs = (bodyJson(await h.get('/api/projects')).projects as Summary[]).map((p) => p.slug);
    expect(slugs).toEqual(['20261130-real']);
  });

  it('reports the run that is working on a project', async () => {
    makeProject(h.root, '20261130-busy');
    makeProject(h.root, '20261130-idle');
    const { id } = await startRun(h, { command: 'voice', project: '20261130-busy' });
    const projects = bodyJson(await h.get('/api/projects')).projects as Summary[];
    expect(Object.fromEntries(projects.map((p) => [p.slug, p.runId]))).toEqual({ '20261130-busy': id, '20261130-idle': null });
    expect((await summaryOf('20261130-busy')).runId).toBe(id);
  });
});

describe('stage freshness (the CLI rule: a derived file older than its input is stale)', () => {
  let counter = 0;
  async function stagesFor(spec: { storyboard?: number; facts?: number; timeline?: number; mp4?: number[] }): Promise<string> {
    counter += 1;
    const slug = `20261130-case${counter}`;
    const dir = makeProject(h.root, slug, {
      'storyboard.json': spec.storyboard === undefined ? null : GOLDEN,
      'facts.json': spec.facts === undefined ? null : '{}',
      'timeline.json': spec.timeline === undefined ? null : '{"totalFrames":90}',
      ...Object.fromEntries((spec.mp4 ?? []).map((_t, i) => [`out/v${i}.mp4`, 'video'])),
    });
    if (spec.storyboard !== undefined) touch(path.join(dir, 'storyboard.json'), spec.storyboard);
    if (spec.facts !== undefined) touch(path.join(dir, 'facts.json'), spec.facts);
    if (spec.timeline !== undefined) touch(path.join(dir, 'timeline.json'), spec.timeline);
    (spec.mp4 ?? []).forEach((t, i) => touch(path.join(dir, 'out', `v${i}.mp4`), t));
    const { stages } = await summaryOf(slug);
    return `${stages.storyboard} ${stages.voice} ${stages.compile} ${stages.render}`;
  }

  it.each([
    ['nothing at all', {}, 'missing missing missing missing'],
    ['only a storyboard', { storyboard: T }, 'fresh missing missing missing'],
    ['facts older than the storyboard', { storyboard: T, facts: T - 10 }, 'fresh stale missing missing'],
    ['facts newer than the storyboard', { storyboard: T, facts: T + 10 }, 'fresh fresh missing missing'],
    ['facts exactly as old as the storyboard', { storyboard: T, facts: T }, 'fresh fresh missing missing'],
    ['a timeline older than the facts', { storyboard: T, facts: T + 10, timeline: T + 5 }, 'fresh fresh stale missing'],
    ['a timeline newer than the facts', { storyboard: T, facts: T + 10, timeline: T + 20 }, 'fresh fresh fresh missing'],
    ['a video older than the timeline', { storyboard: T, facts: T + 10, timeline: T + 20, mp4: [T + 15] }, 'fresh fresh fresh stale'],
    ['a video newer than the timeline', { storyboard: T, facts: T + 10, timeline: T + 20, mp4: [T + 25] }, 'fresh fresh fresh fresh'],
    ['two videos, one old and one new (the newest counts)', { storyboard: T, facts: T + 10, timeline: T + 20, mp4: [T + 15, T + 25] }, 'fresh fresh fresh fresh'],
    ['two videos, both old', { storyboard: T, facts: T + 10, timeline: T + 20, mp4: [T + 1, T + 2] }, 'fresh fresh fresh stale'],
    ['an edit after the render (only the next stage notices)', { storyboard: T + 30, facts: T + 10, timeline: T + 20, mp4: [T + 25] }, 'fresh stale fresh fresh'],
    ['a derived file without its input (nothing to compare with)', { facts: T }, 'missing fresh missing missing'],
    ['a video without a timeline', { mp4: [T] }, 'missing missing missing fresh'],
  ] as [string, { storyboard?: number; facts?: number; timeline?: number; mp4?: number[] }, string][])('%s', async (_label, spec, expected) => {
    expect(await stagesFor(spec)).toBe(expected);
  });

  it('only counts .mp4 files in out/ as the render', async () => {
    const dir = makeProject(h.root, '20261130-captions-only', { 'out/a.srt': 'x', 'out/credits.txt': 'x', 'timeline.json': '{"totalFrames":9}' });
    touch(path.join(dir, 'timeline.json'), T);
    touch(path.join(dir, 'out', 'a.srt'), T + 100);
    expect((await summaryOf('20261130-captions-only')).stages.render).toBe('missing');
  });
});

describe('GET /api/projects/:slug', () => {
  it('returns the summary, the storyboard, the markdown, the report, the frame count and the files', async () => {
    const report = { stage: 'compile', diags: [{ level: 'info', code: 'GAP_EXTENDED', msg: 'x', ref: 's1.1.3' }] };
    makeProject(h.root, '20261130-full', {
      'storyboard.md': '# How a Bill Becomes Law\n',
      'report.json': JSON.stringify(report),
      'timeline.json': JSON.stringify({ totalFrames: 2700, scenes: [{ big: 'object' }], captions: {} }),
      'out/full.16x9.mp4': '0123456789',
      'out/credits.txt': 'credits',
      'work/check/contact-sheet.landscape.png': 'png',
    });
    const body = bodyJson(await h.get('/api/projects/20261130-full'));
    expect(body.storyboard).toEqual(JSON.parse(GOLDEN));
    expect(body.markdown).toBe('# How a Bill Becomes Law\n');
    expect(body.report).toEqual(report);
    expect(body.timeline).toEqual({ totalFrames: 2700 });
    expect(body.files).toEqual([
      { name: 'credits.txt', bytes: 7, area: 'out' },
      { name: 'full.16x9.mp4', bytes: 10, area: 'out' },
      { name: 'contact-sheet.landscape.png', bytes: 3, area: 'check' },
    ]);
    expect((body.summary as Summary).actualSeconds).toBe(90);
  });

  it('gives null for what does not exist', async () => {
    makeProject(h.root, '20261130-bare');
    const body = bodyJson(await h.get('/api/projects/20261130-bare'));
    expect(body).toMatchObject({ markdown: null, report: null, timeline: null, files: [] });
  });

  it('gives a null timeline when totalFrames is not a usable number', async () => {
    for (const [i, timeline] of ['{"totalFrames":"90"}', '{"totalFrames":-1}', '{}', '[1]', 'nope'].entries()) {
      makeProject(h.root, `20261130-tl${i}`, { 'timeline.json': timeline });
      expect(bodyJson(await h.get(`/api/projects/20261130-tl${i}`)).timeline, timeline).toBeNull();
    }
  });

  it('lists only servable files: no directories, dot files, odd names or unknown types', async () => {
    makeProject(h.root, '20261130-files', {
      'out/a.16x9.mp4': 'v',
      'out/a.16x9.srt': 's',
      'out/a.16x9.vtt': 'w',
      'out/credits.txt': 'c',
      'out/qa.16x9.json': '[]',
      'out/frame.png': 'p',
      'out/.env': 'secret',
      'out/.hidden.mp4': 'v',
      'out/notes.md': 'm',
      'out/run.sh': 's',
      'out/with space.mp4': 'v',
      'out/sub/inner.mp4': 'v',
      'out/UPPER.MP4': 'v',
      'work/check/contact-sheet.portrait.png': 'p',
      'work/check/report.json': '{}',
      'work/check/landscape/001-s1.1.png': 'p',
      'work/audio/master.wav': 'w',
    });
    const files = bodyJson(await h.get('/api/projects/20261130-files')).files as { name: string; area: string }[];
    expect(files.map((f) => `${f.area}/${f.name}`)).toEqual([
      'out/UPPER.MP4',
      'out/a.16x9.mp4',
      'out/a.16x9.srt',
      'out/a.16x9.vtt',
      'out/credits.txt',
      'out/frame.png',
      'out/qa.16x9.json',
      'check/contact-sheet.portrait.png',
    ]);
  });

  it('refuses a project name that is not one', async () => {
    makeProject(h.root, '20261130-real');
    for (const slug of ['Upper', 'under_score', 'dot.dot', 'with%20space', '-leading', '--flag', 'x'.repeat(50), '20261130-' + 'a'.repeat(49), '..', '%2e%2e', 'a%2Fb', 'a%5Cb', '%00', '20261130-x%00y']) {
      const res = await h.get(`/api/projects/${slug}`);
      expect(res.status, slug).toBe(400);
      expect(errorCodeOf(res)).toBe('invalid_project');
    }
  });

  it('accepts the two documented shapes, at their length limits', async () => {
    for (const slug of ['20261130-' + 'a'.repeat(48), 'a'.repeat(48), '9', 'x-y-z', '20261130-golden-bill', '20261130-9']) {
      makeProject(h.root, slug);
      expect((await h.get(`/api/projects/${slug}`)).status, slug).toBe(200);
    }
  });

  it('answers 404 for a well-formed name that is not a project', async () => {
    const res = await h.get('/api/projects/20261130-nothing');
    expect(res.status).toBe(404);
    expect(errorCodeOf(res)).toBe('project_not_found');
  });

  it('does not look at anything above videos/: a project name cannot climb out', async () => {
    writeFiles(h.root, { 'storyboard.json': GOLDEN });
    for (const url of ['/api/projects/..%2Fvideos', '/api/projects/..', '/api/projects/.', '/api/projects/%2e%2e%2f%2e%2e']) {
      expect((await h.get(url)).status, url).toBe(400);
    }
  });
});

describe('symlinks never lead out of a project', () => {
  it('does not follow a project directory that is a symlink', async () => {
    const outside = tempDir();
    writeFiles(outside, { 'storyboard.json': GOLDEN });
    symlinkSync(outside, path.join(h.videos, '20261130-linked'));
    expect((await h.get('/api/projects/20261130-linked')).status).toBe(404);
  });

  it('follows a videos/ directory that is itself a symlink (the owner may keep it on another disk)', async () => {
    const elsewhere = tempDir();
    makeProject(elsewhere, '20261130-real');
    rmSync(h.videos, { recursive: true });
    symlinkSync(path.join(elsewhere, 'videos'), h.videos);
    expect((await h.get('/api/projects/20261130-real')).status).toBe(200);
  });

  it('does not read a storyboard, report or timeline that is a symlink to a file outside the project', async () => {
    const secret = tempDir();
    writeFiles(secret, { 'secret.json': JSON.stringify({ totalFrames: 999, meta: { title: 'LEAKED' }, stage: 'LEAKED' }), 'secret.md': 'LEAKED' });
    const dir = makeProject(h.root, '20261130-trap', { 'storyboard.json': null });
    for (const name of ['storyboard.json', 'report.json', 'timeline.json']) symlinkSync(path.join(secret, 'secret.json'), path.join(dir, name));
    symlinkSync(path.join(secret, 'secret.md'), path.join(dir, 'storyboard.md'));
    const res = await h.get('/api/projects/20261130-trap');
    expect(everything(res)).not.toContain('LEAKED');
    expect(bodyJson(res)).toMatchObject({ storyboard: null, report: null, timeline: null, markdown: null });
  });

  it('does not list or count files reached through a symlinked out/ or a symlink inside it', async () => {
    const outside = tempDir();
    writeFiles(outside, { 'stolen.mp4': 'stolen', 'stolen.png': 'stolen' });
    const dir = makeProject(h.root, '20261130-links');
    symlinkSync(outside, path.join(dir, 'out'));
    mkdirSync(path.join(dir, 'work', 'check'), { recursive: true });
    symlinkSync(path.join(outside, 'stolen.png'), path.join(dir, 'work', 'check', 'sheet.png'));
    const body = bodyJson(await h.get('/api/projects/20261130-links'));
    expect(body.files).toEqual([]);
    expect((body.summary as Summary).outputs).toEqual([]);
  });
});

describe('reading limits', () => {
  it('ignores a storyboard larger than 8 MiB instead of reading it into memory', async () => {
    makeProject(h.root, '20261130-huge', { 'storyboard.json': `{"meta":{"title":"${'x'.repeat(9 * 1024 * 1024)}"}}` });
    const body = bodyJson(await h.get('/api/projects/20261130-huge'));
    expect(body.storyboard).toBeNull();
  });
});

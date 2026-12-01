import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GOLDEN, bodyJson, createHarness, makeProject, removeTempDirs, request, sse, startRun, type Harness } from './helpers.ts';

// The real page (packages/web/static, written by the main session) against the real router: the files are served as the contract says,
// the page uses nothing the Content-Security-Policy would block, and the requests app.js makes are accepted with the shapes it sends.

const REAL_STATIC = path.resolve(import.meta.dirname, '..', 'static');
const CSP =
  "default-src 'self'; media-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

const PAGE_URLS: [url: string, file: string, type: string][] = [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/index.html', 'index.html', 'text/html; charset=utf-8'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
  ['/style.css', 'style.css', 'text/css; charset=utf-8'],
  ['/favicon.svg', 'favicon.svg', 'image/svg+xml'],
];

const harnesses: Harness[] = [];
const harness = (overrides: Parameters<typeof createHarness>[0] = {}): Harness => {
  const created = createHarness(overrides);
  harnesses.push(created);
  return created;
};
afterEach(() => {
  for (const h of harnesses.splice(0)) h.app.dispose();
  removeTempDirs();
});

const read = (name: string): string => readFileSync(path.join(REAL_STATIC, name), 'utf8');

describe('packages/web/static is served exactly as the contract says', () => {
  for (const [label, overrides] of [
    ['with staticDir pointing at it', { staticDir: REAL_STATIC }],
    ['with the default staticDir', { staticDir: undefined }],
  ] as const) {
    it(`serves the four files with their content types, byte for byte (${label})`, async () => {
      const h = harness(overrides);
      for (const [url, file, type] of PAGE_URLS) {
        const res = await h.get(url);
        expect(res.status, url).toBe(200);
        expect(res.headers['content-type'], url).toBe(type);
        expect(res.body, url).toEqual(readFileSync(path.join(REAL_STATIC, file)));
        expect(res.headers['content-length'], url).toBe(String(readFileSync(path.join(REAL_STATIC, file)).length));
      }
    });
  }

  it('sends the Content-Security-Policy with index.html', async () => {
    const h = harness({ staticDir: REAL_STATIC });
    expect((await h.get('/')).headers['content-security-policy']).toBe(CSP);
    expect((await h.get('/index.html')).headers['content-security-policy']).toBe(CSP);
  });

  it('is served only with a session', async () => {
    const h = harness({ staticDir: REAL_STATIC });
    for (const [url] of PAGE_URLS) expect((await h.get(url, { auth: false })).status, url).toBe(401);
  });

  it('serves nothing else that happens to be in the directory', async () => {
    const h = harness({ staticDir: REAL_STATIC });
    const extras = readdirSync(REAL_STATIC).filter((name) => !PAGE_URLS.some(([, file]) => file === name));
    for (const name of [...extras, 'notes.md', 'package.json', 'app.js.map', '.DS_Store']) {
      expect((await h.get(`/${name}`)).status, name).toBe(404);
    }
  });

  it('has the four files in it', () => {
    expect(readdirSync(REAL_STATIC).sort()).toEqual(expect.arrayContaining(['app.js', 'favicon.svg', 'index.html', 'style.css']));
  });
});

describe('the page works under the Content-Security-Policy', () => {
  it('loads everything it references from files the server serves', async () => {
    const h = harness({ staticDir: REAL_STATIC });
    const references = [...read('index.html').matchAll(/(?:href|src)="([^"]+)"/g)].map((match) => match[1] as string);
    expect(references.length).toBeGreaterThan(0);
    for (const reference of references) {
      expect(reference.startsWith('/'), reference).toBe(true);
      expect((await h.get(reference)).status, reference).toBe(200);
    }
  });

  it('has no inline script, inline style or inline event handler, which the policy would block', () => {
    const html = read('index.html');
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/i);
    expect(html).not.toMatch(/<style[\s>]/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(read('app.js')).not.toMatch(/setAttribute\(\s*['"](?:style|on[a-z]+)['"]/);
    expect(read('app.js')).not.toMatch(/\beval\s*\(|new Function\s*\(|\.innerHTML\s*=|insertAdjacentHTML/);
  });

  it('refers to nothing outside this server', () => {
    for (const name of ['index.html', 'style.css']) expect(read(name), name).not.toMatch(/https?:\/\//i);
    expect(read('style.css')).not.toMatch(/@import|url\(\s*['"]?(?!data:)/i);
  });

  it('only calls API paths this server has', () => {
    const used = new Set([...read('app.js').matchAll(/\/api\/([a-z]+)/g)].map((match) => match[1]));
    expect([...used].sort()).toEqual(['projects', 'runs', 'state']);
  });
});

describe('the requests the page makes', () => {
  const SLUG = '20261130-golden-bill';

  it('boots from /api/state and lists projects, reading the fields it renders', async () => {
    const h = harness();
    makeProject(h.root, SLUG, { 'timeline.json': '{"totalFrames":2585}', 'out/golden-bill.16x9.mp4': 'v', 'out/golden-bill.9x16.mp4': 'v' });
    const state = bodyJson(await h.get('/api/state'));
    expect(state.info).toMatchObject({ anthropicKeyPresent: true, model: 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator', maxCostUsd: 5, engines: ['say', 'kokoro'] });
    const [project] = bodyJson(await h.get('/api/projects')).projects as Record<string, unknown>[];
    expect(project).toMatchObject({ slug: SLUG, title: 'How a Bill Becomes Law', idea: 'how a bill becomes law', actualSeconds: 2585 / 30, runId: null });
    expect(Object.keys((project as { stages: object }).stages).sort()).toEqual(['compile', 'render', 'storyboard', 'voice']);
  });

  it('starts a make run with the arguments its form builds', async () => {
    const h = harness();
    const { id, response } = await startRun(h, {
      command: 'make',
      args: { idea: 'how a bill becomes law', formats: '16:9', engine: 'kokoro', yes: true, seconds: 120, style: 'explainer', render: true },
    });
    expect(response.status).toBe(202);
    expect(id).toMatch(/^[a-f0-9]{12}$/);
    expect(h.calls[0]?.args.slice(1)).toEqual(['make', 'how a bill becomes law', '--seconds', '120', '--style', 'explainer', '--formats', '16:9', '--engine', 'kokoro', '--yes', '--render', '--json']);
    const minimal = await startRun(h, { command: 'make', args: { idea: 'x', formats: 'both', engine: 'say', yes: true } });
    expect(h.calls[1]?.args.slice(1)).toEqual(['make', 'x', '--formats', 'both', '--engine', 'say', '--yes', '--json']);
    expect(minimal.response.status).toBe(202);
  });

  it('watches a make run the way watchRun does: the created event, progress, then an exit event that carries a numeric code', async () => {
    const h = harness();
    const { id, child } = await startRun(h, { command: 'make', args: { idea: 'x', formats: 'both', engine: 'say', yes: true } });
    const stream = sse(await h.get(`/api/runs/${id}/events`));
    child.event({ event: 'created', project: `${h.root}/videos/${SLUG}` });
    child.event({ event: 'plan', stage: 'script', status: 'start' });
    child.event({ event: 'cost', usd: 0.5, calls: 1, cacheReadTokens: 0 });
    child.event({ event: 'review', project: `${h.root}/videos/${SLUG}`, status: 'awaiting_review' });
    await child.exit(0);
    const events = await stream.rest();
    expect(events.map((e) => e.event)).toEqual(['created', 'plan', 'cost', 'review', 'exit']);
    expect(events[0]?.project).toBe(`${h.root}/videos/${SLUG}`); // verbatim: the page takes the last path segment itself
    expect(events.at(-1)).toEqual({ event: 'exit', code: 0 });
    const run = (bodyJson(await h.get('/api/runs')).runs as Record<string, unknown>[])[0];
    expect(run).toMatchObject({ id, command: 'make', project: SLUG, status: 'done', exitCode: 0 });
  });

  it('reports a cancelled run to the page as a failed run with a number, not null', async () => {
    const h = harness();
    makeProject(h.root, SLUG);
    const { id, child } = await startRun(h, { command: 'render', project: SLUG, args: { formats: 'both', draft: false, allowDevVoice: true } });
    expect(h.calls[0]?.args.slice(1)).toEqual(['render', '-p', SLUG, '--formats', 'both', '--allow-dev-voice', '--json']);
    // the page's DELETE has no body and therefore no content type
    const res = await h.app.handle(request('DELETE', `/api/runs/${id}`, { headers: { 'content-type': undefined } }));
    expect(res.status).toBe(200);
    expect(child.signals).toEqual(['SIGTERM']);
    await child.exit(null, 'SIGTERM');
    const exit = (await sse(await h.get(`/api/runs/${id}/events`)).rest()).at(-1);
    expect(typeof exit?.code).toBe('number');
    expect(bodyJson(await h.get(`/api/runs/${id}`))).toMatchObject({ status: 'cancelled', exitCode: 143 });
  });

  it('saves edits, then runs voice and compile one after the other on the same project', async () => {
    const h = harness();
    makeProject(h.root, SLUG);
    const saved = await h.put(`/api/projects/${SLUG}/lines`, { edits: [{ id: 's2.1.3', text: 'Only members of Congress can introduce it.' }] });
    expect(bodyJson(saved)).toEqual({ changed: 1 });
    const voice = await startRun(h, { command: 'voice', project: SLUG, args: {} });
    await voice.child.exit(0);
    // the page starts compile as soon as it sees the exit event: the project must already be free
    const compile = await startRun(h, { command: 'compile', project: SLUG, args: {} });
    expect(compile.response.status).toBe(202);
    expect(h.calls.map((call) => call.args.slice(1, 3))).toEqual([['voice', '-p'], ['compile', '-p']]);
  });

  it('finds a run that is still going after a page reload, by project, and sees its project in the list', async () => {
    const h = harness();
    makeProject(h.root, SLUG);
    const { id } = await startRun(h, { command: 'render', project: SLUG, args: { formats: 'both', draft: true, allowDevVoice: true } });
    const runs = bodyJson(await h.get('/api/runs')).runs as { id: string; status: string; project: string | null; command: string }[];
    expect(runs.find((r) => r.status === 'running' && r.project === SLUG)?.id).toBe(id);
    const detail = bodyJson(await h.get(`/api/projects/${SLUG}`));
    expect((detail.summary as { runId: string }).runId).toBe(id);
  });

  it('finds the videos, downloads and contact sheets it shows, and fetches the quality-check file as JSON', async () => {
    const h = harness();
    const gates = JSON.stringify([{ id: 'duration', status: 'pass', detail: '86.2 s' }]);
    const dir = makeProject(h.root, SLUG, {
      'out/golden-bill.16x9.mp4': 'v',
      'out/golden-bill.16x9.srt': 's',
      'out/credits.txt': 'c',
      'out/qa.16x9.json': gates,
      'work/check/contact-sheet.landscape.png': 'png',
    });
    const detail = bodyJson(await h.get(`/api/projects/${SLUG}`));
    expect((detail.summary as { outputs: string[] }).outputs).toEqual(['golden-bill.16x9.mp4']);
    expect(detail.files).toEqual(
      expect.arrayContaining([
        { name: 'credits.txt', bytes: 1, area: 'out' },
        { name: 'golden-bill.16x9.srt', bytes: 1, area: 'out' },
        { name: 'contact-sheet.landscape.png', bytes: 3, area: 'check' },
      ]),
    );
    const qa = await h.get(`/media/${SLUG}/out/qa.16x9.json`);
    expect(qa.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(qa.body).toEqual({ file: path.join(dir, 'out', 'qa.16x9.json'), start: 0, end: gates.length - 1, size: gates.length });
  });

  it('returns the storyboard it renders and edits: scenes, shots, lines, beats', async () => {
    const h = harness();
    makeProject(h.root, SLUG);
    expect(bodyJson(await h.get(`/api/projects/${SLUG}`)).storyboard).toEqual(JSON.parse(GOLDEN));
  });
});

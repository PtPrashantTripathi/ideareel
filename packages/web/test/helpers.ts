import { EventEmitter, once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createWebApp, type SpawnFn, type SpawnSettings, type WebApp, type WebInfo, type WebRequest, type WebResponse, type WebServerOptions } from '../src/index.ts';

// Shared test scaffolding: a router wired to a temporary repository root, a fake child process whose output the test scripts line by
// line, request builders that carry the credentials a real page would (so each test removes exactly the one thing it is about), and
// readers for the server-sent event stream. No socket is ever opened.

export const PORT = 47_615;
export const HOST = `127.0.0.1:${PORT}`;
export const ORIGIN = `http://127.0.0.1:${PORT}`;
export const TOKEN = 'Tq3nXk9vLm2RbYw7HcZp5AsD8uFe1GjO';
export const COOKIE = `ideareel_token=${TOKEN}`;

export const GOLDEN_PATH = path.resolve(import.meta.dirname, '..', '..', '..', 'fixtures', 'golden', 'explainer-90s', 'storyboard.json');
export const GOLDEN_RAW = readFileSync(GOLDEN_PATH, 'utf8');
/** The golden storyboard exactly as the CLI writes a storyboard (2-space JSON, trailing newline), whatever the fixture file looks like. */
export const GOLDEN = `${JSON.stringify(JSON.parse(GOLDEN_RAW), null, 2)}\n`;

export const INFO: WebInfo = {
  engines: ['say', 'kokoro'],
  anthropicKeyPresent: true,
  limits: { minS: 60, maxS: 180, defaultS: 90 },
  model: 'bedrock-claude-opus-4-5-20251101-v1:nsm-growth-simulator',
  maxCostUsd: 5,
  confirmAboveUsd: 1.5,
};

// ---------------------------------------------------------------- temporary trees

const made: string[] = [];

/** A fresh temporary directory (real path: on macOS /tmp is a symlink, and the server compares real paths). */
export function tempDir(prefix = 'ideareel-web-'): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
}

export function removeTempDirs(): void {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function writeFiles(dir: string, files: Record<string, string | Buffer>): void {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}

/** Creates `videos/<slug>/` with a golden storyboard and a project.json unless the caller says otherwise (null removes a default file). */
export function makeProject(root: string, slug: string, files: Record<string, string | Buffer | null> = {}): string {
  const dir = path.join(root, 'videos', slug);
  const defaults: Record<string, string | Buffer | null> = {
    'storyboard.json': GOLDEN,
    'project.json': `${JSON.stringify({ schema: 'ideareel.project/1', slug: slug.replace(/^\d{8}-/, ''), createdAt: '2026-11-30T10:24:45.939Z', source: 'make' }, null, 2)}\n`,
  };
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries({ ...defaults, ...files })) if (content !== null) writeFiles(dir, { [name]: content });
  return dir;
}

/** Sets a file's modification time to `epochSeconds`. */
export function touch(file: string, epochSeconds: number): void {
  utimesSync(file, epochSeconds, epochSeconds);
}

// ---------------------------------------------------------------- a fake child process

/** Stands in for a ChildProcess: two readable streams the test writes to, a record of the signals it was sent, and a scripted exit. */
export class FakeChild extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  pid: number | undefined = undefined;
  readonly signals: string[] = [];

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.signals.push(signal);
    return true;
  }

  /** One JSON event line on stdout. */
  event(event: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify(event)}\n`);
  }

  out(text: string): void {
    this.stdout.write(text);
  }

  err(text: string): void {
    this.stderr.write(text);
  }

  /** Ends both pipes (so every written line has been read), then reports the exit like a real ChildProcess does. */
  async exit(code: number | null, signal: NodeJS.Signals | null = null): Promise<void> {
    const drained = Promise.all([once(this.stdout, 'end'), once(this.stderr, 'end')]);
    this.stdout.end();
    this.stderr.end();
    await drained;
    this.emit('close', code, signal);
  }
}

export interface SpawnCall {
  command: string;
  args: string[];
  settings: SpawnSettings;
  child: FakeChild;
}

export function fakeSpawn(): { spawn: SpawnFn; calls: SpawnCall[] } {
  const calls: SpawnCall[] = [];
  const spawn: SpawnFn = (command, args, settings) => {
    const child = new FakeChild();
    calls.push({ command, args, settings, child });
    return child;
  };
  return { spawn, calls };
}

/** Lets pending stream events and promise callbacks run. process.nextTick is not replaced by vitest's fake timers. */
export async function settle(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise<void>((resolve) => process.nextTick(resolve));
    await Promise.resolve();
  }
}

// ---------------------------------------------------------------- requests and responses

export interface RequestInit {
  headers?: Record<string, string | undefined>;
  /** serialised as the body */
  json?: unknown;
  body?: Buffer | null;
  /** send the session cookie (default true) */
  auth?: boolean;
}

const MUTATING = new Set(['POST', 'PUT', 'DELETE']);

/** A request as the page would send it: right Host, the session cookie, and for mutations the right Origin and content type. */
export function request(method: string, url: string, init: RequestInit = {}): WebRequest {
  const headers: Record<string, string | undefined> = { host: HOST };
  if (init.auth !== false) headers.cookie = COOKIE;
  if (MUTATING.has(method)) {
    headers.origin = ORIGIN;
    headers['content-type'] = 'application/json';
  }
  Object.assign(headers, init.headers);
  for (const [name, value] of Object.entries(headers)) if (value === undefined) delete headers[name];
  const body = init.json === undefined ? (init.body ?? null) : Buffer.from(JSON.stringify(init.json));
  return { method, url, headers, body };
}

export function bodyText(response: WebResponse): string {
  const { body } = response;
  if (body === null) return '';
  if (typeof body === 'string') return body;
  if (Buffer.isBuffer(body)) return body.toString('utf8');
  throw new Error('the response body is a stream, not text');
}

export function bodyJson(response: WebResponse): Record<string, unknown> {
  return JSON.parse(bodyText(response)) as Record<string, unknown>;
}

export function errorCodeOf(response: WebResponse): string {
  const error = bodyJson(response).error as { code: string };
  return error.code;
}

/** Everything a client could observe in a response, as one string (for "the token never appears" checks). */
export function everything(response: WebResponse): string {
  const body = response.body === null || typeof response.body === 'string' || Buffer.isBuffer(response.body) ? bodyText(response) : '<stream>';
  return `${response.status} ${JSON.stringify(response.headers)} ${body}`;
}

// ---------------------------------------------------------------- the harness

export interface Harness {
  root: string;
  videos: string;
  staticDir: string;
  app: WebApp;
  calls: SpawnCall[];
  errors: unknown[];
  clock: { now: number };
  get(url: string, init?: RequestInit): Promise<WebResponse>;
  post(url: string, json: unknown, init?: RequestInit): Promise<WebResponse>;
  put(url: string, json: unknown, init?: RequestInit): Promise<WebResponse>;
  del(url: string, init?: RequestInit): Promise<WebResponse>;
}

/** A router over a temporary repository root with a fake `spawn`. The tests only ever need to override one or two options. */
export function createHarness(overrides: Partial<WebServerOptions> = {}): Harness {
  const root = tempDir();
  const staticDir = path.join(root, 'static');
  writeFiles(staticDir, {
    'index.html': '<!doctype html><title>ideareel</title><script src="/app.js"></script>\n',
    'app.js': 'console.log("page");\n',
    'style.css': 'body { margin: 0 }\n',
    'favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>\n',
  });
  mkdirSync(path.join(root, 'videos'), { recursive: true });
  const { spawn, calls } = fakeSpawn();
  const errors: unknown[] = [];
  const clock = { now: Date.UTC(2026, 10, 30, 12, 0, 0) };
  const app = createWebApp({
    repoRoot: root,
    staticDir,
    host: '127.0.0.1',
    port: PORT,
    token: TOKEN,
    cli: { node: '/usr/bin/node', script: path.join(root, 'packages', 'cli', 'src', 'bin.ts'), env: { PATH: '/usr/bin', IDEAREEL_TEST: '1' } },
    info: INFO,
    spawn,
    now: () => clock.now,
    onError: (error) => void errors.push(error),
    ...overrides,
  });
  return {
    root,
    videos: path.join(root, 'videos'),
    staticDir,
    app,
    calls,
    errors,
    clock,
    get: (url, init) => app.handle(request('GET', url, init)),
    post: (url, json, init) => app.handle(request('POST', url, { ...init, json })),
    put: (url, json, init) => app.handle(request('PUT', url, { ...init, json })),
    del: (url, init) => app.handle(request('DELETE', url, init)),
  };
}

// ---------------------------------------------------------------- server-sent events

export interface SseReader {
  /** the next chunk the server sends (a "data:" frame or a keep-alive comment), or null when the stream has ended */
  next(): Promise<string | null>;
  /** the next `n` events, parsed (keep-alive comments are skipped) */
  events(n: number): Promise<Record<string, unknown>[]>;
  /** every event until the stream ends */
  rest(): Promise<Record<string, unknown>[]>;
  close(): Promise<void>;
}

export function sse(response: WebResponse): SseReader {
  const { body } = response;
  if (body === null || typeof body === 'string' || Buffer.isBuffer(body) || !(Symbol.asyncIterator in body)) throw new Error('the response is not a stream');
  const iterator = body[Symbol.asyncIterator]();
  const next = async (): Promise<string | null> => {
    const result = await iterator.next();
    return result.done === true ? null : String(result.value);
  };
  const parse = (frame: string): Record<string, unknown> => {
    expectFrame(frame);
    return JSON.parse(frame.slice('data: '.length, -2)) as Record<string, unknown>;
  };
  return {
    next,
    events: async (n) => {
      const events: Record<string, unknown>[] = [];
      while (events.length < n) {
        const frame = await next();
        if (frame === null) throw new Error(`the stream ended after ${events.length} of ${n} events`);
        if (!frame.startsWith(':')) events.push(parse(frame));
      }
      return events;
    },
    rest: async () => {
      const events: Record<string, unknown>[] = [];
      for (let frame = await next(); frame !== null; frame = await next()) if (!frame.startsWith(':')) events.push(parse(frame));
      return events;
    },
    close: async () => {
      await iterator.return?.();
    },
  };
}

function expectFrame(frame: string): void {
  if (!frame.startsWith('data: ') || !frame.endsWith('\n\n') || frame.slice(0, -2).includes('\n')) throw new Error(`not a single-line SSE frame: ${JSON.stringify(frame)}`);
}

/** Starts a run through the API and returns its id and the child that the fake spawn produced. */
export async function startRun(h: Harness, body: unknown): Promise<{ id: string; child: FakeChild; response: WebResponse }> {
  const before = h.calls.length;
  const response = await h.post('/api/runs', body);
  const id = response.status === 202 ? String(bodyJson(response).id) : '';
  const call = h.calls[before];
  if (call === undefined) throw new Error(`no process was started (status ${response.status}: ${everything(response)})`);
  return { id, child: call.child, response };
}

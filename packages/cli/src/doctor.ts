import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statfsSync } from 'node:fs';
import { homedir } from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { loadConfig } from './config.ts';
import { hasAnthropicKey, type DotEnvResult } from './env.ts';

// `ideareel doctor` - READ-ONLY environment checks. It never installs, downloads or writes anything,
// never prints secret values (API key: presence only), and never sends a network request.

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'skip';

export interface Check {
  id: string;
  status: CheckStatus;
  detail: string;
  hint?: string;
  /** A 'fail' on a required check makes doctor exit with code 6. */
  required: boolean;
}

export interface RunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  error?: string;
}
export type Runner = (cmd: string, args: string[], timeoutMs?: number) => Promise<RunResult>;

export const defaultRunner: Runner = (cmd, args, timeoutMs = 15_000) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      const result: RunResult = { ok: !error, stdout: String(stdout), stderr: String(stderr) };
      if (error) result.error = error.message;
      resolve(result);
    });
  });

// ---------------------------------------------------------------- parsers (pure; unit-tested)

// ffmpeg's list formats differ across versions: the filter flag column is 3 chars in older builds ("T..") and
// 2 in ffmpeg 9 ("TS"), so filters are recognised by their I/O signature ("A->A", "N->A", "|->V") instead.
// Encoder lines have a stable 6-char flag column ("V....D").
const FILTER_LINE = /^\s*[A-Z.|]{2,3}\s+(\S+)\s+\S*->\S*(?:\s|$)/;
const ENCODER_LINE = /^\s*[A-Z.]{6}\s+(\S+)\s/;

/** Names from `ffmpeg -hide_banner -filters` or `-encoders` output. Legend lines ("T.. = Timeline support") are ignored. */
export function parseFfmpegNames(output: string, kind: 'filters' | 'encoders'): Set<string> {
  const names = new Set<string>();
  const re = kind === 'filters' ? FILTER_LINE : ENCODER_LINE;
  for (const line of output.split('\n')) {
    const name = re.exec(line)?.[1];
    if (name && name !== '=') names.add(name);
  }
  return names;
}

/** Voice names from `say -v '?'` (first column of each line). */
export function parseSayVoices(output: string): string[] {
  return output
    .split('\n')
    .map((line) => /^(.+?)\s{2,}\S+\s+#/.exec(line)?.[1]?.trim())
    .filter((name): name is string => Boolean(name));
}

export const REQUIRED_FILTERS = [
  'amix', 'loudnorm', 'alimiter', 'acompressor', 'amultiply', 'ebur128', 'highpass', 'afade', 'apad',
  'aresample', 'blackdetect', 'freezedetect', 'tile',
] as const;
export const REQUIRED_ENCODERS = ['libx264', 'aac', 'mov_text'] as const;

// ---------------------------------------------------------------- individual checks

function major(version: string): number {
  return Number.parseInt(version.replace(/^v/, '').split('.')[0] ?? '0', 10);
}

function checkNode(version: string): Check {
  const m = major(version);
  if (m >= 24) return { id: 'node', status: 'ok', detail: `v${version} (needs >=24)`, required: true };
  if (m >= 22) {
    return { id: 'node', status: 'warn', detail: `v${version}; engines wants >=24`, hint: 'Use Node 24+ (see .nvmrc).', required: true };
  }
  return {
    id: 'node',
    status: 'fail',
    detail: `v${version}; native TypeScript execution needs Node >=22.18, project needs >=24`,
    hint: 'Install Node 24+ (needs your approval; see docs/DECISIONS.md).',
    required: true,
  };
}

async function checkPnpm(run: Runner): Promise<Check> {
  const r = await run('pnpm', ['-v']);
  if (!r.ok) return { id: 'pnpm', status: 'fail', detail: 'pnpm not found', hint: 'brew install pnpm', required: true };
  const v = r.stdout.trim();
  return major(v) >= 12
    ? { id: 'pnpm', status: 'ok', detail: `v${v}`, required: true }
    : { id: 'pnpm', status: 'warn', detail: `v${v}; packageManager pins pnpm 12.x`, required: true };
}

async function checkFfmpeg(run: Runner): Promise<Check[]> {
  const version = await run('ffmpeg', ['-version']);
  if (!version.ok) {
    return [{ id: 'ffmpeg', status: 'fail', detail: 'ffmpeg not found', hint: 'brew install ffmpeg', required: true }];
  }
  const first = version.stdout.split('\n')[0]?.trim() ?? 'ffmpeg';
  const checks: Check[] = [{ id: 'ffmpeg', status: 'ok', detail: first.slice(0, 80), required: true }];

  const [filters, encoders, probe] = await Promise.all([
    run('ffmpeg', ['-hide_banner', '-filters']),
    run('ffmpeg', ['-hide_banner', '-encoders']),
    run('ffprobe', ['-version']),
  ]);
  const haveFilters = parseFfmpegNames(filters.stdout, 'filters');
  const haveEncoders = parseFfmpegNames(encoders.stdout, 'encoders');
  const missingFilters = REQUIRED_FILTERS.filter((f) => !haveFilters.has(f));
  const missingEncoders = REQUIRED_ENCODERS.filter((e) => !haveEncoders.has(e));
  checks.push(
    missingFilters.length === 0
      ? { id: 'ffmpeg.filters', status: 'ok', detail: `${REQUIRED_FILTERS.length} required filters present`, required: true }
      : { id: 'ffmpeg.filters', status: 'fail', detail: `missing: ${missingFilters.join(', ')}`, required: true },
    missingEncoders.length === 0
      ? { id: 'ffmpeg.encoders', status: 'ok', detail: `${REQUIRED_ENCODERS.join(', ')} present`, required: true }
      : { id: 'ffmpeg.encoders', status: 'fail', detail: `missing: ${missingEncoders.join(', ')}`, required: true },
    probe.ok
      ? { id: 'ffprobe', status: 'ok', detail: (probe.stdout.split('\n')[0] ?? '').slice(0, 60), required: true }
      : { id: 'ffprobe', status: 'fail', detail: 'ffprobe not found', required: true },
    // Informational: this machine's ffmpeg cannot burn captions, which is why Remotion draws them.
    haveFilters.has('subtitles') || haveFilters.has('drawtext')
      ? { id: 'ffmpeg.text', status: 'ok', detail: 'subtitles/drawtext available (captions are still drawn by Remotion)', required: false }
      : { id: 'ffmpeg.text', status: 'ok', detail: 'no libass/drawtext (expected): Remotion draws captions; SRT/VTT/mov_text for soft subs', required: false },
  );
  return checks;
}

async function checkPython(run: Runner): Promise<Check> {
  for (const bin of ['/opt/homebrew/bin/python3.12', 'python3.12']) {
    const r = await run(bin, ['--version']);
    if (r.ok) return { id: 'python3.12', status: 'ok', detail: `${r.stdout.trim() || r.stderr.trim()} (${bin})`, required: false };
  }
  return {
    id: 'python3.12',
    status: 'warn',
    detail: 'python3.12 not found (only needed for the Kokoro voice worker from M3)',
    hint: 'brew install python@3.12',
    required: false,
  };
}

function checkDisk(root: string): Check {
  try {
    const s = statfsSync(root);
    const freeGb = (s.bavail * s.bsize) / 1024 ** 3;
    const detail = `${freeGb.toFixed(0)} GB free`;
    if (freeGb < 5) return { id: 'disk', status: 'fail', detail, hint: 'Free at least 5 GB (20 GB recommended).', required: true };
    if (freeGb < 20) return { id: 'disk', status: 'warn', detail, hint: 'Models and renders want ~20 GB.', required: true };
    return { id: 'disk', status: 'ok', detail, required: true };
  } catch (e) {
    return { id: 'disk', status: 'warn', detail: `could not read free space: ${(e as Error).message}`, required: false };
  }
}

async function checkSay(run: Runner): Promise<Check> {
  const r = await run('say', ['-v', '?']);
  if (!r.ok) return { id: 'say', status: 'warn', detail: 'macOS say not available (dev/test voice only)', required: false };
  const voices = parseSayVoices(r.stdout);
  return { id: 'say', status: 'ok', detail: `${voices.length} voices (dev/CI only; final renders refuse say audio)`, required: false };
}

/**
 * The default render browser is Remotion's pinned Chrome Headless Shell (about 9x faster than a normal Chrome in SP2).
 * An installed Google Chrome works as a slower fallback via render.browserExecutable.
 */
function checkChrome(root: string): Check {
  // pnpm installs Remotion under packages/renderer, so the shell lives in that package's node_modules
  const shellDirs = [
    path.join(root, 'packages', 'renderer', 'node_modules', '.remotion', 'chrome-headless-shell'),
    path.join(root, 'node_modules', '.remotion', 'chrome-headless-shell'),
  ];
  const chrome = '/Applications/Google Chrome.app';
  if (shellDirs.some((d) => existsSync(d))) {
    return { id: 'chrome', status: 'ok', detail: 'Remotion Chrome Headless Shell present (pinned, default render browser)', required: false };
  }
  if (existsSync(chrome)) {
    return {
      id: 'chrome',
      status: 'warn',
      detail: 'no Headless Shell yet; installed Google Chrome works as a ~9x slower fallback (render.browserExecutable)',
      hint: 'Run `ideareel setup browser` (asks first; ~140 MB) for the fast, pinned shell.',
      required: false,
    };
  }
  return { id: 'chrome', status: 'warn', detail: 'no browser found', hint: 'Run `ideareel setup browser` (asks first).', required: false };
}

/** Remotion and every @remotion/* package must be exact-pinned to ONE version (Remotion 5 will break APIs). */
export function checkRemotionAlignment(root: string): Check {
  const pkgsDir = path.join(root, 'packages');
  const versions = new Map<string, string[]>();
  const ranges: string[] = [];
  try {
    for (const dir of readdirSync(pkgsDir)) {
      const file = path.join(pkgsDir, dir, 'package.json');
      if (!existsSync(file)) continue;
      const pkg = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, string> | undefined>;
      for (const group of ['dependencies', 'devDependencies', 'peerDependencies']) {
        for (const [name, version] of Object.entries(pkg[group] ?? {})) {
          if (name !== 'remotion' && !name.startsWith('@remotion/')) continue;
          if (!/^\d+\.\d+\.\d+$/.test(version)) ranges.push(`${name}@${version} (${dir})`);
          versions.set(version, [...(versions.get(version) ?? []), name]);
        }
      }
    }
  } catch (e) {
    return { id: 'remotion.pins', status: 'warn', detail: `could not scan packages: ${(e as Error).message}`, required: false };
  }
  if (versions.size === 0) return { id: 'remotion.pins', status: 'skip', detail: 'no Remotion packages installed yet', required: false };
  if (ranges.length > 0) {
    return { id: 'remotion.pins', status: 'fail', detail: `not exact-pinned: ${ranges.join(', ')}`, hint: 'Pin with `pnpm add --save-exact`.', required: true };
  }
  if (versions.size > 1) {
    return { id: 'remotion.pins', status: 'fail', detail: `mixed versions: ${[...versions.keys()].join(', ')}`, required: true };
  }
  return { id: 'remotion.pins', status: 'ok', detail: `all remotion packages at ${[...versions.keys()][0]}`, required: true };
}

function canBindLocalhost(): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (e) => resolve({ ok: false, error: e.message }));
    server.listen(0, '127.0.0.1', () => server.close(() => resolve({ ok: true })));
  });
}

async function checkPortBinding(): Promise<Check> {
  const r = await canBindLocalhost();
  if (r.ok) return { id: 'localhost', status: 'ok', detail: 'can bind 127.0.0.1 (render server, Studio, web page)', required: false };
  return {
    id: 'localhost',
    status: 'warn',
    detail: `cannot bind 127.0.0.1: ${r.error}`,
    hint: 'Rendering, Studio and the web page need a local port. In the Claude Code sandbox set sandbox.network.allowLocalBinding or run outside the sandbox.',
    required: false,
  };
}

function checkApiKey(env: NodeJS.ProcessEnv, dotEnv: DotEnvResult | undefined): Check {
  // Presence only. The value is never printed, logged or stored.
  if (hasAnthropicKey(env)) return { id: 'anthropic.key', status: 'ok', detail: 'ANTHROPIC_API_KEY is set (value not shown)', required: false };
  return {
    id: 'anthropic.key',
    status: 'warn',
    detail: 'ANTHROPIC_API_KEY not set (needed for plan/make; replay and mock modes work without it)',
    hint:
      dotEnv === 'unreadable'
        ? '.env exists but could not be read from here (a sandbox blocks it); run this command in your own terminal, or export the key in your shell.'
        : 'cp env.example .env and add your key, or export it in your shell.',
    required: false,
  };
}

function checkHomeState(home: string): Check {
  const base = path.join(home, '.ideareel');
  const venv = existsSync(path.join(base, 'venv'));
  const lock = existsSync(path.join(base, 'voice.lock.json'));
  if (venv && lock) return { id: 'voice.setup', status: 'ok', detail: `Kokoro venv present in ${base}`, required: false };
  return {
    id: 'voice.setup',
    status: 'skip',
    detail: 'Kokoro voice not set up yet (arrives in M3: `ideareel setup voice`, asks first)',
    required: false,
  };
}

/**
 * Proves the "no build step" bet: Node executes workspace TypeScript through node_modules symlinks.
 * (Node refuses to strip types for files that really live in node_modules; pnpm workspace links resolve
 * to the real packages/ path, which is fine.) The renderer is not imported here: it will pull in React.
 */
async function checkWorkspace(): Promise<Check> {
  const loaders: [string, () => Promise<unknown>][] = [
    ['@ideareel/catalog', () => import('@ideareel/catalog')],
    ['@ideareel/contracts', () => import('@ideareel/contracts')],
    ['@ideareel/planner', () => import('@ideareel/planner')],
    ['@ideareel/audio', () => import('@ideareel/audio')],
    ['@ideareel/compiler', () => import('@ideareel/compiler')],
    ['@ideareel/renderer', () => import('@ideareel/renderer')],
  ];
  const failures: string[] = [];
  for (const [name, load] of loaders) {
    try {
      await load();
    } catch (e) {
      failures.push(`${name}: ${((e as Error).message.split('\n')[0] ?? '').slice(0, 120)}`);
    }
  }
  return failures.length === 0
    ? { id: 'workspace', status: 'ok', detail: `${loaders.length} workspace packages resolve and run as TypeScript`, required: true }
    : {
        id: 'workspace',
        status: 'fail',
        detail: failures.join(' | '),
        hint: 'Run `pnpm install`; see docs/DECISIONS.md for the native-TypeScript fallback (tsx).',
        required: true,
      };
}

function checkConfig(root: string, env: NodeJS.ProcessEnv, home: string): Check {
  try {
    const { sources } = loadConfig({ root, env, home });
    return { id: 'config', status: 'ok', detail: `valid (${sources.length} source${sources.length === 1 ? '' : 's'})`, required: true };
  } catch (e) {
    return { id: 'config', status: 'fail', detail: (e as Error).message, required: true };
  }
}

// ---------------------------------------------------------------- orchestration + output

export interface DoctorOptions {
  root: string;
  run?: Runner;
  env?: NodeJS.ProcessEnv;
  home?: string;
  nodeVersion?: string;
  /** what loading .env did, so the key check can say "unreadable" instead of "not set" */
  dotEnv?: DotEnvResult;
}

export async function runDoctor(opts: DoctorOptions): Promise<Check[]> {
  const run = opts.run ?? defaultRunner;
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const nodeVersion = opts.nodeVersion ?? process.versions.node;

  const [pnpm, ffmpeg, python, say, port, workspace] = await Promise.all([
    checkPnpm(run),
    checkFfmpeg(run),
    checkPython(run),
    checkSay(run),
    checkPortBinding(),
    checkWorkspace(),
  ]);

  return [
    checkNode(nodeVersion),
    pnpm,
    workspace,
    ...ffmpeg,
    python,
    checkDisk(opts.root),
    say,
    checkChrome(opts.root),
    checkRemotionAlignment(opts.root),
    port,
    checkApiKey(env, opts.dotEnv),
    checkHomeState(home),
    checkConfig(opts.root, env, home),
  ];
}

const LABEL: Record<CheckStatus, string> = { ok: 'ok  ', warn: 'WARN', fail: 'FAIL', skip: 'skip' };

export function formatChecks(checks: Check[]): string {
  const width = Math.max(...checks.map((c) => c.id.length));
  const lines = checks.map((c) => {
    const base = `${LABEL[c.status]}  ${c.id.padEnd(width)}  ${c.detail}`;
    return c.hint && c.status !== 'ok' ? `${base}\n${' '.repeat(6 + width + 2)}-> ${c.hint}` : base;
  });
  const failed = checks.filter((c) => c.required && c.status === 'fail').length;
  const warned = checks.filter((c) => c.status === 'warn').length;
  lines.push('', failed > 0 ? `${failed} required check(s) failed.` : `All required checks passed (${warned} warning${warned === 1 ? '' : 's'}).`);
  return lines.join('\n');
}

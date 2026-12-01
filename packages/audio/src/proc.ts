import { spawn } from 'node:child_process';

// The only place that starts processes. ffmpeg, ffprobe and `say` are driven through node:child_process directly
// (no wrapper libraries). Binary names default to the PATH lookup; callers that were configured with explicit paths pass `tools`.

export interface ToolPaths {
  ffmpeg?: string;
  ffprobe?: string;
  say?: string;
}

export class ProcessError extends Error {
  readonly tool: string;
  readonly exitCode: number | null;
  /** The last part of stderr, enough to see why the tool failed. */
  readonly stderrTail: string;
  constructor(tool: string, message: string, exitCode: number | null, stderrTail: string) {
    super(stderrTail === '' ? message : `${message}\n${stderrTail}`);
    this.name = 'ProcessError';
    this.tool = tool;
    this.exitCode = exitCode;
    this.stderrTail = stderrTail;
  }
}

export interface RunOptions {
  /** Written to the child's stdin, then stdin is closed. */
  stdin?: string | Uint8Array;
  /** The child is killed (SIGKILL) and the promise rejects when it runs longer than this. */
  timeoutMs?: number;
}

export interface RunResult {
  code: number;
  stdout: Buffer;
  /** stderr with carriage returns turned into newlines (ffmpeg progress and loudnorm JSON use \r). */
  stderr: string;
}

// ffmpeg can be chatty on long inputs; keep the tail, which is where summaries and errors are.
const STDERR_CAP = 4 * 1024 * 1024;
const TAIL_CHARS = 2400;

/** Run a program to completion. Resolves with the exit code whatever it is; rejects only on spawn failure or timeout. */
export function run(cmd: string, args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, [...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let stderr = '';
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;

    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > STDERR_CAP) stderr = stderr.slice(-STDERR_CAP / 2);
    });
    child.stdin.on('error', () => undefined); // the child may exit before reading its input (EPIPE); the exit code tells the story
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (timer) clearTimeout(timer);
      if (error.code === 'ENOENT') reject(new ProcessError(cmd, `${cmd} was not found: install it or pass its path`, null, ''));
      else reject(error);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      const text = stderr.replace(/\r/g, '\n');
      if (timedOut) reject(new ProcessError(cmd, `${cmd} timed out after ${options.timeoutMs} ms`, null, text.slice(-TAIL_CHARS)));
      else resolve({ code: code ?? -1, stdout: Buffer.concat(chunks), stderr: text });
    });
    if (options.timeoutMs !== undefined) {
      timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, options.timeoutMs);
    }
    child.stdin.end(options.stdin);
  });
}

async function runChecked(tool: string, cmd: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
  const result = await run(cmd, args, options);
  if (result.code !== 0) throw new ProcessError(tool, `${tool} exited with code ${result.code}`, result.code, result.stderr.slice(-TAIL_CHARS));
  return result;
}

/** ffmpeg with quiet banner/progress, overwrite enabled. Throws ProcessError on a non-zero exit. */
export function ffmpeg(args: readonly string[], tools: ToolPaths = {}, options: RunOptions = {}): Promise<RunResult> {
  return runChecked('ffmpeg', tools.ffmpeg ?? 'ffmpeg', ['-hide_banner', '-nostats', '-y', ...args], options);
}

/** ffprobe with errors only. Throws ProcessError on a non-zero exit. */
export function ffprobe(args: readonly string[], tools: ToolPaths = {}, options: RunOptions = {}): Promise<RunResult> {
  return runChecked('ffprobe', tools.ffprobe ?? 'ffprobe', ['-v', 'error', ...args], options);
}

/** macOS `say`. Throws ProcessError on a non-zero exit. */
export function say(args: readonly string[], tools: ToolPaths = {}, options: RunOptions = {}): Promise<RunResult> {
  return runChecked('say', tools.say ?? 'say', args, options);
}

/** The last JSON object printed in `text` (loudnorm's print_format=json lands in the middle of other stderr output). */
export function lastJsonObject(text: string): Record<string, string> {
  const start = text.lastIndexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('no JSON object found in ffmpeg output');
  return JSON.parse(text.slice(start, end + 1)) as Record<string, string>;
}

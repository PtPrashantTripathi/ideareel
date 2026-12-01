import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  KOKORO_PROTOCOL,
  parseWorkerLine,
  type ReadyEvent,
  type WorkerFailure,
  type WorkerRequest,
  type WorkerSuccess,
} from './kokoro-protocol.ts';

// The client side of the Kokoro worker: one child process, lazily started, speaking JSON lines (docs/design/02 section 2).
// Requests are pipelined (the worker is sequential but never idles), a crash or a timeout kills the process and respawns it with
// the in-flight requests resent (safe: the worker writes its WAV atomically and requests are idempotent), and after the retry budget
// is spent every waiting request fails with a message that says why.

export type SpawnFn = (command: string, args: readonly string[]) => ChildProcessWithoutNullStreams;

export const defaultSpawn: SpawnFn = (command, args) => nodeSpawn(command, [...args], { stdio: ['pipe', 'pipe', 'pipe'] });

export const MAX_IN_FLIGHT = 4;
export const MAX_RESPAWNS = 2;

export interface WorkerTiming {
  /** How long a fresh worker may take to load the model and say `ready`. Default 180 s (first start imports torch and warms up). */
  readyMs?: number;
  /** Delays before respawn number 1 and 2. Default [1000, 2000]. */
  backoffMs?: readonly number[];
}

export interface WorkerClientOptions {
  python: string;
  script: string;
  /** Extra worker arguments after the script path (the client passes --home and --device). */
  args: readonly string[];
  spawn?: SpawnFn;
  /** Worker stderr is appended here (the directory is created); without it stderr is only kept as the tail shown in errors. */
  logFile?: string;
  timing?: WorkerTiming;
  onNote?: (message: string) => void;
  /** Called once per worker process when it reports `ready`. */
  onReady?: (ready: ReadyEvent) => void;
}

/** The worker answered `ok: false` for one request: the request was bad or Kokoro failed on it; the worker itself is fine. */
export class KokoroWorkerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KokoroWorkerError';
  }
}

interface Pending {
  request: WorkerRequest;
  timeoutMs: number;
  resolve: (response: WorkerSuccess) => void;
  reject: (error: Error) => void;
}

const STDERR_TAIL_CHARS = 1500;

/** 600 -> "0.6", 30000 -> "30": budgets in messages, readable at both the test scale and the real one. */
const seconds = (ms: number): string => (ms >= 10_000 ? String(Math.round(ms / 1000)) : String(Math.round(ms / 100) / 10));

export class KokoroWorkerClient {
  private readonly options: WorkerClientOptions;
  private readonly spawnFn: SpawnFn;
  private readonly readyMs: number;
  private readonly backoffMs: readonly number[];

  private child: ChildProcessWithoutNullStreams | undefined;
  private ready: ReadyEvent | undefined;
  private queue: Pending[] = []; // waiting for a ready worker or a free slot
  private inFlight: Pending[] = []; // written to the worker, answered strictly in order
  private respawns = 0;
  private closed = false;
  private fatal: Error | undefined;
  private readyTimer: NodeJS.Timeout | undefined;
  private requestTimer: NodeJS.Timeout | undefined;
  private restartTimer: NodeJS.Timeout | undefined;
  private lineBuffer = '';
  private stderrTail = '';
  private logReady = false;

  constructor(options: WorkerClientOptions) {
    this.options = options;
    this.spawnFn = options.spawn ?? defaultSpawn;
    this.readyMs = options.timing?.readyMs ?? 180_000;
    this.backoffMs = options.timing?.backoffMs ?? [1000, 2000];
  }

  /** Send one request; resolves with the worker's answer. `timeoutMs` is the budget once the worker starts on it. */
  request(request: WorkerRequest, timeoutMs: number): Promise<WorkerSuccess> {
    if (this.closed) return Promise.reject(new Error('the Kokoro voice engine was closed'));
    if (this.fatal) return Promise.reject(this.fatal);
    return new Promise((resolve, reject) => {
      this.queue.push({ request, timeoutMs, resolve, reject });
      this.pump();
    });
  }

  /** Kill the worker and fail whatever is still waiting. Resolves once the process is gone. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.clearTimers();
    const child = this.child;
    this.child = undefined;
    this.rejectAll(new Error('the Kokoro voice engine was closed'));
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      child.once('close', () => resolve());
      child.kill('SIGKILL');
    });
  }

  private note(message: string): void {
    this.options.onNote?.(message);
  }

  /** Start the worker if there is work and none is running, and fill the pipeline once it is ready. */
  private pump(): void {
    if (this.closed || this.fatal || this.queue.length === 0) return;
    if (!this.child) {
      if (!this.restartTimer) this.start();
      return;
    }
    if (!this.ready) return; // sending resumes when `ready` arrives
    while (this.inFlight.length < MAX_IN_FLIGHT && this.queue.length > 0) {
      const next = this.queue.shift() as Pending;
      this.inFlight.push(next);
      this.child.stdin.write(`${JSON.stringify(next.request)}\n`);
    }
    this.armRequestTimer();
  }

  private start(): void {
    const child = this.spawnFn(this.options.python, [this.options.script, ...this.options.args]);
    this.child = child;
    this.ready = undefined;
    this.lineBuffer = '';
    child.stdin.on('error', () => undefined); // a dead worker (EPIPE) is handled by its `close` event
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.onStdout(child, chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => this.onStderr(chunk));
    child.on('error', (error) => this.failWorker(child, `could not start (${error.message})`));
    child.on('close', (code, signal) => this.failWorker(child, `exited unexpectedly (${signal ? `signal ${signal}` : `code ${code}`})`));
    this.readyTimer = setTimeout(
      () => this.failWorker(child, `did not report ready within ${seconds(this.readyMs)} s (model load stuck?)`),
      this.readyMs,
    );
  }

  /** The worker finished the head request or took too long: (re)arm the budget of the request it works on now. */
  private armRequestTimer(): void {
    if (this.requestTimer) clearTimeout(this.requestTimer);
    this.requestTimer = undefined;
    const child = this.child;
    const head = this.inFlight[0];
    if (!child || !head) return;
    // The worker is sequential: only the head request is being processed, so only its budget runs.
    this.requestTimer = setTimeout(() => this.failWorker(child, `timed out after ${seconds(head.timeoutMs)} s on one line`), head.timeoutMs);
  }

  private clearTimers(): void {
    for (const timer of [this.readyTimer, this.requestTimer, this.restartTimer]) if (timer) clearTimeout(timer);
    this.readyTimer = this.requestTimer = this.restartTimer = undefined;
  }

  private onStderr(chunk: string): void {
    this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL_CHARS);
    const file = this.options.logFile;
    if (!file) return;
    try {
      if (!this.logReady) {
        mkdirSync(path.dirname(file), { recursive: true });
        this.logReady = true;
      }
      appendFileSync(file, chunk);
    } catch {
      // a full disk or a read-only log must not take synthesis down
    }
  }

  private onStdout(child: ChildProcessWithoutNullStreams, chunk: string): void {
    if (this.child !== child) return;
    this.lineBuffer += chunk;
    let newline = this.lineBuffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.lineBuffer.slice(0, newline).trim();
      this.lineBuffer = this.lineBuffer.slice(newline + 1);
      if (line !== '') this.onLine(child, line);
      if (this.child !== child) return; // the line ended this worker
      newline = this.lineBuffer.indexOf('\n');
    }
  }

  private onLine(child: ChildProcessWithoutNullStreams, line: string): void {
    const message = parseWorkerLine(line);
    if (!message) {
      this.onStderr(`[stdout, not protocol] ${line}\n`); // a library printed to stdout despite the guard: keep it for the log
      return;
    }
    switch (message.kind) {
      case 'ready': {
        if (message.ready.protocol !== KOKORO_PROTOCOL) {
          this.failPermanently(
            child,
            new Error(
              `the Kokoro worker speaks protocol ${message.ready.protocol} but this ideareel needs ${KOKORO_PROTOCOL}: ` +
                'python/voice-worker is out of step with the CLI; update the repository and run `ideareel setup voice`.',
            ),
          );
          return;
        }
        if (this.readyTimer) clearTimeout(this.readyTimer);
        this.readyTimer = undefined;
        this.ready = message.ready;
        this.options.onReady?.(message.ready);
        this.pump();
        return;
      }
      case 'fatal':
        this.failPermanently(child, new Error(`the Kokoro worker could not start: ${message.error}`));
        return;
      case 'success':
        this.settle(message.response.id, (pending) => pending.resolve(message.response));
        return;
      case 'failure':
        this.settleFailure(message.response);
        return;
      case 'malformed':
        if (message.id !== null) this.settle(message.id, (pending) => pending.reject(new KokoroWorkerError(`malformed worker response: ${message.reason}`)));
        else this.onStderr(`[malformed worker message] ${message.reason}\n`);
        return;
    }
  }

  private settleFailure(response: WorkerFailure): void {
    const reject = (pending: Pending): void => pending.reject(new KokoroWorkerError(response.error));
    if (response.id !== null) this.settle(response.id, reject);
    else this.onStderr(`[worker error without a request id] ${response.error}\n`);
  }

  private settle(id: string, finish: (pending: Pending) => void): void {
    const index = this.inFlight.findIndex((pending) => pending.request.id === id);
    if (index < 0) return; // answer to a request that was already resent or dropped
    const [pending] = this.inFlight.splice(index, 1);
    finish(pending as Pending);
    this.armRequestTimer();
    this.pump();
  }

  /** Crash, timeout or failed start. Respawn with backoff and resend, or give up when the budget is spent. */
  private failWorker(child: ChildProcessWithoutNullStreams, reason: string): void {
    if (this.child !== child) return; // already handled (`error` and `close` both fire for a failed spawn)
    this.dropWorker(child);
    if (this.closed) return;
    this.queue = [...this.inFlight, ...this.queue]; // resend in the original order
    this.inFlight = [];
    const tail = this.stderrTail.trim() === '' ? '' : `\nlast worker output:\n${this.stderrTail.trim()}`;
    if (this.respawns >= MAX_RESPAWNS) {
      const where = this.options.logFile ? ` Details: ${this.options.logFile}` : '';
      this.fail(new Error(`the Kokoro voice worker failed ${MAX_RESPAWNS + 1} times (last: ${reason}).${where}${tail}`));
      return;
    }
    const delay = this.backoffMs[this.respawns] ?? 2000;
    this.respawns += 1;
    this.note(`Kokoro worker ${reason}; restarting in ${delay} ms (restart ${this.respawns} of ${MAX_RESPAWNS})`);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined;
      this.pump();
    }, delay);
  }

  /** A failure that a restart cannot fix (protocol mismatch, missing weights). */
  private failPermanently(child: ChildProcessWithoutNullStreams, error: Error): void {
    this.dropWorker(child);
    this.queue = [...this.inFlight, ...this.queue];
    this.inFlight = [];
    this.fail(error);
  }

  private fail(error: Error): void {
    this.fatal = error;
    this.rejectAll(error);
  }

  private dropWorker(child: ChildProcessWithoutNullStreams): void {
    this.child = undefined;
    this.ready = undefined;
    this.clearTimers();
    child.kill('SIGKILL'); // a timed-out worker may be stuck in native code: no polite shutdown
  }

  private rejectAll(error: Error): void {
    const waiting = [...this.inFlight, ...this.queue];
    this.inFlight = [];
    this.queue = [];
    for (const pending of waiting) pending.reject(error);
  }
}

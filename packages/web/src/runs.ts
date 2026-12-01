import { randomBytes } from 'node:crypto';
import { constants as osConstants } from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import type { CommandSpec } from './commands.ts';
import { ApiError } from './http.ts';
import { isProjectSlug } from './projects.ts';
import type { ChildLike, RunInfo, SpawnFn, WebServerOptions } from './types.ts';
import { errorCode, isRecord } from './util.ts';

// Runs: CLI commands the page started. Each one is a child process; its stdout is JSON lines, which are kept (the most recent 2,000) and
// replayed to anyone who subscribes, then streamed live as server-sent events. The server does not interpret the events beyond noting
// the last one and the project a `created` event names; what they mean is the page's business.

/** Two renders at once already saturate the machine (Chrome uses every core), so more than two jobs only slow each other down. */
export const MAX_RUNNING = 2;
export const MAX_EVENTS = 2000;
export const KEEP_ALIVE_MS = 15_000;
/** how long a child gets to react to SIGTERM before it is killed outright */
export const KILL_AFTER_MS = 5_000;
/** A longer line than this is not a CLI event: it is cut off so a runaway child cannot grow the server's memory without bound. */
const MAX_LINE_CHARS = 1_000_000;
const SHOWN_LINE_CHARS = 2_000;

interface BufferedEvent {
  seq: number;
  /** one line of JSON, ready to go after "data: " */
  data: string;
}

interface RunRecord {
  info: RunInfo;
  child: ChildLike;
  events: BufferedEvent[];
  nextSeq: number;
  finished: boolean;
  cancelRequested: boolean;
  killTimer: ReturnType<typeof setTimeout> | undefined;
  /** subscribers waiting for the next event */
  wakers: Set<() => void>;
}

export interface RunRegistry {
  /** Starts a command. Throws a 409 ApiError when the limits are reached. */
  start(spec: CommandSpec): RunInfo;
  /** newest first */
  list(): RunInfo[];
  get(id: string): RunInfo | null;
  /** SIGTERM now, SIGKILL after 5 s. A finished run is returned unchanged. */
  cancel(id: string): RunInfo | null;
  /** the SSE body for a run: buffered events first, then live ones, ends after the exit event */
  events(id: string): AsyncIterable<string> | null;
  /** the id of the run that is working on a project right now */
  activeRunId(slug: string): string | null;
  /** stops every child and closes every stream (server shutdown) */
  dispose(): void;
}

export interface RunRegistryOptions {
  repoRoot: string;
  cli: WebServerOptions['cli'];
  spawn: SpawnFn;
  now: () => number;
  onError?: ((error: unknown) => void) | undefined;
}

/** Splits a byte stream into lines. A multi-byte character cut by a chunk boundary is carried over, not mangled. */
function lineSplitter(onLine: (line: string) => void): { write(chunk: Buffer | string): void; end(): void } {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let overlong = false;

  const push = (text: string): void => {
    let rest = text;
    for (;;) {
      const newline = rest.indexOf('\n');
      if (newline < 0) break;
      if (overlong) overlong = false; // the end of a line that was already cut off
      else onLine(pending + rest.slice(0, newline));
      pending = '';
      rest = rest.slice(newline + 1);
    }
    if (overlong) return;
    pending += rest;
    if (pending.length > MAX_LINE_CHARS) {
      onLine(`${pending.slice(0, SHOWN_LINE_CHARS)} ... (line too long, cut off)`);
      pending = '';
      overlong = true;
    }
  };

  return {
    write: (chunk) => push(typeof chunk === 'string' ? chunk : decoder.write(chunk)),
    end: () => {
      push(decoder.end());
      if (pending !== '' && !overlong) onLine(pending);
      pending = '';
    },
  };
}

/** The project directory a `created` event names (the CLI prints an absolute path; the page only ever deals in names). */
function projectNameOf(path: string): string | null {
  const name = path.split(/[\\/]/).filter((part) => part !== '').pop();
  return name !== undefined && isProjectSlug(name) ? name : null;
}

/**
 * The status a shell would report for a process: its exit code, or 128 plus the signal number when the operating system ended it
 * (SIGTERM is 143). The page reads a number from every `exit` event, so a cancelled run must not report `null`.
 */
function exitStatus(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code;
  return signal === null ? 1 : 128 + osConstants.signals[signal];
}

const DONE: IteratorResult<string> = { value: undefined, done: true };

export function createRunRegistry(options: RunRegistryOptions): RunRegistry {
  const runs = new Map<string, RunRecord>();
  /** closers of every open event stream, so shutdown can end them */
  const openStreams = new Set<() => void>();
  const iso = (): string => new Date(options.now()).toISOString();

  const push = (record: RunRecord, data: string): void => {
    record.events.push({ seq: record.nextSeq, data });
    record.nextSeq += 1;
    if (record.events.length > MAX_EVENTS) record.events.shift();
    for (const wake of [...record.wakers]) wake();
  };
  /** Nothing may follow the exit event, so a late line from a closing pipe is dropped. */
  const emit = (record: RunRecord, event: Record<string, unknown>): void => {
    if (!record.finished) push(record, JSON.stringify(event));
  };

  function onStdout(record: RunRecord, line: string): void {
    const text = line.replace(/\r$/, '');
    if (text.trim() === '') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (!isRecord(parsed)) {
      emit(record, { event: 'log', line: text });
      return;
    }
    // the server appends the authoritative `exit` itself, with the status the operating system reported
    if (parsed.event === 'exit') return;
    if (parsed.event === 'created' && typeof parsed.project === 'string' && record.info.project === null) {
      record.info.project = projectNameOf(parsed.project);
    }
    record.info.lastEvent = parsed;
    emit(record, parsed);
  }

  /** Records how the process ended and appends the `exit` event, which is always the last one a stream delivers. */
  function finish(record: RunRecord, status: number, signal: NodeJS.Signals | null): void {
    if (record.finished) return;
    record.finished = true;
    clearTimeout(record.killTimer);
    const info = record.info;
    info.endedAt = iso();
    info.exitCode = status;
    // a cancelled run that still finished with exit code 0 did its work before the signal landed: that is a success, not a cancellation
    info.status = record.cancelRequested && (signal !== null || status !== 0) ? 'cancelled' : status === 0 ? 'done' : 'failed';
    push(record, JSON.stringify(signal === null ? { event: 'exit', code: status } : { event: 'exit', code: status, signal }));
  }

  function requestCancel(record: RunRecord): void {
    if (record.finished || record.cancelRequested) return;
    record.cancelRequested = true;
    record.child.kill('SIGTERM');
    record.killTimer = setTimeout(() => {
      if (!record.finished) record.child.kill('SIGKILL');
    }, KILL_AFTER_MS);
    record.killTimer.unref();
  }

  function attach(record: RunRecord): void {
    const { child } = record;
    const stdout = lineSplitter((line) => onStdout(record, line));
    const stderr = lineSplitter((line) => {
      if (line.trim() !== '') emit(record, { event: 'stderr', line: line.replace(/\r$/, '') });
    });
    child.stdout?.on('data', (chunk: Buffer | string) => stdout.write(chunk));
    child.stderr?.on('data', (chunk: Buffer | string) => stderr.write(chunk));
    for (const stream of [child.stdout, child.stderr]) {
      stream?.on('error', () => emit(record, { event: 'stderr', line: 'ideareel web: lost the CLI output stream' }));
    }
    // 'close' (not 'exit') fires after both pipes have drained, so every line is in the buffer before the exit event follows it
    child.once('close', (code, signal) => {
      stdout.end();
      stderr.end();
      finish(record, exitStatus(code, signal), signal);
    });
    child.once('error', (error) => {
      if (child.pid !== undefined) {
        emit(record, { event: 'stderr', line: `ideareel web: CLI process error (${errorCode(error)})` });
        return;
      }
      // never started: report it the way a shell does (127 "not found", 126 "could not run")
      emit(record, { event: 'stderr', line: `ideareel web: could not start the CLI (${errorCode(error)})` });
      finish(record, errorCode(error) === 'ENOENT' ? 127 : 126, null);
    });
  }

  /** The next buffered event at or after `cursor`. Sequence numbers are contiguous, with the oldest dropped from the front. */
  function unreadEvent(record: RunRecord, cursor: number): BufferedEvent | undefined {
    const oldest = record.events[0];
    return oldest === undefined ? undefined : record.events[Math.max(0, cursor - oldest.seq)];
  }

  function openStream(record: RunRecord): AsyncIterator<string> {
    let cursor = 0;
    let closed = false;
    let waiting: { resolve: (result: IteratorResult<string>) => void; timer: ReturnType<typeof setTimeout> } | null = null;

    const close = (): void => {
      closed = true;
      record.wakers.delete(wake);
      openStreams.delete(close);
      if (waiting !== null) {
        clearTimeout(waiting.timer);
        waiting.resolve(DONE);
        waiting = null;
      }
    };

    /** The next frame if there is one, DONE once the run is over and drained, null when the caller has to wait. */
    const take = (): IteratorResult<string> | null => {
      if (closed) return DONE;
      const event = unreadEvent(record, cursor);
      if (event !== undefined) {
        cursor = event.seq + 1;
        return { value: `data: ${event.data}\n\n`, done: false };
      }
      if (!record.finished) return null;
      close();
      return DONE;
    };

    function wake(): void {
      const parked = waiting;
      if (parked === null) return;
      waiting = null;
      const result = take();
      if (result === null) {
        waiting = parked;
        return;
      }
      clearTimeout(parked.timer);
      parked.resolve(result);
    }

    record.wakers.add(wake);
    openStreams.add(close);

    return {
      next: () => {
        const ready = take();
        if (ready !== null) return Promise.resolve(ready);
        return new Promise<IteratorResult<string>>((resolve) => {
          // a comment line every 15 s keeps proxies and the browser from deciding that a quiet run is a dead connection
          const timer = setTimeout(() => {
            waiting = null;
            resolve({ value: ': keep-alive\n\n', done: false });
          }, KEEP_ALIVE_MS);
          waiting = { resolve, timer };
        });
      },
      return: () => {
        close();
        return Promise.resolve(DONE);
      },
    };
  }

  return {
    start(spec) {
      const running = [...runs.values()].filter((record) => !record.finished);
      if (running.length >= MAX_RUNNING) {
        throw new ApiError(409, 'too_many_runs', `${MAX_RUNNING} runs are already in progress: wait for one to finish or cancel it`);
      }
      if (spec.project !== null && running.some((record) => record.info.project === spec.project)) {
        throw new ApiError(409, 'project_busy', 'a run is already working on this project: wait for it to finish or cancel it');
      }

      let child: ChildLike;
      try {
        child = options.spawn(options.cli.node, [options.cli.script, ...spec.argv], {
          cwd: options.repoRoot,
          env: options.cli.env,
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        options.onError?.(error);
        throw new ApiError(500, 'spawn_failed', `could not start the CLI (${errorCode(error)})`);
      }

      const record: RunRecord = {
        info: { id: randomBytes(6).toString('hex'), command: spec.command, project: spec.project, startedAt: iso(), endedAt: null, exitCode: null, status: 'running', lastEvent: null },
        child,
        events: [],
        nextSeq: 0,
        finished: false,
        cancelRequested: false,
        killTimer: undefined,
        wakers: new Set(),
      };
      runs.set(record.info.id, record);
      attach(record);
      return { ...record.info };
    },

    list: () => [...runs.values()].reverse().map((record) => ({ ...record.info })),

    get(id) {
      const record = runs.get(id);
      return record === undefined ? null : { ...record.info };
    },

    cancel(id) {
      const record = runs.get(id);
      if (record === undefined) return null;
      requestCancel(record);
      return { ...record.info };
    },

    events(id) {
      const record = runs.get(id);
      return record === undefined ? null : { [Symbol.asyncIterator]: () => openStream(record) };
    },

    activeRunId(slug) {
      for (const record of runs.values()) if (!record.finished && record.info.project === slug) return record.info.id;
      return null;
    },

    dispose() {
      for (const record of runs.values()) requestCancel(record);
      for (const close of [...openStreams]) close();
    },
  };
}

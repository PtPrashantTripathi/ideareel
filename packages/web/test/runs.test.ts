import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INFO, bodyJson, createHarness, errorCodeOf, fakeSpawn, makeProject, removeTempDirs, request, settle, sse, startRun, type Harness } from './helpers.ts';

// Runs: starting CLI commands, replaying and streaming their events, how a run ends, the limits, cancelling. The child process is a fake
// whose output the test writes line by line; no real process and no socket is involved.

const A = '20261130-alpha';
const B = '20261130-beta';
const C = '20261130-gamma';

let h: Harness;
beforeEach(() => {
  h = createHarness();
  for (const slug of [A, B, C]) makeProject(h.root, slug);
});
afterEach(() => {
  h.app.dispose();
  vi.useRealTimers();
  removeTempDirs();
});

/** Fake timers for the 15 s keep-alive and the 5 s kill; streams and the process-less fake child must keep running on real ticks. */
const fakeTimers = (): void => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });

const runOf = async (id: string): Promise<Record<string, unknown>> => bodyJson(await h.get(`/api/runs/${id}`));

describe('starting and listing runs', () => {
  it('reports a new run as running, with the time from the injected clock', async () => {
    const { id } = await startRun(h, { command: 'voice', project: A });
    expect(await runOf(id)).toEqual({ id, command: 'voice', project: A, startedAt: '2026-11-30T12:00:00.000Z', endedAt: null, exitCode: null, status: 'running', lastEvent: null });
  });

  it('lists runs newest first, in /api/runs and in /api/state with the server info', async () => {
    const first = await startRun(h, { command: 'voice', project: A });
    h.clock.now += 60_000;
    const second = await startRun(h, { command: 'compile', project: B });
    const runs = bodyJson(await h.get('/api/runs')).runs as { id: string }[];
    expect(runs.map((r) => r.id)).toEqual([second.id, first.id]);
    const state = bodyJson(await h.get('/api/state'));
    expect(state.version).toBe(1);
    expect(state.info).toEqual(INFO);
    expect((state.runs as { id: string }[]).map((r) => r.id)).toEqual([second.id, first.id]);
  });

  it('answers 404 for a run that does not exist or an id that cannot be one', async () => {
    for (const id of ['000000000000', 'abc', '..', 'A'.repeat(12), `${'a'.repeat(12)}0`]) {
      const res = await h.get(`/api/runs/${id}`);
      expect(res.status, id).toBe(404);
      expect(errorCodeOf(res)).toBe('run_not_found');
    }
  });

  it('learns the project of a make run from the CLI `created` event, as a name rather than a path', async () => {
    const { id, child } = await startRun(h, { command: 'make', args: { idea: 'x' } });
    expect((await runOf(id)).project).toBeNull();
    makeProject(h.root, '20261130-new-thing'); // what the CLI would have created
    child.event({ event: 'created', project: `${h.root}/videos/20261130-new-thing` });
    await settle();
    expect((await runOf(id)).project).toBe('20261130-new-thing');
    // from now on the project counts as busy, and the project list says which run is working on it
    const busy = await h.post('/api/runs', { command: 'voice', project: '20261130-new-thing' });
    expect(busy.status).toBe(409);
    expect(errorCodeOf(busy)).toBe('project_busy');
    const listed = (bodyJson(await h.get('/api/projects')).projects as { slug: string; runId: string | null }[]).find((p) => p.slug === '20261130-new-thing');
    expect(listed?.runId).toBe(id);
  });

  it('keeps the first project a run names, and ignores names that are not projects', async () => {
    const one = await startRun(h, { command: 'plan', args: { idea: 'x' } });
    one.child.event({ event: 'created', project: 'videos/20261130-first' });
    one.child.event({ event: 'created', project: 'videos/20261130-second' });
    await settle();
    expect((await runOf(one.id)).project).toBe('20261130-first');

    const two = await startRun(h, { command: 'plan', args: { idea: 'y' } });
    two.child.event({ event: 'created', project: '/somewhere/Not A Project' });
    two.child.event({ event: 'created', project: 5 });
    await settle();
    expect((await runOf(two.id)).project).toBeNull();
  });

  it('understands a Windows-style path in `created`', async () => {
    const { id, child } = await startRun(h, { command: 'make', args: { idea: 'x' } });
    child.event({ event: 'created', project: 'C:\\repo\\videos\\20261130-win' });
    await settle();
    expect((await runOf(id)).project).toBe('20261130-win');
  });
});

describe('events', () => {
  it('replays what was buffered, then streams live events, and ends after the exit event', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    child.event({ event: 'line', id: 's1.1.1', cached: false });
    child.event({ event: 'line', id: 's1.1.2', cached: true });
    await settle();

    const stream = sse(await h.get(`/api/runs/${id}/events`));
    expect(await stream.events(2)).toEqual([
      { event: 'line', id: 's1.1.1', cached: false },
      { event: 'line', id: 's1.1.2', cached: true },
    ]);
    child.event({ event: 'voice', engine: 'say', synthesized: 1, cached: 1, lines: 2 });
    expect(await stream.events(1)).toEqual([{ event: 'voice', engine: 'say', synthesized: 1, cached: 1, lines: 2 }]);
    await child.exit(0);
    expect(await stream.rest()).toEqual([{ event: 'exit', code: 0 }]);
    expect(await stream.next()).toBeNull();
  });

  it('frames every event as one `data:` line and a blank line, and sends the stream headers', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    child.event({ event: 'plan', stage: 'script', status: 'start' });
    await settle();
    const res = await h.get(`/api/runs/${id}/events`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-length']).toBeUndefined();
    const stream = sse(res);
    expect(await stream.next()).toBe(`data: ${JSON.stringify({ event: 'plan', stage: 'script', status: 'start' })}\n\n`);
    await stream.close();
  });

  it('gives a subscriber that arrives after the run has ended the whole story, then closes', async () => {
    const { id, child } = await startRun(h, { command: 'validate', project: A });
    child.event({ event: 'validate', ok: true, errors: 0, warnings: 0, diags: [] });
    await child.exit(0);
    const stream = sse(await h.get(`/api/runs/${id}/events`));
    expect(await stream.rest()).toEqual([{ event: 'validate', ok: true, errors: 0, warnings: 0, diags: [] }, { event: 'exit', code: 0 }]);
  });

  it('lets several subscribers watch one run', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    const one = sse(await h.get(`/api/runs/${id}/events`));
    const two = sse(await h.get(`/api/runs/${id}/events`));
    child.event({ event: 'line', id: 's1.1.1', cached: false });
    expect(await one.events(1)).toEqual([{ event: 'line', id: 's1.1.1', cached: false }]);
    expect(await two.events(1)).toEqual([{ event: 'line', id: 's1.1.1', cached: false }]);
    await child.exit(0);
    expect((await one.rest()).at(-1)).toEqual({ event: 'exit', code: 0 });
    expect((await two.rest()).at(-1)).toEqual({ event: 'exit', code: 0 });
  });

  it('answers 404 for the events of a run that does not exist', async () => {
    expect((await h.get('/api/runs/000000000000/events')).status).toBe(404);
  });

  it('turns lines that are not JSON objects into log events, and stderr into stderr events', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    child.out('plain text from the CLI\n');
    child.out('42\n');
    child.out('"a string"\n');
    child.out('[1, 2]\n');
    child.out('null\n');
    child.out('{ not json\n');
    child.err('Error: something broke\n');
    child.err('  at somewhere\n');
    await child.exit(1);
    const events = await sse(await h.get(`/api/runs/${id}/events`)).rest();
    expect(events).toEqual([
      { event: 'log', line: 'plain text from the CLI' },
      { event: 'log', line: '42' },
      { event: 'log', line: '"a string"' },
      { event: 'log', line: '[1, 2]' },
      { event: 'log', line: 'null' },
      { event: 'log', line: '{ not json' },
      { event: 'stderr', line: 'Error: something broke' },
      { event: 'stderr', line: '  at somewhere' },
      { event: 'exit', code: 1 },
    ]);
  });

  it('skips blank lines, strips carriage returns, and keeps a JSON object as the object it is', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    child.out('\n   \n{"event":"line","id":"s1.1.1","cached":false}\r\n\r\n');
    child.err('\n\r\n');
    await child.exit(0);
    expect(await sse(await h.get(`/api/runs/${id}/events`)).rest()).toEqual([{ event: 'line', id: 's1.1.1', cached: false }, { event: 'exit', code: 0 }]);
  });

  it('puts every event on a single line even when the CLI prints JSON with odd whitespace', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    child.out('{"event":"line",\r "id":"s1.1.1",\t"cached":true}\n');
    await child.exit(0);
    const stream = sse(await h.get(`/api/runs/${id}/events`));
    expect(await stream.next()).toBe('data: {"event":"line","id":"s1.1.1","cached":true}\n\n');
  });

  it('holds a partial line until its newline arrives, and does not mangle a character split between chunks', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    const bytes = Buffer.from('{"event":"log","text":"café 🎬"}\n');
    const cut = bytes.indexOf(0xc3) + 1; // in the middle of the two bytes of "é"
    child.stdout.write(bytes.subarray(0, cut));
    await settle();
    expect((await runOf(id)).lastEvent).toBeNull(); // no newline yet: nothing has been parsed
    child.stdout.write(bytes.subarray(cut, bytes.length - 5)); // ends inside the four bytes of the emoji
    child.stdout.write(bytes.subarray(bytes.length - 5));
    await settle();
    expect((await runOf(id)).lastEvent).toEqual({ event: 'log', text: 'café 🎬' });
    await child.exit(0);
    expect(await sse(await h.get(`/api/runs/${id}/events`)).rest()).toEqual([{ event: 'log', text: 'café 🎬' }, { event: 'exit', code: 0 }]);
  });

  it('delivers a last line that has no newline before the exit event', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    child.out('{"event":"line","id":"s1.1.1","cached":false}\n{"event":"tail"}');
    child.err('last words');
    await child.exit(2);
    expect(await sse(await h.get(`/api/runs/${id}/events`)).rest()).toEqual([
      { event: 'line', id: 's1.1.1', cached: false },
      { event: 'tail' },
      { event: 'stderr', line: 'last words' },
      { event: 'exit', code: 2 },
    ]);
  });

  it('cuts off a line that never ends instead of growing without bound, and carries on afterwards', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    child.out('x'.repeat(1_100_000));
    child.out('y'.repeat(50_000));
    child.out('\n{"event":"after"}\n');
    await child.exit(0);
    const events = await sse(await h.get(`/api/runs/${id}/events`)).rest();
    expect(events).toHaveLength(3);
    expect(String(events[0]?.line)).toContain('line too long, cut off');
    expect(String(events[0]?.line).length).toBeLessThan(3000);
    expect(events[1]).toEqual({ event: 'after' });
    expect(events[2]).toEqual({ event: 'exit', code: 0 });
  });

  it('drops an `exit` printed by the CLI: the one the server appends carries the real status', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    child.event({ event: 'exit', code: 0 });
    child.event({ event: 'line', id: 's1.1.1', cached: false });
    await child.exit(3);
    const events = await sse(await h.get(`/api/runs/${id}/events`)).rest();
    expect(events).toEqual([{ event: 'line', id: 's1.1.1', cached: false }, { event: 'exit', code: 3 }]);
  });

  it('keeps the last 2000 events and drops the oldest', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    child.stdout.write(Array.from({ length: 2100 }, (_, n) => `${JSON.stringify({ event: 'progress', n })}\n`).join(''));
    await child.exit(0);
    const events = await sse(await h.get(`/api/runs/${id}/events`)).rest();
    expect(events).toHaveLength(2000);
    expect(events[0]).toEqual({ event: 'progress', n: 101 });
    expect(events.at(-2)).toEqual({ event: 'progress', n: 2099 });
    expect(events.at(-1)).toEqual({ event: 'exit', code: 0 });
  });

  it('lets a subscriber keep up with a stream that is longer than the buffer', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    const stream = sse(await h.get(`/api/runs/${id}/events`));
    let seen = 0;
    for (let round = 0; round < 30; round += 1) {
      child.stdout.write(Array.from({ length: 100 }, (_, n) => `${JSON.stringify({ event: 'progress', n: round * 100 + n })}\n`).join(''));
      const batch = await stream.events(100);
      expect(batch[0]).toEqual({ event: 'progress', n: round * 100 });
      seen += batch.length;
    }
    expect(seen).toBe(3000);
    await child.exit(0);
    expect(await stream.rest()).toEqual([{ event: 'exit', code: 0 }]);
  });

  it('remembers the last CLI event, and not log lines, stderr or the exit', async () => {
    const { id, child } = await startRun(h, { command: 'make', args: { idea: 'x' } });
    child.event({ event: 'plan', stage: 'script', status: 'start' });
    child.event({ event: 'cost', usd: 0.4, calls: 2, cacheReadTokens: 100 });
    child.out('some prose\n');
    child.err('a warning\n');
    await settle();
    expect((await runOf(id)).lastEvent).toEqual({ event: 'cost', usd: 0.4, calls: 2, cacheReadTokens: 100 });
    await child.exit(0);
    expect((await runOf(id)).lastEvent).toEqual({ event: 'cost', usd: 0.4, calls: 2, cacheReadTokens: 100 });
  });
});

describe('how a run ends', () => {
  it('is done on exit code 0, and failed on any other code, with the time from the clock', async () => {
    const ok = await startRun(h, { command: 'voice', project: A });
    h.clock.now += 5000;
    await ok.child.exit(0);
    expect(await runOf(ok.id)).toMatchObject({ status: 'done', exitCode: 0, endedAt: '2026-11-30T12:00:05.000Z' });

    const bad = await startRun(h, { command: 'validate', project: A });
    await bad.child.exit(2);
    expect(await runOf(bad.id)).toMatchObject({ status: 'failed', exitCode: 2 });
  });

  it('reports a process the operating system ended the way a shell does: 128 plus the signal number', async () => {
    const { id, child } = await startRun(h, { command: 'render', project: A });
    await child.exit(null, 'SIGKILL');
    expect(await runOf(id)).toMatchObject({ status: 'failed', exitCode: 137 });
    expect(await sse(await h.get(`/api/runs/${id}/events`)).rest()).toEqual([{ event: 'exit', code: 137, signal: 'SIGKILL' }]);
  });

  it('is null in exitCode only while the run is going', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    expect((await runOf(id)).exitCode).toBeNull();
    await child.exit(0);
    expect((await runOf(id)).exitCode).toBe(0);
  });

  it('fails a run whose process cannot be started, says why without a path, and does not exit twice', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    child.emit('error', Object.assign(new Error(`spawn ${h.root}/node ENOENT`), { code: 'ENOENT' }));
    child.emit('close', -2, null);
    const events = await sse(await h.get(`/api/runs/${id}/events`)).rest();
    expect(events).toEqual([{ event: 'stderr', line: 'ideareel web: could not start the CLI (ENOENT)' }, { event: 'exit', code: 127 }]);
    expect(await runOf(id)).toMatchObject({ status: 'failed', exitCode: 127 });
    expect(JSON.stringify(events)).not.toContain(h.root);
  });

  it('reports 126 when the process exists but cannot be run', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    child.emit('error', Object.assign(new Error('spawn EACCES'), { code: 'EACCES' }));
    expect(await runOf(id)).toMatchObject({ status: 'failed', exitCode: 126 });
  });

  it('notes an error from a process that did start, and waits for it to end', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    child.pid = 4242;
    child.emit('error', Object.assign(new Error('kill EPERM'), { code: 'EPERM' }));
    expect((await runOf(id)).status).toBe('running');
    await child.exit(0);
    const events = await sse(await h.get(`/api/runs/${id}/events`)).rest();
    expect(events).toEqual([{ event: 'stderr', line: 'ideareel web: CLI process error (EPERM)' }, { event: 'exit', code: 0 }]);
  });

  it('survives an error on an output pipe', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    child.stdout.destroy(new Error('pipe broke'));
    await settle();
    expect((await runOf(id)).status).toBe('running');
    child.emit('close', 0, null);
    const events = await sse(await h.get(`/api/runs/${id}/events`)).rest();
    expect(events).toEqual([{ event: 'stderr', line: 'ideareel web: lost the CLI output stream' }, { event: 'exit', code: 0 }]);
  });

  it('does not accept output that arrives after the exit event', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    child.emit('close', 0, null);
    child.event({ event: 'late' });
    child.err('late\n');
    await settle();
    expect(await sse(await h.get(`/api/runs/${id}/events`)).rest()).toEqual([{ event: 'exit', code: 0 }]);
  });
});

describe('limits', () => {
  it('allows one run per project', async () => {
    const { child } = await startRun(h, { command: 'voice', project: A });
    for (const command of ['voice', 'compile', 'render', 'validate']) {
      const res = await h.post('/api/runs', { command, project: A });
      expect(res.status, command).toBe(409);
      expect(errorCodeOf(res)).toBe('project_busy');
    }
    expect(h.calls).toHaveLength(1);
    await child.exit(0);
    expect((await h.post('/api/runs', { command: 'compile', project: A })).status).toBe(202);
  });

  it('allows two runs at once and refuses a third', async () => {
    await startRun(h, { command: 'voice', project: A });
    const second = await startRun(h, { command: 'voice', project: B });
    const third = await h.post('/api/runs', { command: 'voice', project: C });
    expect(third.status).toBe(409);
    expect(errorCodeOf(third)).toBe('too_many_runs');
    await second.child.exit(0);
    expect((await h.post('/api/runs', { command: 'voice', project: C })).status).toBe(202);
  });

  it('counts a make run, which has no project yet, toward the limit of two', async () => {
    await startRun(h, { command: 'make', args: { idea: 'one' } });
    await startRun(h, { command: 'make', args: { idea: 'two' } });
    const third = await h.post('/api/runs', { command: 'plan', args: { idea: 'three' } });
    expect(third.status).toBe(409);
    expect(errorCodeOf(third)).toBe('too_many_runs');
  });

  it('does not spend a slot on a process that could not be started', async () => {
    let failNext = true;
    const { spawn } = fakeSpawn();
    const local = createHarness({
      spawn: (command, args, settings) => {
        if (failNext) {
          failNext = false;
          throw new Error('EAGAIN');
        }
        return spawn(command, args, settings);
      },
    });
    makeProject(local.root, A);
    expect((await local.post('/api/runs', { command: 'voice', project: A })).status).toBe(500);
    expect((await local.post('/api/runs', { command: 'voice', project: A })).status).toBe(202);
    local.app.dispose();
  });
});

describe('cancelling', () => {
  it('sends SIGTERM once, and the run ends as cancelled when the process dies of it', async () => {
    const { id, child } = await startRun(h, { command: 'render', project: A });
    const first = await h.del(`/api/runs/${id}`);
    expect(first.status).toBe(200);
    expect(bodyJson(first)).toMatchObject({ id, status: 'running' });
    await h.del(`/api/runs/${id}`);
    expect(child.signals).toEqual(['SIGTERM']);

    await child.exit(null, 'SIGTERM');
    expect(await runOf(id)).toMatchObject({ status: 'cancelled', exitCode: 143 });
    expect(await sse(await h.get(`/api/runs/${id}/events`)).rest()).toEqual([{ event: 'exit', code: 143, signal: 'SIGTERM' }]);
  });

  it('cancels with the bare DELETE the page sends: no body and no content type', async () => {
    const { id, child } = await startRun(h, { command: 'render', project: A });
    const res = await h.app.handle(request('DELETE', `/api/runs/${id}`, { headers: { 'content-type': undefined } }));
    expect(res.status).toBe(200);
    expect(child.signals).toEqual(['SIGTERM']);
  });

  it('also calls a run cancelled when the CLI handles SIGTERM itself and exits non-zero', async () => {
    const { id, child } = await startRun(h, { command: 'render', project: A });
    await h.del(`/api/runs/${id}`);
    await child.exit(130);
    expect(await runOf(id)).toMatchObject({ status: 'cancelled', exitCode: 130 });
  });

  it('calls a run done when it finished successfully before the signal took effect', async () => {
    const { id, child } = await startRun(h, { command: 'render', project: A });
    await h.del(`/api/runs/${id}`);
    await child.exit(0);
    expect(await runOf(id)).toMatchObject({ status: 'done', exitCode: 0 });
  });

  it('kills the process after 5 seconds if it ignores SIGTERM', async () => {
    fakeTimers();
    const { id, child } = await startRun(h, { command: 'render', project: A });
    await h.del(`/api/runs/${id}`);
    await vi.advanceTimersByTimeAsync(4999);
    expect(child.signals).toEqual(['SIGTERM']);
    await vi.advanceTimersByTimeAsync(1);
    expect(child.signals).toEqual(['SIGTERM', 'SIGKILL']);
    await child.exit(null, 'SIGKILL');
    expect(await runOf(id)).toMatchObject({ status: 'cancelled', exitCode: 137 });
  });

  it('does not kill a process that ended in time, and leaves no timer behind', async () => {
    fakeTimers();
    const { id, child } = await startRun(h, { command: 'render', project: A });
    await h.del(`/api/runs/${id}`);
    expect(vi.getTimerCount()).toBe(1);
    await child.exit(null, 'SIGTERM');
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(child.signals).toEqual(['SIGTERM']);
  });

  it('answers a finished run unchanged, without signalling anything', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    await child.exit(0);
    const res = await h.del(`/api/runs/${id}`);
    expect(res.status).toBe(200);
    expect(bodyJson(res)).toMatchObject({ id, status: 'done', exitCode: 0 });
    expect(child.signals).toEqual([]);
  });

  it('answers 404 for a run that does not exist', async () => {
    expect((await h.del('/api/runs/000000000000')).status).toBe(404);
    expect((await h.del('/api/runs/nope')).status).toBe(404);
  });

  it('frees the project once the cancelled process has gone', async () => {
    const { id, child } = await startRun(h, { command: 'render', project: A });
    await h.del(`/api/runs/${id}`);
    expect((await h.post('/api/runs', { command: 'voice', project: A })).status).toBe(409);
    await child.exit(null, 'SIGTERM');
    expect((await h.post('/api/runs', { command: 'voice', project: A })).status).toBe(202);
  });
});

describe('server-sent event streams over time', () => {
  it('sends a keep-alive comment every 15 seconds while a run is quiet', async () => {
    fakeTimers();
    const { id } = await startRun(h, { command: 'voice', project: A });
    const stream = sse(await h.get(`/api/runs/${id}/events`));
    for (let beat = 0; beat < 3; beat += 1) {
      const pending = stream.next();
      let delivered = false;
      void pending.then(() => void (delivered = true));
      await vi.advanceTimersByTimeAsync(14_999);
      await settle();
      expect(delivered, `beat ${beat}`).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBe(': keep-alive\n\n');
    }
    await stream.close();
  });

  it('delivers an event the moment it arrives and cancels the keep-alive timer for it', async () => {
    fakeTimers();
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    const stream = sse(await h.get(`/api/runs/${id}/events`));
    const pending = stream.events(1);
    await settle();
    expect(vi.getTimerCount()).toBe(1);
    child.event({ event: 'line', id: 's1.1.1', cached: false });
    expect(await pending).toEqual([{ event: 'line', id: 's1.1.1', cached: false }]);
    expect(vi.getTimerCount()).toBe(0);
    await stream.close();
  });

  it('stops delivering to a subscriber that has gone, and frees its timer', async () => {
    fakeTimers();
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    const gone = sse(await h.get(`/api/runs/${id}/events`));
    const stays = sse(await h.get(`/api/runs/${id}/events`));
    const waiting = gone.next();
    await settle();
    expect(vi.getTimerCount()).toBe(1);
    await gone.close();
    expect(await waiting).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(await gone.next()).toBeNull();

    child.event({ event: 'line', id: 's1.1.1', cached: false });
    expect(await stays.events(1)).toEqual([{ event: 'line', id: 's1.1.1', cached: false }]);
    await stays.close();
  });

  it('closes a stream on a finished run right after the replay, with no timer left', async () => {
    fakeTimers();
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    await child.exit(0);
    const stream = sse(await h.get(`/api/runs/${id}/events`));
    expect(await stream.rest()).toEqual([{ event: 'exit', code: 0 }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ends open streams and signals running processes when the server shuts down', async () => {
    const { id, child } = await startRun(h, { command: 'voice', project: A });
    const stream = sse(await h.get(`/api/runs/${id}/events`));
    const waiting = stream.next();
    await settle();
    h.app.dispose();
    expect(await waiting).toBeNull();
    expect(child.signals).toEqual(['SIGTERM']);
  });
});

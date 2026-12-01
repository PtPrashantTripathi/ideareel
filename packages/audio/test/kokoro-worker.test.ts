import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { SR, splitDisplayWords } from '@ideareel/contracts';
import {
  KokoroTts,
  KokoroUnavailableError,
  KokoroWorkerError,
  synthesizeLine,
  synthesizeLineDetailed,
  type KokoroTtsOptions,
  type WorkerRequest,
} from '../src/index.ts';
import { KokoroWorkerClient, type SpawnFn } from '../src/tts/kokoro-worker.ts';
import { FFMPEG_AVAILABLE, narratorVoice, tempDirs } from './helpers.ts';

// The Kokoro client driven through the REAL child-process path against fixtures/audio/kokoro/fake-worker.mjs (a Node script that speaks
// the worker protocol and writes real WAVs): handshake, pipelining, ordering, timeouts, respawn and resend, crashes, protocol
// mismatch, stdout noise, close(). Nothing here needs Kokoro, Python or the network; the engine-level tests also need ffmpeg.

const FAKE_WORKER = fileURLToPath(new URL('../../../fixtures/audio/kokoro/fake-worker.mjs', import.meta.url));
const dirs = tempDirs();
afterAll(() => dirs.cleanup());
const voice = narratorVoice();

interface LoggedEvent {
  ev: 'start' | 'recv' | 'done';
  id?: string;
  pid: number;
  args?: string[];
  request?: WorkerRequest;
}

/** The lock `prefetch.py` would have written for what the fake worker reports as installed. */
const LOCK = { revision: 'abcdef0123456789', versions: { kokoro: '0.9.4', torch: '2.5.1', misaki: '0.9.4' } };

/** A fresh "ideareel home" holding the fake worker's behaviour file (and a matching voice.lock.json); the fake also writes its event log and pid there. */
function makeHome(config: Record<string, unknown> = {}, lock: unknown = LOCK): string {
  // pass `null` for "no lock file" (undefined would select the default)
  const home = dirs.make('ideareel-kokoro-home-');
  writeFileSync(path.join(home, 'fake.json'), JSON.stringify(config));
  if (lock !== null) writeFileSync(path.join(home, 'voice.lock.json'), JSON.stringify(lock));
  return home;
}

const events = (home: string): LoggedEvent[] => {
  const file = path.join(home, 'events.log');
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as LoggedEvent)
    : [];
};
const starts = (home: string): number => events(home).filter((e) => e.ev === 'start').length;
const trace = (home: string): string[] => events(home).filter((e) => e.ev !== 'start').map((e) => `${e.ev}:${e.id}`);

const request = (home: string, id: string, text: string): WorkerRequest => ({
  id,
  text,
  voice: 'af_heart',
  speed: 1,
  lang: 'a',
  seed: 7,
  out: path.join(home, `${id}.wav`),
});

function makeClient(home: string, extra: Partial<ConstructorParameters<typeof KokoroWorkerClient>[0]> = {}): { client: KokoroWorkerClient; notes: string[] } {
  const notes: string[] = [];
  const client = new KokoroWorkerClient({
    python: process.execPath,
    script: FAKE_WORKER,
    args: ['--home', home, '--device', 'cpu'],
    logFile: path.join(home, 'logs', 'tts-worker.log'),
    timing: { backoffMs: [20, 20] },
    onNote: (note) => notes.push(note),
    ...extra,
  });
  return { client, notes };
}

describe('worker client over a real child process', () => {
  it('starts the worker lazily, waits for ready, and answers a request', async () => {
    const home = makeHome();
    const spawned: { command: string; args: readonly string[] }[] = [];
    const spawnFn: SpawnFn = (command, args) => {
      spawned.push({ command, args });
      return spawn(command, [...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    };
    const ready: unknown[] = [];
    const { client } = makeClient(home, { spawn: spawnFn, onReady: (r) => ready.push(r) });
    expect(spawned).toHaveLength(0); // nothing starts until the first request
    const response = await client.request(request(home, 'r1', 'alpha beta'), 10_000);
    expect(response).toMatchObject({ id: 'r1', ok: true, sr: 24000 });
    expect(response.tokens.map((t) => t.text)).toEqual(['alpha', 'beta']);
    expect(spawned).toEqual([{ command: process.execPath, args: [FAKE_WORKER, '--home', home, '--device', 'cpu'] }]);
    expect(ready).toEqual([{ protocol: 1, device: 'cpu', versions: { kokoro: '0.9.4', torch: '2.5.1' } }]);
    expect(existsSync(path.join(home, 'r1.wav'))).toBe(true);
    await client.close();
  });

  it('pipelines up to four requests and answers every caller with its own result, in order', async () => {
    const home = makeHome();
    const { client } = makeClient(home);
    const texts = ['SLOW one', 'SLOW one two', 'SLOW one two three', 'SLOW a b c d', 'SLOW a b c d e', 'SLOW a b c d e f'];
    const results = await Promise.all(texts.map((text, i) => client.request(request(home, `r${i + 1}`, text), 10_000)));
    expect(results.map((r) => r.id)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6']);
    expect(results.map((r) => r.tokens.length)).toEqual([2, 3, 4, 5, 6, 7]);
    // four are on the wire before the first answer; the fifth is sent only once a slot frees up
    expect(trace(home)).toEqual([
      'recv:r1', 'recv:r2', 'recv:r3', 'recv:r4', 'done:r1', 'recv:r5', 'done:r2', 'recv:r6', 'done:r3', 'done:r4', 'done:r5', 'done:r6',
    ]);
    expect(starts(home)).toBe(1);
    await client.close();
  });

  it('reports a failed request without restarting the worker', async () => {
    const home = makeHome();
    const { client, notes } = makeClient(home);
    await expect(client.request(request(home, 'r1', 'ERROR now'), 10_000)).rejects.toThrow(KokoroWorkerError);
    await expect(client.request(request(home, 'r2', 'ERROR again'), 10_000)).rejects.toThrow('fake failure');
    await expect(client.request(request(home, 'r3', 'fine'), 10_000)).resolves.toMatchObject({ id: 'r3' });
    expect(starts(home)).toBe(1);
    expect(notes).toEqual([]);
    await client.close();
  });

  it('kills a worker that stops answering, respawns it and resends every in-flight request', async () => {
    const home = makeHome();
    const { client, notes } = makeClient(home);
    const [first, second] = await Promise.all([
      client.request(request(home, 'r1', 'HANG-ONCE alpha beta'), 600),
      client.request(request(home, 'r2', 'gamma'), 600),
    ]);
    expect(first.tokens.map((t) => t.text)).toEqual(['HANG-ONCE', 'alpha', 'beta']);
    expect(second.tokens.map((t) => t.text)).toEqual(['gamma']);
    const log = events(home);
    expect(log.filter((e) => e.ev === 'start')).toHaveLength(2);
    expect(new Set(log.map((e) => e.pid)).size).toBe(2); // a different process answered
    expect(log.filter((e) => e.ev === 'recv').map((e) => e.id)).toEqual(['r1', 'r2', 'r1', 'r2']); // resent, in the original order
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/timed out after 0.6 s on one line; restarting in 20 ms \(restart 1 of 2\)/);
    await client.close();
  });

  it('recovers from one crash, mid-pipeline', async () => {
    const home = makeHome();
    const { client, notes } = makeClient(home);
    const results = await Promise.all([
      client.request(request(home, 'r1', 'one'), 10_000),
      client.request(request(home, 'r2', 'CRASH-ONCE two'), 10_000),
      client.request(request(home, 'r3', 'three'), 10_000),
    ]);
    expect(results.map((r) => r.id)).toEqual(['r1', 'r2', 'r3']);
    expect(starts(home)).toBe(2);
    expect(notes[0]).toMatch(/exited unexpectedly \(code 3\); restarting in 20 ms/);
    await client.close();
  });

  it('gives up after the third failure with a clear error, and stays failed', async () => {
    const home = makeHome();
    const { client, notes } = makeClient(home);
    const failure = await client.request(request(home, 'r1', 'CRASH-ALWAYS'), 10_000).then(
      () => undefined,
      (error: Error) => error,
    );
    expect(failure?.message).toMatch(/failed 3 times \(last: exited unexpectedly \(code 3\)\)/);
    expect(failure?.message).toContain(path.join(home, 'logs', 'tts-worker.log'));
    expect(failure?.message).toContain('fake worker: starting'); // the worker's own last words are in the message
    expect(starts(home)).toBe(3); // the first start plus the two allowed respawns
    expect(notes).toHaveLength(2);
    await expect(client.request(request(home, 'r2', 'fine'), 10_000)).rejects.toThrow(/failed 3 times/);
    expect(starts(home)).toBe(3); // no fourth attempt
  });

  it('refuses a worker that speaks another protocol, without respawning', async () => {
    const home = makeHome({ protocol: 2 });
    const { client, notes } = makeClient(home);
    await expect(client.request(request(home, 'r1', 'alpha'), 10_000)).rejects.toThrow(/protocol 2 but this ideareel needs 1/);
    await expect(client.request(request(home, 'r2', 'alpha'), 10_000)).rejects.toThrow(/protocol 2/);
    expect(starts(home)).toBe(1);
    expect(notes).toEqual([]);
  });

  it('reports a fatal start-up error (missing weights) as is, without respawning', async () => {
    const home = makeHome({ fatal: 'FileNotFoundError: kokoro-v1_0.pth (run `ideareel setup voice`)' });
    const { client } = makeClient(home);
    await expect(client.request(request(home, 'r1', 'alpha'), 10_000)).rejects.toThrow(/could not start: FileNotFoundError: kokoro-v1_0.pth/);
    expect(starts(home)).toBe(1);
  });

  it('treats a worker that never says ready as failed, after the ready timeout', async () => {
    const home = makeHome();
    const silent = path.join(home, 'silent.mjs');
    writeFileSync(silent, 'setInterval(() => undefined, 1000);\n');
    const { client, notes } = makeClient(home, { script: silent, timing: { readyMs: 200, backoffMs: [10, 10] } });
    await expect(client.request(request(home, 'r1', 'alpha'), 10_000)).rejects.toThrow(/did not report ready within 0.2 s/);
    expect(notes).toHaveLength(2);
  });

  it('survives library noise on stdout and keeps it, and the worker stderr, in the log file', async () => {
    const home = makeHome({ noise: true });
    const { client } = makeClient(home);
    await expect(client.request(request(home, 'r1', 'alpha beta'), 10_000)).resolves.toMatchObject({ id: 'r1' });
    await client.close();
    const log = readFileSync(path.join(home, 'logs', 'tts-worker.log'), 'utf8');
    expect(log).toContain('fake worker: starting');
    expect(log).toContain('[stdout, not protocol] Loading weights (this line is not JSON)');
    expect(log).toContain('[stdout, not protocol] stray library output');
  });

  it('close() kills the worker, fails what is waiting and refuses new work', async () => {
    const home = makeHome();
    const { client } = makeClient(home);
    await client.request(request(home, 'r1', 'alpha'), 10_000);
    const pid = Number(readFileSync(path.join(home, 'pid'), 'utf8'));
    const waiting = client.request(request(home, 'r2', 'SLOW beta'), 10_000);
    const rejected = expect(waiting).rejects.toThrow(/closed/);
    await client.close();
    await rejected;
    expect(() => process.kill(pid, 0)).toThrow(); // the process is gone
    await expect(client.request(request(home, 'r3', 'gamma'), 10_000)).rejects.toThrow(/closed/);
    await expect(client.close()).resolves.toBeUndefined(); // idempotent
    expect(starts(home)).toBe(1);
  });

  it('close() before anything started is a no-op', async () => {
    const home = makeHome();
    const { client } = makeClient(home);
    await client.close();
    expect(starts(home)).toBe(0);
  });
});

// ---------------------------------------------------------------- the engine

function makeEngine(home: string, extra: KokoroTtsOptions = {}): { engine: KokoroTts; notes: string[] } {
  const notes: string[] = [];
  const engine = new KokoroTts({
    pythonBin: process.execPath,
    workerScript: FAKE_WORKER,
    home,
    scratchDir: dirs.make('ideareel-kokoro-scratch-'),
    onNote: (note) => notes.push(note),
    timing: { backoffMs: [20, 20] },
    ...extra,
  });
  return { engine, notes };
}

describe('KokoroTts without a setup', () => {
  it('says how to set up when the venv python is missing', async () => {
    const home = dirs.make();
    const engine = new KokoroTts({ home });
    const error = await engine.synthesize({ text: 'hi', spoken: 'hi', voice, seed: 's' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KokoroUnavailableError);
    expect((error as Error).message).toMatch(/ideareel setup voice/);
    expect((error as Error).message).toContain(path.join(home, 'venv', 'bin', 'python'));
    await engine.close();
  });

  it('says so when the worker script is missing (python is there)', async () => {
    const engine = new KokoroTts({ home: dirs.make(), pythonBin: process.execPath, workerScript: '/nonexistent/tts_worker.py' });
    await expect(engine.synthesize({ text: 'hi', spoken: 'hi', voice, seed: 's' })).rejects.toThrow(/worker script not found: \/nonexistent\/tts_worker.py/);
  });

  it('starts <home>/venv/bin/python on the repository worker by default, with the home and device as arguments', async () => {
    const home = dirs.make();
    const python = path.join(home, 'venv', 'bin', 'python');
    mkdirSync(path.dirname(python), { recursive: true });
    writeFileSync(python, `#!/bin/sh\necho "$@" > "${path.join(home, 'args.txt')}"\nexit 1\n`);
    chmodSync(python, 0o755);
    const engine = new KokoroTts({ home, timing: { backoffMs: [10, 10] } });
    await expect(engine.synthesize({ text: 'hi', spoken: 'hi', voice, seed: 's' })).rejects.toThrow(/failed 3 times/);
    const repoWorker = path.join(fileURLToPath(new URL('../../../python/voice-worker/', import.meta.url)), 'tts_worker.py');
    expect(existsSync(repoWorker)).toBe(true);
    expect(readFileSync(path.join(home, 'args.txt'), 'utf8').trim()).toBe(`${repoWorker} --home ${home} --device cpu`);
    await engine.close();
  });

  it('rejects voices that are not English Kokoro voices, and voices with no kokoro preset, before starting anything', async () => {
    const home = makeHome();
    const { engine } = makeEngine(home);
    const request = { text: 'hi', spoken: 'hi', seed: 's' };
    await expect(engine.synthesize({ ...request, voice: { ...voice, kokoro: { voice: 'ef_dora', speed: 1 } } })).rejects.toThrow(/not an English voice id/);
    await expect(engine.synthesize({ ...request, voice: { ...voice, kokoro: { voice: 'af_heart,bm_george', speed: 1 } } })).rejects.toThrow(/mixes American/);
    await expect(engine.synthesize({ ...request, voice: { ...voice, kokoro: undefined } })).rejects.toThrow(/has no "kokoro" preset/);
    expect(starts(home)).toBe(0);
  });
});

describe('KokoroTts fingerprint', () => {
  it('comes from voice.lock.json, not from the worker, so it is the same before and after the worker starts', async () => {
    const home = makeHome({ versions: { kokoro: '9.9.9', torch: '0' } }); // the running worker disagrees on purpose
    const { engine, notes } = makeEngine(home);
    const before = engine.fingerprint();
    expect(before).toBe('kokoro/1:0.9.4:cpu:2.5.1:abcdef01');
    if (FFMPEG_AVAILABLE) {
      await engine.synthesize({ text: 'alpha beta', spoken: 'alpha beta', voice, seed: 's' });
      expect(notes).toContain('Kokoro 9.9.9 is installed but voice.lock.json says 0.9.4: rerun `ideareel setup voice`');
    }
    expect(engine.fingerprint()).toBe(before);
    expect(makeEngine(home).engine.fingerprint()).toBe(before); // and across runs (a new engine on the same install)
    await engine.close();
  });

  it('is stable without a lock too, and the device and the install change it', () => {
    const bare = makeEngine(makeHome({}, null));
    expect(bare.engine.fingerprint()).toBe('kokoro/1:unlocked:cpu');
    expect(bare.engine.fingerprint()).toBe(bare.engine.fingerprint());

    const home = makeHome();
    const base = makeEngine(home).engine.fingerprint();
    expect(makeEngine(home, { device: 'mps' }).engine.fingerprint()).toBe('kokoro/1:0.9.4:mps:2.5.1:abcdef01');
    expect(makeEngine(home, { device: 'mps' }).engine.fingerprint()).not.toBe(base);

    const upgraded = makeHome({}, { ...LOCK, versions: { ...LOCK.versions, kokoro: '0.9.5' } });
    expect(makeEngine(upgraded).engine.fingerprint()).not.toBe(base);
    const newWeights = makeHome({}, { ...LOCK, revision: '99999999aaaa' });
    expect(makeEngine(newWeights).engine.fingerprint()).not.toBe(base);
  });

  it('survives a corrupt lock file', () => {
    const home = makeHome({}, null);
    writeFileSync(path.join(home, 'voice.lock.json'), '{not json');
    expect(makeEngine(home).engine.fingerprint()).toBe('kokoro/1:unlocked:cpu');
  });
});

describe.skipIf(!FFMPEG_AVAILABLE)('KokoroTts synthesis through the fake worker', () => {
  it('returns 48 kHz mono audio with native word times at the token times', async () => {
    const home = makeHome();
    const { engine, notes } = makeEngine(home);
    const text = 'alpha beta gamma delta';
    const result = await engine.synthesize({ text, spoken: text, voice, seed: 's' });
    expect(result.timing).toBe('native');
    expect(result.words).toHaveLength(4);
    // the fake says word k runs from 50 + 250 k ms for 200 ms; resampling to 48 kHz must not shift it
    result.words.forEach((w, k) => {
      expect(w.i).toBe(k);
      expect(w.est).toBeUndefined();
      expect(Math.abs(w.t0 - (0.05 + 0.25 * k) * SR)).toBeLessThanOrEqual(2);
      expect(Math.abs(w.t1 - (0.25 + 0.25 * k) * SR)).toBeLessThanOrEqual(2);
    });
    expect(Math.abs(result.pcm.length - 1.1 * SR)).toBeLessThan(0.01 * SR);
    expect(Math.max(...result.pcm)).toBeGreaterThan(0.25); // the sine bursts are really there
    expect(notes).toEqual([]);
    await engine.close();
  });

  it('sends what is to be spoken, the preset, an integer seed derived from the seed string, and a private output path', async () => {
    const home = makeHome();
    const scratch = dirs.make('ideareel-kokoro-scratch-');
    const { engine } = makeEngine(home, { scratchDir: scratch });
    const text = 'Use the SQL now';
    const spoken = 'Use the S Q L now';
    await engine.synthesize({ text, spoken, voice: { ...voice, kokoro: { voice: 'bm_george', speed: 0.9 } }, seed: 'line-seed' });
    await engine.synthesize({ text, spoken, voice, seed: 'line-seed' });
    const [first, second] = events(home).filter((e) => e.ev === 'recv');
    expect(first?.request).toMatchObject({ text: spoken, voice: 'bm_george', speed: 0.9, lang: 'b' });
    expect(second?.request).toMatchObject({ voice: 'af_heart', speed: 1, lang: 'a' });
    expect(Number.isInteger(first?.request?.seed)).toBe(true);
    expect(first?.request?.seed).toBe(second?.request?.seed); // same seed string, same number
    expect(first?.request?.seed).toBeGreaterThanOrEqual(0);
    expect(first?.request?.out.startsWith(path.join(scratch, 'ideareel-kokoro-'))).toBe(true);
    expect(path.isAbsolute(first?.request?.out ?? '')).toBe(true);
    expect(readdirSync(scratch)).toEqual([]); // temp WAVs are gone
    await engine.synthesize({ text, spoken, voice, seed: 'other-seed' });
    expect(events(home).filter((e) => e.ev === 'recv')[2]?.request?.seed).not.toBe(first?.request?.seed);
    await engine.close();
  });

  it('times spelled-out acronyms against the display words (spoken has more words than text)', async () => {
    const { engine } = makeEngine(makeHome());
    const result = await engine.synthesize({ text: 'Use the SQL now', spoken: 'Use the S Q L now', voice, seed: 's' });
    expect(result.timing).toBe('native');
    // spoken tokens: Use(0) the(1) S(2) Q(3) L(4) now(5); the display word "SQL" spans tokens 2..4
    expect(result.words.map((w) => w.i)).toEqual([0, 1, 2, 3]);
    expect(Math.abs((result.words[2]?.t0 ?? 0) - (0.05 + 0.25 * 2) * SR)).toBeLessThanOrEqual(2);
    expect(Math.abs((result.words[2]?.t1 ?? 0) - (0.05 + 0.25 * 4 + 0.2) * SR)).toBeLessThanOrEqual(2);
    expect(Math.abs((result.words[3]?.t0 ?? 0) - (0.05 + 0.25 * 5) * SR)).toBeLessThanOrEqual(2);
    await engine.close();
  });

  it('falls back to proportional times, and says so, when pred_dur does not match', async () => {
    const { engine, notes } = makeEngine(makeHome());
    const result = await engine.synthesize({ text: 'BADDUR alpha beta', spoken: 'BADDUR alpha beta', voice, seed: 's' });
    expect(result.timing).toBe('proportional');
    expect(result.words.every((w) => w.est === true)).toBe(true);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/Kokoro word times unusable \(pred_dur has \d+ entries for \d+ phonemes/);
    await engine.close();
  });

  it('recovers from a hung worker end to end', async () => {
    const home = makeHome();
    const { engine, notes } = makeEngine(home, { timing: { backoffMs: [20, 20], requestMs: () => 700 } });
    const result = await engine.synthesize({ text: 'HANG-ONCE alpha', spoken: 'HANG-ONCE alpha', voice, seed: 's' });
    expect(result.timing).toBe('native');
    expect(starts(home)).toBe(2);
    expect(notes[0]).toMatch(/restarting/);
    await engine.close();
  });

  it('close() kills the worker and the engine then refuses work', async () => {
    const home = makeHome();
    const { engine } = makeEngine(home);
    await engine.synthesize({ text: 'alpha', spoken: 'alpha', voice, seed: 's' });
    const pid = Number(readFileSync(path.join(home, 'pid'), 'utf8'));
    await engine.close();
    expect(() => process.kill(pid, 0)).toThrow();
    await expect(engine.synthesize({ text: 'beta', spoken: 'beta', voice, seed: 's' })).rejects.toThrow(/closed/);
    await engine.close();
  });
});

describe.skipIf(!FFMPEG_AVAILABLE)('KokoroTts inside synthesizeLine', () => {
  const LINE = 'The bill goes to the House, then the Senate.';

  it('caches by a key that is the same in every run, and re-bases word times onto the trimmed audio', async () => {
    const home = makeHome();
    const cacheDir = dirs.make('ideareel-kokoro-cache-');

    const first = makeEngine(home);
    const made = await synthesizeLineDetailed({ engine: first.engine, text: LINE, voice, seed: 's1', cacheDir });
    await first.engine.close();
    expect(made.cacheHit).toBe(false);
    expect(made.facts.timing).toBe('native');
    expect(events(home).filter((e) => e.ev === 'recv')).toHaveLength(1);

    // a second run on the same install: a NEW engine, no worker started, same key -> cache hit
    const second = makeEngine(home);
    const again = await synthesizeLineDetailed({ engine: second.engine, text: LINE, voice, seed: 's1', cacheDir });
    expect(again.cacheHit).toBe(true);
    expect(again.facts.key).toBe(made.facts.key);
    expect(events(home).filter((e) => e.ev === 'recv')).toHaveLength(1); // the worker was never asked again
    expect(starts(home)).toBe(1);
    await second.engine.close();

    // another seed is another line; another install (new weights) is another key
    const otherHome = makeHome({}, { ...LOCK, revision: 'ffffffff00000000' });
    const other = makeEngine(otherHome);
    const rebuilt = await synthesizeLineDetailed({ engine: other.engine, text: LINE, voice, seed: 's1', cacheDir });
    expect(rebuilt.cacheHit).toBe(false);
    expect(rebuilt.facts.key).not.toBe(made.facts.key);
    await other.engine.close();
  });

  it('keeps word times monotone and inside the audio after trimming', async () => {
    const home = makeHome();
    const { engine } = makeEngine(home);
    const facts = await synthesizeLine({ engine, text: LINE, voice, seed: 's', cacheDir: dirs.make('ideareel-kokoro-cache-') });
    await engine.close();
    const words = splitDisplayWords(LINE);
    expect(facts.words.map((w) => w.i)).toEqual(words.map((_, i) => i));
    let previousEnd = 0;
    for (const w of facts.words) {
      expect(w.est).toBeUndefined();
      expect(w.t0).toBeGreaterThanOrEqual(previousEnd);
      expect(w.t1).toBeGreaterThan(w.t0);
      expect(w.t1).toBeLessThanOrEqual(facts.samples);
      previousEnd = w.t1;
    }
    // the fake leaves 50 ms before the first word; trimming keeps 10 ms of it, so the first word starts at about 10 ms
    expect(Math.abs((facts.words[0]?.t0 ?? 0) - 0.01 * SR)).toBeLessThan(0.003 * SR);
    // and the audio around the last word is trimmed to 10 ms
    expect(facts.samples - (facts.words[words.length - 1]?.t1 ?? 0)).toBeLessThan(0.02 * SR);
  });

  it('works with the proportional fallback too (still monotone, inside the audio, est)', async () => {
    const { engine } = makeEngine(makeHome());
    const facts = await synthesizeLine({ engine, text: 'BADDUR alpha beta gamma', voice, seed: 's', cacheDir: dirs.make('ideareel-kokoro-cache-') });
    await engine.close();
    expect(facts.timing).toBe('proportional');
    let previousEnd = 0;
    for (const w of facts.words) {
      expect(w.est).toBe(true);
      expect(w.t0).toBeGreaterThanOrEqual(previousEnd);
      expect(w.t1).toBeLessThanOrEqual(facts.samples);
      previousEnd = w.t1;
    }
  });
});

describe('log file', () => {
  it('is created (with its directory) on demand', async () => {
    const home = makeHome();
    expect(existsSync(path.join(home, 'logs'))).toBe(false);
    const { client } = makeClient(home);
    await client.request(request(home, 'r1', 'alpha'), 10_000);
    await client.close();
    expect(existsSync(path.join(home, 'logs', 'tts-worker.log'))).toBe(true);
  });
});

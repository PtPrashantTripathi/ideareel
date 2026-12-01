import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { KokoroWorkerError, type WorkerRequest } from '../src/index.ts';
import { KokoroWorkerClient } from '../src/tts/kokoro-worker.ts';
import { tempDirs } from './helpers.ts';

// The Python side, checked as far as it can be without Kokoro: syntax, and the worker's own control flow (protocol, fd-1 guard, chunk
// offsets, error replies, seeding, device handling) run for real against small STAND-IN modules for torch, kokoro, misaki and
// soundfile that implement only the API surface the worker documents. This proves the worker is wired the way its comments say; it
// does NOT prove the real kokoro 0.9.4 behaves like the stand-ins. Skipped when no python3 is installed.

const VOICE_WORKER = fileURLToPath(new URL('../../../python/voice-worker/', import.meta.url));
const WORKER_PY = path.join(VOICE_WORKER, 'tts_worker.py');
const PREFETCH_PY = path.join(VOICE_WORKER, 'prefetch.py');
const dirs = tempDirs();
afterAll(() => dirs.cleanup());

const probe = spawnSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' });
const PYTHON = probe.status === 0 ? probe.stdout.trim() : undefined;
if (!PYTHON) console.warn('[audio tests] python3 not found on PATH: the voice-worker Python tests are SKIPPED');

const STUBS: Record<string, string> = {
  'torch.py': `
__version__ = "0.0.0-stub"
SEED = None

class _Mps:
    @staticmethod
    def is_available():
        return False

class backends:
    mps = _Mps

def manual_seed(n):
    global SEED
    SEED = n

class Tensor:
    def __init__(self, data):
        self.data = list(data)
    def detach(self): return self
    def cpu(self): return self
    def float(self): return self
    def reshape(self, *shape): return self
    def numel(self): return len(self.data)
    def tolist(self): return list(self.data)
    def numpy(self): return self.data

def cat(parts):
    out = []
    for part in parts:
        out.extend(part.data)
    return Tensor(out)
`,
  'misaki/__init__.py': '__version__ = "0.9.4-stub"\n',
  'soundfile.py': `
import struct
__version__ = "0.0-stub"

def write(path, data, sr, subtype=None, format=None):
    assert subtype == "FLOAT" and format == "WAV", (subtype, format)
    payload = struct.pack("<%df" % len(data), *data)
    with open(path, "wb") as handle:
        handle.write(b"RIFF" + struct.pack("<I", 36 + len(payload)) + b"WAVEfmt ")
        handle.write(struct.pack("<IHHIIHH", 16, 3, 1, sr, sr * 4, 4, 32) + b"data" + struct.pack("<I", len(payload)) + payload)
`,
  // KPipeline.__call__ as documented: yields Result(graphemes, phonemes, tokens, output=Output(audio, pred_dur)); token times are
  // seconds relative to their chunk. The text is cut into chunks at " | " so a test can ask for several. It also pollutes stdout.
  'kokoro/__init__.py': `
import os
import torch
__version__ = "0.9.4-stub"

class KModel:
    def __init__(self, repo_id=None):
        assert repo_id == "hexgrad/Kokoro-82M", repo_id
        if os.path.exists(os.path.join(os.path.dirname(__file__), "BREAK")):
            raise RuntimeError("weights are not available offline")
        print("stub kokoro: loading the model (a print on sys.stdout)")
    def to(self, device): return self
    def eval(self): return self

class MToken:
    def __init__(self, text, whitespace, start_ts, end_ts, phonemes):
        self.text, self.whitespace, self.start_ts, self.end_ts, self.phonemes = text, whitespace, start_ts, end_ts, phonemes

class Output:
    def __init__(self, audio, pred_dur):
        self.audio, self.pred_dur = audio, pred_dur

class Result:
    def __init__(self, graphemes, phonemes, tokens, output):
        self.graphemes, self.phonemes, self.tokens, self.output = graphemes, phonemes, tokens, output

class KPipeline:
    def __init__(self, lang_code, repo_id=None, model=None):
        assert repo_id == "hexgrad/Kokoro-82M" and model is not None and lang_code in ("a", "b")
        self.lang_code = lang_code
    def __call__(self, text, voice=None, speed=1, split_pattern=r"\\n+"):
        assert split_pattern is None
        os.write(1, b"native library noise written to fd 1\\n")
        print("python noise written to sys.stdout")
        for piece in text.split(" | "):
            words = piece.split()
            tokens, at = [], 0.0
            for k, word in enumerate(words):
                tokens.append(MToken(word, " " if k < len(words) - 1 else "", at, at + 0.1, "x" * len(word)))
                at += 0.1
            ps = " ".join("x" * len(w) for w in words)
            dur = [3] + [2] * len(ps) + [3]
            audio = torch.Tensor([0.1] * (sum(dur) * 600))
            label = "seed=%s voice=%s speed=%s lang=%s | %s" % (torch.SEED, voice, speed, self.lang_code, piece)
            yield Result(label, ps, tokens, Output(audio, torch.Tensor(dur)))
`,
  // prefetch.py's only import: records the environment it was called with and fakes a snapshot directory.
  'huggingface_hub.py': `
import os

def snapshot_download(repo_id=None, allow_patterns=None):
    assert repo_id == "hexgrad/Kokoro-82M"
    snapshot = os.path.join(os.environ["HF_HOME"], "hub", "models--hexgrad--Kokoro-82M", "snapshots", "abc123def456")
    for name in allow_patterns:
        if "nope" in name:
            continue  # an unknown voice id does not exist in the repository
        target = os.path.join(snapshot, name)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        open(target, "w").close()
    with open(os.path.join(snapshot, "offline.txt"), "w") as handle:
        handle.write(os.environ.get("HF_HUB_OFFLINE", "unset"))
    return snapshot
`,
  // runs one of the real scripts with the stand-ins first on sys.path
  'launch.py': `
import os, runpy, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "stubs"))
script = sys.argv[1]
sys.argv = [script] + sys.argv[2:]
runpy.run_path(script, run_name="__main__")
`,
};

function makeStubs(): { dir: string; launcher: string } {
  const dir = dirs.make('ideareel-kokoro-py-');
  for (const [name, source] of Object.entries(STUBS)) {
    const target = path.join(dir, name === 'launch.py' ? name : path.join('stubs', name));
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, source.trimStart());
  }
  return { dir, launcher: path.join(dir, 'launch.py') };
}

describe.skipIf(!PYTHON)('python voice worker', () => {
  const python = PYTHON as string;

  it('has valid syntax (tts_worker.py and prefetch.py)', () => {
    for (const file of [WORKER_PY, PREFETCH_PY]) {
      const result = spawnSync(python, ['-c', 'import ast, sys; ast.parse(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1])', file], { encoding: 'utf8' });
      expect({ file: path.basename(file), status: result.status, stderr: result.stderr }).toEqual({ file: path.basename(file), status: 0, stderr: '' });
    }
  });

  function client(extra: { args?: string[]; stubs?: ReturnType<typeof makeStubs>; onReady?: (ready: unknown) => void } = {}): { client: KokoroWorkerClient; home: string; stubs: ReturnType<typeof makeStubs>; log: string } {
    const stubs = extra.stubs ?? makeStubs();
    const home = path.join(stubs.dir, 'home');
    const log = path.join(home, 'logs', 'tts-worker.log');
    return {
      client: new KokoroWorkerClient({
        python,
        script: stubs.launcher,
        args: [WORKER_PY, '--home', home, ...(extra.args ?? ['--device', 'cpu'])],
        logFile: log,
        onReady: extra.onReady,
        timing: { readyMs: 20_000, backoffMs: [10, 10] },
      }),
      home,
      stubs,
      log,
    };
  }
  const request = (home: string, overrides: Partial<WorkerRequest> = {}): WorkerRequest => ({
    id: 'r1',
    text: 'one two | three four',
    voice: 'af_heart',
    speed: 1,
    lang: 'a',
    seed: 42,
    out: path.join(home, 'line.wav'),
    ...overrides,
  });

  it('reports ready, then answers with raw facts: chunk offsets, continuous token times, a float WAV', async () => {
    const ready: unknown[] = [];
    const made = client({ onReady: (r) => ready.push(r) });
    mkdirSync(made.home, { recursive: true });
    const response = await made.client.request(request(made.home), 20_000);
    await made.client.close();

    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ protocol: 1, device: 'cpu', versions: { torch: '0.0.0-stub' } });
    expect((ready[0] as { versions: Record<string, string> }).versions['python']).toMatch(/^3\./);

    // chunk 1 "one two": 7 phoneme chars, 9 durations, (3 + 14 + 3) * 600 samples; chunk 2 "three four": 10 chars, 12 durations
    expect(response).toMatchObject({ id: 'r1', ok: true, sr: 24000 });
    expect(response.chunks).toEqual([
      { start: 0, samples: 12000, n_ps: 7, n_dur: 9 },
      { start: 12000, samples: 15600, n_ps: 10, n_dur: 12 },
    ]);
    expect(response.samples).toBe(27600);
    expect(response.pred_dur).toHaveLength(21);
    expect(response.phonemes).toBe('xxx xxxxxxxx xxxx'); // "xxx xxx" + "xxxxx xxxx"
    expect(response.tokens.map((t) => [t.text, t.ws])).toEqual([['one', ' '], ['two', ''], ['three', ' '], ['four', '']]);
    const times = response.tokens.map((t) => [t.start_ts, t.end_ts]);
    expect(times[0]).toEqual([0, 0.1]);
    expect(times[1]).toEqual([0.1, 0.2]);
    expect(times[2]?.[0]).toBeCloseTo(0.5, 9); // chunk 2 starts after chunk 1's 12000 samples at 24 kHz
    expect(times[3]?.[1]).toBeCloseTo(0.5 + 0.2, 9);
    expect(response.graphemes).toContain('seed=42 voice=af_heart speed=1.0 lang=a | one two');

    const wav = readFileSync(path.join(made.home, 'line.wav'));
    expect(wav.subarray(0, 4).toString()).toBe('RIFF');
    expect(wav.readUInt16LE(20)).toBe(3); // IEEE float
    expect(wav.readUInt32LE(24)).toBe(24000);
    expect(wav.length).toBe(44 + 4 * 27600);
    expect(existsSync(path.join(made.home, 'line.wav.part'))).toBe(false); // written atomically
  });

  it('keeps stdout clean (fd 1 is redirected to stderr) and logs the noise', async () => {
    const made = client();
    mkdirSync(made.home, { recursive: true });
    await made.client.request(request(made.home), 20_000);
    await made.client.close();
    const log = readFileSync(made.log, 'utf8');
    expect(log).toContain('native library noise written to fd 1');
    expect(log).toContain('python noise written to sys.stdout');
    expect(log).toContain('stub kokoro: loading the model');
    expect(log).not.toContain('[stdout, not protocol]'); // nothing but protocol JSON ever reached stdout
  });

  it('seeds torch from the request and passes voice, speed and language through', async () => {
    const made = client();
    mkdirSync(made.home, { recursive: true });
    const response = await made.client.request(request(made.home, { id: 'r2', seed: 123456789, speed: 0.9, voice: 'bm_george', lang: 'b' }), 20_000);
    await made.client.close();
    expect(response.graphemes).toContain('seed=123456789 voice=bm_george speed=0.9 lang=b');
  });

  it('answers a bad request with an error and keeps serving', async () => {
    const made = client();
    mkdirSync(made.home, { recursive: true });
    const { client: c, home } = made;
    await expect(c.request(request(home, { id: 'r2', voice: 'ef_dora', lang: 'e' as 'a' }), 20_000)).rejects.toThrow(/only English voices are supported/);
    await expect(c.request(request(home, { id: 'r3', text: '   ' }), 20_000)).rejects.toThrow(KokoroWorkerError);
    await expect(c.request(request(home, { id: 'r4', out: 'relative.wav' }), 20_000)).rejects.toThrow(/absolute path/);
    await expect(c.request(request(home, { id: 'r5', speed: 0 }), 20_000)).rejects.toThrow(/speed must be positive/);
    await expect(c.request(request(home, { id: 'r6' }), 20_000)).resolves.toMatchObject({ id: 'r6', ok: true });
    await c.close();
  });

  it('reports a model that cannot be loaded as fatal, with the setup hint for offline errors', async () => {
    const stubs = makeStubs();
    writeFileSync(path.join(stubs.dir, 'stubs', 'kokoro', 'BREAK'), '');
    const made = client({ stubs });
    mkdirSync(made.home, { recursive: true });
    await expect(made.client.request(request(made.home), 20_000)).rejects.toThrow(/could not start: RuntimeError: weights are not available offline.*ideareel setup voice/);
  });

  it('refuses mps when torch has none, instead of silently running elsewhere', async () => {
    const made = client({ args: ['--device', 'mps'] });
    mkdirSync(made.home, { recursive: true });
    await expect(made.client.request(request(made.home), 20_000)).rejects.toThrow(/device mps was requested but torch.backends.mps is not available/);
  });

  it('--selftest prints exactly one JSON line on stdout', () => {
    const stubs = makeStubs();
    const home = path.join(stubs.dir, 'home');
    const result = spawnSync(python, [stubs.launcher, WORKER_PY, '--home', home, '--selftest'], { encoding: 'utf8' });
    expect(result.status).toBe(0);
    const lines = result.stdout.trim().split('\n');
    expect(lines).toHaveLength(1);
    const report = JSON.parse(lines[0] as string) as { ok: boolean; rtf: number; device: string; sr: number; versions: Record<string, string> };
    expect(report).toMatchObject({ ok: true, device: 'cpu', sr: 24000 });
    expect(report.rtf).toBeGreaterThan(0);
    expect(report.versions['torch']).toBe('0.0.0-stub');
  });

  it('prefetch.py asks for the weights and the listed voices online, and writes voice.lock.json', () => {
    const stubs = makeStubs();
    const home = path.join(stubs.dir, 'home');
    const result = spawnSync(python, [stubs.launcher, PREFETCH_PY, '--home', home, '--voices', 'af_heart,am_michael'], { encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ ok: true, revision: 'abc123def456', voices: ['af_heart', 'am_michael'] });
    const lock = JSON.parse(readFileSync(path.join(home, 'voice.lock.json'), 'utf8')) as Record<string, unknown>;
    expect(lock).toMatchObject({ schema: 'ideareel.voice-lock/1', repo: 'hexgrad/Kokoro-82M', revision: 'abc123def456', voices: ['af_heart', 'am_michael'] });
    expect(Object.keys(lock['versions'] as object).sort()).toEqual(['kokoro', 'misaki', 'torch']);
    expect(existsSync(path.join(home, 'voice.lock.json.part'))).toBe(false);
    // the lock is exactly what KokoroTts.fingerprint() reads, and prefetch is the one step allowed to go online
    const offline = path.join(home, 'hf', 'hub', 'models--hexgrad--Kokoro-82M', 'snapshots', 'abc123def456', 'offline.txt');
    if (existsSync(offline)) expect(readFileSync(offline, 'utf8')).toBe('0');
    expect(statSync(path.join(home, 'voice.lock.json')).size).toBeGreaterThan(50);
  });

  it('prefetch.py fails (and writes no lock) when a voice does not exist', () => {
    const stubs = makeStubs();
    const home = path.join(stubs.dir, 'home');
    const result = spawnSync(python, [stubs.launcher, PREFETCH_PY, '--home', home, '--voices', 'af_nope'], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/lacks voices\/af_nope.pt/);
    expect(existsSync(path.join(home, 'voice.lock.json'))).toBe(false);
  });
});

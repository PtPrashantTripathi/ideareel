import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitDisplayWords } from '@ideareel/contracts';
import { mapKokoroWords } from '../align/kokoro-words.ts';
import { decodeToF32 } from '../pcm/decode.ts';
import type { ToolPaths } from '../proc.ts';
import type { SynthRequest, SynthResult, TtsEngine } from './engine.ts';
import type { ReadyEvent } from './kokoro-protocol.ts';
import { KokoroWorkerClient, type SpawnFn, type WorkerTiming } from './kokoro-worker.ts';

// The real local voice: Kokoro-82M in a Python 3.12 venv worker (python/voice-worker/tts_worker.py), English only, with NATIVE word
// times from Kokoro's token timestamps (docs/design/02 sections 1-3 and A). This class owns the request/response mapping; the process
// handling lives in kokoro-worker.ts and the token -> display-word mapping in align/kokoro-words.ts.

export const KOKORO_UNAVAILABLE_MESSAGE =
  'The Kokoro voice engine is not set up: run `ideareel setup voice` (it asks before downloading anything), or use --engine say for drafts.';

export class KokoroUnavailableError extends Error {
  constructor(detail?: string) {
    super(detail === undefined ? KOKORO_UNAVAILABLE_MESSAGE : `${KOKORO_UNAVAILABLE_MESSAGE} (${detail})`);
    this.name = 'KokoroUnavailableError';
  }
}

export interface KokoroTtsOptions {
  /** The venv's python. Default `<home>/venv/bin/python`. */
  pythonBin?: string;
  /** tts_worker.py. Default: python/voice-worker/tts_worker.py of this repository. */
  workerScript?: string;
  /** The ideareel home directory (venv, model cache and voice.lock.json live here). Default `~/.ideareel`. The CLI passes it; this package never reads the environment. */
  home?: string;
  /** Default 'cpu': the most repeatable (docs/design/02 "Kokoro determinism"). 'auto' picks mps when torch has it. Part of the cache key. */
  device?: 'cpu' | 'mps' | 'auto';
  /** Process starter, injectable for tests. */
  spawn?: SpawnFn;
  /** Worker stderr is appended here. Default `<home>/logs/tts-worker.log`. */
  logFile?: string;
  /** Receives fallbacks and restarts ("Kokoro worker timed out, restarting", "word times unusable ..."). */
  onNote?: (message: string) => void;
  /** Where to put the temporary WAVs (a private subdirectory per line, removed afterwards). Default: the OS temp directory. */
  scratchDir?: string;
  /** ffmpeg location for decoding the 24 kHz WAV. */
  tools?: ToolPaths;
  /** Time budgets, overridable in tests. */
  timing?: WorkerTiming & {
    /** Budget for one line from the moment the worker starts on it. Default max(30 s, 8 s + 1.5 s per display word). */
    requestMs?: (words: number) => number;
  };
}

const DEFAULT_WORKER = fileURLToPath(new URL('../../../../python/voice-worker/tts_worker.py', import.meta.url));
const VOICE_ID = /^[ab][fm]_[a-z0-9]+(,[ab][fm]_[a-z0-9]+)*$/;

/** Bump when the request/response handling changes what audio or times come out for the same worker. */
const ADAPTER_VERSION = 1;

/** 32-bit FNV-1a: the worker seeds torch with an integer, the engine contract carries a string. */
function seedNumber(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function languageOf(voice: string): 'a' | 'b' {
  if (!VOICE_ID.test(voice)) {
    throw new Error(`Kokoro voice "${voice}" is not an English voice id: expected af_heart style ids (a or b, then f or m), comma-separated to blend`);
  }
  const lang = voice.charAt(0);
  if (voice.split(',').some((part) => !part.startsWith(lang))) throw new Error(`Kokoro voice blend "${voice}" mixes American (a) and British (b) voices`);
  return lang as 'a' | 'b';
}

interface VoiceLock {
  revision?: string;
  kokoro?: string;
  torch?: string;
}

/** What `prefetch.py` recorded: readable without starting the worker, so the cache key never depends on whether a run synthesized. */
function readVoiceLock(home: string): VoiceLock | undefined {
  try {
    const raw = JSON.parse(readFileSync(path.join(home, 'voice.lock.json'), 'utf8')) as {
      revision?: unknown;
      versions?: { kokoro?: unknown; torch?: unknown };
    };
    const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
    return { revision: text(raw.revision), kokoro: text(raw.versions?.kokoro), torch: text(raw.versions?.torch) };
  } catch {
    return undefined;
  }
}

export class KokoroTts implements TtsEngine {
  readonly id = 'kokoro';
  private readonly options: KokoroTtsOptions;
  private readonly home: string;
  private readonly pythonBin: string;
  private readonly workerScript: string;
  private readonly device: 'cpu' | 'mps' | 'auto';
  private client: KokoroWorkerClient | undefined;
  private lock: VoiceLock | undefined;
  private closed = false;
  private requests = 0;

  constructor(options: KokoroTtsOptions = {}) {
    this.options = options;
    this.home = options.home ?? path.join(os.homedir(), '.ideareel');
    this.pythonBin = options.pythonBin ?? path.join(this.home, 'venv', 'bin', 'python');
    this.workerScript = options.workerScript ?? DEFAULT_WORKER;
    this.device = options.device ?? 'cpu';
  }

  /**
   * `kokoro/1:<kokoro version>:<device>:<torch version>:<model revision>`, from voice.lock.json. The worker is NOT consulted: the key must
   * be identical in a run that only reads the cache and in one that starts the worker, otherwise nothing would ever hit.
   * (torch and the model revision go beyond the minimal form because either can change the audio.)
   */
  fingerprint(): string {
    this.lock ??= readVoiceLock(this.home);
    const { kokoro, torch, revision } = this.lock ?? {};
    if (!kokoro) return `kokoro/${ADAPTER_VERSION}:unlocked:${this.device}`;
    return `kokoro/${ADAPTER_VERSION}:${kokoro}:${this.device}:${torch ?? 'unknown'}:${(revision ?? 'unknown').slice(0, 8)}`;
  }

  async synthesize(request: SynthRequest): Promise<SynthResult> {
    const preset = request.voice.kokoro;
    if (!preset) throw new Error(`voice ${request.voice.id} has no "kokoro" preset (needs kokoro: { voice, speed } in its manifest)`);
    const lang = languageOf(preset.voice);
    const client = this.workerClient();

    const words = splitDisplayWords(request.text).length;
    const budget = this.options.timing?.requestMs?.(words) ?? Math.max(30_000, 8_000 + 1_500 * words);
    this.requests += 1;
    const dir = await mkdtemp(path.join(this.options.scratchDir ?? os.tmpdir(), 'ideareel-kokoro-'));
    try {
      const out = path.join(dir, 'line.wav');
      const response = await client.request(
        { id: `r${this.requests}`, text: request.spoken, voice: preset.voice, speed: preset.speed, lang, seed: seedNumber(request.seed), out },
        budget,
      );
      const pcm = await decodeToF32(out, { channels: 1, tools: this.options.tools });
      if (pcm.length === 0) throw new Error(`Kokoro wrote an empty file for: ${request.text}`);
      const mapped = mapKokoroWords({ text: request.text, spoken: request.spoken, response, pcm });
      for (const note of mapped.notes) this.options.onNote?.(note);
      return { pcm, words: mapped.words, timing: mapped.timing };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Kill the worker. Calling it again, or before the first line, is fine. */
  async close(): Promise<void> {
    this.closed = true;
    await this.client?.close();
  }

  /** The worker client, started lazily. Missing install -> KokoroUnavailableError with what is missing. */
  private workerClient(): KokoroWorkerClient {
    if (this.closed) throw new Error('the Kokoro voice engine was closed');
    if (this.client) return this.client;
    for (const [what, file] of [
      ['venv python', this.pythonBin],
      ['worker script', this.workerScript],
    ] as const) {
      if (!existsSync(file)) throw new KokoroUnavailableError(`${what} not found: ${file}`);
    }
    this.client = new KokoroWorkerClient({
      python: this.pythonBin,
      script: this.workerScript,
      args: ['--home', this.home, '--device', this.device],
      spawn: this.options.spawn,
      logFile: this.options.logFile ?? path.join(this.home, 'logs', 'tts-worker.log'),
      timing: this.options.timing,
      onNote: this.options.onNote,
      onReady: (ready) => this.checkReady(ready),
    });
    return this.client;
  }

  /** The fingerprint was fixed before the worker started; say so when the running worker disagrees with it. */
  private checkReady(ready: ReadyEvent): void {
    const note = this.options.onNote;
    if (!note) return;
    if (this.device !== 'auto' && ready.device !== this.device) note(`Kokoro runs on ${ready.device} but ${this.device} was requested`);
    const locked = (this.lock ??= readVoiceLock(this.home))?.kokoro;
    if (!locked) note('voice.lock.json is missing: rerun `ideareel setup voice` so cached voice lines are tied to the installed Kokoro version');
    else if (ready.versions['kokoro'] !== locked) note(`Kokoro ${ready.versions['kokoro']} is installed but voice.lock.json says ${locked}: rerun \`ideareel setup voice\``);
  }
}

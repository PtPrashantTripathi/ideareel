import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SR, splitDisplayWords } from '@ideareel/contracts';
import { proportionalWordTimes } from '../align/proportional.ts';
import { decodeToF32 } from '../pcm/decode.ts';
import { trimSilence } from '../pcm/analyze.ts';
import { say, type ToolPaths } from '../proc.ts';
import type { SynthRequest, SynthResult, TtsEngine } from './engine.ts';

// macOS `say` engine: free, offline, zero setup. For drafts, development and CI only: final renders refuse say audio (the voice is
// Apple-licensed and the timing is an estimate). It reports no word times, so words are spread over the measured speech interval in
// proportion to their characters and flagged est: true.

export interface SayTtsOptions {
  /** Where to put the temporary AIFF (a private subdirectory is created and removed). Default: the OS temp directory. */
  scratchDir?: string;
  tools?: ToolPaths;
  /** Kill `say` / ffmpeg after this long. Default 60 s. */
  timeoutMs?: number;
}

export class SayTts implements TtsEngine {
  readonly id = 'say';
  private readonly scratchDir: string;
  private readonly tools: ToolPaths;
  private readonly timeoutMs: number;

  constructor(options: SayTtsOptions = {}) {
    this.scratchDir = options.scratchDir ?? os.tmpdir();
    this.tools = options.tools ?? {};
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  /** Voices change with macOS releases, so the OS release is part of the identity: an OS update re-synthesizes rather than reuses. */
  fingerprint(): string {
    return `say/1:${os.platform()}-${os.release()}`;
  }

  async synthesize(request: SynthRequest): Promise<SynthResult> {
    if (os.platform() !== 'darwin') throw new Error('the say engine only exists on macOS; use --engine fake in tests or kokoro (M3)');
    const preset = request.voice.say;
    if (!preset) throw new Error(`voice ${request.voice.id} has no "say" preset (needs say: { voice, rate } in its manifest)`);

    const dir = await mkdtemp(path.join(this.scratchDir, 'ideareel-say-'));
    try {
      const aiff = path.join(dir, 'line.aiff');
      // Text goes through stdin (-f -): no argv length limit, and text starting with "-" cannot be mistaken for an option.
      await say(['-v', preset.voice, '-r', String(preset.rate), '-o', aiff, '-f', '-'], this.tools, {
        stdin: request.spoken,
        timeoutMs: this.timeoutMs,
      });
      const pcm = await decodeToF32(aiff, { channels: 1, tools: this.tools });
      const { start, end } = trimSilence(pcm, { thresholdDb: -50, keepMs: 0 });
      if (end - start < SR / 100) {
        throw new Error(
          `say produced no audio for voice "${preset.voice}". Is the voice installed (say -v '?')? ` +
            'Speech synthesis can also be blocked inside a sandbox: run the command outside it.',
        );
      }
      return { pcm, words: proportionalWordTimes(splitDisplayWords(request.text), start, end), timing: 'proportional' };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

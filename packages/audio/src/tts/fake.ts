import { SR, splitDisplayWords } from '@ideareel/contracts';
import { proportionalWordTimes, totalWeight } from '../align/proportional.ts';
import type { SynthRequest, SynthResult, TtsEngine } from './engine.ts';

// Deterministic stand-in engine for unit tests, goldens and the compiler's property tests: no processes, no files, no clock.
// Every display word becomes a short tone burst whose pitch depends on the word, the voice and the seed; word times are proportional
// to characters, and the burst for a word fills exactly its [t0, t1) slot, so timing and audio agree by construction.

export interface FakeTtsOptions {
  /** Speaking speed: milliseconds of speech per character weight. Default 60 (about 3 words per second). */
  msPerChar?: number;
  /** Silence before the first word (exercises trimSilence). Default 120 ms. */
  leadMs?: number;
  /** Silence after the last word. Default 180 ms. */
  tailMs?: number;
  /** Peak amplitude of a burst. Default 0.2 (-14 dBFS). */
  amplitude?: number;
}

/** 32-bit FNV-1a: tiny, stable across platforms, enough to pick a pitch. */
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export class FakeTts implements TtsEngine {
  readonly id = 'fake';
  private readonly msPerChar: number;
  private readonly leadMs: number;
  private readonly tailMs: number;
  private readonly amplitude: number;

  constructor(options: FakeTtsOptions = {}) {
    this.msPerChar = options.msPerChar ?? 60;
    this.leadMs = options.leadMs ?? 120;
    this.tailMs = options.tailMs ?? 180;
    this.amplitude = options.amplitude ?? 0.2;
  }

  fingerprint(): string {
    return `fake/1:${this.msPerChar}:${this.leadMs}:${this.tailMs}:${this.amplitude}`;
  }

  synthesize(request: SynthRequest): Promise<SynthResult> {
    return Promise.resolve(this.render(request));
  }

  private render(request: SynthRequest): SynthResult {
    const words = splitDisplayWords(request.text);
    const lead = Math.round((this.leadMs * SR) / 1000);
    const tail = Math.round((this.tailMs * SR) / 1000);
    const speech = Math.round((totalWeight(words) * this.msPerChar * SR) / 1000);
    const pcm = new Float32Array(lead + speech + tail);
    const timed = proportionalWordTimes(words, lead, lead + speech);
    const voiceName = request.voice.say?.voice ?? request.voice.kokoro?.voice ?? request.voice.id;

    for (const slot of timed) {
      const length = slot.t1 - slot.t0;
      if (length <= 0) continue;
      const f0 = 140 + (fnv1a(`${voiceName}|${request.seed}|${words[slot.i]}`) % 280);
      for (let j = 0; j < length; j++) {
        const t = j / SR;
        const envelope = 0.5 - 0.5 * Math.cos((2 * Math.PI * (j + 0.5)) / length); // raised cosine: silent at both edges
        const tone = Math.sin(2 * Math.PI * f0 * t) + 0.4 * Math.sin(4 * Math.PI * f0 * t) + 0.2 * Math.sin(6 * Math.PI * f0 * t);
        pcm[slot.t0 + j] = (this.amplitude * envelope * tone) / 1.6;
      }
    }
    return { pcm, words: timed, timing: 'proportional' };
  }
}

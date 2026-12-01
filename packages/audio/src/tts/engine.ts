import type { VoiceManifest } from '@ideareel/catalog';
import type { WordTiming } from '@ideareel/contracts';

// The engine contract. An engine turns one line of text into audio plus word times; everything derived (trimming, levels, caching,
// facts) happens once in synthesizeLine, so every engine gets identical processing and identical cache semantics.

export interface SynthRequest {
  /** Display text: marker-stripped, the text captions show. Words are `splitDisplayWords(text)`; WordTiming.i indexes them. */
  text: string;
  /** What to speak (prepareSpeech().spoken): lexicon, spelled-out acronyms and symbols applied. */
  spoken: string;
  /** Catalog voice preset; the engine reads its own part (`say` or `kokoro`). */
  voice: VoiceManifest;
  /** Deterministic noise seed (Kokoro seeds torch with it). Part of the cache key. */
  seed: string;
}

export interface SynthResult {
  /** Mono 48 kHz samples in [-1, 1]. Leading/trailing silence is fine; synthesizeLine trims it. */
  pcm: Float32Array;
  /** Word times in samples of THIS pcm (untrimmed). `native` engines measure them; `proportional` ones set est: true. */
  words: WordTiming[];
  timing: 'native' | 'proportional';
}

export interface TtsEngine {
  /** Short stable name: 'fake', 'say', 'kokoro'. */
  readonly id: string;
  /**
   * Everything about the engine that changes its output (versions, device, tuning options). Hashed into the cache key, so it MUST be
   * stable between runs and change whenever the audio could.
   */
  fingerprint(): string;
  synthesize(request: SynthRequest): Promise<SynthResult>;
  /** Release what the engine holds (a worker process). Engines without resources omit it; callers use `await engine.close?.()`. */
  close?(): Promise<void>;
}

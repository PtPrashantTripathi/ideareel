import type { SynthRequest, SynthResult, TtsEngine } from './engine.ts';

// Placeholder for the Kokoro-82M engine (Python worker speaking JSON lines, native word/phone times). It arrives in milestone M3 with
// `ideareel setup voice`; until then it exists so configuration can name the engine and fail with an actionable message.

export const KOKORO_UNAVAILABLE_MESSAGE =
  'The Kokoro voice engine is not set up yet: run `ideareel setup voice` (arrives in M3). Until then use --engine say for drafts.';

export class KokoroUnavailableError extends Error {
  constructor() {
    super(KOKORO_UNAVAILABLE_MESSAGE);
    this.name = 'KokoroUnavailableError';
  }
}

export class KokoroTts implements TtsEngine {
  readonly id = 'kokoro';

  fingerprint(): string {
    return 'kokoro/unavailable';
  }

  synthesize(_request: SynthRequest): Promise<SynthResult> {
    return Promise.reject(new KokoroUnavailableError());
  }
}

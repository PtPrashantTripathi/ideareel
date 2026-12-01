import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { VoiceManifest } from '@ideareel/catalog';
import { UtteranceFactsSchema, type UtteranceFacts, type WordTiming } from '@ideareel/contracts';
import { hashOf } from '@ideareel/contracts/node';
import { writeFileAtomic } from '../fsx.ts';
import { hasNonFinite, peakDb, rmsDb, trimSilence } from '../pcm/analyze.ts';
import { writeF32 } from '../pcm/f32.ts';
import { prepareSpeech } from '../text/prep.ts';
import type { TtsEngine } from '../tts/engine.ts';

// Per-line synthesis with a content-addressed cache: one storyboard line = one utterance = one cache entry.
// Editing one line changes one key, so exactly one line is re-synthesized; everything else is a cache hit and never touches the engine.

/**
 * Bump when trimming, level measurement or the stored format changes: every cached utterance is then rebuilt.
 * Part of the cache key.
 */
export const PROCESSING_VERSION = 'pcm/1';
export const TRIM_THRESHOLD_DB = -50;
export const TRIM_KEEP_MS = 10;
export const RMS_GATE_DB = -50;

export interface SynthesizeLineOptions {
  engine: TtsEngine;
  /** Line text; inline anchor markers are allowed and never reach the key. */
  text: string;
  voice: VoiceManifest;
  /** Deterministic seed for engines with sampling noise; also part of the key. */
  seed: string;
  /** Cache root (the repository's .ideareel/cache). Entries live in <cacheDir>/pcm/<key>.f32 + .json. */
  cacheDir: string;
  /** Project pronunciation overrides, merged over the built-in lexicon. */
  lexicon?: Readonly<Record<string, string>>;
}

export interface SynthesizedLine {
  facts: UtteranceFacts;
  /** false when the engine ran for this call. */
  cacheHit: boolean;
}

/** The parts of a voice preset that change the audio. gainDb is applied at mix time, so editing it never re-synthesizes. */
function voiceParams(voice: VoiceManifest): { kokoro: VoiceManifest['kokoro']; say: VoiceManifest['say'] } {
  return { kokoro: voice.kokoro, say: voice.say };
}

/** The cache key of one utterance. Display text AND spoken text are both hashed: two texts can speak identically but index words differently. */
export function utteranceKey(input: { fingerprint: string; voice: VoiceManifest; text: string; spoken: string; seed: string }): string {
  return hashOf({
    engine: input.fingerprint,
    voice: voiceParams(input.voice),
    text: input.text,
    spoken: input.spoken,
    seed: input.seed,
    processing: PROCESSING_VERSION,
  });
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

function readCached(factsFile: string, pcmFile: string, key: string): UtteranceFacts | undefined {
  if (!existsSync(factsFile) || !existsSync(pcmFile)) return undefined;
  try {
    const stored = JSON.parse(readFileSync(factsFile, 'utf8')) as Record<string, unknown>;
    const parsed = UtteranceFactsSchema.safeParse({ ...stored, pcm: pcmFile });
    if (!parsed.success || parsed.data.key !== key) return undefined;
    // a truncated .f32 (disk full, killed copy) must read as a miss, not as a short line
    if (statSync(pcmFile).size !== parsed.data.samples * 4) return undefined;
    return parsed.data;
  } catch {
    return undefined;
  }
}

function checkWords(engineId: string, words: readonly WordTiming[], wordCount: number): void {
  for (const w of words) {
    const ok = Number.isInteger(w.i) && w.i >= 0 && w.i < wordCount && Number.isFinite(w.t0) && Number.isFinite(w.t1) && w.t1 >= w.t0;
    if (!ok) throw new Error(`engine "${engineId}" returned an invalid word time ${JSON.stringify(w)} for a ${wordCount}-word line`);
  }
}

/** Synthesize one line (or load it from the cache) and report whether the engine ran. */
export async function synthesizeLineDetailed(options: SynthesizeLineOptions): Promise<SynthesizedLine> {
  const { engine, voice, seed } = options;
  const prepared = prepareSpeech(options.text, options.lexicon);
  if (prepared.words.length === 0) throw new Error('cannot synthesize an empty line');

  const key = utteranceKey({ fingerprint: engine.fingerprint(), voice, text: prepared.clean, spoken: prepared.spoken, seed });
  const dir = path.resolve(options.cacheDir, 'pcm');
  const pcmFile = path.join(dir, `${key}.f32`);
  const factsFile = path.join(dir, `${key}.json`);

  const cached = readCached(factsFile, pcmFile, key);
  if (cached) return { facts: cached, cacheHit: true };

  const raw = await engine.synthesize({ text: prepared.clean, spoken: prepared.spoken, voice, seed });
  if (hasNonFinite(raw.pcm)) throw new Error(`engine "${engine.id}" produced NaN or infinite samples for: ${prepared.clean}`);
  checkWords(engine.id, raw.words, prepared.words.length);

  const trimmed = trimSilence(raw.pcm, { thresholdDb: TRIM_THRESHOLD_DB, keepMs: TRIM_KEEP_MS });
  const samples = trimmed.pcm.length;
  if (samples === 0) throw new Error(`engine "${engine.id}" produced silence for: ${prepared.clean}`);

  // Word times were measured on the untrimmed audio; re-base them onto the trimmed file and keep them inside it.
  const words = raw.words.map((w): WordTiming => {
    const t0 = Math.min(samples, Math.max(0, w.t0 - trimmed.start));
    const t1 = Math.min(samples, Math.max(t0, w.t1 - trimmed.start));
    return w.est === undefined ? { i: w.i, t0, t1 } : { i: w.i, t0, t1, est: w.est };
  });

  const facts = UtteranceFactsSchema.parse({
    key,
    pcm: pcmFile,
    samples,
    rmsDb: round3(rmsDb(trimmed.pcm, { gateDb: RMS_GATE_DB })),
    peakDb: round3(peakDb(trimmed.pcm)),
    words,
    timing: raw.timing,
  } satisfies UtteranceFacts);

  // PCM first, facts last: the .json is the commit marker, so a crash between the two leaves a miss, never a hit with no audio.
  writeF32(pcmFile, trimmed.pcm);
  const { pcm: _pcm, ...stored } = facts;
  writeFileAtomic(factsFile, `${JSON.stringify({ ...stored, engine: engine.id, processing: PROCESSING_VERSION })}\n`);
  return { facts, cacheHit: false };
}

/** Synthesize one line (or load it from the cache). The returned facts.pcm is an absolute path to the cached f32le file. */
export async function synthesizeLine(options: SynthesizeLineOptions): Promise<UtteranceFacts> {
  return (await synthesizeLineDetailed(options)).facts;
}

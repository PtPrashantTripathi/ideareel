// @ideareel/audio - everything audio: text preparation, TTS engines (fake, macOS say, Kokoro through a Python worker),
// content-addressed per-line synthesis, PCM utilities, stems with the duck envelope, mastering (adaptive pre-limiter + two-pass
// linear loudnorm), preview mix, muxing, loudness/sync QA, and SRT/VTT.
// Talks to ffmpeg, ffprobe, `say` and the Kokoro worker through node:child_process only (no wrapper libraries); never reads environment variables.
export const PACKAGE_NAME = '@ideareel/audio' as const;

// text
export { prepareSpeech } from './text/prep.ts';
export type { PreparedSpeech } from './text/prep.ts';
export { DEFAULT_LEXICON, WORD_LIKE_CAPS } from './text/lexicon.ts';

// engines
export type { SynthRequest, SynthResult, TtsEngine } from './tts/engine.ts';
export { FakeTts } from './tts/fake.ts';
export type { FakeTtsOptions } from './tts/fake.ts';
export { SayTts } from './tts/say.ts';
export type { SayTtsOptions } from './tts/say.ts';
export { KOKORO_UNAVAILABLE_MESSAGE, KokoroTts, KokoroUnavailableError } from './tts/kokoro.ts';
export type { KokoroTtsOptions } from './tts/kokoro.ts';
export { KokoroWorkerError } from './tts/kokoro-worker.ts';
export type { SpawnFn } from './tts/kokoro-worker.ts';
export { NATIVE_SHARE_MIN, alignSpokenToDisplay, locateTokens, mapKokoroWords } from './align/kokoro-words.ts';
export type { KokoroWords, KokoroWordsInput } from './align/kokoro-words.ts';
export { KOKORO_PROTOCOL } from './tts/kokoro-protocol.ts';
export type { WorkerChunk, WorkerRequest, WorkerSuccess, WorkerToken } from './tts/kokoro-protocol.ts';
export { pauseWeight, proportionalWordTimes, totalWeight, wordWeight } from './align/proportional.ts';

// per-line facts (content-addressed cache)
export {
  PROCESSING_VERSION,
  RMS_GATE_DB,
  TRIM_KEEP_MS,
  TRIM_THRESHOLD_DB,
  synthesizeLine,
  synthesizeLineDetailed,
  utteranceKey,
} from './facts/synthesize.ts';
export type { SynthesizeLineOptions, SynthesizedLine } from './facts/synthesize.ts';

// pcm
export { RMS_BLOCK_SAMPLES, SILENCE_DB, dbToGain, gainToDb, hasNonFinite, peakDb, rmsDb, trimSilence } from './pcm/analyze.ts';
export type { RmsOptions, TrimOptions, TrimResult } from './pcm/analyze.ts';
export { bufferToF32, f32ToBuffer, readF32, writeF32 } from './pcm/f32.ts';
export { decodeToF32 } from './pcm/decode.ts';
export type { DecodeOptions } from './pcm/decode.ts';

// mix
export { buildStems, renderStems } from './mix/stems.ts';
export type { BuildStemsOptions, BuiltStems, DecodeFn, RenderStemsOptions, StemData, StemFiles } from './mix/stems.ts';
export { applyGains, duckDbAt, duckGains } from './mix/duck.ts';
export type { DuckPoint } from './mix/duck.ts';
export { applyLinearFades, fadeGain } from './mix/fades.ts';
export { loopSource } from './mix/music.ts';
export type { LoopMode } from './mix/music.ts';
export {
  MUSIC_MAX_GAIN_DB,
  MUSIC_STEM_TARGET_DB,
  NARRATION_FADE_IN_MS,
  NARRATION_FADE_OUT_MS,
  SFX_PEAK_TARGET_DB,
  clampDb,
  musicNormalizeGainDb,
  sfxNormalizeGainDb,
} from './mix/gain.ts';
export {
  MASTER_LUFS,
  MASTER_TRUE_PEAK,
  PRE_LIMITER_MAX,
  PRE_LIMITER_MIN,
  gainLimitGraph,
  initialLimit,
  linearGraph,
  lengthFilter,
  measureGraph,
  mixGraph,
  planPreLimiter,
  previewGraph,
  stemInputArgs,
} from './mix/graph.ts';
export type { LimiterProbe, LoudnormMeasured, PreLimiterOptions, PreLimiterPlan } from './mix/graph.ts';
export { MAX_ADAPTIVE_STEPS, masterAudio, previewMix } from './mix/master.ts';
export type { MasterOptions, MasterResult, PreviewOptions, PreviewResult } from './mix/master.ts';
export { muxArgs, muxFinal } from './mix/mux.ts';
export type { MuxOptions } from './mix/mux.ts';
export { measureLoudness, parseEbur128Summary, parseProbeDurations, probeDurations } from './mix/loudness.ts';
export type { Loudness, MediaDurations } from './mix/loudness.ts';
export { AUDIO_GATES, loudnessGate, qaAudio, syncDiffFrames, syncGate } from './mix/gate.ts';
export type { AudioQa } from './mix/gate.ts';

// captions
export { formatTimestamp, frameToMs, toSrt, toVtt } from './captions/format.ts';

// catalog audio files
export { defaultGeneratedDir, resolveCatalogAudio } from './library/resolve.ts';

// processes
export { ProcessError } from './proc.ts';
export type { ToolPaths } from './proc.ts';

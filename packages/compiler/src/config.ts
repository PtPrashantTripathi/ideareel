// Compiler configuration: ALGORITHM constants only. Every number the catalog owns (template timing leadIn/min/tail/beatTail,
// transition frames, beat lead frames, caption limits per format, voice gain) is read from the CatalogView at compile time and
// never duplicated here (docs/DECISIONS.md "Constants"). The effective config is part of the timeline key.

export interface DuckConfig {
  /** Music attenuation under speech (dB, <= 0). */
  depthDb: number;
  /** Frames the music ramps down BEFORE the first word of a speech span. */
  preFrames: number;
  /** Frames the music takes to come back after a speech span ends. */
  releaseFrames: number;
  /** Speech spans closer than this many frames are ducked as one (so the music does not pump between sentences). */
  mergeFrames: number;
}

export interface CaptionConfig {
  /** A silence of at least this many frames between two words starts a new cue. */
  gapBreakFrames: number;
  /** A cue appears this many frames before its first word ... */
  preFrames: number;
  /** ... and stays this many frames after its last word. */
  postFrames: number;
  /** Shortest time a cue may stay on screen. */
  minFrames: number;
  /** Longest time span of words one cue may cover (padding not counted). */
  maxFrames: number;
  /** Reading-speed ceiling in characters per second; cues are held longer when there is room, else a warning is emitted. */
  maxCps: number;
  /**
   * How many characters of imbalance (summed over both cues) a break after , ; : is worth when choosing where to split a long
   * sentence: a clause boundary up to about half this many characters off-centre still beats the exact middle.
   */
  punctBonusChars: number;
}

export interface CompilerConfig {
  /** Minimum frames between the end of a transition (or shot start) and the first spoken word. A template's leadIn can only raise it. */
  holdInFrames: number;
  /** Minimum frames between the last spoken word of a shot and its end (or the start of a transition). A template's tail can only raise it. */
  holdOutFrames: number;
  /** Minimum frames of picture after the last word of the whole video (room for the music fade-out). */
  finalTailFrames: number;
  /** Used only when a line carries no usable pause_after_ms (a valid storyboard always has one) and for silent shots. */
  defaultPauseMs: { line: number; shot: number; scene: number };
  /** Narration length estimate used for a line that has no facts (best-effort timeline after a MISSING_FACTS error). */
  missingFactsMsPerChar: number;
  /** Synthesized reveal beats are at least this many frames apart. */
  minRevealSpacingFrames: number;
  /** Two cues of the same sfx asset closer than this many frames collapse into one. */
  sfxDedupeFrames: number;
  /** Gain written on every sfx cue; the audio package normalises each asset's own level. */
  sfxGainDb: number;
  /** The mouth moves this many frames before the sound it belongs to. */
  visemeLeadFrames: number;
  duck: DuckConfig;
  music: { fadeInFrames: number; fadeOutMinFrames: number };
  narration: {
    /** Loudness every line is levelled to before voice.gainDb. */
    targetRmsDb: number;
    /** The per-line levelling gain is clamped to +-maxGainDb. */
    maxGainDb: number;
    /** facts.peakDb + gainDb never exceeds this. */
    peakCeilingDb: number;
  };
  captions: CaptionConfig;
  fit: { minS: number; maxS: number; tolerancePct: number };
}

export const DEFAULT_COMPILER_CONFIG: CompilerConfig = {
  holdInFrames: 6,
  holdOutFrames: 6,
  finalTailFrames: 30,
  defaultPauseMs: { line: 250, shot: 450, scene: 700 },
  missingFactsMsPerChar: 65,
  minRevealSpacingFrames: 6,
  sfxDedupeFrames: 2,
  sfxGainDb: 0,
  visemeLeadFrames: 1,
  duck: { depthDb: -8, preFrames: 5, releaseFrames: 12, mergeFrames: 24 },
  music: { fadeInFrames: 15, fadeOutMinFrames: 30 },
  narration: { targetRmsDb: -20, maxGainDb: 8, peakCeilingDb: -1 },
  captions: { gapBreakFrames: 9, preFrames: 2, postFrames: 6, minFrames: 24, maxFrames: 180, maxCps: 20, punctBonusChars: 40 },
  fit: { minS: 60, maxS: 180, tolerancePct: 15 },
};

/** Bumped whenever the algorithm changes output for the same input (it is hashed into the timeline key). */
export const COMPILER_VERSION = 'compiler/2' as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Overlay a partial config on the defaults (nested groups are merged one level deep, so `{ duck: { depthDb: -6 } }` works at
 * runtime even though the type asks for whole groups). Throws on non-finite numbers, negative frame/ms counts and fractional
 * frame counts: those are programmer errors, not bad input data.
 */
export function resolveConfig(partial?: Partial<CompilerConfig>): CompilerConfig {
  const out: Record<string, unknown> = { ...DEFAULT_COMPILER_CONFIG };
  for (const [key, value] of Object.entries(partial ?? {})) {
    if (value === undefined) continue;
    const base = (DEFAULT_COMPILER_CONFIG as unknown as Record<string, unknown>)[key];
    if (base === undefined) throw new TypeError(`unknown compiler config key "${key}"`);
    out[key] = isRecord(base) && isRecord(value) ? { ...base, ...value } : value;
  }
  assertSane(out, 'cfg');
  return out as unknown as CompilerConfig;
}

function assertSane(value: unknown, path: string): void {
  if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) assertSane(v, `${path}.${k}`);
    return;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`compiler config ${path} must be a finite number`);
  // dB and percentage values may be negative; everything else (frames, ms, counts) may not
  if (!/(Db|Pct)$/.test(path) && value < 0) throw new TypeError(`compiler config ${path} must be >= 0`);
  if (/Frames$/.test(path) && !Number.isInteger(value)) throw new TypeError(`compiler config ${path} must be an integer number of frames`);
}

// Shared constants and tiny helpers. Browser-safe: NO node: imports in this file.
// Everything that touches time uses integers: video is 30 fps, audio is 48 kHz,
// so one video frame is exactly 1600 samples and audio cues land on exact samples.

export const FPS = 30 as const;
export const SR = 48_000 as const;
/** Samples per video frame (SR / FPS = 1600). */
export const SPF = 1600 as const;

export type Frame = number;
export type Sample = number;

// ---------------------------------------------------------------- formats

export const FORMAT_IDS = ['landscape', 'portrait'] as const;
export type FormatId = (typeof FORMAT_IDS)[number];

export const FORMAT_SIZE: Record<FormatId, { width: number; height: number }> = {
  landscape: { width: 1920, height: 1080 },
  portrait: { width: 1080, height: 1920 },
};

const FORMAT_ALIASES: Record<string, FormatId> = {
  landscape: 'landscape',
  portrait: 'portrait',
  '16:9': 'landscape',
  '9:16': 'portrait',
};

/** Accepts landscape | portrait | 16:9 | 9:16 (case-insensitive). Throws on anything else. */
export function parseFormat(input: string): FormatId {
  const hit = FORMAT_ALIASES[input.trim().toLowerCase()];
  if (!hit) throw new Error(`unknown format "${input}" (use landscape, portrait, 16:9 or 9:16)`);
  return hit;
}

/** Accepts "both", a single format, or a comma list ("16:9,9:16"). Result is de-duplicated, in FORMAT_IDS order. */
export function parseFormats(input: string): FormatId[] {
  const raw = input.trim().toLowerCase();
  if (raw === 'both' || raw === 'all') return [...FORMAT_IDS];
  const picked = new Set(raw.split(',').map((part) => parseFormat(part)));
  return FORMAT_IDS.filter((f) => picked.has(f));
}

export function formatLabel(format: FormatId): '16:9' | '9:16' {
  return format === 'landscape' ? '16:9' : '9:16';
}

// ---------------------------------------------------------------- diagnostics

export type DiagLevel = 'info' | 'warn' | 'error';
export interface Diag {
  level: DiagLevel;
  code: string;
  msg: string;
  /** Where it came from, e.g. "s3.1.2" (scene.shot.line). */
  ref?: string;
}

// ---------------------------------------------------------------- anchors

/** Inline markers `{#a1}`..`{#a8}` live inside line text; `start` and `end` are reserved shot edges and never appear inline. */
export const INLINE_ANCHOR_IDS = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'] as const;
export type InlineAnchorId = (typeof INLINE_ANCHOR_IDS)[number];
export const ANCHOR_IDS = ['start', 'end', ...INLINE_ANCHOR_IDS] as const;
export type AnchorId = (typeof ANCHOR_IDS)[number];

export function isInlineAnchorId(id: string): id is InlineAnchorId {
  return (INLINE_ANCHOR_IDS as readonly string[]).includes(id);
}

// ---------------------------------------------------------------- frame / sample math
// Rounding: Math.round (ties toward +infinity). All inputs in this project are non-negative.

export const secondsToFrames = (seconds: number): Frame => Math.round(seconds * FPS);
export const msToFrames = (ms: number): Frame => Math.round((ms * FPS) / 1000);
export const framesToSeconds = (frames: Frame): number => frames / FPS;
export const framesToSamples = (frames: Frame): Sample => frames * SPF;
export const samplesToFrames = (samples: Sample): Frame => Math.round(samples / SPF);
export const samplesToFramesCeil = (samples: Sample): Frame => Math.ceil(samples / SPF);
export const secondsToSamples = (seconds: number): Sample => Math.round(seconds * SR);
export const samplesToSeconds = (samples: Sample): number => samples / SR;

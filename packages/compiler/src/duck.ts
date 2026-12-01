import type { Frame } from '@ideareel/contracts';
import { DEFAULT_COMPILER_CONFIG, type DuckConfig } from './config.ts';

// Music ducking envelope (spec part D.7; spikes/sp3-mix/run.ts buildDuck is the proven reference this is ported from).
// Piecewise-linear [frame, dB] breakpoints: 0 dB, ramp down `preFrames` before speech, hold `depthDb` through it, ramp back up
// over `releaseFrames`. Linear interpolation in dB between breakpoints is what the audio package renders per sample.

/** A stretch of narration, [from, to) in frames. */
export interface DuckSpan {
  from: Frame;
  to: Frame;
}
export type DuckPoint = [Frame, number];

/** Round to 1e-6 dB and normalise -0, so the same input always serialises to the same bytes. */
const tidy = (db: number): number => Math.round(db * 1e6) / 1e6 + 0;

/**
 * Build the duck envelope for `spans` over a video of `totalFrames`.
 * Guarantees: first point at frame 0, last at `totalFrames`, strictly increasing frames, every dB in [depthDb, 0], and exactly
 * `depthDb` at every frame inside a span. Ramps that would start before frame 0 or end after `totalFrames` are TRUNCATED (the
 * boundary point carries the interpolated value), not flattened, so the level inside a span never drifts from `depthDb`.
 */
export function buildDuck(spans: readonly DuckSpan[], totalFrames: Frame, cfg: DuckConfig = DEFAULT_COMPILER_CONFIG.duck): DuckPoint[] {
  const total = Math.max(0, totalFrames);
  const pre = Math.max(1, cfg.preFrames);
  const rel = Math.max(1, cfg.releaseFrames);
  // Two ramps closer than pre + rel frames would cross each other; merging them keeps the breakpoints ordered.
  const mergeGap = Math.max(cfg.mergeFrames, pre + rel);

  const clamped = spans
    .map((s): DuckSpan => ({ from: Math.min(total, Math.max(0, s.from)), to: Math.min(total, Math.max(0, s.to)) }))
    .filter((s) => s.to > s.from)
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: DuckSpan[] = [];
  for (const s of clamped) {
    const last = merged[merged.length - 1];
    if (last && s.from - last.to < mergeGap) last.to = Math.max(last.to, s.to);
    else merged.push({ ...s });
  }

  const poly: DuckPoint[] = [];
  for (const s of merged) poly.push([s.from - pre, 0], [s.from, cfg.depthDb], [s.to, cfg.depthDb], [s.to + rel, 0]);

  const valueAt = (frame: Frame): number => {
    const first = poly[0];
    const last = poly[poly.length - 1];
    if (!first || !last || frame <= first[0] || frame >= last[0]) return 0;
    for (let i = 0; i < poly.length - 1; i++) {
      const [f0, d0] = poly[i] as DuckPoint;
      const [f1, d1] = poly[i + 1] as DuckPoint;
      if (frame >= f0 && frame <= f1) return f1 === f0 ? d1 : d0 + ((d1 - d0) * (frame - f0)) / (f1 - f0);
    }
    return 0;
  };

  const out: DuckPoint[] = [[0, tidy(valueAt(0))]];
  for (const [f, db] of poly) {
    if (f <= 0 || f >= total) continue;
    const prev = out[out.length - 1] as DuckPoint;
    if (prev[0] === f) prev[1] = tidy(db);
    else out.push([f, tidy(db)]);
  }
  if (total > 0) out.push([total, tidy(valueAt(total))]);
  return out;
}

/** Evaluate an envelope at a frame (linear in dB between breakpoints); exported for tests and for the audio package's parity checks. */
export function duckAt(points: readonly DuckPoint[], frame: Frame): number {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return 0;
  if (frame <= first[0]) return first[1];
  if (frame >= last[0]) return last[1];
  for (let i = 0; i < points.length - 1; i++) {
    const [f0, d0] = points[i] as DuckPoint;
    const [f1, d1] = points[i + 1] as DuckPoint;
    if (frame >= f0 && frame <= f1) return f1 === f0 ? d1 : d0 + ((d1 - d0) * (frame - f0)) / (f1 - f0);
  }
  return last[1];
}

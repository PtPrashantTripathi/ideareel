import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { FormatId, ResolvedTimeline } from '@ideareel/contracts';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { assertSceneArithmetic } from '../engine/scenes.ts';
import { assertBrowserAvailable, browserChoice } from './browser.ts';
import { ensureBundle } from './bundle.ts';

export type RenderQuality = 'draft' | 'final';

export interface RenderVideoOptions {
  repoRoot: string;
  timeline: ResolvedTimeline;
  format: FormatId;
  quality: RenderQuality;
  /** output .mp4 (muted video; ffmpeg muxes the mastered audio afterwards) */
  out: string;
  /** render only [from, to] (inclusive) - cheap single-scene previews */
  frameRange?: [number, number];
  /** null = Remotion's default (half the threads, capped at 8) */
  concurrency?: number | null;
  /** null/undefined = the pinned Chrome Headless Shell */
  browserExecutable?: string | null;
  captions?: boolean;
  onProgress?: (p: { renderedFrames: number; encodedFrames: number; totalFrames: number }) => void;
}

export interface RenderVideoResult {
  out: string;
  frames: number;
  ms: number;
}

const COMPOSITION: Record<FormatId, string> = { landscape: 'Landscape', portrait: 'Portrait' };

/**
 * Render one format of a timeline to a muted H.264 MP4.
 * Settings are the ones SP1/SP2 proved: bt709 colour space (otherwise JPEG capture gives full-range yuvj420p), x264 crf 18 for finals,
 * and for drafts half resolution with hardware encoding (VideoToolbox) at a fixed bitrate.
 */
export async function renderVideo(opts: RenderVideoOptions): Promise<RenderVideoResult> {
  assertSceneArithmetic(opts.timeline);
  const choice = browserChoice(opts.browserExecutable);
  assertBrowserAvailable(opts.repoRoot, choice);

  const { serveUrl } = await ensureBundle({ repoRoot: opts.repoRoot });
  const inputProps = { timeline: opts.timeline, format: opts.format, view: { captions: opts.captions ?? true } };
  const composition = await selectComposition({ serveUrl, id: COMPOSITION[opts.format], inputProps, ...choice, logLevel: 'error' });

  mkdirSync(path.dirname(opts.out), { recursive: true });
  const started = Date.now();
  const total = opts.frameRange ? opts.frameRange[1] - opts.frameRange[0] + 1 : composition.durationInFrames;
  await renderMedia({
    composition,
    serveUrl,
    codec: 'h264',
    outputLocation: opts.out,
    inputProps,
    muted: true,
    colorSpace: 'bt709',
    imageFormat: 'jpeg',
    ...(opts.quality === 'final'
      ? { jpegQuality: 95, crf: 18, x264Preset: 'medium' as const }
      : { jpegQuality: 80, scale: 0.5, hardwareAcceleration: 'if-possible' as const, videoBitrate: '6M' }),
    ...(opts.frameRange ? { frameRange: opts.frameRange } : {}),
    ...(opts.concurrency ? { concurrency: opts.concurrency } : {}),
    ...choice,
    logLevel: 'error',
    onProgress: (p) => opts.onProgress?.({ renderedFrames: p.renderedFrames, encodedFrames: p.encodedFrames, totalFrames: total }),
  });
  return { out: opts.out, frames: total, ms: Date.now() - started };
}

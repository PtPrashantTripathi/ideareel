import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openBrowser, renderStill, selectComposition } from '@remotion/renderer';
import { describe, expect, it } from 'vitest';
import { sampleTimeline } from '../../src/sample.ts';
import { browserChoice } from '../../src/node/browser.ts';
import { ensureBundle } from '../../src/node/bundle.ts';

// FRAME PURITY: a frame must be a pure function of its frame number. If any template reads the clock, Math.random or leftover
// state, the same frame rendered in a different order, in a different Chrome instance, or in parallel with others comes out
// different, and the video flickers. This test renders a fixed frame list ascending, then descending in a second browser, and
// requires identical pixels. Run with `pnpm test:render` (needs the Headless Shell and a local port: outside the sandbox).
//
// "Identical" has one deliberate exception, found on 2026-11-30: Chrome rasterizes in 256 px tiles whose content stride is 254 px, and
// now and then (a few renders in a hundred, more often under test load) it disagrees with itself by up to ~30 levels on the one-pixel
// lines where tiles meet, whatever our code does (same frame, fresh browsers). Those lines are ignored; every other pixel must match
// exactly, so a moved element, a different glyph or a 1-level colour change anywhere else still fails the test.

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..', '..');
const FRAMES = [0, 9, 33, 47, 78, 101, 133, 160, 199, 233];
const sha = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

const TILE_STRIDE = 254;
/** Pixel lines where Chrome's tiles meet (the line itself and one pixel either side). */
const onTileSeam = (v: number): boolean => v % TILE_STRIDE <= 2;

function decodeRgb(file: string): Buffer {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`ffmpeg could not decode ${file}`);
  return r.stdout;
}

interface PixelDiff {
  /** differing pixels away from the tile-seam lines: must be 0 */
  offSeam: number;
  /** differing pixels on the seam lines: tolerated */
  onSeam: number;
  maxLevel: number;
}

/** Compare two same-size PNGs pixel by pixel. */
function comparePixels(fileA: string, fileB: string): PixelDiff {
  const width = readFileSync(fileA).subarray(16, 24).readUInt32BE(0);
  const a = decodeRgb(fileA);
  const b = decodeRgb(fileB);
  if (a.length !== b.length) throw new Error(`size mismatch: ${a.length} vs ${b.length} bytes`);
  const result: PixelDiff = { offSeam: 0, onSeam: 0, maxLevel: 0 };
  for (let p = 0; p < a.length / 3; p++) {
    const i = p * 3;
    const level = Math.max(Math.abs(a[i]! - b[i]!), Math.abs(a[i + 1]! - b[i + 1]!), Math.abs(a[i + 2]! - b[i + 2]!));
    if (level === 0) continue;
    result.maxLevel = Math.max(result.maxLevel, level);
    if (onTileSeam(p % width) || onTileSeam(Math.floor(p / width))) result.onSeam++;
    else result.offSeam++;
  }
  return result;
}

interface Rendered {
  hashes: Map<number, string>;
  files: Map<number, string>;
}

async function renderFrames(order: number[], tag: string, format: 'landscape' | 'portrait'): Promise<Rendered> {
  const choice = browserChoice(null);
  const { serveUrl } = await ensureBundle({ repoRoot });
  const timeline = sampleTimeline();
  const inputProps = { timeline, format, view: { captions: true } };
  const browser = await openBrowser('chrome', { ...choice, chromiumOptions: {}, logLevel: 'error' } as never);
  const dir = mkdtempSync(path.join(tmpdir(), `ideareel-purity-${tag}-`));
  const hashes = new Map<number, string>();
  const files = new Map<number, string>();
  try {
    const composition = await selectComposition({ serveUrl, id: format === 'landscape' ? 'Landscape' : 'Portrait', inputProps, puppeteerInstance: browser, ...choice, logLevel: 'error' });
    for (const frame of order) {
      const file = path.join(dir, `f${frame}.png`);
      await renderStill({ composition, serveUrl, output: file, frame, inputProps, imageFormat: 'png', puppeteerInstance: browser, scale: 0.5, ...choice, logLevel: 'error' });
      hashes.set(frame, sha(file));
      files.set(frame, file);
    }
  } finally {
    await browser.close({ silent: true });
  }
  return { hashes, files };
}

/** Keep both PNGs of a mismatching frame (.ideareel/render-test-failures/) so the difference can be looked at. */
function keepEvidence(format: string, frame: number, a: string, b: string): void {
  const dir = path.join(repoRoot, '.ideareel', 'render-test-failures');
  mkdirSync(dir, { recursive: true });
  copyFileSync(a, path.join(dir, `${format}-f${frame}-asc.png`));
  copyFileSync(b, path.join(dir, `${format}-f${frame}-desc.png`));
}

describe('frame purity', () => {
  for (const format of ['landscape', 'portrait'] as const) {
    it(`renders identical pixels regardless of order and browser instance (${format})`, async () => {
      const ascending = await renderFrames(FRAMES, 'asc', format);
      const descending = await renderFrames([...FRAMES].reverse(), 'desc', format);
      for (const frame of FRAMES) {
        if (descending.hashes.get(frame) === ascending.hashes.get(frame)) continue;
        const a = ascending.files.get(frame)!;
        const b = descending.files.get(frame)!;
        const diff = comparePixels(a, b);
        if (diff.offSeam > 0) keepEvidence(format, frame, a, b);
        expect(diff.offSeam, `frame ${frame}: ${diff.offSeam} pixels differ away from the tile seams (max ${diff.maxLevel} levels); PNGs kept in .ideareel/render-test-failures`).toBe(0);
      }
      // and the animation really moves: not every frame is identical
      expect(new Set(ascending.hashes.values()).size).toBeGreaterThan(FRAMES.length / 2);
    });
  }

  it('the comparison tolerates only the tile-seam lines and catches any other difference, even one level in one pixel', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ideareel-purity-selftest-'));
    const make = (name: string, boxes: string): string => {
      const file = path.join(dir, name);
      const graph = `color=c=0x336699:s=600x600:d=1,format=rgb24${boxes}`;
      const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', graph, '-frames:v', '1', file]);
      if (r.status !== 0) throw new Error(`ffmpeg failed: ${String(r.stderr)}`);
      return file;
    };
    const base = make('base.png', '');
    const seam = make('seam.png', ',drawbox=x=255:y=0:w=1:h=600:color=0x346699:t=fill'); // column 255 = 254 + 1: a tile seam
    const inside = make('inside.png', ',drawbox=x=100:y=100:w=1:h=1:color=0x346699:t=fill');
    expect(comparePixels(base, base)).toEqual({ offSeam: 0, onSeam: 0, maxLevel: 0 });
    expect(comparePixels(base, seam)).toEqual({ offSeam: 0, onSeam: 600, maxLevel: 1 });
    expect(comparePixels(base, inside)).toEqual({ offSeam: 1, onSeam: 0, maxLevel: 1 });
  });
});

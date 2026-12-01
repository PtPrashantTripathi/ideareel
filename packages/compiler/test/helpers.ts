import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogView, loadCatalog, type CatalogView } from '@ideareel/catalog';
import { parseAnchors, type Storyboard, type UtteranceFacts } from '@ideareel/contracts';
import { sha256 } from '@ideareel/contracts/node';

// Test helpers: a deterministic stand-in for the TTS engine (FakeTts-style facts), the real catalog, and the golden storyboard.

/** About 60 ms per character, spaces included: 48000 * 0.06. */
export const SAMPLES_PER_CHAR = 2880;

export interface FakeFactsOptions {
  rmsDb?: number;
  peakDb?: number;
  /** Leading silence in samples before the first word (the real engines trim to ~20 ms). */
  leadSamples?: number;
}

/** Facts for one line: word times proportional to character counts, marker-stripped text (anchors never reach a cache key). */
export function fakeFacts(text: string, options: FakeFactsOptions = {}): UtteranceFacts {
  const { clean, words } = parseAnchors(text);
  const lead = options.leadSamples ?? 0;
  let cursor = 0;
  const timed = words.map((w, i) => {
    const t0 = lead + cursor * SAMPLES_PER_CHAR;
    cursor += w.length;
    const t1 = lead + cursor * SAMPLES_PER_CHAR;
    cursor += 1;
    return { i, t0, t1 };
  });
  const key = `fake-${sha256(clean).slice(0, 16)}`;
  return {
    key,
    pcm: `.ideareel/cache/pcm/${key}.f32`,
    samples: lead + clean.length * SAMPLES_PER_CHAR,
    rmsDb: options.rmsDb ?? -20,
    peakDb: options.peakDb ?? -3,
    words: timed,
    timing: 'proportional',
  };
}

/** Facts for every line of a storyboard, keyed by line id. */
export function factsFor(storyboard: Storyboard, options: FakeFactsOptions = {}): Record<string, UtteranceFacts> {
  const out: Record<string, UtteranceFacts> = {};
  for (const scene of storyboard.scenes) for (const shot of scene.shots) for (const line of shot.lines) out[line.id] = fakeFacts(line.text, options);
  return out;
}

export const catalog: CatalogView = catalogView(loadCatalog());

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const goldenPath = path.join(repoRoot, 'fixtures', 'golden', 'explainer-90s', 'storyboard.json');
export const loadGolden = (): Storyboard => JSON.parse(readFileSync(goldenPath, 'utf8')) as Storyboard;

export const cartoonPath = path.join(repoRoot, 'fixtures', 'golden', 'cartoon', 'storyboard.json');
export const loadCartoon = (): Storyboard => JSON.parse(readFileSync(cartoonPath, 'utf8')) as Storyboard;

/** Flat list of every line of a storyboard in reading order, with its shot. */
export function allLines(storyboard: Storyboard): { id: string; speaker: string; text: string; pause: number; shotId: string; sceneId: string }[] {
  return storyboard.scenes.flatMap((scene) =>
    scene.shots.flatMap((shot) => shot.lines.map((l) => ({ id: l.id, speaker: l.speaker, text: l.text, pause: l.pause_after_ms, shotId: shot.id, sceneId: scene.id }))),
  );
}

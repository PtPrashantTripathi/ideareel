import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Calibration } from '@ideareel/planner';
import { writeJsonAtomic } from './project.ts';

// Measured speaking speed per voice (words per second), learned from the compiler's FitReport after every make. The planner uses it to turn
// "90 seconds" into a word budget, so the second video of a voice lands closer to its target than the first. Keyed by engine too: macOS say
// and Kokoro speak the same catalog voice at different speeds.

type Store = Record<string, Record<string, number>>;

const fileOf = (repoRoot: string): string => path.join(repoRoot, '.ideareel', 'calibration.json');

function readStore(repoRoot: string): Store {
  const file = fileOf(repoRoot);
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Store;
  } catch {
    return {}; // a damaged file only costs a worse first guess
  }
}

export function loadCalibration(repoRoot: string, engine: string): Calibration | undefined {
  const wpsByVoice = readStore(repoRoot)[engine];
  return wpsByVoice && Object.keys(wpsByVoice).length > 0 ? { wpsByVoice } : undefined;
}

export function saveCalibration(repoRoot: string, engine: string, calibration: Calibration): void {
  if (Object.keys(calibration.wpsByVoice).length === 0) return;
  const store = readStore(repoRoot);
  store[engine] = { ...store[engine], ...calibration.wpsByVoice };
  writeJsonAtomic(fileOf(repoRoot), store);
}

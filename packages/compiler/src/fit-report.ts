import { FPS, type FitReport, type Frame } from '@ideareel/contracts';
import type { CompilerConfig } from './config.ts';

// The fit report is MEASUREMENTS ONLY (docs/DECISIONS.md "Fit loop"): the planner decides which scenes to trim or expand.

export interface FitInput {
  totalFrames: Frame;
  targetS: number;
  scenes: FitReport['scenes'];
  /** Per voice id: display words spoken and seconds of audio (only lines that have real audio). */
  voices: Readonly<Record<string, { words: number; seconds: number }>>;
  cfg: CompilerConfig['fit'];
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

export function buildFitReport(input: FitInput): FitReport {
  const actualS = input.totalFrames / FPS;
  const devPct = input.targetS > 0 ? ((actualS - input.targetS) / input.targetS) * 100 : 0;
  let status: FitReport['status'] = 'ok';
  if (actualS < input.cfg.minS || actualS > input.cfg.maxS) status = 'out_of_range';
  else if (Math.abs(devPct) > input.cfg.tolerancePct) status = devPct > 0 ? 'trim' : 'expand';

  const wpsByVoice: Record<string, number> = {};
  for (const voice of Object.keys(input.voices).sort()) {
    const v = input.voices[voice] as { words: number; seconds: number };
    if (v.seconds > 0) wpsByVoice[voice] = round3(v.words / v.seconds);
  }
  return {
    targetS: input.targetS,
    actualS,
    devPct,
    status,
    scenes: input.scenes.map((s) => ({ ...s, voiceSeconds: round3(s.voiceSeconds) })),
    wpsByVoice,
  };
}

// @ideareel/compiler - the pure, deterministic timeline compiler: Storyboard + per-line audio facts -> ResolvedTimeline.
// No IO, no clocks, no randomness: compiling the same input twice yields byte-identical canonical JSON.
export const PACKAGE_NAME = '@ideareel/compiler' as const;

export { compileTimeline } from './compile.ts';
export type { CompileInput, CompileOutput } from './compile.ts';

export { COMPILER_VERSION, DEFAULT_COMPILER_CONFIG, resolveConfig } from './config.ts';
export type { CaptionConfig, CompilerConfig, DuckConfig } from './config.ts';

// separately tested building blocks
export { buildDuck, duckAt } from './duck.ts';
export type { DuckPoint, DuckSpan } from './duck.ts';
export { segmentCaptions, wrapBalanced } from './captions.ts';
export type { CaptionProfile, CaptionWordIn, SegmentCaptionsOptions } from './captions.ts';
export { resolveBeats, sortBeats, synthesizeReveals } from './beats.ts';
export type { BeatLine, ResolveBeatsInput, ResolveBeatsOutput, SynthesizeRevealsInput } from './beats.ts';
export { buildSfxCues, chooseMusic, narrationGainDb, planMusic } from './audio-plan.ts';
export type { MusicPlanInput, SfxRequest } from './audio-plan.ts';
export { sequenceShots, shotBounds } from './layout.ts';
export type { PlacedLine, PlacedShot, ShotBeatsResolver, ShotBounds, ShotInput } from './layout.ts';
export { lineFramesOf, msToFramesCeil, prepareLine } from './lines.ts';
export type { PreparedLine, PreparedWord } from './lines.ts';
export { buildFitReport } from './fit-report.ts';
export type { FitInput } from './fit-report.ts';
export { buildVisemes, unitsOfWord } from './visemes.ts';
export type { MouthUnit, SpokenLine, SpokenWord, VisemeTracks } from './visemes.ts';
export { resolveActors, resolveProps } from './actors.ts';

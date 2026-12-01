// @ideareel/renderer - pure-TS entry (safe to import from Node: no React, no Remotion). The React interpreter and templates are
// compiled only by Remotion's bundler (src/entry.ts); the Node render API lives in "@ideareel/renderer/node".
export const PACKAGE_NAME = '@ideareel/renderer' as const;

export { cameraAt, easeInOut } from './engine/camera.ts';
export type { CameraMove, CameraTransform } from './engine/camera.ts';
export { activeCue, spokenWordIndex } from './engine/captions.ts';
export { staticLayoutIssues } from './engine/audit.ts';
export { EMPHASIS_FRAMES, NO_FX, emphasisFx } from './engine/fx.ts';
export type { Fx } from './engine/fx.ts';
export { buildShotPlan, latestEmphasis, revealProgress } from './engine/plan.ts';
export type { Emphasis, ShotPlan } from './engine/plan.ts';
export { assertSceneArithmetic, expectedSceneStarts, expectedTotalFrames, sceneArithmeticIssues } from './engine/scenes.ts';
export { settledFrame } from './engine/settled.ts';
export { LAYOUT_LOG_PREFIX, parseLayoutLine, reportLayout } from './layout/report.ts';
export type { LayoutIssue, LayoutIssueCode } from './layout/report.ts';
export { sampleTimeline } from './sample.ts';

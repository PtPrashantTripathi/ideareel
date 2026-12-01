import type { ResolvedTimeline } from '@ideareel/contracts';

// "Settled" frame of a shot: the moment when everything the shot reveals is on screen and no transition is mixing in the
// neighbouring scene. `check` renders THIS frame of every shot in both formats to look for overflow and overlap, and the
// contact sheet shows it. Pure.

const SETTLE_AFTER_LAST_BEAT = 24; // frames for the last reveal's spring to finish

export function settledFrame(timeline: Pick<ResolvedTimeline, 'scenes'>, sceneIndex: number, shotIndex: number): number {
  const scene = timeline.scenes[sceneIndex];
  const shot = scene?.shots[shotIndex];
  if (!scene || !shot) throw new Error(`no shot at scene ${sceneIndex}, shot ${shotIndex}`);

  const nextScene = timeline.scenes[sceneIndex + 1];
  const isLastShot = shotIndex === scene.shots.length - 1;
  const isFirstShot = shotIndex === 0;
  const dOut = isLastShot ? (nextScene?.transitionIn?.frames ?? 0) : 0;
  const dIn = isFirstShot ? (scene.transitionIn?.frames ?? 0) : 0;

  const usableStart = shot.from + dIn;
  const usableEnd = shot.from + shot.frames - dOut - 1; // last frame not mixed with the next scene
  const lastBeat = shot.beats.reduce((m, b) => Math.max(m, b.frame), shot.contentFrom);
  const wanted = Math.max(lastBeat + SETTLE_AFTER_LAST_BEAT, shot.contentTo);
  return Math.max(usableStart, Math.min(wanted, usableEnd));
}

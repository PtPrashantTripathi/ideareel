import type { ResolvedTimeline } from '@ideareel/contracts';

// Scene arithmetic, pure. Remotion's TransitionSeries lays scenes out end to end and overlaps each transition with the end of the
// previous scene and the start of the next, so:
//   scene i starts at   sum(frames of scenes before i) - sum(transition frames of scenes 1..i)
//   totalFrames       = sum(frames of all scenes)      - sum(all transition frames)
// The compiler produces these numbers; the interpreter ASSERTS them and refuses to render a timeline that disagrees, because a
// silent mismatch would put every later scene (and the narration) out of sync with the picture.

export interface SceneArithmeticIssue {
  scene?: string;
  message: string;
}

/** Expected start frame of every scene, from durations and transitions alone. */
export function expectedSceneStarts(timeline: Pick<ResolvedTimeline, 'scenes'>): number[] {
  const starts: number[] = [];
  let cursor = 0;
  timeline.scenes.forEach((scene, i) => {
    const overlap = i === 0 ? 0 : (scene.transitionIn?.frames ?? 0);
    cursor -= overlap;
    starts.push(cursor);
    cursor += scene.frames;
  });
  return starts;
}

export function expectedTotalFrames(timeline: Pick<ResolvedTimeline, 'scenes'>): number {
  const last = timeline.scenes[timeline.scenes.length - 1];
  if (!last) return 0;
  const starts = expectedSceneStarts(timeline);
  return (starts[starts.length - 1] ?? 0) + last.frames;
}

export function sceneArithmeticIssues(timeline: Pick<ResolvedTimeline, 'scenes' | 'totalFrames'>): SceneArithmeticIssue[] {
  const issues: SceneArithmeticIssue[] = [];
  const starts = expectedSceneStarts(timeline);
  timeline.scenes.forEach((scene, i) => {
    if (scene.from !== starts[i]) issues.push({ scene: scene.id, message: `starts at frame ${scene.from} but the transition arithmetic says ${starts[i]}` });
    if (i === 0 && scene.transitionIn && scene.transitionIn.frames > 0) issues.push({ scene: scene.id, message: 'the first scene cannot have a transition' });
    const overlap = scene.transitionIn?.frames ?? 0;
    const previous = timeline.scenes[i - 1];
    if (i > 0 && previous && overlap > Math.min(previous.frames, scene.frames)) {
      issues.push({ scene: scene.id, message: `transition of ${overlap} frames is longer than a neighbouring scene` });
    }
    // every shot must sit inside its scene
    scene.shots.forEach((shot) => {
      if (shot.from < scene.from || shot.from + shot.frames > scene.from + scene.frames) {
        issues.push({ scene: scene.id, message: `shot ${shot.id} [${shot.from}, ${shot.from + shot.frames}) is outside its scene [${scene.from}, ${scene.from + scene.frames})` });
      }
    });
  });
  const total = expectedTotalFrames(timeline);
  if (timeline.totalFrames !== total) issues.push({ message: `totalFrames is ${timeline.totalFrames} but the scene arithmetic says ${total}` });
  return issues;
}

export function assertSceneArithmetic(timeline: Pick<ResolvedTimeline, 'scenes' | 'totalFrames'>): void {
  const issues = sceneArithmeticIssues(timeline);
  if (issues.length > 0) {
    throw new Error(`timeline scene arithmetic is inconsistent:\n- ${issues.map((i) => (i.scene ? `${i.scene}: ` : '') + i.message).join('\n- ')}`);
  }
}

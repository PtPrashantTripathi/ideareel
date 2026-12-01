import { CAMERAS } from '@ideareel/catalog/browser';
import type { FormatId, ResolvedScene, ResolvedShot, ResolvedTimeline } from '@ideareel/contracts';
import { TransitionSeries, linearTiming, type TransitionPresentation } from '@remotion/transitions';
import { fade } from '@remotion/transitions/fade';
import { slide } from '@remotion/transitions/slide';
import { wipe } from '@remotion/transitions/wipe';
import { AbsoluteFill, Sequence, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { Background } from '../backgrounds/Background.tsx';
import { Captions } from '../captions/Captions.tsx';
import { cameraAt } from '../engine/camera.ts';
import { buildShotPlan } from '../engine/plan.ts';
import { assertSceneArithmetic } from '../engine/scenes.ts';
import { FontGate } from '../layout/FontGate.tsx';
import { templateFor } from '../templates/registry.tsx';
import { makeTheme, type Theme } from '../theme.ts';

// The interpreter. It is deliberately dumb: it draws the ResolvedTimeline exactly as given (beat frames are final, the compiler
// applied every lead) and refuses a timeline whose scene arithmetic is inconsistent. Video is rendered muted; the mastered audio is
// muxed afterwards by ffmpeg.

/** Browser-safe view options (not part of the timeline). */
export type ViewProps = {
  captions: boolean;
};
export const DEFAULT_VIEW: ViewProps = { captions: true };

export type VideoProps = {
  timeline: ResolvedTimeline;
  format: FormatId;
  view: ViewProps;
};

// The presentations have different (generic) prop types; the series only needs the common shape.
type AnyPresentation = TransitionPresentation<Record<string, unknown>>;
const presentationFor = (id: string): AnyPresentation => {
  switch (id) {
    case 'tr.fade':
      return fade() as unknown as AnyPresentation;
    case 'tr.slide':
      return slide() as unknown as AnyPresentation;
    case 'tr.wipe':
      return wipe() as unknown as AnyPresentation;
    default:
      throw new Error(`no renderer presentation for transition "${id}"`);
  }
};

const ShotView = ({ scene, shot, theme, timeline }: { scene: ResolvedScene; shot: ResolvedShot; theme: Theme; timeline: ResolvedTimeline }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const Template = templateFor(shot.template);
  const plan = buildShotPlan(shot);
  const move = CAMERAS[shot.camera.move];
  if (!move) throw new Error(`no camera move "${shot.camera.move}"`);
  const cam = cameraAt(move, frame / Math.max(1, shot.frames), theme.width);
  const sceneFrame = frame + (shot.from - scene.from);
  return (
    <AbsoluteFill style={{ transform: `translateX(${cam.translateX}px) scale(${cam.scale})`, transformOrigin: '50% 50%' }}>
      <Background id={scene.bg} theme={theme} sceneFrame={sceneFrame} />
      <Template shot={shot} plan={plan} theme={theme} frame={frame} fps={fps} cast={timeline.cast} visemes={timeline.visemes} />
    </AbsoluteFill>
  );
};

const SceneView = ({ scene, theme, timeline }: { scene: ResolvedScene; theme: Theme; timeline: ResolvedTimeline }) => (
  <AbsoluteFill>
    {scene.shots.map((shot) => (
      <Sequence key={shot.id} from={shot.from - scene.from} durationInFrames={shot.frames} name={shot.id}>
        <ShotView scene={scene} shot={shot} theme={theme} timeline={timeline} />
      </Sequence>
    ))}
  </AbsoluteFill>
);

/** The last frames fade to the background colour so the video ends cleanly instead of cutting off mid-card. */
const CLOSING_FADE_FRAMES = 12;
const ClosingFade = ({ total, color }: { total: number; color: string }) => {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [total - CLOSING_FADE_FRAMES, total - 1], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  return <AbsoluteFill style={{ background: color, opacity, pointerEvents: 'none' }} />;
};

export const Video = ({ timeline, format, view }: VideoProps) => {
  assertSceneArithmetic(timeline);
  const theme = makeTheme(format, timeline.meta.palette, timeline.meta.captions ?? 'plate');
  return (
    <FontGate>
      <AbsoluteFill style={{ background: theme.palette.bg }}>
        <TransitionSeries>
          {timeline.scenes.flatMap((scene, i) => {
            const parts = [];
            if (i > 0 && scene.transitionIn && scene.transitionIn.frames > 0) {
              parts.push(
                <TransitionSeries.Transition
                  key={`t-${scene.id}`}
                  presentation={presentationFor(scene.transitionIn.id)}
                  timing={linearTiming({ durationInFrames: scene.transitionIn.frames })}
                />,
              );
            }
            parts.push(
              <TransitionSeries.Sequence key={scene.id} durationInFrames={scene.frames} name={scene.id}>
                <SceneView scene={scene} theme={theme} timeline={timeline} />
              </TransitionSeries.Sequence>,
            );
            return parts;
          })}
        </TransitionSeries>
        {view.captions && <Captions timeline={timeline} theme={theme} />}
        <ClosingFade total={timeline.totalFrames} color={theme.palette.bg} />
      </AbsoluteFill>
    </FontGate>
  );
};

import { ResolvedTimelineSchema } from '@ideareel/contracts';
import { Composition, type CalculateMetadataFunction } from 'remotion';
import { DEFAULT_VIEW, Video, type VideoProps } from './compositions/Video.tsx';
import { sampleTimeline } from './sample.ts';

// Two compositions from ONE interpreter. The real timeline arrives as input props (the Node render driver passes it; Studio uses
// the sample until a props file is given). Duration is data-driven: calculateMetadata reads it from the timeline.
const calculateMetadata: CalculateMetadataFunction<VideoProps> = ({ props }) => {
  const timeline = ResolvedTimelineSchema.parse(props.timeline); // fail early, with zod's path, on a malformed timeline
  return { durationInFrames: timeline.totalFrames, props: { ...props, timeline } };
};

const sample = sampleTimeline();

export const Root = () => (
  <>
    <Composition
      id="Landscape"
      component={Video}
      width={1920}
      height={1080}
      fps={30}
      durationInFrames={sample.totalFrames}
      defaultProps={{ timeline: sample, format: 'landscape' as const, view: DEFAULT_VIEW }}
      calculateMetadata={calculateMetadata}
    />
    <Composition
      id="Portrait"
      component={Video}
      width={1080}
      height={1920}
      fps={30}
      durationInFrames={sample.totalFrames}
      defaultProps={{ timeline: sample, format: 'portrait' as const, view: DEFAULT_VIEW }}
      calculateMetadata={calculateMetadata}
    />
  </>
);

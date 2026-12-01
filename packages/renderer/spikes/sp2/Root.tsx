import { Composition } from 'remotion';
import { Heavy } from './Heavy.tsx';

// 300 frames is the measurement sample; run.ts extrapolates to a 5400-frame (3 minute) render.
export const Root = () => (
  <>
    <Composition id="HeavyLandscape" component={Heavy} width={1920} height={1080} fps={30} durationInFrames={300} defaultProps={{ density: 1 }} />
    <Composition id="HeavyPortrait" component={Heavy} width={1080} height={1920} fps={30} durationInFrames={300} defaultProps={{ density: 1 }} />
  </>
);

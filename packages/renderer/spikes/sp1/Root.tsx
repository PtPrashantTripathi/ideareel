import { Composition } from 'remotion';
import { Hello } from './Hello.tsx';

// SP1: the same component registered twice, once per output format (the real renderer does exactly this).
const common = { fps: 30, durationInFrames: 60, component: Hello } as const;

export const Root = () => (
  <>
    <Composition
      id="Landscape"
      width={1920}
      height={1080}
      defaultProps={{ format: 'landscape', useFallbackFont: false }}
      {...common}
    />
    <Composition
      id="Portrait"
      width={1080}
      height={1920}
      defaultProps={{ format: 'portrait', useFallbackFont: false }}
      {...common}
    />
  </>
);

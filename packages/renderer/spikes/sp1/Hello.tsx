import '@fontsource/fredoka/latin-600.css';
import { useEffect, useState } from 'react';
import { AbsoluteFill, continueRender, delayRender, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';

// A `type` alias, not an `interface`: Remotion requires props assignable to Record<string, unknown>,
// which interfaces are not (no implicit index signature). Applies to every composition's props in this repo.
export type HelloProps = {
  format: 'landscape' | 'portrait';
  /** SP1 font proof: render the same frame with a generic fallback family and compare the pixels. */
  useFallbackFont: boolean;
};

// A frame is a pure function of its frame number: no timers, no Date, no Math.random.
export const Hello = ({ format, useFallbackFont }: HelloProps) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();

  // Hold the render until the imported font is really loaded (fontsource ships woff2 + CSS).
  const [handle] = useState(() => delayRender('load Fredoka'));
  useEffect(() => {
    document.fonts
      .load('600 80px Fredoka')
      .then(() => continueRender(handle))
      .catch(() => continueRender(handle));
  }, [handle]);

  const pop = spring({ frame, fps, config: { damping: 15, stiffness: 150 } });
  const slide = interpolate(frame, [0, 30], [-120, 0], { extrapolateRight: 'clamp' });
  const hue = interpolate(frame, [0, 59], [210, 290]);
  const portrait = format === 'portrait';
  const family = useFallbackFont ? 'sans-serif' : "'Fredoka', sans-serif";

  return (
    <AbsoluteFill style={{ background: `linear-gradient(135deg, hsl(${hue} 70% 55%), hsl(${hue + 40} 70% 30%))`, alignItems: 'center', justifyContent: 'center' }}>
      <div
        style={{
          transform: `translateY(${slide}px) scale(${0.6 + 0.4 * pop})`,
          fontFamily: family,
          fontWeight: 600,
          fontSize: portrait ? width * 0.1 : height * 0.14,
          color: 'white',
          textAlign: 'center',
          lineHeight: 1.1,
          padding: 48,
        }}
      >
        Hamburgefonstiv 0123
        <div style={{ fontSize: '40%', opacity: 0.85, marginTop: 24 }}>
          {format} {width}x{height} - frame {frame}
        </div>
      </div>
    </AbsoluteFill>
  );
};

import { measureText } from '@remotion/layout-utils';
import type { ResolvedTimeline } from '@ideareel/contracts';
import { interpolate, useCurrentFrame } from 'remotion';
import { activeCue, spokenWordIndex } from '../engine/captions.ts';
import { BODY_FAMILY, FONT_BODY, type Theme } from '../theme.ts';

// Burned-in captions (plate style): this machine's ffmpeg has no libass/drawtext, so the renderer draws them. The compiler already
// segmented the cues for this format; here we only pick the active cue, size it to fit the caption zone, and highlight the word
// being spoken. Drawn at root level so it is on top of scene transitions and never moves with the camera.
export const Captions = ({ timeline, theme }: { timeline: ResolvedTimeline; theme: Theme }) => {
  const frame = useCurrentFrame();
  const cues = timeline.captions.cues[theme.format];
  const cue = activeCue(cues, frame);
  if (!cue) return null;

  const spoken = spokenWordIndex(timeline.captions.words, cue, frame);
  let wordIndex = cue.w[0];
  const lines = cue.lines.map((line) => line.split(' ').filter(Boolean).map((token) => ({ token, index: wordIndex++ })));

  // shrink (never grow) so the widest line fits the caption zone with padding
  const padX = 44;
  const padY = 22;
  const widest = Math.max(...cue.lines.map((l) => measureText({ text: l, fontFamily: BODY_FAMILY, fontSize: theme.captionFontPx, fontWeight: 700 }).width));
  const fontPx = Math.floor(theme.captionFontPx * Math.min(1, (theme.captionZone.w - 2 * padX) / Math.max(1, widest)));
  const lineH = fontPx * 1.25;
  const fade = interpolate(frame - cue.from, [0, 3], [0, 1], { extrapolateRight: 'clamp' });
  const z = theme.captionZone;

  return (
    <div style={{ position: 'absolute', left: z.x, top: z.y, width: z.w, height: z.h, display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: fade }}>
      <div style={{ background: 'rgba(30,35,53,0.9)', borderRadius: 26, padding: `${padY}px ${padX}px`, textAlign: 'center', fontFamily: FONT_BODY, fontWeight: 700, fontSize: fontPx, lineHeight: `${lineH}px` }}>
        {lines.map((words, li) => (
          <div key={li} style={{ whiteSpace: 'nowrap' }}>
            {words.map((w, wi) => (
              <span key={w.index} style={{ color: w.index === spoken ? theme.palette.accent : '#FFFFFF' }}>
                {wi > 0 ? ' ' : ''}
                {w.token}
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
};

import { measureText } from '@remotion/layout-utils';
import type { ResolvedTimeline } from '@ideareel/contracts';
import { interpolate, useCurrentFrame } from 'remotion';
import { activeCue, spokenWordIndex } from '../engine/captions.ts';
import { BODY_FAMILY, FONT_BODY, FONT_DISPLAY, type Theme } from '../theme.ts';

// Burned-in captions (plate style): this machine's ffmpeg has no libass/drawtext, so the renderer draws them. The compiler already
// segmented the cues for this format; here we only pick the active cue, size it to fit the caption zone, and highlight the word
// being spoken. Drawn at root level so it is on top of scene transitions and never moves with the camera.
export const Captions = ({ timeline, theme }: { timeline: ResolvedTimeline; theme: Theme }) => {
  const frame = useCurrentFrame();
  const cues = timeline.captions.cues[theme.format];
  const cue = activeCue(cues, frame);
  if (!cue) return null;
  if (timeline.meta.captions === 'pop') return <PopCaptions timeline={timeline} theme={theme} cue={cue} frame={frame} />;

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

// "Pop" captions (the short-video look): a few words at a time, big, white with a thick dark outline, in the middle of the frame. The chunk
// containing the spoken word is shown; the spoken word is tinted with the accent colour, and each new chunk pops in over 4 frames.
const POP_MAX_WORDS = 3;
const POP_MAX_CHARS = 18;

type PopWord = { token: string; index: number };

export function popChunks(words: readonly PopWord[]): PopWord[][] {
  const chunks: PopWord[][] = [];
  let cur: PopWord[] = [];
  let chars = 0;
  for (const w of words) {
    if (cur.length > 0 && (cur.length >= POP_MAX_WORDS || chars + 1 + w.token.length > POP_MAX_CHARS)) {
      chunks.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(w);
    chars += (cur.length > 1 ? 1 : 0) + w.token.length;
    if (/[.!?]$/.test(w.token)) {
      chunks.push(cur);
      cur = [];
      chars = 0;
    }
  }
  if (cur.length > 0) chunks.push(cur);
  return chunks;
}

const PopCaptions = ({ timeline, theme, cue, frame }: { timeline: ResolvedTimeline; theme: Theme; cue: NonNullable<ReturnType<typeof activeCue>>; frame: number }) => {
  const portrait = theme.format === 'portrait';
  const words: PopWord[] = [];
  let wordIndex = cue.w[0];
  for (const line of cue.lines) for (const token of line.split(' ').filter(Boolean)) words.push({ token, index: wordIndex++ });
  const chunks = popChunks(words);
  const spoken = spokenWordIndex(timeline.captions.words, cue, frame);
  const chunk = chunks.find((c) => c.some((w) => w.index === spoken)) ?? chunks[0];
  if (!chunk) return null;
  const startFrame = timeline.captions.words[(chunk[0] as PopWord).index]?.from ?? cue.from;
  const t = Math.min(1, Math.max(0, (frame - startFrame) / 4));
  const scale = 0.82 + 0.18 * (1 - (1 - t) ** 3);
  const maxW = theme.width - 2 * (portrait ? 70 : 220);
  const basePx = portrait ? 118 : 96;
  const text = chunk.map((w) => w.token).join(' ');
  const widest = measureText({ text, fontFamily: BODY_FAMILY, fontSize: basePx, fontWeight: 800 }).width;
  const px = Math.floor(basePx * Math.min(1, maxW / Math.max(1, widest)));
  const centerY = theme.popCenterY;
  return (
    <div style={{ position: 'absolute', left: 0, top: centerY - px, width: theme.width, height: px * 2, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ transform: `scale(${scale})`, fontFamily: FONT_DISPLAY, fontWeight: 800, fontSize: px, lineHeight: 1.05, whiteSpace: 'nowrap', textAlign: 'center', paintOrder: 'stroke fill', WebkitTextStroke: `${Math.round(px * 0.17)}px #1B1230`, color: '#FFFFFF', letterSpacing: 1 }}>
        {chunk.map((w, i) => (
          <span key={w.index} style={{ color: w.index === spoken ? theme.palette.accent : '#FFFFFF' }}>
            {i > 0 ? ' ' : ''}
            {w.token}
          </span>
        ))}
      </div>
    </div>
  );
};

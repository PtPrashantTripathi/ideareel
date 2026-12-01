import { useMemo } from 'react';
import { fitText } from '../layout/fit.ts';
import { BODY_FAMILY, FONT_BODY } from '../theme.ts';
import { ActorView, GroundLine, figureWidth } from './actors.tsx';
import { Reveal, enterSpring, useOverflowReport, type TemplateProps } from './common.tsx';

// tpl.dialogue_two: two characters face each other. The one whose line is playing talks (mouth, gestures); the other listens and reacts
// through their pose and expression beats. An optional label sits above them like a scene caption.
export const DialogueTwoTemplate = ({ shot, plan, theme, frame, fps, cast, visemes }: TemplateProps) => {
  const { content, palette, type, format, groundY } = theme;
  const portrait = format === 'portrait';
  const label = shot.text.lower_third ?? '';
  const scale = portrait ? 0.95 : 1.2;
  const figW = figureWidth(scale);
  const leftX = content.x + content.w * (portrait ? 0.27 : 0.3);
  const rightX = content.x + content.w * (portrait ? 0.73 : 0.7);

  const labelFit = useMemo(
    () => (label === '' ? null : fitText({ text: label, maxLines: 1, maxBoxWidth: content.w * 0.8, fontFamily: BODY_FAMILY, fontWeight: 700, min: type.label.min, max: type.label.max + 6 })),
    [label, content.w, type.label.min, type.label.max],
  );
  useOverflowReport(shot, format, 'lower_third', labelFit?.overflow ?? false, `"${label}" does not fit on one line`);
  const enter = enterSpring(frame, fps, 2);
  const ctx = { cast, visemes };

  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      {labelFit && (
        <Reveal plan={plan} target="lower_third" frame={frame} fps={fps} rise={20} style={{ position: 'absolute', left: content.x, top: content.y + 8, width: content.w, textAlign: 'center' }}>
          {() => (
            <div style={{ display: 'inline-block', padding: '10px 30px', borderRadius: 40, background: palette.surface, border: `4px solid ${palette.ink}`, fontFamily: FONT_BODY, fontWeight: 700, fontSize: labelFit.fontSize, color: palette.ink }}>{labelFit.lines[0]}</div>
          )}
        </Reveal>
      )}
      <GroundLine cx={(leftX + rightX) / 2} groundY={groundY} width={rightX - leftX + figW * 1.3} frame={frame} color={palette.ink} />
      <ActorView shot={shot} slot="left" ctx={ctx} theme={theme} frame={frame} place={{ cx: leftX, groundY, scale }} enter={enter} />
      <ActorView shot={shot} slot="right" ctx={ctx} theme={theme} frame={frame} place={{ cx: rightX, groundY, scale }} enter={enter} />
    </div>
  );
};

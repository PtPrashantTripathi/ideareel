import { useMemo } from 'react';
import { fitText } from '../layout/fit.ts';
import { BODY_FAMILY, FONT_DISPLAY } from '../theme.ts';
import { ActorView, GroundLine, figureWidth } from './actors.tsx';
import { Reveal, enterSpring, useOverflowReport, type TemplateProps } from './common.tsx';

// tpl.reaction: one character, big, in the middle: a punchline, a surprise, a moment of thinking. An optional short caption word above.
export const ReactionTemplate = ({ shot, plan, theme, frame, fps, cast, visemes }: TemplateProps) => {
  const { content, palette, type, format, groundY } = theme;
  const portrait = format === 'portrait';
  const label = shot.text.label ?? '';
  const scale = portrait ? 1.1 : 1.15;
  const figW = figureWidth(scale);
  const cx = content.x + content.w / 2;

  const labelFit = useMemo(
    () => (label === '' ? null : fitText({ text: label, maxLines: 1, maxBoxWidth: content.w * 0.8, fontFamily: BODY_FAMILY, fontWeight: 700, min: type.h2.min, max: type.h2.max })),
    [label, content.w, type.h2.min, type.h2.max],
  );
  useOverflowReport(shot, format, 'label', labelFit?.overflow ?? false, `"${label}" does not fit on one line`);
  const enter = enterSpring(frame, fps, 1, 'bouncy');

  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      {labelFit && (
        <Reveal plan={plan} target="label" frame={frame} fps={fps} rise={24} style={{ position: 'absolute', left: content.x, top: content.y + 10, width: content.w, textAlign: 'center' }}>
          {() => <div style={{ fontFamily: FONT_DISPLAY, fontWeight: 700, fontSize: labelFit.fontSize, color: palette.ink }}>{labelFit.lines[0]}</div>}
        </Reveal>
      )}
      <GroundLine cx={cx} groundY={groundY} width={figW * 1.3} frame={frame} color={palette.ink} />
      <ActorView shot={shot} slot="center" ctx={{ cast, visemes }} theme={theme} frame={frame} place={{ cx, groundY, scale }} enter={enter} />
    </div>
  );
};

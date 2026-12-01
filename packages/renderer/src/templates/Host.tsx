import { useMemo } from 'react';
import { fitText } from '../layout/fit.ts';
import { BODY_FAMILY, DISPLAY_FAMILY, FONT_BODY, FONT_DISPLAY } from '../theme.ts';
import { ActorView, GroundLine, figureWidth } from './actors.tsx';
import { Reveal, enterSpring, slotMaxLines, useOverflowReport, type TemplateProps } from './common.tsx';

// tpl.host: a character stands beside a big headline and an optional line of text. In 16:9 the text is on the left and the host on the
// right; in 9:16 the text is on top and the host below it. The host speaks with the mouth track and gestures by their pose.
export const HostTemplate = ({ shot, plan, theme, frame, fps, cast, visemes }: TemplateProps) => {
  const { content, palette, type, format, groundY } = theme;
  const portrait = format === 'portrait';
  const headline = shot.text.headline ?? '';
  const body = shot.text.body ?? '';
  const scale = portrait ? 1.0 : 1.2;
  const figW = figureWidth(scale);
  const textW = portrait ? content.w * 0.94 : content.w - figW - 80;
  const textX = portrait ? content.x + (content.w - textW) / 2 : content.x;

  const headFit = useMemo(
    () => fitText({ text: headline, maxLines: slotMaxLines('tpl.host', 'headline', 3), maxBoxWidth: textW, fontFamily: DISPLAY_FAMILY, fontWeight: 700, min: type.h2.min, max: portrait ? type.h2.max : type.title.max - 12 }),
    [headline, textW, portrait, type.h2.min, type.h2.max, type.title.max],
  );
  const bodyFit = useMemo(
    () => (body === '' ? null : fitText({ text: body, maxLines: slotMaxLines('tpl.host', 'body', 3), maxBoxWidth: textW, fontFamily: BODY_FAMILY, fontWeight: 500, min: type.body.min - 6, max: type.body.max })),
    [body, textW, type.body.min, type.body.max],
  );
  useOverflowReport(shot, format, 'headline', headFit.overflow, `"${headline}" needs more than 3 lines at ${type.h2.min}px`);
  useOverflowReport(shot, format, 'body', bodyFit?.overflow ?? false, `"${body}" does not fit`);

  const enter = enterSpring(frame, fps, 2);
  const headH = headFit.lines.length * headFit.fontSize * 1.1;
  const bodyH = bodyFit ? bodyFit.lines.length * bodyFit.fontSize * 1.3 : 0;
  const blockH = headH + 30 + (bodyFit ? 28 + bodyH : 0);
  const textTop = portrait ? content.y + 20 : content.y + Math.max(0, (content.h - blockH) / 2);
  const cx = portrait ? content.x + content.w / 2 : content.x + content.w - figW / 2 - 10;

  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <div style={{ position: 'absolute', left: textX, top: textTop, width: textW, opacity: Math.min(1, enter * 1.6), transform: `translateY(${(1 - Math.min(1, enter)) * 30}px)` }}>
        <Reveal plan={plan} target="headline" frame={frame} fps={fps} rise={30}>
          {(fx) => (
            <div style={{ position: 'relative', fontFamily: FONT_DISPLAY, fontWeight: 700, fontSize: headFit.fontSize, lineHeight: 1.1, color: palette.ink, textAlign: portrait ? 'center' : 'left' }}>
              {fx.highlight > 0 && <div style={{ position: 'absolute', inset: '4% -2%', background: palette.accent, opacity: 0.35 * fx.highlight, borderRadius: 18, zIndex: -1 }} />}
              {headFit.lines.map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </div>
          )}
        </Reveal>
        <div style={{ margin: portrait ? '22px auto 0' : '22px 0 0', height: 10, width: 220 * Math.min(1, enter), borderRadius: 5, background: palette.accent }} />
        {bodyFit && (
          <Reveal plan={plan} target="body" frame={frame} fps={fps} rise={22} style={{ marginTop: 26 }}>
            {() => (
              <div style={{ fontFamily: FONT_BODY, fontWeight: 500, fontSize: bodyFit.fontSize, lineHeight: 1.3, color: palette.neutral, textAlign: portrait ? 'center' : 'left' }}>
                {bodyFit.lines.map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
            )}
          </Reveal>
        )}
      </div>
      <GroundLine cx={cx} groundY={groundY} width={figW * 1.5} frame={frame} color={palette.ink} />
      <ActorView shot={shot} slot="host" ctx={{ cast, visemes }} theme={theme} frame={frame} place={{ cx, groundY, scale }} enter={enter} />
    </div>
  );
};

import { useMemo } from 'react';
import { BODY_FAMILY, DISPLAY_FAMILY, FONT_BODY, FONT_DISPLAY } from '../theme.ts';
import { fitText } from '../layout/fit.ts';
import { Reveal, enterSpring, slotMaxLines, useOverflowReport, type TemplateProps } from './common.tsx';

// tpl.title: big title with an optional subtitle. The title is on screen from the start (it springs in); the subtitle waits for its
// reveal beat when there is one.
export const TitleTemplate = ({ shot, plan, theme, frame, fps }: TemplateProps) => {
  const { content, palette, type } = theme;
  const title = shot.text.title ?? '';
  const subtitle = shot.text.subtitle ?? '';
  const boxW = content.w * 0.88;

  const titleFit = useMemo(
    () => fitText({ text: title, maxLines: slotMaxLines('tpl.title', 'title', 2), maxBoxWidth: boxW, fontFamily: DISPLAY_FAMILY, fontWeight: 600, min: type.title.min, max: type.title.max }),
    [title, boxW, type.title.min, type.title.max],
  );
  const subFit = useMemo(
    () => (subtitle === '' ? null : fitText({ text: subtitle, maxLines: slotMaxLines('tpl.title', 'subtitle', 2), maxBoxWidth: boxW, fontFamily: BODY_FAMILY, fontWeight: 400, min: type.body.min, max: type.body.max })),
    [subtitle, boxW, type.body.min, type.body.max],
  );
  useOverflowReport(shot, theme.format, 'title', titleFit.overflow, `"${title}" needs more than ${slotMaxLines('tpl.title', 'title', 2)} lines at ${type.title.min}px`);
  useOverflowReport(shot, theme.format, 'subtitle', subFit?.overflow ?? false, `"${subtitle}" does not fit`);

  const enter = enterSpring(frame, fps);
  const titleH = titleFit.lines.length * titleFit.fontSize * 1.08;
  const subH = subFit ? subFit.lines.length * subFit.fontSize * 1.3 : 0;
  const total = titleH + (subFit ? 56 + subH : 0) + 70;
  const top = content.y + (content.h - total) / 2;
  const barW = Math.min(boxW, 340) * Math.min(1, Math.max(0, enter));

  return (
    <div style={{ position: 'absolute', left: content.x, top: 0, width: content.w, height: theme.height }}>
      <div
        style={{
          position: 'absolute',
          left: 0,
          width: '100%',
          top,
          textAlign: 'center',
          transform: `translateY(${(1 - Math.min(1, enter)) * 50}px) scale(${0.94 + 0.06 * Math.min(1.1, enter)})`,
          opacity: Math.min(1, enter * 1.5),
        }}
      >
        <Reveal plan={plan} target="title" frame={frame} fps={fps} rise={0}>
          {(fx) => (
            <div style={{ fontFamily: FONT_DISPLAY, fontWeight: 600, fontSize: titleFit.fontSize, lineHeight: 1.08, color: palette.ink, position: 'relative', display: 'inline-block' }}>
              {fx.highlight > 0 && <div style={{ position: 'absolute', inset: '8% -3%', background: palette.accent, opacity: 0.35 * fx.highlight, borderRadius: 20, zIndex: -1 }} />}
              {titleFit.lines.map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </div>
          )}
        </Reveal>
        <div style={{ margin: '34px auto 0', height: 12, width: barW, borderRadius: 6, background: palette.accent }} />
        {subFit && (
          <Reveal plan={plan} target="subtitle" frame={frame} fps={fps} rise={24} style={{ marginTop: 38 }}>
            {() => (
              <div style={{ fontFamily: FONT_BODY, fontWeight: 400, fontSize: subFit.fontSize, lineHeight: 1.3, color: palette.neutral }}>
                {subFit.lines.map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
            )}
          </Reveal>
        )}
      </div>
    </div>
  );
};

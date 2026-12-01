import { useMemo } from 'react';
import { BODY_FAMILY, DISPLAY_FAMILY, FONT_BODY, FONT_DISPLAY } from '../theme.ts';
import { fitText } from '../layout/fit.ts';
import { Reveal, enterSpring, onColor, slotMaxLines, useOverflowReport, type TemplateProps } from './common.tsx';

// tpl.callout: a bold primary-coloured panel with a small kicker pill (Key idea, Myth, Fun fact), a headline and a short body, for the
// one idea that should stand out. Flat shapes only: the panel has a solid offset "shadow" rectangle instead of box-shadow.
export const CalloutTemplate = ({ shot, plan, theme, frame, fps }: TemplateProps) => {
  const { content, palette, type, format } = theme;
  const portrait = format === 'portrait';
  const kicker = shot.text.kicker ?? '';
  const headline = shot.text.headline ?? '';
  const body = shot.text.body ?? '';
  const panelW = portrait ? content.w : Math.min(content.w, 1500);
  const padX = portrait ? 56 : 84;
  const padY = portrait ? 64 : 72;
  const innerW = panelW - padX * 2;
  const ink = onColor(palette.primary, palette.ink);

  const headFit = useMemo(
    () => fitText({ text: headline, maxLines: slotMaxLines('tpl.callout', 'headline', 2), maxBoxWidth: innerW, fontFamily: DISPLAY_FAMILY, fontWeight: 700, min: type.h2.min, max: type.title.max - 16 }),
    [headline, innerW, type.h2.min, type.title.max],
  );
  const bodyFit = useMemo(
    () => (body === '' ? null : fitText({ text: body, maxLines: slotMaxLines('tpl.callout', 'body', 4), maxBoxWidth: innerW, fontFamily: BODY_FAMILY, fontWeight: 500, min: type.body.min - 6, max: type.body.max })),
    [body, innerW, type.body.min, type.body.max],
  );
  const kickerFit = useMemo(
    () => (kicker === '' ? null : fitText({ text: kicker.toUpperCase(), maxLines: 1, maxBoxWidth: innerW * 0.7, fontFamily: BODY_FAMILY, fontWeight: 700, min: type.label.min, max: type.label.max })),
    [kicker, innerW, type.label.min, type.label.max],
  );
  useOverflowReport(shot, format, 'headline', headFit.overflow, `"${headline}" needs more than 2 lines at ${type.h2.min}px`);
  useOverflowReport(shot, format, 'body', bodyFit?.overflow ?? false, `"${body}" does not fit`);
  useOverflowReport(shot, format, 'kicker', kickerFit?.overflow ?? false, `"${kicker}" does not fit on one line`);

  const enter = enterSpring(frame, fps);
  const kickerH = kickerFit ? kickerFit.fontSize * 1.2 + 28 : 0;
  const headH = headFit.lines.length * headFit.fontSize * 1.1;
  const bodyH = bodyFit ? bodyFit.lines.length * bodyFit.fontSize * 1.3 : 0;
  const panelH = padY * 2 + (kickerFit ? kickerH + 30 : 0) + headH + (bodyFit ? 30 + bodyH : 0);
  const top = content.y + Math.max(0, (content.h - panelH) / 2);
  const left = content.x + (content.w - panelW) / 2;

  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <div style={{ position: 'absolute', left, top, width: panelW, height: panelH, opacity: Math.min(1, enter * 1.6), transform: `translateY(${(1 - Math.min(1, enter)) * 44}px) scale(${0.96 + 0.04 * Math.min(1.1, enter)})` }}>
        <div style={{ position: 'absolute', left: 14, top: 14, width: panelW, height: panelH, borderRadius: 40, background: palette.ink, opacity: 0.14 }} />
        <div style={{ position: 'absolute', inset: 0, borderRadius: 40, background: palette.primary, border: `6px solid ${palette.ink}` }} />
        <div style={{ position: 'absolute', left: padX, top: padY, width: innerW }}>
          {kickerFit && (
            <Reveal plan={plan} target="kicker" frame={frame} fps={fps} rise={18} style={{ marginBottom: 30 }}>
              {() => (
                <div style={{ display: 'inline-block', padding: '10px 26px', borderRadius: 40, background: palette.accent, color: palette.ink, fontFamily: FONT_BODY, fontWeight: 700, fontSize: kickerFit.fontSize, letterSpacing: 2, lineHeight: 1.2 }}>
                  {kickerFit.lines[0]}
                </div>
              )}
            </Reveal>
          )}
          <Reveal plan={plan} target="headline" frame={frame} fps={fps} rise={30}>
            {(fx) => (
              <div style={{ position: 'relative', fontFamily: FONT_DISPLAY, fontWeight: 700, fontSize: headFit.fontSize, lineHeight: 1.1, color: ink }}>
                {fx.highlight > 0 && <div style={{ position: 'absolute', inset: '6% -2%', background: '#FFFFFF', opacity: 0.22 * fx.highlight, borderRadius: 18, zIndex: -1 }} />}
                {headFit.lines.map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
            )}
          </Reveal>
          {bodyFit && (
            <Reveal plan={plan} target="body" frame={frame} fps={fps} rise={24} style={{ marginTop: 30 }}>
              {() => (
                <div style={{ fontFamily: FONT_BODY, fontWeight: 500, fontSize: bodyFit.fontSize, lineHeight: 1.3, color: ink, opacity: 0.92 }}>
                  {bodyFit.lines.map((line, i) => (
                    <div key={i}>{line}</div>
                  ))}
                </div>
              )}
            </Reveal>
          )}
        </div>
      </div>
    </div>
  );
};

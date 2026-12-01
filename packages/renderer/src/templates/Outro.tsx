import { useMemo } from 'react';
import { BODY_FAMILY, DISPLAY_FAMILY, FONT_BODY, FONT_DISPLAY } from '../theme.ts';
import { fitText } from '../layout/fit.ts';
import { Reveal, enterSpring, slotMaxLines, useOverflowReport, type TemplateProps } from './common.tsx';

// tpl.outro: closing card. The headline is on screen from the start; the sub line and the call to action wait for their beats.
export const OutroTemplate = ({ shot, plan, theme, frame, fps }: TemplateProps) => {
  const { content, palette, type, format } = theme;
  const headline = shot.text.headline ?? '';
  const sub = shot.text.sub ?? '';
  const cta = shot.text.cta ?? '';
  const boxW = content.w * 0.86;

  const headFit = useMemo(
    () => fitText({ text: headline, maxLines: slotMaxLines('tpl.outro', 'headline', 2), maxBoxWidth: boxW, fontFamily: DISPLAY_FAMILY, fontWeight: 700, min: type.title.min, max: type.title.max }),
    [headline, boxW, type.title.min, type.title.max],
  );
  const subFit = useMemo(
    () => (sub === '' ? null : fitText({ text: sub, maxLines: slotMaxLines('tpl.outro', 'sub', 2), maxBoxWidth: boxW, fontFamily: BODY_FAMILY, fontWeight: 600, min: type.body.min, max: type.body.max })),
    [sub, boxW, type.body.min, type.body.max],
  );
  const ctaFit = useMemo(
    () => (cta === '' ? null : fitText({ text: cta, maxLines: 1, maxBoxWidth: boxW * 0.8, fontFamily: BODY_FAMILY, fontWeight: 700, min: type.label.min, max: type.label.max + 8 })),
    [cta, boxW, type.label.min, type.label.max],
  );
  useOverflowReport(shot, format, 'headline', headFit.overflow, `"${headline}" needs more than 2 lines at ${type.title.min}px`);
  useOverflowReport(shot, format, 'sub', subFit?.overflow ?? false, `"${sub}" does not fit`);
  useOverflowReport(shot, format, 'cta', ctaFit?.overflow ?? false, `"${cta}" does not fit on one line`);

  const enter = enterSpring(frame, fps);
  const headH = headFit.lines.length * headFit.fontSize * 1.08;
  const subH = subFit ? subFit.lines.length * subFit.fontSize * 1.3 : 0;
  const ctaH = ctaFit ? ctaFit.fontSize * 1.2 + 56 : 0;
  const total = headH + 60 + (subFit ? subH + 40 : 0) + (ctaFit ? ctaH + 48 : 0);
  const top = content.y + (content.h - total) / 2;

  return (
    <div style={{ position: 'absolute', left: content.x, top: 0, width: content.w, height: theme.height }}>
      <div style={{ position: 'absolute', left: 0, width: '100%', top, textAlign: 'center' }}>
        <div style={{ fontFamily: FONT_DISPLAY, fontWeight: 700, fontSize: headFit.fontSize, lineHeight: 1.08, color: palette.ink, opacity: Math.min(1, enter * 1.5), transform: `translateY(${(1 - Math.min(1, enter)) * 40}px)` }}>
          {headFit.lines.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
        <div style={{ margin: '30px auto 0', height: 12, width: 280 * Math.min(1, enter), borderRadius: 6, background: palette.accent }} />
        {subFit && (
          <Reveal plan={plan} target="sub" frame={frame} fps={fps} rise={28} style={{ marginTop: 40 }}>
            {(fx) => (
              <div style={{ display: 'inline-block', position: 'relative', fontFamily: FONT_BODY, fontWeight: 600, fontSize: subFit.fontSize, lineHeight: 1.3, color: palette.neutral }}>
                {fx.highlight > 0 && <div style={{ position: 'absolute', inset: '4% -3%', background: palette.accent, opacity: 0.3 * fx.highlight, borderRadius: 14, zIndex: -1 }} />}
                {subFit.lines.map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
            )}
          </Reveal>
        )}
        {ctaFit && (
          <Reveal plan={plan} target="cta" frame={frame} fps={fps} rise={36} style={{ marginTop: 48 }}>
            {() => (
              <div style={{ display: 'inline-block', padding: '22px 52px', borderRadius: 60, background: palette.primary, color: '#FFFFFF', fontFamily: FONT_BODY, fontWeight: 700, fontSize: ctaFit.fontSize }}>{ctaFit.lines[0]}</div>
            )}
          </Reveal>
        )}
      </div>
    </div>
  );
};

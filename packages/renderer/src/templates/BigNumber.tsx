import { useMemo } from 'react';
import { BODY_FAMILY, DISPLAY_FAMILY, FONT_BODY, FONT_DISPLAY } from '../theme.ts';
import { fitText } from '../layout/fit.ts';
import { Reveal, enterSpring, revealSpring, slotMaxLines, useOverflowReport, type TemplateProps } from './common.tsx';

// tpl.big_number: one huge figure, a label under it and an optional line of context. The figure is on screen from the start (it pops
// in) unless a reveal beat holds it back; the label and the context wait for their beats when they have them. The figure is drawn
// twice (an offset ink copy first) instead of with text-shadow, which is costly per frame.
export const BigNumberTemplate = ({ shot, plan, theme, frame, fps }: TemplateProps) => {
  const { content, palette, type, format } = theme;
  const portrait = format === 'portrait';
  const value = shot.text.value ?? '';
  const label = shot.text.label ?? '';
  const context = shot.text.context ?? '';
  const boxW = content.w * (portrait ? 0.92 : 0.78);

  const valueFit = useMemo(
    () => fitText({ text: value, maxLines: 1, maxBoxWidth: boxW, fontFamily: DISPLAY_FAMILY, fontWeight: 700, min: portrait ? 120 : 150, max: portrait ? 270 : 340 }),
    [value, boxW, portrait],
  );
  const labelFit = useMemo(
    () => fitText({ text: label, maxLines: slotMaxLines('tpl.big_number', 'label', 2), maxBoxWidth: boxW, fontFamily: DISPLAY_FAMILY, fontWeight: 600, min: type.h2.min, max: type.h2.max }),
    [label, boxW, type.h2.min, type.h2.max],
  );
  const contextFit = useMemo(
    () => (context === '' ? null : fitText({ text: context, maxLines: slotMaxLines('tpl.big_number', 'context', 2), maxBoxWidth: boxW, fontFamily: BODY_FAMILY, fontWeight: 400, min: type.body.min, max: type.body.max })),
    [context, boxW, type.body.min, type.body.max],
  );
  useOverflowReport(shot, format, 'value', valueFit.overflow, `"${value}" does not fit on one line at ${portrait ? 120 : 150}px`);
  useOverflowReport(shot, format, 'label', labelFit.overflow, `"${label}" needs more than 2 lines at ${type.h2.min}px`);
  useOverflowReport(shot, format, 'context', contextFit?.overflow ?? false, `"${context}" does not fit`);

  const enter = plan.revealAt.value === undefined ? enterSpring(frame, fps) : 1;
  const valueH = valueFit.fontSize * 1.05;
  const labelH = labelFit.lines.length * labelFit.fontSize * 1.15;
  const contextH = contextFit ? contextFit.lines.length * contextFit.fontSize * 1.3 : 0;
  const total = valueH + 44 + labelH + (contextFit ? 34 + contextH : 0);
  const top = content.y + (content.h - total) / 2;
  // the accent bar grows with the figure (not before it, when a reveal beat holds the figure back)
  const grow = Math.min(1, Math.max(0, Math.min(enter, revealSpring(plan, 'value', frame, fps))));
  const barW = Math.min(boxW * 0.5, valueFit.fontSize * Math.max(2, value.length * 0.55)) * grow;

  return (
    <div style={{ position: 'absolute', left: content.x, top: 0, width: content.w, height: theme.height }}>
      <div style={{ position: 'absolute', left: 0, width: '100%', top, textAlign: 'center' }}>
        <Reveal plan={plan} target="value" frame={frame} fps={fps} rise={40}>
          {(fx) => (
            <div
              style={{
                position: 'relative',
                display: 'inline-block',
                fontFamily: FONT_DISPLAY,
                fontWeight: 700,
                fontSize: valueFit.fontSize,
                lineHeight: 1.05,
                whiteSpace: 'nowrap',
                transform: `scale(${(0.86 + 0.14 * Math.min(1.12, enter)) * 1})`,
                opacity: Math.min(1, enter * 1.5),
              }}
            >
              {fx.highlight > 0 && <div style={{ position: 'absolute', inset: '12% -4%', background: palette.accent, opacity: 0.3 * fx.highlight, borderRadius: 28, zIndex: -1 }} />}
              <span style={{ position: 'absolute', left: 8, top: 8, color: palette.ink, opacity: 0.14 }}>{value}</span>
              <span style={{ position: 'relative', color: palette.primary }}>{value}</span>
            </div>
          )}
        </Reveal>
        <div style={{ margin: '14px auto 0', height: 12, width: barW, borderRadius: 6, background: palette.accent }} />
        <Reveal plan={plan} target="label" frame={frame} fps={fps} rise={28} style={{ marginTop: 30 }}>
          {() => (
            <div style={{ fontFamily: FONT_DISPLAY, fontWeight: 600, fontSize: labelFit.fontSize, lineHeight: 1.15, color: palette.ink }}>
              {labelFit.lines.map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </div>
          )}
        </Reveal>
        {contextFit && (
          <Reveal plan={plan} target="context" frame={frame} fps={fps} rise={24} style={{ marginTop: 34 }}>
            {() => (
              <div style={{ fontFamily: FONT_BODY, fontWeight: 400, fontSize: contextFit.fontSize, lineHeight: 1.3, color: palette.neutral }}>
                {contextFit.lines.map((line, i) => (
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

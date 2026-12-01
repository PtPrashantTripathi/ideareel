import { useMemo } from 'react';
import { BODY_FAMILY, FONT_BODY, FONT_DISPLAY } from '../theme.ts';
import { fitText, textWidth } from '../layout/fit.ts';
import { Reveal, enterSpring, slotMaxLines, useOverflowReport, type TemplateProps } from './common.tsx';

// tpl.quote: a big opening quotation mark, one memorable sentence and an optional attribution. The sentence is on screen from the
// start unless a reveal beat holds it back; the attribution waits for its beat when it has one. A thick accent bar on the left
// ties the block together.
export const QuoteTemplate = ({ shot, plan, theme, frame, fps }: TemplateProps) => {
  const { content, palette, type, format } = theme;
  const portrait = format === 'portrait';
  const quote = shot.text.quote ?? '';
  const attribution = shot.text.attribution ?? '';
  const boxW = content.w * (portrait ? 0.84 : 0.7);

  const quoteFit = useMemo(
    () => fitText({ text: quote, maxLines: slotMaxLines('tpl.quote', 'quote', 4), maxBoxWidth: boxW, fontFamily: BODY_FAMILY, fontWeight: 600, min: type.body.min, max: type.h2.max }),
    [quote, boxW, type.body.min, type.h2.max],
  );
  const attrFit = useMemo(
    () => (attribution === '' ? null : fitText({ text: attribution, maxLines: 1, maxBoxWidth: boxW, fontFamily: BODY_FAMILY, fontWeight: 600, min: type.label.min, max: type.label.max })),
    [attribution, boxW, type.label.min, type.label.max],
  );
  useOverflowReport(shot, format, 'quote', quoteFit.overflow, `"${quote}" needs more than ${slotMaxLines('tpl.quote', 'quote', 4)} lines at ${type.body.min}px`);
  useOverflowReport(shot, format, 'attribution', attrFit?.overflow ?? false, `"${attribution}" does not fit on one line`);

  // The block is centred on its real text width (a short quote would otherwise sit in the left half of a wide box).
  const textW = useMemo(() => {
    const quoteW = Math.max(...quoteFit.lines.map((line) => textWidth(line, BODY_FAMILY, 600, quoteFit.fontSize)));
    const attrW = attrFit ? textWidth(`— ${attrFit.lines[0] ?? ''}`, BODY_FAMILY, 600, attrFit.fontSize) : 0;
    return Math.ceil(Math.max(quoteW, attrW));
  }, [quoteFit, attrFit]);

  const enter = plan.revealAt.quote === undefined ? enterSpring(frame, fps) : 1;
  const markSize = portrait ? 230 : 280;
  const quoteH = quoteFit.lines.length * quoteFit.fontSize * 1.25;
  const attrH = attrFit ? attrFit.fontSize * 1.3 + 36 : 0;
  const total = Math.max(markSize * 0.5, 0) + quoteH + attrH;
  const top = content.y + Math.max(0, (content.h - total) / 2);
  const left = content.x + (content.w - (textW + 44)) / 2 + 44;
  const barH = quoteH + attrH + markSize * 0.42;

  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <div style={{ position: 'absolute', left: left - 44, top: top + markSize * 0.1, width: 14, height: barH * Math.min(1, Math.max(0, enter)), borderRadius: 7, background: palette.accent }} />
      <div
        style={{
          position: 'absolute',
          left: left - 6,
          top: top - markSize * 0.18,
          fontFamily: FONT_DISPLAY,
          fontWeight: 700,
          fontSize: markSize,
          lineHeight: 1,
          color: palette.primary,
          opacity: 0.9 * Math.min(1, enter * 1.5),
          transform: `scale(${0.8 + 0.2 * Math.min(1.1, enter)})`,
          transformOrigin: '0% 100%',
        }}
      >
        “
      </div>
      <Reveal plan={plan} target="quote" frame={frame} fps={fps} rise={30} style={{ position: 'absolute', left, top: top + markSize * 0.5, width: textW + 4 }}>
        {(fx) => (
          <div style={{ position: 'relative', fontFamily: FONT_BODY, fontWeight: 600, fontSize: quoteFit.fontSize, lineHeight: 1.25, color: palette.ink }}>
            {fx.highlight > 0 && <div style={{ position: 'absolute', inset: '-2% -3%', background: palette.accent, opacity: 0.3 * fx.highlight, borderRadius: 16, zIndex: -1 }} />}
            {quoteFit.lines.map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
        )}
      </Reveal>
      {attrFit && (
        <Reveal plan={plan} target="attribution" frame={frame} fps={fps} rise={20} style={{ position: 'absolute', left, top: top + markSize * 0.5 + quoteH + 36, width: textW + 4 }}>
          {() => (
            <div style={{ fontFamily: FONT_BODY, fontWeight: 600, fontSize: attrFit.fontSize, lineHeight: 1.3, color: palette.neutral }}>
              <span style={{ color: palette.accent }}>—</span> {attrFit.lines[0]}
            </div>
          )}
        </Reveal>
      )}
    </div>
  );
};

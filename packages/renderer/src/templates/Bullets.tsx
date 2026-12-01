import { useMemo } from 'react';
import { Icon } from '../layout/Icon.tsx';
import { fitText } from '../layout/fit.ts';
import { BODY_FAMILY, DISPLAY_FAMILY, FONT_BODY, FONT_DISPLAY } from '../theme.ts';
import { Reveal, enterSpring, slotMaxLines, useOverflowReport, type TemplateProps } from './common.tsx';

// tpl.bullets: a title and 2-5 short points, each with an icon. Items are hidden until their reveal beat (the compiler guarantees
// every item has one). Cards are flat: a solid offset "shadow" rectangle instead of box-shadow, which is costly per frame.
export const BulletsTemplate = ({ shot, plan, theme, frame, fps }: TemplateProps) => {
  const { content, palette, type, format } = theme;
  const title = shot.text.title ?? '';
  const names = Object.keys(shot.text)
    .filter((k) => /^item\d+$/.test(k))
    .sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)));
  const n = names.length;
  const icons = (shot.data.icons ?? {}) as Record<string, string>;

  const portrait = format === 'portrait';
  const boxW = content.w * 0.94;
  const titleFit = useMemo(
    () => fitText({ text: title, maxLines: slotMaxLines('tpl.bullets', 'title', 2), maxBoxWidth: boxW, fontFamily: DISPLAY_FAMILY, fontWeight: 600, min: type.h2.min, max: type.h2.max }),
    [title, boxW, type.h2.min, type.h2.max],
  );
  useOverflowReport(shot, format, 'title', titleFit.overflow, `"${title}" needs more than 2 lines at ${type.h2.min}px`);

  const gap = portrait ? 30 : 26;
  const titleH = titleFit.lines.length * titleFit.fontSize * 1.1;
  const areaTop = titleH + (portrait ? 70 : 56);
  const maxBlockH = content.h - 20;
  const cardH = Math.max(110, Math.min(portrait ? 230 : 172, (maxBlockH - areaTop - (n - 1) * gap) / Math.max(1, n)));
  const blockH = areaTop + n * cardH + (n - 1) * gap;
  const top = content.y + Math.max(0, (content.h - blockH) / 2);
  const cardW = portrait ? content.w : Math.min(content.w, 1480);
  const left = content.x + (content.w - cardW) / 2;
  const iconD = Math.round(cardH * 0.64);
  const textLeft = 34 + iconD + 30;
  const textBoxW = cardW - textLeft - 40;

  const itemTexts = names.map((name) => shot.text[name] ?? '');
  const itemKey = itemTexts.join('|');
  const itemFits = useMemo(
    () => itemKey.split('|').map((text) => fitText({ text, maxLines: slotMaxLines('tpl.bullets', 'items', 2), maxBoxWidth: textBoxW, fontFamily: BODY_FAMILY, fontWeight: 600, min: type.body.min, max: type.body.max })),
    [itemKey, textBoxW, type.body.min, type.body.max],
  );
  const anyOverflow = itemFits.some((f) => f.overflow);
  useOverflowReport(shot, format, 'items', anyOverflow, 'a bullet needs more than 2 lines at the minimum font size');
  const common = Math.min(...itemFits.map((f) => f.fontSize), type.body.max); // one size for all bullets keeps the list calm

  const enter = enterSpring(frame, fps, 1);
  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <div style={{ position: 'absolute', left, top, width: cardW, opacity: Math.min(1, enter * 1.6), transform: `translateY(${(1 - Math.min(1, enter)) * 30}px)` }}>
        <div style={{ fontFamily: FONT_DISPLAY, fontWeight: 600, fontSize: titleFit.fontSize, lineHeight: 1.1, color: palette.ink }}>
          {titleFit.lines.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
        <div style={{ marginTop: 18, height: 10, width: 220 * Math.min(1, enter), borderRadius: 5, background: palette.accent }} />
      </div>

      {names.map((name, i) => {
        const y = top + areaTop + i * (cardH + gap);
        const fit = itemFits[i];
        const icon = icons[name];
        return (
          <Reveal key={name} plan={plan} target={name} frame={frame} fps={fps} rise={56} style={{ position: 'absolute', left, top: y, width: cardW, height: cardH }}>
            {(fx) => (
              <>
                <div style={{ position: 'absolute', left: 10, top: 10, width: cardW, height: cardH, borderRadius: 28, background: palette.ink, opacity: 0.12 }} />
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    borderRadius: 28,
                    background: fx.highlight > 0 ? palette.accent : palette.surface,
                    border: `6px solid ${palette.ink}`,
                    transform: `translateX(${fx.shakeX}px)`,
                    display: 'flex',
                    alignItems: 'center',
                    paddingLeft: 34,
                  }}
                >
                  <div style={{ width: iconD, height: iconD, borderRadius: iconD / 2, background: palette.primary, display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
                    {icon !== undefined && <Icon id={icon} size={Math.round(iconD * 0.56)} color="#FFFFFF" strokeWidth={2.2} />}
                  </div>
                  <div style={{ marginLeft: 30, fontFamily: FONT_BODY, fontWeight: 600, fontSize: common, lineHeight: 1.15, color: palette.ink, width: textBoxW, position: 'relative' }}>
                    {(fit?.lines ?? []).map((line, li) => (
                      <div key={li}>{line}</div>
                    ))}
                    {fx.underline > 0 && <div style={{ position: 'absolute', left: 0, bottom: -6, height: 8, width: `${fx.underline * 60}%`, background: palette.accent, borderRadius: 4 }} />}
                  </div>
                </div>
              </>
            )}
          </Reveal>
        );
      })}
    </div>
  );
};

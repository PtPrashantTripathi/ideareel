import { useMemo, type CSSProperties } from 'react';
import { BODY_FAMILY, DISPLAY_FAMILY, FONT_BODY, FONT_DISPLAY } from '../theme.ts';
import { fitText } from '../layout/fit.ts';
import { Reveal, enterSpring, onColor, slotMaxLines, useOverflowReport, type TemplateProps } from './common.tsx';

// Three "screen" templates for visual gags: tpl.chat (a phone with messages), tpl.inbox (email rows) and tpl.roster (a name board with
// stamped verdicts). Rows are the items of the shot (item1..itemN), hidden until their reveal beat. Row text is "Left | Right".
// Flat shapes only (no box-shadow): a solid offset rectangle stands in for a shadow.

const RED = '#D93A3A';
/** Statuses stamped in red; only FIRED also strikes the name through. */
const RED_STATUSES = new Set(['FIRED', 'UNVERIFIED', 'NONE']);

const itemsOf = (text: Record<string, string>): string[] =>
  Object.keys(text)
    .filter((k) => /^item\d+$/.test(k))
    .sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)))
    .map((k) => text[k] ?? '');

const split = (raw: string): { left: string; right: string } => {
  const i = raw.indexOf('|');
  return i < 0 ? { left: '', right: raw.trim() } : { left: raw.slice(0, i).trim(), right: raw.slice(i + 1).trim() };
};

const Shadowed = ({ w, h, radius, offset = 14, ink, style, children }: { w: number; h: number; radius: number; offset?: number; ink: string; style?: CSSProperties; children: React.ReactNode }) => (
  <div style={{ position: 'relative', width: w, height: h, ...style }}>
    <div style={{ position: 'absolute', left: offset, top: offset, width: w, height: h, borderRadius: radius, background: ink, opacity: 0.18 }} />
    {children}
  </div>
);

export const ChatTemplate = ({ shot, plan, theme, frame, fps }: TemplateProps) => {
  const { content, palette, format } = theme;
  const portrait = format === 'portrait';
  const title = shot.text.title ?? 'Chat';
  const rows = itemsOf(shot.text).map(split);
  const n = rows.length;
  const phoneW = portrait ? Math.min(content.w, 800) : 560;
  const phoneH = Math.min(content.h, portrait ? 1040 : 760);
  const innerW = phoneW - 60;
  const bubbleW = innerW * 0.82;
  const fontMax = portrait ? 46 : 36;

  const key = rows.map((r) => r.right).join('|');
  const fits = useMemo(
    () => key.split('|').map((text) => fitText({ text, maxLines: slotMaxLines('tpl.chat', 'items', 2), maxBoxWidth: bubbleW - 48, fontFamily: BODY_FAMILY, fontWeight: 500, min: 26, max: fontMax })),
    [key, bubbleW, fontMax],
  );
  useOverflowReport(shot, format, 'items', fits.some((f) => f.overflow), 'a chat message needs more than 2 lines at the minimum font size');
  const size = Math.min(...fits.map((f) => f.fontSize), fontMax);
  const enter = enterSpring(frame, fps, 1);
  const left = content.x + (content.w - phoneW) / 2;
  const top = content.y + (content.h - phoneH) / 2;

  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <div style={{ position: 'absolute', left, top: top + (1 - Math.min(1, enter)) * 60, width: phoneW, height: phoneH, opacity: Math.min(1, enter * 1.5) }}>
        <Shadowed w={phoneW} h={phoneH} radius={64} offset={16} ink={palette.ink}>
          <div style={{ position: 'absolute', inset: 0, borderRadius: 64, background: palette.surface, border: `10px solid ${palette.ink}`, overflow: 'hidden' }}>
            <div style={{ height: 120, background: palette.primary, display: 'flex', alignItems: 'center', justifyContent: 'center', color: onColor(palette.primary, palette.ink), fontFamily: FONT_DISPLAY, fontWeight: 700, fontSize: portrait ? 50 : 40 }}>{title}</div>
            <div style={{ padding: '26px 30px', display: 'flex', flexDirection: 'column', gap: 24 }}>
              {rows.map((row, i) => {
                const mine = row.left.toLowerCase() === 'me';
                return (
                  <Reveal key={i} plan={plan} target={`item${i + 1}`} frame={frame} fps={fps} rise={30} style={{ alignSelf: mine ? 'flex-end' : 'flex-start', maxWidth: bubbleW }}>
                    {() => (
                      <div>
                        {row.left !== '' && !mine && <div style={{ fontFamily: FONT_BODY, fontWeight: 700, fontSize: Math.round(size * 0.62), color: palette.neutral, margin: '0 0 6px 18px' }}>{row.left}</div>}
                        <div style={{ background: mine ? palette.primary : '#E9ECF4', color: mine ? onColor(palette.primary, palette.ink) : palette.ink, borderRadius: 34, padding: '18px 26px', fontFamily: FONT_BODY, fontWeight: 500, fontSize: size, lineHeight: 1.18 }}>{row.right}</div>
                      </div>
                    )}
                  </Reveal>
                );
              })}
            </div>
          </div>
        </Shadowed>
      </div>
      {n === 0 && null}
    </div>
  );
};

export const InboxTemplate = ({ shot, plan, theme, frame, fps }: TemplateProps) => {
  const { content, palette, format } = theme;
  const portrait = format === 'portrait';
  const title = shot.text.title ?? 'Inbox';
  const counter = shot.text.counter ?? '';
  const rows = itemsOf(shot.text).map(split);
  const n = rows.length;
  const boxW = portrait ? content.w : Math.min(content.w, 1360);
  const headH = portrait ? 130 : 110;
  const rowGap = 14;
  const rowH = Math.min(portrait ? 190 : 150, (Math.min(content.h, portrait ? 1000 : 800) - headH - 40 - (n - 1) * rowGap) / Math.max(1, n));
  const boxH = headH + 20 + n * rowH + (n - 1) * rowGap + 20;
  const subjectMax = portrait ? 46 : 38;
  const key = rows.map((r) => r.right).join('|');
  const fits = useMemo(
    () => key.split('|').map((text) => fitText({ text, maxLines: slotMaxLines('tpl.inbox', 'items', 2), maxBoxWidth: boxW - 150, fontFamily: BODY_FAMILY, fontWeight: 600, min: 24, max: subjectMax })),
    [key, boxW, subjectMax],
  );
  useOverflowReport(shot, format, 'items', fits.some((f) => f.overflow), 'an email subject needs more than 2 lines at the minimum font size');
  const subjectPx = Math.min(...fits.map((f) => f.fontSize), subjectMax, Math.floor(rowH * 0.3));
  const enter = enterSpring(frame, fps, 1);
  const left = content.x + (content.w - boxW) / 2;
  const top = content.y + Math.max(0, (content.h - boxH) / 2);

  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <div style={{ position: 'absolute', left, top: top + (1 - Math.min(1, enter)) * 50, width: boxW, opacity: Math.min(1, enter * 1.5) }}>
        <Shadowed w={boxW} h={boxH} radius={34} offset={14} ink={palette.ink}>
          <div style={{ position: 'absolute', inset: 0, borderRadius: 34, background: palette.surface, border: `7px solid ${palette.ink}`, overflow: 'hidden' }}>
            <div style={{ height: headH, background: palette.primary, display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 36px', color: onColor(palette.primary, palette.ink), fontFamily: FONT_DISPLAY, fontWeight: 700, fontSize: portrait ? 52 : 44 }}>
              <span>{title}</span>
              {counter !== '' && (
                <Reveal plan={plan} target="counter" frame={frame} fps={fps} rise={12}>
                  {() => <span style={{ background: RED, color: '#FFFFFF', borderRadius: 40, padding: '6px 26px', fontFamily: FONT_BODY, fontWeight: 700, fontSize: portrait ? 38 : 32 }}>{counter}</span>}
                </Reveal>
              )}
            </div>
            <div style={{ padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: rowGap }}>
              {rows.map((row, i) => (
                <Reveal key={i} plan={plan} target={`item${i + 1}`} frame={frame} fps={fps} rise={24}>
                  {() => (
                    <div style={{ height: rowH, borderRadius: 20, background: i % 2 === 0 ? '#F1F4FB' : palette.surface, border: `3px solid ${palette.ink}22`, display: 'flex', alignItems: 'center', gap: 22, padding: '0 26px' }}>
                      <div style={{ width: 22, height: 22, borderRadius: 11, background: palette.primary, flex: '0 0 auto' }} />
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontFamily: FONT_BODY, fontWeight: 700, fontSize: Math.round(subjectPx * 0.74), color: palette.neutral }}>{row.left}</div>
                        <div style={{ fontFamily: FONT_BODY, fontWeight: 600, fontSize: subjectPx, lineHeight: 1.12, color: palette.ink }}>{row.right}</div>
                      </div>
                    </div>
                  )}
                </Reveal>
              ))}
            </div>
          </div>
        </Shadowed>
      </div>
    </div>
  );
};

export const RosterTemplate = ({ shot, plan, theme, frame, fps }: TemplateProps) => {
  const { content, palette, type, format } = theme;
  const portrait = format === 'portrait';
  const title = shot.text.title ?? '';
  const rows = itemsOf(shot.text).map(split);
  const n = rows.length;
  const boxW = portrait ? content.w : Math.min(content.w, 1300);
  const titleFit = useMemo(
    () => fitText({ text: title, maxLines: slotMaxLines('tpl.roster', 'title', 2), maxBoxWidth: boxW - 80, fontFamily: DISPLAY_FAMILY, fontWeight: 700, min: 36, max: portrait ? 64 : 56 }),
    [title, boxW, portrait],
  );
  useOverflowReport(shot, format, 'title', titleFit.overflow, `"${title}" needs more than 2 lines at the minimum font size`);
  const headH = titleFit.lines.length * titleFit.fontSize * 1.1 + 48;
  const availH = Math.min(content.h, portrait ? 1050 : 800) - headH - 30;
  const rowH = Math.min(portrait ? 126 : 96, availH / Math.max(1, n));
  const boxH = headH + 20 + n * rowH + 20;
  const namePx = Math.min(Math.round(rowH * 0.46), type.body.max);
  const enter = enterSpring(frame, fps, 1);
  const left = content.x + (content.w - boxW) / 2;
  const top = content.y + Math.max(0, (content.h - boxH) / 2);

  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      <div style={{ position: 'absolute', left, top: top + (1 - Math.min(1, enter)) * 50, width: boxW, opacity: Math.min(1, enter * 1.5) }}>
        <Shadowed w={boxW} h={boxH} radius={26} offset={14} ink={palette.ink}>
          <div style={{ position: 'absolute', inset: 0, borderRadius: 26, background: palette.surface, border: `7px solid ${palette.ink}`, overflow: 'hidden' }}>
            <Reveal plan={plan} target="title" frame={frame} fps={fps} rise={16}>
              {() => (
                <div style={{ height: headH, background: palette.primary, display: 'flex', alignItems: 'center', padding: '0 40px', color: onColor(palette.primary, palette.ink), fontFamily: FONT_DISPLAY, fontWeight: 700, fontSize: titleFit.fontSize, lineHeight: 1.1 }}>
                  <div>{titleFit.lines.map((l, i) => <div key={i}>{l}</div>)}</div>
                </div>
              )}
            </Reveal>
            <div style={{ padding: '10px 26px' }}>
              {rows.map((row, i) => {
                const status = row.right.toUpperCase();
                const fired = status === 'FIRED';
                const red = RED_STATUSES.has(status);
                const boss = status === 'CEO';
                return (
                  <Reveal key={i} plan={plan} target={`item${i + 1}`} frame={frame} fps={fps} rise={18}>
                    {() => (
                      <div style={{ height: rowH, display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: `3px solid ${palette.ink}22`, background: boss ? `${palette.accent}33` : 'transparent', padding: '0 10px' }}>
                        <span style={{ fontFamily: FONT_BODY, fontWeight: boss ? 800 : 600, fontSize: namePx, color: fired ? palette.neutral : palette.ink, textDecoration: fired ? 'line-through' : 'none', textDecorationThickness: 5 }}>{row.left}</span>
                        {status !== '' && (
                          <span style={{ fontFamily: FONT_DISPLAY, fontWeight: 800, fontSize: Math.round(namePx * 0.8), color: red ? RED : palette.ink, border: `5px solid ${red ? RED : palette.ink}`, borderRadius: 12, padding: '0 16px', transform: red ? 'rotate(-5deg)' : 'none', letterSpacing: 2 }}>{status}</span>
                        )}
                      </div>
                    )}
                  </Reveal>
                );
              })}
            </div>
          </div>
        </Shadowed>
      </div>
    </div>
  );
};

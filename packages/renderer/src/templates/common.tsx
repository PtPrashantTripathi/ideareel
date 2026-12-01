import { TEMPLATES, TOKENS } from '@ideareel/catalog/browser';
import type { ResolvedShot, ResolvedTimeline } from '@ideareel/contracts';
import { useEffect, type CSSProperties, type ReactNode } from 'react';
import { spring } from 'remotion';
import { emphasisFx, type Fx } from '../engine/fx.ts';
import type { ShotPlan } from '../engine/plan.ts';
import { reportLayout } from '../layout/report.ts';
import type { Theme } from '../theme.ts';

export interface TemplateProps {
  shot: ResolvedShot;
  plan: ShotPlan;
  theme: Theme;
  /** frame counted from the start of this shot */
  frame: number;
  fps: number;
  /** who the characters are and how their mouths move (templates with a stage draw them) */
  cast: ResolvedTimeline['cast'];
  visemes: ResolvedTimeline['visemes'];
}

/** Slot limits from the catalog manifest (maxLines etc.), so the renderer and the validators share one source. */
export function slotMaxLines(templateId: string, slot: string, fallback: number): number {
  const spec = TEMPLATES[templateId]?.slots[slot] as { maxLines?: number; itemMaxLines?: number } | undefined;
  return spec?.maxLines ?? spec?.itemMaxLines ?? fallback;
}

/** Spring 0..1 for a target: 0 until its reveal frame, then the "pop" spring. Targets with no reveal beat are fully visible. */
export function revealSpring(plan: ShotPlan, target: string, frame: number, fps: number, preset = 'pop'): number {
  const at = plan.revealAt[target];
  if (at === undefined) return 1;
  if (frame < at) return 0;
  const config = TOKENS.motion.springs[preset] ?? { damping: 15, stiffness: 150 };
  return spring({ frame: frame - at, fps, config });
}

/** Animation-in of a whole block (title card etc.) a few frames after the shot starts. */
export function enterSpring(frame: number, fps: number, delay = 2, preset = 'pop'): number {
  const config = TOKENS.motion.springs[preset] ?? { damping: 15, stiffness: 150 };
  return spring({ frame: frame - delay, fps, config });
}

export const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** Relative luminance (WCAG) of a #RRGGBB colour. */
function luminance(hex: string): number {
  const channel = (i: number): number => {
    const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

/** Text colour that reads on `background`: white on dark fills, the palette ink on light ones (palettes differ: midnight's primary is light). */
export function onColor(background: string, ink: string): string {
  return luminance(background) < 0.33 ? '#FFFFFF' : ink;
}

export interface RevealProps {
  plan: ShotPlan;
  target: string;
  frame: number;
  fps: number;
  /** pixels the element rises from while entering */
  rise?: number;
  style?: CSSProperties;
  children: (fx: Fx) => ReactNode;
}

/** Wrapper that hides a target until its reveal beat, springs it in, and applies emphasis effects. Keeps its layout space while hidden. */
export const Reveal = ({ plan, target, frame, fps, rise = 40, style, children }: RevealProps) => {
  const p = revealSpring(plan, target, frame, fps);
  const fx = emphasisFx(plan, target, frame);
  return (
    <div
      style={{
        opacity: clamp01(p * 1.4),
        transform: `translate(${fx.shakeX}px, ${(1 - p) * rise}px) scale(${fx.scale * (0.92 + 0.08 * Math.min(1.15, p))})`,
        ...style,
      }}
    >
      {children(fx)}
    </div>
  );
};

/** Reports a text-fit overflow once per shot render via the layout channel (the `check` command fails on any report). */
export function useOverflowReport(shot: ResolvedShot, format: string, slot: string, overflow: boolean, detail: string): void {
  useEffect(() => {
    if (overflow) reportLayout({ code: 'overflow', shotId: shot.id, format, slot, detail });
  }, [shot.id, format, slot, overflow, detail]);
}

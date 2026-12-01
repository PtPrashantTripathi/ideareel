import { CHARACTERS } from '@ideareel/catalog/browser';
import type { ResolvedShot, ResolvedTimeline } from '@ideareel/contracts';
import { RIG_GROUND, RIG_H, RIG_W, figureAt, noise, pencilPath, boilBucket } from '../engine/rig.ts';
import { Stick } from '../rig/Stick.tsx';
import type { Theme } from '../theme.ts';

// Drawing characters inside a template: find the actor standing in a slot, look up who they are (character and variant come from the cast),
// compute their pose / face / mouth for this frame, and print the stick figure feet-on-ground at a given place.

export interface ActorsContext {
  cast: ResolvedTimeline['cast'];
  visemes: ResolvedTimeline['visemes'];
}

export interface Placement {
  /** x of the figure's centre line, in frame px */
  cx: number;
  /** y of the ground the feet stand on, in frame px */
  groundY: number;
  /** px per rig unit */
  scale: number;
}

/** The figure's size on screen, for laying text out around it. */
export const figureWidth = (scale: number): number => RIG_W * scale;
export const figureHeight = (scale: number): number => RIG_H * scale;

interface ActorViewProps {
  shot: ResolvedShot;
  slot: string;
  ctx: ActorsContext;
  theme: Theme;
  /** frame counted from the start of the shot */
  frame: number;
  place: Placement;
  /** 0..1 entrance: slides up and fades in */
  enter?: number;
}

export const ActorView = ({ shot, slot, ctx, theme, frame, place, enter = 1 }: ActorViewProps) => {
  const actor = shot.actors.find((a) => a.slot === slot);
  if (!actor) return null;
  const member = ctx.cast.find((c) => c.id === actor.ref);
  const character = member ? CHARACTERS[member.char] : undefined;
  const variant = character?.variants[member?.variant ?? 'default'] ?? character?.variants.default ?? { shades: false };
  const figure = figureAt({ ref: actor.ref, pose: actor.pose, expr: actor.expr, look: actor.look, shades: variant.shades }, shot, ctx.visemes, frame);
  const rise = (1 - Math.min(1, enter)) * 60;
  return (
    <div style={{ position: 'absolute', left: place.cx - (RIG_W * place.scale) / 2, top: place.groundY - RIG_GROUND * place.scale + rise, opacity: Math.min(1, enter * 1.6) }}>
      <Stick figure={figure} palette={theme.palette} scale={place.scale} flip={actor.facing === 'left'} />
    </div>
  );
};

/** A pencil-drawn ground line under the feet (frame px), wobbling with the same boil as the figures. */
export const GroundLine = ({ cx, groundY, width, frame, color }: { cx: number; groundY: number; width: number; frame: number; color: string }) => {
  const bucket = boilBucket(frame);
  const y = groundY + 4;
  const pts = [-0.5, -0.25, 0, 0.25, 0.5].map((t, i) => ({ x: cx + t * width, y: y + noise(i * 3.1, bucket, 9) * 1.5 }));
  return (
    <svg style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible' }} width={1} height={1}>
      <path d={pencilPath(pts, 17, bucket, 1.2, 60)} fill="none" stroke={color} strokeWidth={4} strokeOpacity={0.85} strokeLinecap="round" />
      <path d={pencilPath(pts, 18, bucket + 1, 2)} fill="none" stroke={color} strokeWidth={1.6} strokeOpacity={0.5} strokeLinecap="round" />
    </svg>
  );
};

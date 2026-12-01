import type { ReactNode } from 'react';
import { RIG_H, RIG_W, emotePrimitives, figurePrimitives, type ActorFigure, type Primitive } from '../engine/rig.ts';
import type { Palette } from '../theme.ts';

// Draws one stick figure (pencil and ink) from the pure geometry in engine/rig.ts. The React layer only prints paths: fills come from the
// palette (paper colour inside, ink for lines), so the same figure works on the dark palette too. Frame purity: no state, no clock.

export interface StickProps {
  figure: ActorFigure;
  palette: Palette;
  /** pixels per local unit (the figure is RIG_W x RIG_H local units) */
  scale: number;
  /** mirror the drawing (a figure that faces left) */
  flip: boolean;
}

export const Stick = ({ figure, palette, scale, flip }: StickProps) => {
  const print = (p: Primitive, key: string): ReactNode => (
    <path
      key={key}
      d={p.d}
      fill={p.fill === 'surface' ? palette.surface : p.fill === 'ink' ? palette.ink : 'none'}
      stroke={p.width > 0 ? palette.ink : 'none'}
      strokeWidth={p.width}
      strokeOpacity={p.opacity}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
  return (
    <svg width={RIG_W * scale} height={RIG_H * scale} viewBox={`0 0 ${RIG_W} ${RIG_H}`} style={{ overflow: 'visible', display: 'block' }}>
      <g transform={flip ? `translate(${RIG_W} 0) scale(-1 1)` : undefined}>{figurePrimitives(figure).map((p, i) => print(p, `b${i}`))}</g>
      <g>{emotePrimitives(figure, flip).map((p, i) => print(p, `e${i}`))}</g>
    </svg>
  );
};

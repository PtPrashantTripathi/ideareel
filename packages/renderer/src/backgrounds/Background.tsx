import { AbsoluteFill, random } from 'remotion';
import type { Theme } from '../theme.ts';

// Procedural backgrounds: drawn from the palette, nothing downloaded. Every value is a pure function of `sceneFrame` (the frame
// counted from the start of the SCENE, so the drift stays continuous across the shots of one scene). No filters, no blur, no
// box-shadow: those dominate Chrome's per-frame cost.

const SPECKS = 46;

const PaperBackground = ({ theme, sceneFrame }: { theme: Theme; sceneFrame: number }) => {
  const { width, height, palette } = theme;
  return (
    <AbsoluteFill style={{ background: palette.bg }}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ position: 'absolute', inset: 0 }}>
        {Array.from({ length: SPECKS }, (_, i) => {
          const speed = 0.1 + random(`speck-speed-${i}`) * 0.25; // slow parallax drift
          const x0 = random(`speck-x-${i}`) * width;
          const x = (((x0 - sceneFrame * speed) % width) + width) % width;
          const y = random(`speck-y-${i}`) * height;
          const r = 1.5 + random(`speck-r-${i}`) * 3.5;
          return <circle key={i} cx={x} cy={y} r={r} fill={palette.neutral} opacity={0.1 + random(`speck-o-${i}`) * 0.1} />;
        })}
      </svg>
      <AbsoluteFill style={{ background: 'radial-gradient(ellipse at 50% 45%, rgba(255,255,255,0) 58%, rgba(30,35,53,0.07) 100%)' }} />
    </AbsoluteFill>
  );
};

const GRID = 72;

const GridBackground = ({ theme, sceneFrame }: { theme: Theme; sceneFrame: number }) => {
  const { width, height, palette } = theme;
  const drift = (sceneFrame * 0.35) % GRID;
  const cols = Math.ceil(width / GRID) + 2;
  const rows = Math.ceil(height / GRID) + 2;
  return (
    <AbsoluteFill style={{ background: palette.bg }}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ position: 'absolute', inset: 0 }}>
        {Array.from({ length: cols }, (_, i) => (
          <line key={`v${i}`} x1={i * GRID - drift} y1={0} x2={i * GRID - drift} y2={height} stroke={palette.neutral} strokeWidth={2} opacity={i % 4 === 0 ? 0.2 : 0.1} />
        ))}
        {Array.from({ length: rows }, (_, i) => (
          <line key={`h${i}`} x1={0} y1={i * GRID - drift} x2={width} y2={i * GRID - drift} stroke={palette.neutral} strokeWidth={2} opacity={i % 4 === 0 ? 0.2 : 0.1} />
        ))}
      </svg>
      <AbsoluteFill style={{ background: 'radial-gradient(ellipse at 50% 45%, rgba(255,255,255,0) 58%, rgba(30,35,53,0.07) 100%)' }} />
    </AbsoluteFill>
  );
};

// bg.whiteboard: a board in a thin wall-coloured frame. Board = palette.surface, wall = palette.bg, so it follows the palette (a dark
// palette gives a blackboard). A few faint marker smudges drift slowly.
const SMUDGES = 9;
const WhiteboardBackground = ({ theme, sceneFrame }: { theme: Theme; sceneFrame: number }) => {
  const { width, height, palette } = theme;
  const frame = 26;
  return (
    <AbsoluteFill style={{ background: palette.bg }}>
      <AbsoluteFill style={{ background: `${palette.neutral}26` }} />
      <div style={{ position: 'absolute', left: frame, top: frame, right: frame, bottom: frame, borderRadius: 26, background: palette.surface, border: `5px solid ${palette.neutral}66`, overflow: 'hidden' }}>
        <svg width={width - frame * 2} height={height - frame * 2} viewBox={`0 0 ${width - frame * 2} ${height - frame * 2}`} style={{ position: 'absolute', inset: 0 }}>
          {Array.from({ length: SMUDGES }, (_, i) => {
            const w = (width - frame * 2) * (0.1 + random(`smudge-w-${i}`) * 0.16);
            const x0 = random(`smudge-x-${i}`) * (width - frame * 2);
            const x = (((x0 + sceneFrame * (0.05 + random(`smudge-s-${i}`) * 0.1)) % (width + w)) + width + w) % (width + w) - w / 2;
            const y = random(`smudge-y-${i}`) * (height - frame * 2);
            const tilt = -14 + random(`smudge-t-${i}`) * 28;
            return <ellipse key={i} cx={x} cy={y} rx={w} ry={w * 0.09} fill={palette.neutral} opacity={0.045 + random(`smudge-o-${i}`) * 0.04} transform={`rotate(${tilt} ${x} ${y})`} />;
          })}
        </svg>
      </div>
    </AbsoluteFill>
  );
};

// bg.abstract: soft overlapping discs and rings in the palette colours, drifting on slow sine paths. Opacity stays low so text on top
// keeps its contrast.
const DISCS = 7;
const RINGS = 4;
const AbstractBackground = ({ theme, sceneFrame }: { theme: Theme; sceneFrame: number }) => {
  const { width, height, palette } = theme;
  const colors = [palette.primary, palette.accent, palette.neutral];
  const unit = Math.min(width, height);
  const drift = (i: number, tag: string, amplitude: number): [number, number] => {
    const phase = random(`ab-${tag}-ph-${i}`) * Math.PI * 2;
    const speed = 0.006 + random(`ab-${tag}-sp-${i}`) * 0.008;
    return [Math.sin(sceneFrame * speed + phase) * amplitude, Math.cos(sceneFrame * speed * 0.8 + phase) * amplitude * 0.7];
  };
  return (
    <AbsoluteFill style={{ background: palette.bg }}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ position: 'absolute', inset: 0 }}>
        {Array.from({ length: DISCS }, (_, i) => {
          const [dx, dy] = drift(i, 'disc', unit * 0.05);
          const r = (0.1 + random(`ab-disc-r-${i}`) * 0.2) * unit;
          return <circle key={`d${i}`} cx={random(`ab-disc-x-${i}`) * width + dx} cy={random(`ab-disc-y-${i}`) * height + dy} r={r} fill={colors[i % colors.length]} opacity={0.07 + random(`ab-disc-o-${i}`) * 0.07} />;
        })}
        {Array.from({ length: RINGS }, (_, i) => {
          const [dx, dy] = drift(i, 'ring', unit * 0.04);
          const r = (0.05 + random(`ab-ring-r-${i}`) * 0.1) * unit;
          return <circle key={`r${i}`} cx={random(`ab-ring-x-${i}`) * width + dx} cy={random(`ab-ring-y-${i}`) * height + dy} r={r} fill="none" stroke={colors[(i + 1) % colors.length]} strokeWidth={6} opacity={0.18} />;
        })}
      </svg>
    </AbsoluteFill>
  );
};

export const Background = ({ id, theme, sceneFrame }: { id: string; theme: Theme; sceneFrame: number }) => {
  switch (id) {
    case 'bg.paper':
      return <PaperBackground theme={theme} sceneFrame={sceneFrame} />;
    case 'bg.grid':
      return <GridBackground theme={theme} sceneFrame={sceneFrame} />;
    case 'bg.whiteboard':
      return <WhiteboardBackground theme={theme} sceneFrame={sceneFrame} />;
    case 'bg.abstract':
      return <AbstractBackground theme={theme} sceneFrame={sceneFrame} />;
    default:
      throw new Error(`no renderer for background "${id}"`);
  }
};

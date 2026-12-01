import { useEffect } from 'react';
import { AbsoluteFill, interpolate, random, spring, useCurrentFrame, useVideoConfig } from 'remotion';

// SP2: a synthetic scene shaped like the real one (docs/design/03-renderer-catalog-characters.md performance budget):
// layered SVG background (~250 nodes), two puppet-like characters (~120 nodes each), a template card with staggered
// bullets (~300 nodes incl. icon paths), and a karaoke caption plate (~60 nodes). `density` scales the node counts
// (1 = typical budget, 3 = stress). Every value is a pure function of the frame number.

export type HeavyProps = { density: number };

const PALETTE = ['#2A5FE8', '#FF8A3D', '#1E2335', '#FAF6EE', '#6B7385', '#F6D2B8', '#B97A56'];
const pick = (i: number): string => PALETTE[i % PALETTE.length] as string;

const Background = ({ density }: { density: number }) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const count = Math.round(250 * density);
  const span = width * 1.4;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ position: 'absolute', inset: 0 }}>
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#FAF6EE" />
          <stop offset="1" stopColor="#F6D2B8" />
        </linearGradient>
      </defs>
      <rect width={width} height={height} fill="url(#sky)" />
      {Array.from({ length: count }, (_, i) => {
        const speed = 0.2 + (i % 4) * 0.15; // four parallax layers
        const base = random(`bx-${i}`) * span;
        const x = ((((base - frame * speed * 3) % span) + span) % span) - width * 0.2;
        const y = random(`by-${i}`) * height * 0.8;
        const r = 6 + random(`br-${i}`) * 26;
        return i % 3 === 0 ? (
          <rect key={i} x={x} y={y} width={r * 2} height={r} rx={r / 3} fill={pick(i)} opacity={0.3} />
        ) : (
          <circle key={i} cx={x} cy={y} r={r} fill={pick(i + 2)} opacity={0.28} />
        );
      })}
      <rect y={height * 0.78} width={width} height={height * 0.22} fill="#E8DCC8" />
    </svg>
  );
};

const Puppet = ({ x, y, scale, seed, density }: { x: number; y: number; scale: number; seed: number; density: number }) => {
  const frame = useCurrentFrame();
  const sway = Math.sin((frame + seed * 7) / 14) * 3;
  const breathe = 1 + Math.sin((frame + seed * 3) / 20) * 0.012;
  const blink = (frame + seed * 11) % 90 < 4;
  const mouth = Math.floor((frame + seed) / 4) % 6;
  const arm = Math.sin((frame + seed) / 10) * 28;
  const decor = Math.round(55 * density);
  const mouthPath = ['M-26 -770 Q0 -770 26 -770', 'M-30 -772 Q0 -740 30 -772', 'M-22 -768 Q0 -750 22 -768 Q0 -784 -22 -768', 'M-34 -772 Q0 -735 34 -772 Z', 'M-14 -766 Q0 -760 14 -766', 'M-28 -770 Q0 -758 28 -770'][mouth] as string;
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      <ellipse cx={0} cy={6} rx={170} ry={20} fill="#1E2335" opacity={0.12} />
      <g transform={`rotate(${sway} 0 -400)`}>
        {/* legs + shoes */}
        <line x1={-48} y1={-400} x2={-52} y2={-30} stroke="#6B7385" strokeWidth={64} strokeLinecap="round" />
        <line x1={48} y1={-400} x2={52} y2={-30} stroke="#6B7385" strokeWidth={64} strokeLinecap="round" />
        <rect x={-110} y={-48} width={100} height={44} rx={22} fill="#FF8A3D" />
        <rect x={10} y={-48} width={100} height={44} rx={22} fill="#FF8A3D" />
        {/* torso: hoodie */}
        <g transform={`scale(1 ${breathe})`} style={{ transformOrigin: '0px -400px' }}>
          <path d="M-125 -690 L125 -690 L100 -400 L-100 -400 Z" fill="#2A5FE8" />
          <path d="M-60 -690 Q0 -640 60 -690" fill="none" stroke="#FAF6EE" strokeWidth={14} strokeLinecap="round" />
          <rect x={-60} y={-520} width={120} height={50} rx={14} fill="#1E2335" opacity={0.18} />
        </g>
        {/* arms: upper + lower segments + hands */}
        <g transform={`rotate(${arm} -125 -655)`}>
          <line x1={-125} y1={-655} x2={-190} y2={-520} stroke="#2A5FE8" strokeWidth={58} strokeLinecap="round" />
          <line x1={-190} y1={-520} x2={-170} y2={-380} stroke="#2A5FE8" strokeWidth={54} strokeLinecap="round" />
          <circle cx={-170} cy={-366} r={34} fill="#F6D2B8" />
        </g>
        <g transform={`rotate(${-arm} 125 -655)`}>
          <line x1={125} y1={-655} x2={190} y2={-520} stroke="#2A5FE8" strokeWidth={58} strokeLinecap="round" />
          <line x1={190} y1={-520} x2={170} y2={-380} stroke="#2A5FE8" strokeWidth={54} strokeLinecap="round" />
          <circle cx={170} cy={-366} r={34} fill="#F6D2B8" />
        </g>
        {/* head */}
        <rect x={-30} y={-720} width={60} height={40} fill="#F6D2B8" />
        <path d="M-175 -800 Q-175 -990 0 -990 Q175 -990 175 -800 L175 -720 L-175 -720 Z" fill="#5A3825" />
        <rect x={-165} y={-960} width={330} height={300} rx={90} fill="#F6D2B8" />
        <path d="M-165 -860 Q-150 -980 0 -985 Q150 -980 165 -860 Q100 -930 0 -925 Q-100 -930 -165 -860 Z" fill="#5A3825" />
        <circle cx={-168} cy={-810} r={26} fill="#F6D2B8" />
        <circle cx={168} cy={-810} r={26} fill="#F6D2B8" />
        {[-78, 78].map((ex) => (
          <g key={ex}>
            <ellipse cx={ex} cy={-850} rx={38} ry={blink ? 4 : 46} fill="#FFFFFF" />
            <circle cx={ex + 4} cy={-846} r={blink ? 0 : 17} fill="#1E2335" />
            <circle cx={ex + 10} cy={-854} r={blink ? 0 : 6} fill="#FFFFFF" />
            <line x1={ex - 35} y1={-915} x2={ex + 35} y2={-912} stroke="#1E2335" strokeWidth={9} strokeLinecap="round" />
          </g>
        ))}
        <path d="M-8 -815 Q0 -805 8 -815" fill="none" stroke="#B97A56" strokeWidth={6} strokeLinecap="round" />
        <path d={mouthPath} fill={mouth === 3 ? '#8E3B46' : 'none'} stroke="#8E3B46" strokeWidth={8} strokeLinecap="round" />
        <circle cx={-105} cy={-775} r={22} fill="#FF8A3D" opacity={0.35} />
        <circle cx={105} cy={-775} r={22} fill="#FF8A3D" opacity={0.35} />
        {/* decorative stitches/buttons: pads the node count to the budget */}
        {Array.from({ length: decor }, (_, i) => (
          <circle key={i} cx={-90 + (i % 11) * 18} cy={-680 + Math.floor(i / 11) * 22} r={3} fill="#FAF6EE" opacity={0.5} />
        ))}
      </g>
    </g>
  );
};

const Template = ({ density }: { density: number }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const portrait = height > width;
  const items = Math.min(5, Math.max(3, Math.round(4 * density)));
  return (
    <div style={{ position: 'absolute', left: width * 0.06, top: portrait ? 90 : 70, width: portrait ? width * 0.88 : width * 0.44, background: '#FFFFFF', borderRadius: 28, padding: 36, border: '6px solid #1E2335' }}>
      <div style={{ fontFamily: 'sans-serif', fontWeight: 700, fontSize: portrait ? 62 : 70, color: '#1E2335' }}>Why the sky is blue</div>
      {Array.from({ length: items }, (_, i) => {
        const p = spring({ frame: frame - 12 - i * 6, fps, config: { damping: 15, stiffness: 150 } });
        return (
          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 20, marginTop: 24, opacity: p, transform: `translateX(${(1 - p) * -60}px)` }}>
            <svg width={64} height={64} viewBox="0 0 64 64">
              <circle cx={32} cy={32} r={28} fill={pick(i)} />
              {Array.from({ length: Math.round(8 * density) }, (_, k) => (
                <path key={k} d={`M${12 + k * 5} 20 L${20 + k * 4} 44`} stroke="#FFFFFF" strokeWidth={3} strokeLinecap="round" />
              ))}
            </svg>
            <div style={{ fontFamily: 'sans-serif', fontSize: portrait ? 42 : 46, color: '#1E2335' }}>Bullet point number {i + 1} with some text</div>
          </div>
        );
      })}
    </div>
  );
};

const Captions = () => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const words = 'Rayleigh scattering bends short blue wavelengths far more than longer red light does'.split(' ');
  const active = Math.floor(frame / 6) % words.length;
  const portrait = height > width;
  return (
    <div style={{ position: 'absolute', left: 0, right: 0, bottom: portrait ? 260 : 70, display: 'flex', justifyContent: 'center' }}>
      <div style={{ maxWidth: width * 0.8, background: 'rgba(30,35,53,0.9)', borderRadius: 24, padding: '18px 32px', display: 'flex', flexWrap: 'wrap', gap: 14, justifyContent: 'center' }}>
        {words.map((w, i) => (
          <span key={i} style={{ fontFamily: 'sans-serif', fontWeight: 700, fontSize: portrait ? 54 : 48, color: i === active ? '#FF8A3D' : '#FFFFFF' }}>
            {w}
          </span>
        ))}
      </div>
    </div>
  );
};

export const Heavy = ({ density }: HeavyProps) => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const portrait = height > width;
  const camera = interpolate(frame, [0, 299], [1, 1.04]);

  useEffect(() => {
    // Logged once so the driver can report the real DOM node count behind these numbers.
    if (frame === 0) console.log(`NODECOUNT ${document.querySelectorAll('*').length}`);
  }, [frame]);

  return (
    <AbsoluteFill style={{ transform: `scale(${camera})` }}>
      <Background density={density} />
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ position: 'absolute', inset: 0 }}>
        <Puppet x={portrait ? width * 0.3 : width * 0.62} y={height * 0.86} scale={portrait ? 0.5 : 0.68} seed={1} density={density} />
        <Puppet x={portrait ? width * 0.72 : width * 0.84} y={height * 0.86} scale={portrait ? 0.5 : 0.68} seed={2} density={density} />
      </svg>
      <Template density={density} />
      <Captions />
    </AbsoluteFill>
  );
};

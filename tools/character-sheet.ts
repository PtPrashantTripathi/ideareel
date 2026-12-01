// Writes an SVG character sheet (every pose, expression and the two characters) from the pure rig geometry, for looking at the drawing in a
// browser without rendering a video: `node tools/character-sheet.ts [out.svg]`. Not part of the pipeline.
import { writeFileSync } from 'node:fs';
import { DEFAULT_EXPR, EXPRESSIONS, POSES, figurePrimitives, emotePrimitives, type ActorFigure, RIG_H, RIG_W } from '../packages/renderer/src/engine/rig.ts';

const out = process.argv[2] ?? '.ideareel/character-sheet.svg';
const INK = '#1E2335';
const SURFACE = '#FFFFFF';
const BG = '#FAF6EE';

const figure = (pose: string, expr: string, shades: boolean, mouth: ActorFigure['mouth'] = 'X', emote: string | null = null, bucket = 3): ActorFigure => ({
  pose: POSES[pose]!, expr: EXPRESSIONS[expr]!, look: { x: 0, y: 0 }, mouth, shades, blink: false, emote, emoteProgress: 1, bob: 0, seed: 11, bucket, speaking: mouth !== 'X',
});

const cell = (f: ActorFigure, x: number, y: number, scale: number, label: string): string => {
  const paint = (p: { d: string; fill: string; width: number; opacity: number }): string =>
    `<path d="${p.d}" fill="${p.fill === 'surface' ? SURFACE : p.fill === 'ink' ? INK : 'none'}" stroke="${p.width > 0 ? INK : 'none'}" stroke-width="${p.width}" stroke-opacity="${p.opacity}" stroke-linecap="round" stroke-linejoin="round"/>`;
  return `<g transform="translate(${x} ${y}) scale(${scale})">${figurePrimitives(f).map(paint).join('')}${emotePrimitives(f).map(paint).join('')}</g><text x="${x + (RIG_W * scale) / 2}" y="${y + RIG_H * scale + 22}" text-anchor="middle" font-family="Helvetica" font-size="15" fill="${INK}">${label}</text>`;
};

const poses = Object.keys(POSES);
const exprs = Object.keys(EXPRESSIONS);
const s = 0.3;
const w = RIG_W * s;
const h = RIG_H * s;
let body = '';
poses.forEach((pose, i) => (body += cell(figure(pose, DEFAULT_EXPR, i % 4 > 1), 20 + i * (w + 8), 20, s, pose.replace('pose.', ''))));
exprs.forEach((expr, i) => (body += cell(figure('pose.idle', expr, false), 20 + i * (w + 8), 20 + h + 60, s, expr.replace('expr.', ''))));
const mouths = ['X', 'A', 'B', 'C', 'D', 'E', 'F', 'G'] as const;
mouths.forEach((m, i) => (body += cell(figure('pose.talk', 'expr.happy', false, m, i === 5 ? 'emote.idea' : i === 6 ? 'emote.question' : i === 7 ? 'emote.exclaim' : null), 20 + i * (w + 8), 20 + 2 * (h + 60), s, `mouth ${m}`)));
const width = 40 + poses.length * (w + 8);
const height = 20 + 3 * (h + 60);
writeFileSync(out, `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="${BG}"/>${body}</svg>\n`);
console.log(`wrote ${out} (${Math.round(width)} x ${Math.round(height)})`);

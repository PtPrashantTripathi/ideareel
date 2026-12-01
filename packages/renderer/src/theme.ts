import { TOKENS } from '@ideareel/catalog/browser';
import type { FormatId } from '@ideareel/contracts';

// Theme = the design tokens resolved for one format and one palette. Everything visual (colours, type scale, safe areas, zones)
// comes from the catalog's tokens.yaml so the compiler (caption limits) and the renderer cannot disagree.

export type Palette = (typeof TOKENS.palettes)[string];
type TypeRole = (typeof TOKENS.type)['landscape']['title'];

export interface Theme {
  format: FormatId;
  width: number;
  height: number;
  palette: Palette;
  type: { title: TypeRole; h2: TypeRole; body: TypeRole; label: TypeRole };
  /** content rectangle [x, y, w, h]: everything except the caption floor */
  content: { x: number; y: number; w: number; h: number };
  captionZone: { x: number; y: number; w: number; h: number };
  captionFontPx: number;
  groundY: number;
  /** vertical centre of the pop captions (they sit below the ground line) */
  popCenterY: number;
}

const SIZE: Record<FormatId, { width: number; height: number }> = {
  landscape: { width: 1920, height: 1080 },
  portrait: { width: 1080, height: 1920 },
};

export function makeTheme(format: FormatId, paletteId: string, captions: 'plate' | 'pop' = 'plate'): Theme {
  const key = paletteId.replace(/^pal\./, '');
  const palette = TOKENS.palettes[key];
  if (!palette) throw new Error(`unknown palette "${paletteId}" (known: ${Object.keys(TOKENS.palettes).join(', ')})`);
  const zones = TOKENS.zones[format];
  const [cx, zcy, cw, zch] = zones.content;
  let cy = zcy;
  let ch = zch;
  const [zx, zy, zw, zh] = zones.captions;
  let groundY = zones.groundY;
  // pop captions need no plate floor, so a portrait picture grows downwards and the words sit under the ground line
  if (captions === 'pop' && format === 'portrait') {
    cy = 150;
    ch = 1300;
    groundY = 1440;
  }
  return {
    format,
    ...SIZE[format],
    palette,
    type: TOKENS.type[format],
    content: { x: cx, y: cy, w: cw, h: ch },
    captionZone: { x: zx, y: zy, w: zw, h: zh },
    captionFontPx: TOKENS.captions[format].fontPx,
    groundY,
    popCenterY: SIZE[format].height * (format === 'portrait' ? 0.82 : 0.88),
  };
}

export const FONT_DISPLAY = "'Fredoka', 'Inter', sans-serif";
export const FONT_BODY = "'Inter', 'Helvetica Neue', Arial, sans-serif";
/** The family names used for measurement (fitText wants a single family). */
export const DISPLAY_FAMILY = 'Fredoka';
export const BODY_FAMILY = 'Inter';

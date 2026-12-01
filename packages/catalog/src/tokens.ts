import { z } from 'zod';

// Design tokens (assets/tokens.yaml): palettes, type scale, motion presets, safe areas, caption profiles.
// The catalog owns every number the compiler and renderer share, so neither can disagree about them.

const Hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const Rect = z.tuple([z.number(), z.number(), z.number(), z.number()]); // x, y, width, height in px

export const PaletteSchema = z.object({
  bg: Hex,
  surface: Hex,
  ink: Hex,
  primary: Hex,
  accent: Hex,
  neutral: Hex,
});
export type Palette = z.infer<typeof PaletteSchema>;

const FormatMap = <T extends z.ZodTypeAny>(schema: T) => z.object({ landscape: schema, portrait: schema });

const TypeStyle = z.object({ px: z.number().positive(), min: z.number().positive(), max: z.number().positive() });

export const TokensSchema = z.object({
  schemaVersion: z.literal(1),
  fps: z.literal(30),
  transitions: z.object({ minFrames: z.number().int(), maxFrames: z.number().int(), defaultFrames: z.number().int() }),
  /** Captions profile per format; the compiler segments cues to these limits and the renderer draws them. */
  captions: FormatMap(z.object({ maxLines: z.number().int().positive(), maxChars: z.number().int().positive(), fontPx: z.number().positive() })),
  /** Safe margins and named zones per format (px, in format-native coordinates). */
  safeArea: FormatMap(z.object({ marginX: z.number(), marginY: z.number() })),
  zones: FormatMap(z.object({ content: Rect, captions: Rect, groundY: z.number() })),
  type: FormatMap(
    z.object({
      title: TypeStyle,
      h2: TypeStyle,
      body: TypeStyle,
      label: TypeStyle,
    }),
  ),
  palettes: z.record(z.string(), PaletteSchema),
  motion: z.object({
    springs: z.record(z.string(), z.object({ damping: z.number(), stiffness: z.number() })),
    staggerFrames: z.number().int(),
    anticipationFrames: z.number().int(),
  }),
});
export type Tokens = z.infer<typeof TokensSchema>;

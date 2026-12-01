// @ideareel/catalog - Node-safe catalog data (no React, imports nothing internal).
// Manifests, design tokens, beat actions, licence policy, and the read-only CatalogView everyone else queries.
export const PACKAGE_NAME = '@ideareel/catalog' as const;

export { CatalogError, catalogView, defaultAssetsDir, loadCatalog } from './catalog.ts';
export type { Catalog, CatalogData, CatalogView, FormatKey } from './catalog.ts';
export { ALLOWED_LICENSES, ATTRIBUTION_REQUIRED_LICENSES, USER_SUPPLIED_LICENSE, licenseProblems } from './license.ts';
export {
  AnyManifestSchema,
  BackgroundManifestSchema,
  BeatActSchema,
  CameraManifestSchema,
  FontManifestSchema,
  IconManifestSchema,
  IdSchema,
  KINDS,
  ManifestBaseSchema,
  MOODS,
  MoodSchema,
  MusicManifestSchema,
  SfxManifestSchema,
  SlotSpecSchema,
  TemplateManifestSchema,
  TemplateTimingSchema,
  TransitionManifestSchema,
  VoiceManifestSchema,
} from './manifest.ts';
export type {
  AnyManifest,
  BackgroundManifest,
  BeatAct,
  CameraManifest,
  FontManifest,
  IconManifest,
  Kind,
  ManifestBase,
  Mood,
  MusicManifest,
  SfxManifest,
  SlotSpec,
  TemplateManifest,
  TemplateTiming,
  TransitionManifest,
  VoiceManifest,
} from './manifest.ts';
export { PaletteSchema, TokensSchema } from './tokens.ts';
export type { Palette, Tokens } from './tokens.ts';
export { creditsText } from './credits.ts';

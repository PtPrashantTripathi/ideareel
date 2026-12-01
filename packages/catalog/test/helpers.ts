// Test helpers: one place for imports that tests share. (Tests import from src directly; no build step.)
export { CatalogError, catalogView, defaultAssetsDir, loadCatalog } from '../src/catalog.ts';
export { creditsText as creditsTextForTest } from '../src/credits.ts';

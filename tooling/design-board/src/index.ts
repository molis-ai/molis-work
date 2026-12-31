// The component board (`/__ui/catalog`, developer mode only): a standalone dev-only workspace package, excluded from production
// dependencies so no Home release, desktop payload or npm archive carries it; the Host loads it only in developer mode (BLIND-27).
export { READING_SCENES, readingChecked, readingTurns, type ReadingEnd, type ReadingScene } from "./reading-turns.js";
export { CATALOG_CHAPTER_IDS, isCatalogChapterId, PRIMITIVE_CATALOG_IDS, renderPrimitiveCatalog, type CatalogChapterId, type CatalogHostSections, type CatalogHref, type CatalogOptions, type CatalogPage, type CatalogPluginIcon } from "./catalog.js";
export { catalogFigure, catalogStage, registerCatalogBoardText, resolveCatalogSay, type CatalogSay } from "./catalog-parts.js";
export { COMPOSITION_BUDGET } from "./catalog-layout.js";
export { CAPABILITY_PACK_BOARD_STYLES } from "./catalog-skill-packs.js";
export { WORK_RECORDS_BOARD_STYLES } from "./catalog-patterns.js";
export { DEV_BOARD_PLUGINS } from "./catalog-examples.js";
export { PLUGIN_ROWS_CLIENT_SCRIPT } from "./catalog-examples.js";
export { CATALOG_PRIMITIVE_STYLES } from "./catalog-primitives.js";

// The component board (`/__ui/catalog`, developer mode only): a standalone dev-only workspace package, excluded from production
// dependencies so no Home release, desktop payload or npm archive carries it; the Host loads it only in developer mode (BLIND-27).
export { CATALOG_CHAPTER_IDS, isCatalogChapterId, PRIMITIVE_CATALOG_IDS, renderPrimitiveCatalog, type CatalogChapterId, type CatalogHostSections, type CatalogHref, type CatalogOptions, type CatalogPage, type CatalogPluginIcon } from "./catalog.js";
export { registerCatalogBoardText, resolveCatalogSay, type CatalogSay } from "./catalog-parts.js";
export { COMPOSITION_BUDGET } from "./catalog-composition.js";
export { CAPABILITY_PACK_BOARD_STYLES } from "./catalog-capability-packs.js";
export { WORK_RECORDS_BOARD_STYLES } from "./catalog-work-records.js";
export { DEV_BOARD_PLUGINS } from "./plugin-specimens.js";
export { PLUGIN_ROWS_CLIENT_SCRIPT } from "./board-clients.js";

export { CATALOG_PRIMITIVE_STYLES } from "./catalog-primitives.js";

export { PPT_PLUGIN_ID, pptManifest } from "./manifest.js";
export { buildPptx, pptxFilename } from "./pptx.js";
export {
  pptActions,
  PPT_ACTION_PERMISSIONS,
  createPptActionHandlers,
  pptContentActions,
  slidesFromMarkdown,
  createPptContentHandlers,
} from "./actions.js";
export type { PptActionPorts } from "./actions.js";
export { PptStore, PPT_DATABASE, pptErrors } from "./store.js";
export type { PptSql, PptSqlValue, PptStores } from "./store.js";
export { chartMarks, slideBoxes } from "./visuals.js";
export { createPptPlugin } from "./plugin.js";

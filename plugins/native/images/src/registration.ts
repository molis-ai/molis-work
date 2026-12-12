import type { BuiltinPluginWorkbench, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { IMAGES_PROJECT_PLUGIN_ID, imagesManifest, imagesUiContribution, IMAGES_STYLES, IMAGES_CLIENT_FACTORY_SCRIPT, createImagesPlugin } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: imagesManifest,
  create: createImagesPlugin,
  package_name: "@molis-ai/molis-work-plugin-images",
  factory_export: "createImagesPlugin",
};

/** This plugin's own workbench entry: its key inside a project, its stage contributions, frame stylesheet and page client. */
export const workbench: BuiltinPluginWorkbench = {
  project_plugin_id: IMAGES_PROJECT_PLUGIN_ID,
  order: 2,
  contributions: [imagesUiContribution],
  stylesheet: IMAGES_STYLES,
  clientFactory: IMAGES_CLIENT_FACTORY_SCRIPT,
};

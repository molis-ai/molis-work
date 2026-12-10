import type { BuiltinPluginWorkbench, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createPagesPlugin, PAGES_PROJECT_PLUGIN_ID, pagesManifest, PAGES_CLIENT_FACTORY_SCRIPT, PAGES_STYLES, pagesUiContribution } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: pagesManifest,
  create: createPagesPlugin,
  package_name: "@molis-ai/molis-work-plugin-pages",
  factory_export: "createPagesPlugin",
};

/** This plugin's own workbench entry: its key inside a project, its stage contributions, frame stylesheet and page client. */
export const workbench: BuiltinPluginWorkbench = {
  project_plugin_id: PAGES_PROJECT_PLUGIN_ID,
  order: 9,
  contributions: [pagesUiContribution],
  stylesheet: PAGES_STYLES,
  clientFactory: PAGES_CLIENT_FACTORY_SCRIPT,
};

import type { BuiltinPluginWorkbench, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { JELLY_PROJECT_PLUGIN_ID, jellyManifest, JELLY_CLIENT_FACTORY_SCRIPT, JELLY_STYLES, jellyUiContribution, createJellyPlugin } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: jellyManifest,
  create: createJellyPlugin,
  package_name: "@molis-ai/molis-work-plugin-jelly",
  factory_export: "createJellyPlugin",
};

/** This plugin's own workbench entry: its key inside a project, its stage contributions, frame stylesheet and page client. */
export const workbench: BuiltinPluginWorkbench = {
  project_plugin_id: JELLY_PROJECT_PLUGIN_ID,
  order: 3,
  contributions: [jellyUiContribution],
  stylesheet: JELLY_STYLES,
  clientFactory: JELLY_CLIENT_FACTORY_SCRIPT,
};

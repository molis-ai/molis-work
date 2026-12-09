import type { BuiltinPluginWorkbench, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createDiffPlugin, DIFF_CLIENT_FACTORY_SCRIPT, DIFF_PROJECT_PLUGIN_ID, diffManifest, diffUiContribution } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: diffManifest,
  create: createDiffPlugin,
  package_name: "@molis-ai/molis-work-plugin-diff",
  factory_export: "createDiffPlugin",
};

/** This plugin's own workbench entry: its key inside a project, its stage contributions, frame stylesheet and page client. */
export const workbench: BuiltinPluginWorkbench = {
  project_plugin_id: DIFF_PROJECT_PLUGIN_ID,
  order: 23,
  contributions: [diffUiContribution],
  clientFactory: DIFF_CLIENT_FACTORY_SCRIPT,
};

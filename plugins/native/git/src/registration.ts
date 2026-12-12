import type { BuiltinPluginWorkbench, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createGitPlugin, GIT_CLIENT_FACTORY_SCRIPT, GIT_PROJECT_PLUGIN_ID, GIT_STYLES, gitManifest, gitUiContribution } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: gitManifest,
  create: createGitPlugin,
  package_name: "@molis-ai/molis-work-plugin-git",
  factory_export: "createGitPlugin",
};

/** This plugin's own workbench entry: its key inside a project, its stage contributions, frame stylesheet and page client. */
export const workbench: BuiltinPluginWorkbench = {
  project_plugin_id: GIT_PROJECT_PLUGIN_ID,
  order: 22,
  contributions: [gitUiContribution],
  clientFactory: GIT_CLIENT_FACTORY_SCRIPT,
  stylesheet: GIT_STYLES,
};

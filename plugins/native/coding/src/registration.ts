import type { BuiltinPluginWorkbench, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createCodingPlugin, CODING_PROJECT_PLUGIN_ID, CODING_STYLES, CODING_WORKBENCH_CLIENT_FACTORY_SCRIPT, codingManifest, codingSettingsContribution, codingUiView } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: codingManifest,
  create: createCodingPlugin,
  package_name: "@molis-ai/molis-work-plugin-coding",
  factory_export: "createCodingPlugin",
};

/** This plugin's own workbench entry: its key inside a project, its stage contributions, frame stylesheet and page client. */
export const workbench: BuiltinPluginWorkbench = {
  project_plugin_id: CODING_PROJECT_PLUGIN_ID,
  order: 20,
  // The stage as the shell draws it when no instance runs (no session directory); a running instance draws its own (plugin.ts).
  contributions: [codingUiView(() => []), codingSettingsContribution],
  clientFactory: CODING_WORKBENCH_CLIENT_FACTORY_SCRIPT,
  clientMounts: "surfaces",
  stylesheet: CODING_STYLES,
};

import type { BuiltinPluginWorkbench, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { RISK_CLIENT_FACTORY_SCRIPT } from "./client.js";
import { RISK_PROJECT_PLUGIN_ID } from "./identity.js";
import { riskManifest } from "./manifest.js";
import { createRiskPlugin } from "./plugin.js";
import { riskUiContribution } from "./ui.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: riskManifest,
  create: createRiskPlugin,
  package_name: "@molis-ai/molis-work-plugin-risk",
  factory_export: "createRiskPlugin",
};

/** This plugin's own workbench entry: its key inside a project, its stage contributions, frame stylesheet and page client. */
export const workbench: BuiltinPluginWorkbench = {
  project_plugin_id: RISK_PROJECT_PLUGIN_ID,
  order: 27,
  contributions: [riskUiContribution], clientFactory: RISK_CLIENT_FACTORY_SCRIPT,
};

import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createWorkflowsPlugin, workflowsManifest, WORKFLOWS_CLIENT_FACTORY_SCRIPT, WORKFLOWS_STYLES, workflowsUiContribution } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: workflowsManifest,
  create: createWorkflowsPlugin,
  package_name: "@molis-ai/molis-work-plugin-workflows",
  factory_export: "createWorkflowsPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 16,
  contributions: [workflowsUiContribution],
  stylesheet: WORKFLOWS_STYLES,
  clientFactory: WORKFLOWS_CLIENT_FACTORY_SCRIPT,
};

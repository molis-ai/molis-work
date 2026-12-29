import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createWorkflowsPlugin, workflowsManifest, WORKFLOWS_STYLES, workflowsUiContribution } from "./index.js";

/** Build input for this package. The application loads its installed files. */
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
  clientFactory: new URL("./client.mjs", import.meta.url),
};

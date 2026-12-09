import type { BuiltinPluginWorkbench, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { WORK_BRIEF_CLIENT_FACTORY_SCRIPT } from "./client.js";
import { WORK_BRIEF_PROJECT_PLUGIN_ID } from "./identity.js";
import { workBriefManifest } from "./manifest.js";
import { createWorkBriefPlugin } from "./plugin.js";
import { workBriefUiContribution } from "./ui.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: workBriefManifest,
  create: createWorkBriefPlugin,
  package_name: "@molis-ai/molis-work-plugin-work-brief",
  factory_export: "createWorkBriefPlugin",
};

/** This plugin's own workbench entry: its key inside a project, its stage contributions, frame stylesheet and page client. */
export const workbench: BuiltinPluginWorkbench = {
  project_plugin_id: WORK_BRIEF_PROJECT_PLUGIN_ID,
  order: 28,
  contributions: [workBriefUiContribution], clientFactory: WORK_BRIEF_CLIENT_FACTORY_SCRIPT,
};

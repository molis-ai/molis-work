import type { BuiltinPluginWorkbench, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { issuesManifest, issuesUiContribution, createIssuesPlugin, ISSUES_CLIENT_FACTORY_SCRIPT } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: issuesManifest,
  create: createIssuesPlugin,
  package_name: "@molis-ai/molis-work-plugin-issues",
  factory_export: "createIssuesPlugin",
};

/** This plugin's own workbench entry: its key inside a project, its stage contributions, frame stylesheet and page client. */
export const workbench: BuiltinPluginWorkbench = {
  project_plugin_id: "issues",
  order: 5,
  contributions: [issuesUiContribution],
  clientFactory: ISSUES_CLIENT_FACTORY_SCRIPT,
};

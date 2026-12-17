import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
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

/** The browser loads the page module, with its stylesheet, when this view opens. */
export const workbench: PluginWorkbenchRegistration = {
  order: 28,
  contributions: [workBriefUiContribution],
  clientFactory: new URL("./client.mjs", import.meta.url),
};

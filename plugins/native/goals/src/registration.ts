import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createGoalsPlugin } from "./plugin.js";
import { GOALS_WORKBENCH_STYLESHEET } from "./workbench-styles.js";
import { goalsStageUiContribution } from "./ui.js";
import { goalsManifest } from "./manifest.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: goalsManifest,
  create: createGoalsPlugin,
  package_name: "@molis-ai/molis-work-plugin-goals",
  factory_export: "createGoalsPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 19,
  contributions: [goalsStageUiContribution],
  stylesheet: GOALS_WORKBENCH_STYLESHEET,
  clientFactory: new URL("./client.mjs", import.meta.url),
};

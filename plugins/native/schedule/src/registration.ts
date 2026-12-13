import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createSchedulePlugin, scheduleManifest, SCHEDULE_CLIENT_FACTORY_SCRIPT, SCHEDULE_STYLES, scheduleUiContribution } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: scheduleManifest,
  create: createSchedulePlugin,
  package_name: "@molis-ai/molis-work-plugin-schedule",
  factory_export: "createSchedulePlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 7,
  contributions: [scheduleUiContribution],
  stylesheet: SCHEDULE_STYLES,
  clientFactory: SCHEDULE_CLIENT_FACTORY_SCRIPT,
};

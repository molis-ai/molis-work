import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createSchedulePlugin, scheduleManifest, SCHEDULE_STYLES, scheduleUiContribution } from "./index.js";

/** Build input for this package. The application loads its installed files. */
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
  clientFactory: new URL("./client.mjs", import.meta.url),
};

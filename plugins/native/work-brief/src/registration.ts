import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { workBriefManifest } from "./manifest.js";
import { createWorkBriefPlugin } from "./plugin.js";
import { WORK_BRIEF_STYLES } from "./styles.js";
import { workBriefUiContribution } from "./ui.js";

/** Build input for this package. The application loads its installed files. */
export const registration: PluginRegistration = {
  manifest: workBriefManifest,
  create: createWorkBriefPlugin,
  package_name: "@molis-ai/molis-work-plugin-work-brief",
  factory_export: "createWorkBriefPlugin",
};

/** The browser loads the page module, with its stylesheet, when this view opens. */
export const workbench: PluginWorkbenchRegistration = {
  order: 28,
  stylesheet: WORK_BRIEF_STYLES,
  contributions: [workBriefUiContribution],
  clientFactory: new URL("./client.mjs", import.meta.url),
};

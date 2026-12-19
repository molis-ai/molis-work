import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { riskManifest } from "./manifest.js";
import { createRiskPlugin } from "./plugin.js";
import { riskUiContribution } from "./ui.js";

/** Build input for this package. The application loads its installed files. */
export const registration: PluginRegistration = {
  manifest: riskManifest,
  create: createRiskPlugin,
  package_name: "@molis-ai/molis-work-plugin-risk",
  factory_export: "createRiskPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 27,
  contributions: [riskUiContribution], clientFactory: new URL("./client.mjs", import.meta.url),
};

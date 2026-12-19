import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createLingguangPlugin, lingguangManifest, LINGGUANG_STYLES, lingguangUiContribution } from "./index.js";

/** Build input for this package. The application loads its installed files. */
export const registration: PluginRegistration = {
  manifest: lingguangManifest,
  create: createLingguangPlugin,
  package_name: "@molis-ai/molis-work-plugin-lingguang",
  factory_export: "createLingguangPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 13,
  contributions: [lingguangUiContribution],
  stylesheet: LINGGUANG_STYLES,
  clientFactory: new URL("./client.mjs", import.meta.url),
};

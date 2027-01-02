import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createCodingPlugin, CODING_STYLES, codingManifest } from "./index.js";
import { codingSettingsContribution, codingUiContribution } from "./skills.js";

/** Build input for this package. The application loads its installed files. */
export const registration: PluginRegistration = {
  manifest: codingManifest,
  create: createCodingPlugin,
  package_name: "@molis-ai/molis-work-plugin-coding",
  factory_export: "createCodingPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 20,
  contributions: [codingUiContribution, codingSettingsContribution],
  clientFactory: new URL("./client.mjs", import.meta.url),
  stylesheet: CODING_STYLES,
};

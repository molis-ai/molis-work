import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createPptPlugin, pptManifest } from "./index.js";
import { PPT_STYLES } from "./styles.js";
import { pptUiContribution } from "./ui.js";

/** Build input for this package. The application loads its installed files. */
export const registration: PluginRegistration = {
  manifest: pptManifest,
  create: createPptPlugin,
  package_name: "@molis-ai/molis-work-plugin-ppt",
  factory_export: "createPptPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 12,
  contributions: [pptUiContribution],
  stylesheet: PPT_STYLES,
  clientFactory: new URL("./client.mjs", import.meta.url),
};

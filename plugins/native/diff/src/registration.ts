import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createDiffPlugin, diffManifest, diffUiContribution } from "./index.js";
import { DIFF_STYLES } from "./styles.js";

/** Build input for this package. The application loads its installed files. */
export const registration: PluginRegistration = {
  manifest: diffManifest,
  create: createDiffPlugin,
  package_name: "@molis-ai/molis-work-plugin-diff",
  factory_export: "createDiffPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 23,
  contributions: [diffUiContribution],
  stylesheet: DIFF_STYLES,
  clientFactory: new URL("./client.mjs", import.meta.url),
};

import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { READING_INDEX_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cogniaManifest, COGNIA_STYLES, cogniaUiContribution, createCogniaPlugin } from "./index.js";

/** Build input for this package. The application loads its installed files. */
export const registration: PluginRegistration = {
  manifest: cogniaManifest,
  create: createCogniaPlugin,
  package_name: "@molis-ai/molis-work-plugin-cognia",
  factory_export: "createCogniaPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 0,
  contributions: [cogniaUiContribution],
  stylesheet: READING_INDEX_STYLES.base + READING_INDEX_STYLES.headings + COGNIA_STYLES,
  clientFactory: new URL("./client.mjs", import.meta.url),
};

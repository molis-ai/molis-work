import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { categoryPickerStyles, RECURRENCE_EDITOR_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";
import { jellyManifest, JELLY_STYLES, jellyUiContribution, createJellyPlugin } from "./index.js";

/** Build input for this package. The application loads its installed files. */
export const registration: PluginRegistration = {
  manifest: jellyManifest,
  create: createJellyPlugin,
  package_name: "@molis-ai/molis-work-plugin-jelly",
  factory_export: "createJellyPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 3,
  contributions: [jellyUiContribution],
  stylesheet: RECURRENCE_EDITOR_STYLES + categoryPickerStyles("pane") + JELLY_STYLES,
  clientFactory: new URL("./client.mjs", import.meta.url),
};

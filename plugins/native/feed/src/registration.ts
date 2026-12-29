import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { READING_INDEX_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createFeedPlugin, feedManifest, feedUiContribution, FEED_STYLES } from "./index.js";

/** Build input for this package. The application loads its installed files. */
export const registration: PluginRegistration = {
  manifest: feedManifest,
  create: createFeedPlugin,
  package_name: "@molis-ai/molis-work-plugin-feed",
  factory_export: "createFeedPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  clientFactory: new URL("./client.mjs", import.meta.url),
  order: 5,
  contributions: [feedUiContribution],
  stylesheet: READING_INDEX_STYLES.base + READING_INDEX_STYLES.headings + FEED_STYLES,
};

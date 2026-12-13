import { FEED_CLIENT_FACTORY_SCRIPT } from "./client.js";
import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createFeedPlugin, feedManifest, feedUiContribution, FEED_STYLES } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: feedManifest,
  create: createFeedPlugin,
  package_name: "@molis-ai/molis-work-plugin-feed",
  factory_export: "createFeedPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  clientFactory: FEED_CLIENT_FACTORY_SCRIPT, clientMounts: "surfaces",
  order: 5,
  contributions: [feedUiContribution],
  stylesheet: FEED_STYLES,
};

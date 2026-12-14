import { INBOX_CLIENT_FACTORY_SCRIPT } from "./client.js";
import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { INBOX_STYLES, createInboxPlugin, inboxManifest, inboxUiContribution } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: inboxManifest,
  create: createInboxPlugin,
  package_name: "@molis-ai/molis-work-plugin-inbox",
  factory_export: "createInboxPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  clientFactory: INBOX_CLIENT_FACTORY_SCRIPT, clientMounts: "surfaces",
  order: 6,
  contributions: [inboxUiContribution],
  stylesheet: INBOX_STYLES,
};

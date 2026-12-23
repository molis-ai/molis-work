import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { INBOX_STYLES, createInboxPlugin, inboxManifest, inboxUiContribution } from "./index.js";

/** Build input for this package. The application loads its installed files. */
export const registration: PluginRegistration = {
  manifest: inboxManifest,
  create: createInboxPlugin,
  package_name: "@molis-ai/molis-work-plugin-inbox",
  factory_export: "createInboxPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  clientFactory: new URL("./client.mjs", import.meta.url),
  order: 6,
  contributions: [inboxUiContribution],
  stylesheet: INBOX_STYLES,
};

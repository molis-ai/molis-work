import { INBOX_CLIENT_FACTORY_SCRIPT } from "./client.js";
import type { PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { INBOX_DISMISS_OPTION_ID, INBOX_DONE_OPTION_ID, INBOX_PROJECT_PLUGIN_ID, INBOX_STYLES, createInboxPlugin, inboxManifest, inboxUiContribution } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  project_plugin_id: INBOX_PROJECT_PLUGIN_ID, catalog_order: 8,
  manifest: inboxManifest,
  home_dock_default: {
    subject_kinds: ["inbox_entry"],
    options: [
      { key: INBOX_DONE_OPTION_ID, description: "做完了" },
      { key: INBOX_DISMISS_OPTION_ID, description: "忽略" },
    ],
  },
  project_runtime: { create: createInboxPlugin, package_name: "@molis-ai/molis-work-plugin-inbox", factory_export: "createInboxPlugin" },
  workbench: {
    clientFactory: INBOX_CLIENT_FACTORY_SCRIPT, clientMounts: "surfaces",
    order: 6,
    contributions: [inboxUiContribution],
    stylesheet: INBOX_STYLES,
    frameStyleFeatures: ["presentation-form", "detail-reading"],
    recordRow: { selector: "[data-inbox-row][data-inbox-entry-key]", idDataset: "inboxEntryKey" },
  },
};

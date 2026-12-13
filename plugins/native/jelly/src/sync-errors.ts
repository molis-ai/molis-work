import { definePluginSyncErrors } from "@molis-ai/molis-work-plugin-sdk";

export const syncError = definePluginSyncErrors("jelly", {
  "jelly.error.sync_invalid": "jelly.error.sync-invalid",
  "jelly.error.sync_limit": "jelly.error.sync-limit",
  "jelly.error.sync_record_invalid": "jelly.error.sync-record-invalid",
  "jelly.error.sync_scope": "jelly.error.sync-scope",
} as const);

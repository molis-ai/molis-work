import { definePluginSyncErrors } from "@molis-ai/molis-work-plugin-sdk";

export const syncError = definePluginSyncErrors("dataset", {
  "dataset.error.sync_record_invalid": "dataset.error.sync-record-invalid",
} as const);

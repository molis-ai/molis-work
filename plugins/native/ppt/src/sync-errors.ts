import { definePluginSyncErrors } from "@molis-ai/molis-work-plugin-sdk";

export const syncError = definePluginSyncErrors("ppt", {
  "ppt.error.sync_artifact_pending": "ppt.error.sync-artifact-pending",
  "ppt.error.sync_record_invalid": "ppt.error.sync-record-invalid",
} as const);

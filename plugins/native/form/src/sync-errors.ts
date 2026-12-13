import { definePluginSyncErrors } from "@molis-ai/molis-work-plugin-sdk";

export const syncError = definePluginSyncErrors("form", {
  "form.error.sync_record_invalid": "form.error.sync-record-invalid",
} as const);

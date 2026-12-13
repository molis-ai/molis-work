import { definePluginSyncErrors } from "@molis-ai/molis-work-plugin-sdk";

export const syncError = definePluginSyncErrors("workflows", {
  "workflows.error.sync_definition_pending": "workflows.error.sync-definition-pending",
  "workflows.error.sync_instance_running": "workflows.error.sync-instance-running",
  "workflows.error.sync_key_scope": "workflows.error.sync-key-scope",
  "workflows.error.sync_record_invalid": "workflows.error.sync-record-invalid",
} as const);

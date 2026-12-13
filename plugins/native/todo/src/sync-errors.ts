import { definePluginSyncErrors } from "@molis-ai/molis-work-plugin-sdk";

export const syncError = definePluginSyncErrors("todo", {
  "todo.error.sync_key_scope": "todo.error.sync-key-scope",
  "todo.error.sync_record_invalid": "todo.error.sync-record-invalid",
  "todo.error.sync_revision_limit": "todo.error.sync-revision-limit",
  "todo.error.sync_space_mismatch": "todo.error.sync-space-mismatch",
} as const);

import { definePluginSyncErrors } from "@molis-ai/molis-work-plugin-sdk";

export const syncError = definePluginSyncErrors("lingguang", {
  "lingguang.error.sync_conversation_conflict": "lingguang.error.sync-conversation-conflict",
  "lingguang.error.sync_reader_unavailable": "lingguang.error.sync-reader-unavailable",
  "lingguang.error.sync_record_invalid": "lingguang.error.sync-record-invalid",
  "lingguang.error.sync_spark_pending": "lingguang.error.sync-spark-pending",
} as const);

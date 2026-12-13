import { definePluginSyncErrors } from "@molis-ai/molis-work-plugin-sdk";

export const syncError = definePluginSyncErrors("schedule", {
  "schedule.error.sync_record_invalid": "schedule.error.sync-record-invalid",
  "schedule.error.sync_task_active": "schedule.error.sync-task-active",
} as const);

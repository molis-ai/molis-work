import { definePluginSyncErrors } from "@molis-ai/molis-work-plugin-sdk";

export const syncError = definePluginSyncErrors("feed", {
  "feed.error.sync_rule_active": "feed.error.sync-rule-active",
  "feed.error.sync_rule_invalid": "feed.error.sync-rule-invalid",
} as const);

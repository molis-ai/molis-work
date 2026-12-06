import { ATTENTION_TABLE_SQL, OVERVIEW_TABLE_SQL, type PartitionPluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { FEED_OUT_RULES_SCHEMA_SQL } from "./out-rules.js";
import { FEED_ITEMS_SCHEMA_SQL } from "./store/items/schema.js";
import { LISTENER_SCHEMA_SQL } from "./store/listener.js";
import { SIGNALS_SCHEMA_SQL } from "./store/signals.js";
import { FEED_MISSED_PULLS_SCHEMA_SQL, SOURCES_SCHEMA_SQL } from "./store/sources.js";

/**
 * Feed's own partition library (`<partition>/libraries/<plugin_uuid>.db`, 113-4): its out rules, Feed items, Sources, Signals,
 * Listener runs/deliveries, missed pulls, Attention entries (`molis_attention_entries`), and overview rows (`overview_rows`).
 */
export const FEED_DATABASE: PartitionPluginDatabaseDeclaration = {
  deletion: { label: { key: "feed.project-deletion.data" }, order: 50 },
  version: 1,
  schema: [
    FEED_OUT_RULES_SCHEMA_SQL,
    FEED_ITEMS_SCHEMA_SQL,
    SOURCES_SCHEMA_SQL,
    SIGNALS_SCHEMA_SQL,
    LISTENER_SCHEMA_SQL,
    FEED_MISSED_PULLS_SCHEMA_SQL,
    ATTENTION_TABLE_SQL,
    OVERVIEW_TABLE_SQL,
  ].join("\n"),
  read_permission: "storage:private",
  write_permission: "storage:private",
};

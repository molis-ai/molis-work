import type { PartitionPluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

/** The binding of Inbox's next-step scene in each partition: which judgment rule the partition uses (one row, optimistic by `binding_revision`). */
export const INBOX_SCENE_BINDINGS_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS inbox_scene_bindings (
      scene_id TEXT PRIMARY KEY,
      action_binding_json TEXT NOT NULL,
      binding_revision TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
`;

/**
 * Inbox's own library in each partition (`<partition>/libraries/<plugin_uuid>.db`, 113-4 ②). The Inbox entries are Attention's,
 * the items they point at are Feed's, the judgments are the platform's ledger; the binding of the scene Inbox declares is Inbox's
 * own fact and lives here, along with Inbox's domain journal (`events`/`idempotency_records`, managed by the Host via `journal:project`).
 */
export const INBOX_DATABASE: PartitionPluginDatabaseDeclaration = {
  deletion: { label: { key: "inbox.project-deletion.data" }, order: 55 },
  version: 1,
  schema: INBOX_SCENE_BINDINGS_SCHEMA_SQL,
  read_permission: "storage:private",
  write_permission: "storage:private",
};

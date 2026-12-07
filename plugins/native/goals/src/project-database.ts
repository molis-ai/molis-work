import { ATTENTION_TABLE_SQL, type PartitionPluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { GOALS_BOARDS_SQL, GOALS_INPUT_BINDINGS_SQL, GOALS_TABLES_SQL } from "./project-database-goals.js";
import { GOALS_EVENT_FACTS_SQL } from "./project-database-event-facts.js";
import { GOALS_EVENT_STATE_SQL } from "./project-database-event-state.js";
import { GOALS_GOVERNANCE_SQL, GOALS_TREE_EFFECTS_SQL } from "./project-database-governance.js";

/**
 * Private partition library for Goals (`<partition>/libraries/<goals_uuid>.db`, 113-4 ②).
 * Project guidance, project approvals, and requirements/acceptance stay in the platform partition database (`molis-work.db`).
 * Goals' domain journal, context ledger, and consumed-decision guard live as Host-managed tables in this same WAL library.
 */
export const GOALS_DATABASE: PartitionPluginDatabaseDeclaration = {
  deletion: { label: { key: "goals.project-deletion.data" }, order: 8 },
  version: 1,
  schema: [
    GOALS_BOARDS_SQL,
    GOALS_TABLES_SQL,
    GOALS_INPUT_BINDINGS_SQL,
    GOALS_EVENT_FACTS_SQL,
    GOALS_EVENT_STATE_SQL,
    GOALS_GOVERNANCE_SQL,
    ATTENTION_TABLE_SQL,
  ].join("\n") + GOALS_TREE_EFFECTS_SQL,
  read_permission: "storage:private",
  write_permission: "storage:private",
};

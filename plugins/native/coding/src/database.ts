import { OVERVIEW_TABLE_SQL, type PartitionPluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { CODING_SCHEMA_SQL } from "./store.js";

/**
 * Coding's own library in each partition (`<partition>/libraries/coding.db`, `databases.partition`): the sessions, their plan drafts,
 * saved histories and open questions. Only this plugin reads and writes them; deleting a project takes the whole file. The platform's
 * overview table sits beside the sessions and is written in the same transaction as the session it sums up (`store.ts`).
 */
export const CODING_DATABASE: PartitionPluginDatabaseDeclaration = {
  store_name: "coding",
  deletion: { label: { key: "coding.project-deletion.data" }, order: 75 },
  version: 1,
  schema: `${CODING_SCHEMA_SQL}
    -- The platform's overview table (specs/unified-partition-plugins §6.1): one background_task row per session with work to show.
    ${OVERVIEW_TABLE_SQL}
  `,
  read_permission: "storage:private",
  write_permission: "storage:private",
};

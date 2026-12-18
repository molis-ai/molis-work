import type { DatabaseSync } from "node:sqlite";
import type { HomeTables } from "@molis-ai/molis-work-storage";

const HOLDS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS evaluation_holds (
    hold_id TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    sample_id TEXT NOT NULL,
    project_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT,
    note TEXT
  );
  CREATE INDEX IF NOT EXISTS evaluation_holds_sample ON evaluation_holds (sample_id);
  CREATE INDEX IF NOT EXISTS evaluation_holds_project ON evaluation_holds (project_id);
  CREATE TABLE IF NOT EXISTS evaluation_hold_records (
    hold_id TEXT NOT NULL,
    record_id TEXT NOT NULL,
    seq INTEGER,
    PRIMARY KEY (hold_id, record_id)
  );
  CREATE INDEX IF NOT EXISTS evaluation_hold_records_seq ON evaluation_hold_records (seq);
  CREATE INDEX IF NOT EXISTS evaluation_hold_records_record ON evaluation_hold_records (record_id);
`;

/**
 * Which records an evaluation sample keeps from clean-up. Only a Home that uses the evaluation has these tables (decision 78, BLIND-26): the
 * first hold makes them, and every other read or clean-up asks `holdsKept` first. They stay beside the records because a hold only has meaning
 * in the same transaction as the clean-up it stops.
 */
export const OBSERVATION_HOLDS_HOME_TABLES: HomeTables = {
  block: "observation",
  owner: "horizontal/observation",
  on_demand: true,
  schema: HOLDS_SCHEMA_SQL,
  // Before the records go (its place in the Host's list): a hold with no project of its own is found through the records it keeps.
  forgetProject: { id: "observation-holds", label: null, forget: (db, projectId) => {
    db.prepare("DELETE FROM evaluation_hold_records WHERE seq IN (SELECT seq FROM records WHERE project_id = ?)").run(projectId);
    db.prepare("DELETE FROM evaluation_hold_records WHERE hold_id IN (SELECT hold_id FROM evaluation_holds WHERE project_id = ?)").run(projectId);
    db.prepare("DELETE FROM evaluation_holds WHERE project_id = ?").run(projectId);
  } },
};

export function holdsKept(db: DatabaseSync): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'evaluation_hold_records'").get() !== undefined;
}

/** Whether an active hold covers the `records` row, for a `WHERE` or a column; its one parameter is now. */
export function activeHoldSql(db: DatabaseSync): string {
  return holdsKept(db) ? `EXISTS (SELECT 1 FROM evaluation_hold_records hr JOIN evaluation_holds h ON h.hold_id = hr.hold_id
  WHERE hr.seq = records.seq AND hr.record_id = records.record_id AND (h.expires_at IS NULL OR h.expires_at > ?))` : "(? IS NULL)";
}

import { OVERVIEW_TABLE_SQL, type PartitionPluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

// The tables live here, not beside the code that reads them: the manifest declares this file, and the stores import the manifest.

/**
 * Schedule's own library in each partition: what the person set to be done and when, what other plugins set of their own, and one row for
 * each time that came. The times themselves are the platform's (`services.due`): there is no clock and no next time stored here. A
 * conversation a time opened is the Assistant's; its row keeps only which one.
 */
const SCHEDULE_SCHEMA = `
  CREATE TABLE schedule_tasks (
    task_id TEXT PRIMARY KEY, title TEXT NOT NULL, instructions TEXT NOT NULL, run_at TEXT, repeat TEXT,
    subject_kind TEXT, subject_id TEXT, set_by TEXT, enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    CHECK ((run_at IS NULL) <> (repeat IS NULL))
  );
  CREATE INDEX schedule_tasks_subject ON schedule_tasks (subject_kind, subject_id);
  CREATE TABLE schedule_operations (
    operation_id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, installation_id TEXT NOT NULL, plugin_title TEXT NOT NULL, action TEXT NOT NULL, title TEXT NOT NULL,
    input TEXT NOT NULL, notify_done INTEGER NOT NULL CHECK (notify_done IN (0, 1)), run_at TEXT, repeat TEXT, enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    CHECK ((run_at IS NULL) <> (repeat IS NULL))
  );
  CREATE TABLE schedule_runs (
    timer_id TEXT NOT NULL, due_at TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('starting', 'retry', 'opened', 'succeeded', 'failed', 'unknown', 'skipped')),
    work_id TEXT, result TEXT, problem TEXT, started_at TEXT NOT NULL, finished_at TEXT,
    PRIMARY KEY (timer_id, due_at)
  );
  CREATE TABLE schedule_pending_notifications (key TEXT PRIMARY KEY, payload_json TEXT NOT NULL, created_at TEXT NOT NULL);
`;

export const SCHEDULE_DATABASE: PartitionPluginDatabaseDeclaration = {
  version: 1,
  schema: SCHEDULE_SCHEMA + OVERVIEW_TABLE_SQL,
  read_permission: "storage:private",
  write_permission: "storage:private",
  deletion: { label: { key: "schedule.project-deletion.data" }, order: 65 },
};

import { OVERVIEW_TABLE_SQL, type PartitionPluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

// The tables live here, not beside the code that reads them: the manifest declares this file, and tasks, reminders and operations
// import the manifest, so declaring from them would load the manifest half-made.

/** Conversation tasks and their turns. */
export const SCHEDULE_TASKS_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS schedule_conversation_tasks (
      task_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      instructions TEXT NOT NULL,
      hour INTEGER NOT NULL,
      minute INTEGER NOT NULL,
      notify_important INTEGER NOT NULL CHECK (notify_important IN (0, 1)),
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      unread INTEGER NOT NULL CHECK (unread IN (0, 1)),
      job_id TEXT,
      last_run_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      repeat TEXT NOT NULL DEFAULT 'daily',
      run_at TEXT,
      subject_kind TEXT,
      subject_id TEXT
    );
    CREATE INDEX IF NOT EXISTS schedule_conversation_tasks_enabled_idx
      ON schedule_conversation_tasks(enabled, updated_at);
    CREATE TABLE IF NOT EXISTS schedule_conversation_turns (
      turn_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('user', 'assistant', 'system', 'awaiting-input', 'awaiting-review')),
      runtime_id TEXT,
      session_id TEXT,
      run_id TEXT,
      text TEXT NOT NULL,
      important INTEGER NOT NULL CHECK (important IN (0, 1)),
      why TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (task_id) REFERENCES schedule_conversation_tasks(task_id)
    );
    CREATE INDEX IF NOT EXISTS schedule_conversation_turns_task_idx
      ON schedule_conversation_turns(task_id, created_at);
`;

/** Plugin reminders. */
const SCHEDULE_REMINDERS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS schedule_plugin_reminders (
    id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, installation_id TEXT,
    record_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS schedule_plugin_reminders_owner ON schedule_plugin_reminders(plugin_id, installation_id);
`;

/** Scheduled operations and their occurrences. */
const SCHEDULED_OPERATIONS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS schedule_operations (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL UNIQUE, record_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS schedule_operation_occurrences (
    operation_id TEXT NOT NULL, due_at TEXT NOT NULL, record_json TEXT NOT NULL,
    PRIMARY KEY (operation_id, due_at)
  );
`;

/** What Schedule missed while Molis Work was not running, and the person's decision on each (missed-runs.ts). */
const SCHEDULE_MISSED_RUNS_COLUMNS = `schedule_missed_runs (
    run_id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('task', 'operation', 'reminder')),
    ref TEXT NOT NULL, title TEXT NOT NULL, due_at TEXT NOT NULL, missed_at TEXT NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('run_now', 'skip')), decided_at TEXT NOT NULL
  )`;
const SCHEDULE_MISSED_RUNS_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS ${SCHEDULE_MISSED_RUNS_COLUMNS};`;

/**
 * Scheduled job rows owned by Schedule inside its own WAL partition DB (113-4, s-own-library-decisions-1206 #1):
 * job metadata, recurrence, next_due_at and enabled; no separate wakeup history, authorization or lease columns.
 * The platform derives due entries via `services.due` and wakes Schedule on time via `onDue`.
 */
export const SCHEDULE_JOBS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS schedule_jobs (
    job_id TEXT PRIMARY KEY,
    plugin_id TEXT NOT NULL,
    capability_id TEXT NOT NULL,
    object_ref TEXT NOT NULL,
    title TEXT NOT NULL,
    recurrence_kind TEXT NOT NULL CHECK (recurrence_kind IN ('once', 'interval')),
    interval_ms INTEGER,
    last_wakeup_json TEXT,
    next_due_at TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (plugin_id, capability_id, object_ref)
  );
  CREATE INDEX IF NOT EXISTS schedule_jobs_due_idx
    ON schedule_jobs(enabled, next_due_at);
`;

/**
 * Pending notification intents recorded atomically inside Schedule's own WAL commit (113-4, s-own-library-decisions-1206 #2)
 * and delivered post-commit via `services.notifications.send` only after re-checking authority (`C-09`).
 */
export const SCHEDULE_PENDING_NOTIFICATIONS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS schedule_pending_notifications (
    key TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`;

/**
 * Schedule's own WAL partition library (`databases.partition`, 113-4): conversation tasks and turns, plugin reminders,
 * scheduled operations and occurrences, missed-run records, scheduled job rows, pending notifications, and overview rows.
 */
export const SCHEDULE_DATABASE: PartitionPluginDatabaseDeclaration = {
  version: 1,
  schema: [
    SCHEDULE_TASKS_SCHEMA_SQL,
    SCHEDULE_REMINDERS_SCHEMA_SQL,
    SCHEDULED_OPERATIONS_SCHEMA_SQL,
    SCHEDULE_MISSED_RUNS_SCHEMA_SQL,
    SCHEDULE_JOBS_SCHEMA_SQL,
    SCHEDULE_PENDING_NOTIFICATIONS_SCHEMA_SQL,
    OVERVIEW_TABLE_SQL,
  ].join("\n"),
  read_permission: "storage:private",
  write_permission: "storage:private",
  deletion: { label: { key: "schedule.project-deletion.data" }, order: 65 },
};

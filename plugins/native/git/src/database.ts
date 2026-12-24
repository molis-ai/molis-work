import type { PartitionPluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * What the person is sending to GitHub from here, one row for each place it goes (a thread, a line, a review, the merge). A row says what the
 * page asked for (`asked`), what goes out with the person's own changes to it (`input`), and what is known of it; GitHub's own record is read
 * from GitHub. The plain comments the person is done with. And what they had another plugin fix, one row for each check, thread or comment: the request it
 * was handed over by, and the files that held changes before it began (`before`); how it goes is read from the one who does it. Whether the person's own
 * notes on GitHub are gone by without a press here (`git_note_watch`), and each one that was, so that none is gone by twice.
 */
const SCHEMA = `
  CREATE TABLE git_pull_sends (
    send_id TEXT PRIMARY KEY, version INTEGER NOT NULL, repository TEXT NOT NULL, number INTEGER, kind TEXT NOT NULL, target TEXT NOT NULL,
    action TEXT NOT NULL, asked TEXT NOT NULL, input TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('waiting', 'sending', 'unknown', 'sent')),
    problem TEXT, result TEXT, attempted_at TEXT, lost_at TEXT, moved_at TEXT NOT NULL
  );
  CREATE INDEX git_pull_sends_pull ON git_pull_sends (repository, number);
  CREATE TABLE git_pull_handled (comment_id TEXT PRIMARY KEY);
  CREATE TABLE git_pull_fixes (
    fix_id TEXT PRIMARY KEY, request_id TEXT NOT NULL, repository TEXT NOT NULL, number INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('check', 'thread', 'comment', 'note')), target TEXT NOT NULL,
    head_sha TEXT NOT NULL, executor TEXT NOT NULL, began TEXT NOT NULL, earlier TEXT NOT NULL, started_at TEXT NOT NULL
  );
  CREATE INDEX git_pull_fixes_pull ON git_pull_fixes (repository, number);
  CREATE TABLE git_note_watch (one INTEGER PRIMARY KEY CHECK (one = 1), watch TEXT NOT NULL);
  CREATE TABLE git_pull_notes (comment_id TEXT PRIMARY KEY, repository TEXT NOT NULL, number INTEGER NOT NULL, refused TEXT, told INTEGER NOT NULL CHECK (told IN (0, 1)), taken_at TEXT NOT NULL);
`;

export const GIT_DATABASE: PartitionPluginDatabaseDeclaration = {
  version: 1,
  schema: SCHEMA,
  read_permission: "storage:private",
  write_permission: "storage:private",
  deletion: { label: { key: "git.project-deletion.data" }, order: 66 },
};

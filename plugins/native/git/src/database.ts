import type { PartitionPluginDatabaseDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * What the person is sending to GitHub from here, one row for each place it goes (a thread, a line, a review, the merge). A row says what the
 * page asked for (`asked`), what goes out with the person's own changes to it (`input`), and what is known of it; GitHub's own record is read
 * from GitHub. And the plain comments the person is done with.
 */
const SCHEMA = `
  CREATE TABLE git_pull_sends (
    send_id TEXT PRIMARY KEY, version INTEGER NOT NULL, repository TEXT NOT NULL, number INTEGER, kind TEXT NOT NULL, target TEXT NOT NULL,
    action TEXT NOT NULL, asked TEXT NOT NULL, input TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('waiting', 'sending', 'unknown', 'sent')),
    problem TEXT, result TEXT, attempted_at TEXT, lost_at TEXT, moved_at TEXT NOT NULL
  );
  CREATE INDEX git_pull_sends_pull ON git_pull_sends (repository, number);
  CREATE TABLE git_pull_handled (comment_id TEXT PRIMARY KEY);
`;

export const GIT_DATABASE: PartitionPluginDatabaseDeclaration = {
  version: 1,
  schema: SCHEMA,
  read_permission: "storage:private",
  write_permission: "storage:private",
  deletion: { label: { key: "git.project-deletion.data" }, order: 66 },
};

import { defineErrorCodes } from "../platform/action-errors.js";

/** Why a project directory was refused (specs/shared-sources-and-surfaces §3, §4). */
export const projectDirectoryErrors = defineErrorCodes("projects", {
  /** The folder could not be verified by realpath (it is gone or unreadable), or it has stopped being there. */
  directory_missing: "not_found",
  /** The folder is no longer granted to this project. */
  directory_revoked: "forbidden",
  /** The path is already another folder's row; two rows are never merged. */
  directory_duplicate: "conflict",
  /** The id is not a directory of this project, and no folder has been named for it here (specs/shared-sources-and-surfaces §3). details: source_workspace_id, path. */
  directory_unmapped: "not_found",
  /**
   * The person set the folder to read-only in this project: nothing writes in it and nothing runs in it — no terminal, no Character, no
   * Agent write, no Git stage or commit (batch 113 D-10: each folder of a project is 「只读」 or 「可读写」, the person's switch, kept in the
   * unified permission service). details: workspace_id.
   */
  directory_read_only: "forbidden",
});

/** `directory_read_only` with the same words and details wherever a write or a run in a read-only folder is refused. */
export const directoryReadOnly = (workspaceId: string) =>
  projectDirectoryErrors.directory_read_only("Workspace directory is read-only", { key: "workbench.projects.error.directory-read-only" }, { workspace_id: workspaceId });

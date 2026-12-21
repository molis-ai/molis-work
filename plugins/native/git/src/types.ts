/**
 * Git's own facts (batch 109-2, D6=B): what a repository read answers, the operations a person asks for, what became of them, and the
 * writers' worktrees with what a child's would bring back. They moved here from the contracts with the Host's workspace Git service; the
 * file modes a folder read answers (`GitFileMode`) and a change set's `file_meta` stay in the contracts, which every plugin reads.
 */
import type { GitFileMode } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { WriterIntegrationSource } from "./action-schema.js";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ReviewNotice } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";

export type { GitFileMode };

export type { GitOperation, WorkspaceGitQuery, WriterIntegrationSource } from "./action-schema.js";

export type WorkspaceGitResult =
  | { outcome: "status"; porcelain: string; head_commit: string | null }
  | WorkspaceGitSummary
  | { outcome: "pr-support"; tool: "ready" | "missing" | "unauthenticated" | "unsupported"; host: string | null; message: string;
      /** The exact remote already described in message, present only when it is a local path. */
      local_remote?: { name: string; url: string } }
  | { outcome: "conflict-file"; path: string; text: string; conflicts: number; ours: string; theirs: string; revision: string }
  | { outcome: "diff"; path: readonly string[]; previous_path?: readonly string[]; side: "index" | "worktree";
      before_exists: boolean; after_exists: boolean; before: string; after: string;
      before_mode: GitFileMode | null; after_mode: GitFileMode | null; revision: string }
  /** A folder that is not a repository, not made yet, or where the platform's executor does not run: a calm answer, never an error. */
  | { outcome: "not-a-repository"; message: string; reason?: "directory_not_created" }
  | { outcome: "denied" | "unavailable" | "changed" | "unsupported" | "binary" | "too-large" | "conflict" | "missing" | "error"; message: string };
export interface WorkspaceGitSummary {
  outcome: "summary";
  /** Null on a detached HEAD. */
  branch: string | null;
  head_commit: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  branches: readonly string[];
  remotes: readonly { name: string; url: string }[];
  staged: readonly { path: string; status: string }[];
  /** Files changed but not staged, untracked ones included. */
  unstaged: number;
  conflicted: readonly string[];
  merging: boolean;
  /** What a merge under way brings in, as Git names it. */
  merging_from?: string;
  /** HEAD, branch, upstream and staged content: an operation prepared against it is refused once it moves. */
  revision: string;
}

/** What became of each Git operation in a folder, from its review and what it produced. */
export interface GitOperationRecord {
  operation_id: string;
  review_id: string;
  tool: string;
  /** What the operation does, in Git's words (a key with its arguments), drawn in the viewer's language. */
  summary_text: OwnedTextRef;
  outcome: "pending" | "running" | "succeeded" | "failed" | "denied" | "cancelled" | "unknown";
  /** What the operation produced (a commit, a push, a PR address), in Git's words, when it succeeded and this was recorded. */
  detail_text?: OwnedTextRef;
  /** Why it failed, as the platform recorded it: a code and the words for a person. */
  failure?: ReviewNotice;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
  /** Staging and unstaging: the files it was asked for. */
  paths?: readonly string[];
  /** Staging and unstaging: the fixed version its result was kept as (`git.save-result`). */
  saved_version?: number;
}

export type GitResultOutcome =
  | "succeeded"
  | "failed"
  /** A required approval was refused. */
  | "denied"
  | "cancelled"
  /** Git and the platform disagree about what happened and a person must settle it; folding it into `failed` would hide a partial write. */
  | "reconcile"
  | "conflict";

export interface GitOperationResult {
  workspace_id: string;
  operation_id: string;
  outcome: GitResultOutcome;
  /** The key of Git's sentence for how it ended (`indexResultKey`), which the page draws in the viewer's language; never the sentence. */
  summary: string;
}

export interface GitReviewedResult extends GitOperationResult {
  review: {
    review_id: string;
    action: "stage" | "unstage";
    paths: readonly string[];
    requested_at: string;
    decided_by: string | null;
    decided_at: string | null;
    failure?: ReviewNotice;
    reconciliation?: { actor_id: string; at: string; reason: string };
  };
}

/** A writer's own worktree under the output: its branch, the commit it started from, and where it is. */
export interface WriterWorktree {
  worktree_id: string;
  branch: string;
  base_commit: string;
  /** The worktree's real path, as Git reports it. */
  directory: string;
}
export type WriterFileTarget = "added" | "modified" | "deleted";

export interface PreparedWriterDirectory {
  worktree_id: string;
  branch: string;
  base_commit: string;
  canonical_path: string;
  /**
   * Why this directory in the writers' folder can no longer serve as a writer (its branch was switched, its origin is missing). Such an
   * entry is listed so the person sees it, and is never assigned or integrated.
   */
  problem?: string;
}
export interface WriterIntegrationFile {
  path: readonly string[];
  target: WriterFileTarget;
  selectable: boolean;
  reason?: string;
  revision?: string;
  before_text?: string | null;
  after_text?: string | null;
  before_mode?: GitFileMode | null;
  after_mode?: GitFileMode | null;
  /** The output file's fingerprint as read, so the reviewed write refuses a file that moved since. */
  before_fingerprint?: string | null;
  /** Both sides changed this path since the child started: the base and a three-way merge for a person to finish. */
  conflict?: { base_text: string | null; merged_text: string; clean: boolean; markers: number };
}
export interface WriterIntegrationView {
  /** The output the child's result comes back to. */
  workspace_id: string;
  /** The writer's worktree the child wrote in. */
  worktree_id: string;
  source_path: string;
  target_path: string;
  branch: string;
  base_commit: string;
  files: WriterIntegrationFile[];
}

/** What became of one integration a plugin asked for, from its review (`git.writers.integration.results@1`). */
export interface WriterIntegrationResult {
  operation_id: string;
  review_id: string;
  source: WriterIntegrationSource | null;
  outcome: GitOperationRecord["outcome"];
  /** Each file as the person approved it: its text in the main workspace before, and the text written (null: absent / deleted). */
  files: readonly { path: string; before_text: string | null; after_text: string | null }[];
  /** Why it failed, as the platform recorded it: a code and the words for a person. */
  failure?: ReviewNotice;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
}

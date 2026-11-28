import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionClient } from "@molis-ai/molis-work-contracts/platform/plugin";

// Git's actions as Coding calls them (git-plugin-contract-design §2(d), batch 109-2): by id and version, with the fields Coding reads. A
// writer's worktree, its integration and the repository read belong to Git; Coding's Manifest depends on Git as optional, so every call
// here first asks whether Git answers in this project, and without it a round writes in the main workspace one step after another.

export const GIT_PLUGIN_ID = "io.molis.work.git";

/**
 * The handle Coding calls a Git action by: its id, version and kind, and `workspace:read`, the one permission Coding holds for it. It is
 * not Git's contract: the Host resolves the registered action from the id and version and runs that action's own schema, audience and
 * permission checks.
 */
function consumed<Input, Output>(capability_id: string, version: number, operation: "query" | "operation"): ActionDefinition<Input, Output> {
  return createActionDefinition<Input, Output>(capability_id, operation === "query" ? "query" : "command", { title: capability_id, description: `Git action ${capability_id}, called by Coding`,
    kind: operation, audiences: ["plugin"], subject_kinds: ["workspace"], input_schema: { type: "object" }, permissions: ["workspace:read"] }, version);
}

export const GIT_ACTIONS = {
  inspect: consumed<{ workspace_id: string; kind: "summary" }, GitSummaryRead>("git.inspect", /* @version action.git.inspect */ 1, "query"),
  writersList: consumed<{ workspace_id: string }, WriterDirectory[]>("git.writers.list", /* @version action.git.writers.list */ 1, "query"),
  writersPrepare: consumed<{ workspace_id: string; operation_id: string }, { review_id: string; directory: Omit<WriterDirectory, "canonical_path" | "problem"> }>(
    "git.writers.prepare", /* @version action.git.writers.prepare */ 1, "operation"),
  integrationRead: consumed<WriterIntegrationSource, unknown>("git.writers.integration.read", /* @version action.git.writers.integration.read */ 1, "query"),
  integrationPrepare: consumed<WriterIntegrationSource & { operation_id: string; files: readonly { path: readonly string[]; revision: string; resolution?: string }[] }, { review_id: string }>(
    "git.writers.integration.prepare", /* @version action.git.writers.integration.prepare */ 1, "operation"),
  integrationResults: consumed<{ workspace_id?: string }, readonly WriterIntegrationResult[]>("git.writers.integration.results", /* @version action.git.writers.integration.results */ 1, "query"),
};

/** Whether Git answers this call now (installed, enabled, running): asked before every call, so a project without Git degrades calmly. */
export function gitAnswers(actions: Pick<PluginActionClient, "availability"> | undefined, action: { readonly capability_id: string; readonly version: number }): boolean {
  if (!actions) return false;
  try { return actions.availability({ capability_id: action.capability_id, version: action.version }).available; } catch { return false; }
}

/** The repository summary as Coding reads it; any other answer (not a repository, no access) reads as no repository facts. */
export type GitSummaryRead =
  | { outcome: "summary"; branch: string | null; head_commit: string | null; unstaged: number; staged: readonly unknown[]; conflicted: readonly string[]; merging: boolean }
  | { outcome: "not-a-repository"; message: string }
  | { outcome: "denied" | "unavailable" | "changed" | "unsupported" | "binary" | "too-large" | "conflict" | "missing" | "error"; message: string };

/** A writer's worktree Git made of the output: its branch, the commit it started from, and its real path. */
export interface WriterWorktree {
  worktree_id: string;
  branch: string;
  base_commit: string;
  directory: string;
}
export type WriterFileTarget = "added" | "modified" | "deleted";

/** One directory in the writers' folder; one with a `problem` is shown to the person, never assigned or integrated. */
export interface WriterDirectory {
  worktree_id: string;
  branch: string;
  base_commit: string;
  canonical_path: string;
  problem?: string;
}

/** Which round's result to bring back: a child of a session's round, or (without a child) the worktree the round itself ran in. */
export interface WriterIntegrationSource { session_id: string; run_id: string; subagent_id?: string }

/** What became of one integration Coding asked Git for: its review's outcome and each file as the person approved it. */
export interface WriterIntegrationResult {
  operation_id: string;
  review_id: string;
  source: WriterIntegrationSource | null;
  outcome: "pending" | "running" | "succeeded" | "failed" | "denied" | "cancelled" | "expired" | "unknown";
  files: readonly { path: string; before_text: string | null; after_text: string | null }[];
  failure_reason?: string;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
}

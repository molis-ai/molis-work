import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionDefinition, ActionSchema, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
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
function consumed<Input, Output>(capability_id: string, version: number, operation: "query" | "operation", input_schema: ActionSchema): ActionDefinition<Input, Output> {
  return createActionDefinition<Input, Output>(capability_id, operation === "query" ? "query" : "command", { title: capability_id, description: `Git action ${capability_id}, called by Coding`,
    kind: operation, audiences: ["plugin"], subject_kinds: ["workspace"], input_schema, permissions: ["workspace:read"] }, version);
}

// The fields Coding sends, as schemas its call types are read from (`InferActionInput`); Git's own registered schema is the one that is checked.
const str = { type: "string" } as const;
const workspaceInput = { type: "object", properties: { workspace_id: str }, required: ["workspace_id"], additionalProperties: false } as const;
const summaryInput = { type: "object", properties: { workspace_id: str, kind: { const: "summary" } }, required: ["workspace_id", "kind"], additionalProperties: false } as const;
const writerInput = { type: "object", properties: { workspace_id: str, operation_id: str }, required: ["workspace_id", "operation_id"], additionalProperties: false } as const;
const sourceProperties = { session_id: str, run_id: str, subagent_id: str } as const;
const sourceInput = { type: "object", properties: sourceProperties, required: ["session_id", "run_id"], additionalProperties: false } as const;
const integrationInput = { type: "object", properties: { ...sourceProperties, operation_id: str, files: { type: "array", items: { type: "object",
  properties: { path: { type: "array", items: str }, revision: str, resolution: str }, required: ["path", "revision"], additionalProperties: false } } },
  required: ["session_id", "run_id", "operation_id", "files"], additionalProperties: false } as const;
const resultsInput = { type: "object", properties: { workspace_id: str }, additionalProperties: false } as const;

export const GIT_ACTIONS = {
  inspect: consumed<InferActionInput<typeof summaryInput>, GitSummaryRead>("git.inspect", /* @version action.git.inspect */ 1, "query", summaryInput),
  writersList: consumed<InferActionInput<typeof workspaceInput>, WriterDirectory[]>("git.writers.list", /* @version action.git.writers.list */ 1, "query", workspaceInput),
  writersPrepare: consumed<InferActionInput<typeof writerInput>, { review_id: string; directory: Omit<WriterDirectory, "canonical_path" | "problem"> }>(
    "git.writers.prepare", /* @version action.git.writers.prepare */ 1, "operation", writerInput),
  integrationRead: consumed<InferActionInput<typeof sourceInput>, unknown>("git.writers.integration.read", /* @version action.git.writers.integration.read */ 1, "query", sourceInput),
  integrationPrepare: consumed<InferActionInput<typeof integrationInput>, { review_id: string }>(
    "git.writers.integration.prepare", /* @version action.git.writers.integration.prepare */ 1, "operation", integrationInput),
  integrationResults: consumed<InferActionInput<typeof resultsInput>, readonly WriterIntegrationResult[]>("git.writers.integration.results", /* @version action.git.writers.integration.results */ 1, "query", resultsInput),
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

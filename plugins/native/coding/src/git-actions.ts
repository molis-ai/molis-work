import { type ActionSchema, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginActionClient, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ReviewNotice } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import type { AgentRunCodeIntelligence } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createActionDefinition } from "@molis-ai/molis-work-plugin-sdk";
import { codingActionControl, type CodingBeforeWrite } from "./route-entry.js";

// Git's actions as Coding calls them (git-plugin-contract-design §2(d), batch 109-2): by id and version, with the fields Coding reads. A
// writer's worktree, its integration and the repository read belong to Git; Coding's Manifest depends on Git as optional, so every call
// here first asks whether Git answers in this project, and without it a round writes in the main workspace one step after another.

export const GIT_PLUGIN_ID = "920e5488-c8d1-41dc-a336-5bcfd3581a69";

/**
 * The handle Coding calls a Git action by: its id, version and kind, and `workspace:read`, the one permission Coding holds for it. It is
 * not Git's contract: the Host resolves the registered action from the id and version and runs that action's own schema, audience and
 * permission checks.
 */
const consumed = <O>() => <const S extends ActionSchema>(capability_id: string, operation: "query" | "operation", input_schema: S) =>
  createActionDefinition<InferActionInput<S>, O>(capability_id, operation === "query" ? "query" : "local_write", { title: capability_id, description: `Git action ${capability_id}, called by Coding`,
    kind: operation, audiences: ["plugin"], subject_kinds: ["workspace"], input_schema, permissions: ["workspace:read"] });

// The fields Coding sends, as schemas its call types are read from (`InferActionInput`); Git's own registered schema is the one that is checked.
const str = { type: "string" } as const;
const workspaceInput = { type: "object", properties: { workspace_id: str }, required: ["workspace_id"] } as const;
const summaryInput = { type: "object", properties: { workspace_id: str, kind: { const: "summary" } }, required: ["workspace_id", "kind"] } as const;
const commitsInput = { type: "object", properties: { workspace_id: str, kind: { const: "commits" }, branch: str, since: str, as_of: str }, required: ["workspace_id", "kind"] } as const;
const removeWriterInput = { type: "object", properties: { workspace_id: str, worktree_id: str, operation_id: str }, required: ["workspace_id", "worktree_id", "operation_id"] } as const;
const writerInput = { type: "object", properties: { workspace_id: str, operation_id: str }, required: ["workspace_id", "operation_id"] } as const;
const sourceProperties = { session_id: str, run_id: str, subagent_id: str } as const;
/** Which round's result to bring back: a child of a session's round, or (without a child) the worktree the round itself ran in. */
const sourceInput = { type: "object", properties: sourceProperties, required: ["session_id", "run_id"] } as const;
export type WriterIntegrationSource = InferActionInput<typeof sourceInput>;
const integrationInput = { type: "object", properties: { ...sourceProperties, operation_id: str, files: { type: "array", items: { type: "object",
  properties: { path: { type: "array", items: str }, revision: str, resolution: str }, required: ["path", "revision"] } } },
  required: ["session_id", "run_id", "operation_id", "files"] } as const;
const resultsInput = { type: "object", properties: { workspace_id: str } } as const;

export const GIT_ACTIONS = {
  inspect: consumed<GitSummaryRead>()("git.inspect", "query", summaryInput),
  commits: consumed<GitCommitsRead>()("git.inspect", "query", commitsInput),
  writersList: consumed<WriterDirectory[]>()("git.writers.list", "query", workspaceInput),
  writersRemoved: consumed<string[]>()("git.writers.removed", "query", workspaceInput),
  writersRemove: consumed<{ review_id: string }>()("git.writers.remove", "operation", removeWriterInput),
  writersPrepare: consumed<{ review_id: string; directory: Omit<WriterDirectory, "canonical_path" | "problem"> }>()(
    "git.writers.prepare", "operation", writerInput),
  integrationRead: consumed<unknown>()("git.writers.integration.read", "query", sourceInput),
  integrationPrepare: consumed<{ review_id: string }>()(
    "git.writers.integration.prepare", "operation", integrationInput),
  integrationResults: consumed<readonly WriterIntegrationResult[]>()("git.writers.integration.results", "query", resultsInput),
};

/** Whether Git answers this call now (installed, enabled, running): asked before every call, so a project without Git degrades calmly. */
export function gitAnswers(actions: Pick<PluginActionClient, "availability"> | undefined, action: { readonly capability_id: string }): boolean {
  if (!actions) return false;
  try { return actions.availability({ capability_id: action.capability_id }).available; } catch { return false; }
}

/** What the round's folder, or its worktree's branch, is at, and what it gained since an earlier commit; any other answer says nothing of either. */
export type GitCommitsRead =
  | { outcome: "commits"; branch: string | null; head_commit: string | null; gained?: { count: number; commits: readonly { commit: string; subject: string }[] } }
  | { outcome: "not-a-repository" | "denied" | "error"; message: string };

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

/** What became of one integration Coding asked Git for: its review's outcome and each file as the person approved it. */
export interface WriterIntegrationResult {
  operation_id: string;
  review_id: string;
  source: WriterIntegrationSource | null;
  outcome: "pending" | "running" | "succeeded" | "failed" | "denied" | "cancelled" | "unknown";
  files: readonly { path: string; before_text: string | null; after_text: string | null }[];
  failure?: ReviewNotice;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
}

// Merged from environment-prep.ts
type ActionsPort = NonNullable<NonNullable<PluginStartContext["services"]>["actions"]>;
type ControlArg = ReturnType<typeof codingActionControl>;

async function inspectGitSummary(
  actions: ActionsPort,
  workspaceId: string,
  control: ControlArg,
): Promise<{ isGitRepo: boolean; branch: string | null; headCommit: string | null; dirtyCount: number; conflictedCount: number; merging: boolean } | null> {
  // Without Git the folder reads as no repository: the environment is still checked, with no branch and no worktrees.
  const notRepository = { isGitRepo: false, branch: null, headCommit: null, dirtyCount: 0, conflictedCount: 0, merging: false };
  if (!gitAnswers(actions, GIT_ACTIONS.inspect)) return notRepository;
  const git = await actions.invoke(GIT_ACTIONS.inspect, { workspace_id: workspaceId, kind: "summary" }, control);
  if (git.outcome === "summary") {
    return {
      isGitRepo: true,
      branch: git.branch,
      headCommit: git.head_commit,
      dirtyCount: git.unstaged + git.staged.length + git.conflicted.length,
      conflictedCount: git.conflicted.length,
      merging: Boolean(git.merging),
    };
  }
  if (git.outcome !== "not-a-repository") return null;
  return notRepository;
}

export async function inspectCodingEnvironment(
  context: PluginStartContext,
  workspaceId: string,
  canonicalPath: string,
  hasActiveSessionRuns: boolean,
  beforeWrite: CodingBeforeWrite,
): Promise<CodingEnvironmentReadiness | null> {
  const actions = context.services?.actions;
  if (!actions || !workspaceId) return null;
  const control = codingActionControl(beforeWrite);
  const identity = { workspace_id: workspaceId, canonical_path: canonicalPath, checked_at: new Date().toISOString() };
  const unavailable = (): CodingEnvironmentReadiness => ({ ...identity, status: "unavailable" });
  try {
    const [gitInfo, intelligence] = await Promise.all([
      inspectGitSummary(actions, workspaceId, control),
      actions.invoke(workspaceReadActions.readiness, { workspace_id: workspaceId }, control),
    ]);
    if (!gitInfo) return unavailable();

    // A non-repository, a repository with no first commit, or a project without Git cannot have writers' worktrees.
    const listed = gitInfo.isGitRepo && gitInfo.headCommit && gitAnswers(actions, GIT_ACTIONS.writersList)
      ? await actions.invoke(GIT_ACTIONS.writersList, { workspace_id: workspaceId }, control) : [];
    const problemCount = listed.filter(item => Boolean(item.problem)).length;
    const cleanupCount = hasActiveSessionRuns ? 0 : listed.length;
    const worktrees = { active: listed.length, problem_count: problemCount, cleanup_count: cleanupCount };

    const hasAttention = gitInfo.conflictedCount > 0
      || gitInfo.merging
      || intelligence.languages.some(row => row.state === "missing")
      || worktrees.problem_count > 0;

    return {
      ...identity,
      status: hasAttention ? "attention" : "ready",
      branch: gitInfo.branch,
      head_commit: gitInfo.headCommit,
      dirty_count: gitInfo.dirtyCount,
      git_conflicted_count: gitInfo.conflictedCount,
      git_merging: gitInfo.merging,
      is_git_repo: gitInfo.isGitRepo,
      languages: intelligence.languages,
      worktrees,
    };
  } catch {
    return unavailable();
  } finally {
    beforeWrite.signal?.throwIfAborted(); beforeWrite.assert_current();
  }
}

// Merged from environment-state.ts
/** One current inspection, shared by the route and its UI; unread facts are never zero-valued facts. */
interface EnvironmentIdentity {
  readonly workspace_id: string;
  readonly canonical_path?: string;
  readonly checked_at: string;
}

export interface CodingEnvironmentFacts extends EnvironmentIdentity {
  readonly status: "ready" | "attention";
  readonly branch: string | null;
  readonly head_commit: string | null;
  readonly dirty_count: number;
  readonly git_conflicted_count: number;
  readonly git_merging: boolean;
  readonly is_git_repo: boolean;
  readonly languages: AgentRunCodeIntelligence["languages"];
  readonly worktrees: { readonly active: number; readonly problem_count: number; readonly cleanup_count: number };
}

export type CodingEnvironmentReadiness = CodingEnvironmentFacts | (EnvironmentIdentity & { readonly status: "unavailable" });

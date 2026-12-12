import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { GIT_ACTIONS, gitAnswers } from "./git-actions.js";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { CodingBeforeWrite } from "./route-entry.js";
import { codingActionControl } from "./route-entry.js";
import type { CodingEnvironmentReadiness } from "./environment-state.js";
export type { CodingEnvironmentReadiness } from "./environment-state.js";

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

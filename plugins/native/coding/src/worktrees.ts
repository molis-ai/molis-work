import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codingActionControl, type CodingBeforeWrite } from "./route-entry.js";
import { rethrowIfCancelledOrDenied } from "./errors.js";
import { GIT_ACTIONS, gitAnswers } from "./git-actions.js";

/** The session's settings without a worktree Git has removed since. Git's receipt survives page closure; a failed or unavailable read keeps the choice. */
export async function withoutRemovedWorktree<T extends { workspace_id: string; worktree?: { worktree_id: string } }>(
  context: PluginStartContext, configuration: T, beforeWrite: CodingBeforeWrite): Promise<T> {
  if (!configuration.workspace_id || !configuration.worktree || !gitAnswers(context.services?.actions, GIT_ACTIONS.worktreesRemoved)) return configuration;
  try {
    const removed = await context.services!.actions!.invoke(GIT_ACTIONS.worktreesRemoved, { workspace_id: configuration.workspace_id }, codingActionControl(beforeWrite));
    if (!removed.includes(configuration.worktree.worktree_id)) return configuration;
    const next = { ...configuration };
    delete next.worktree;
    return next;
  } catch (error) { rethrowIfCancelledOrDenied(error); return configuration; }
}

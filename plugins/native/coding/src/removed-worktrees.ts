import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codingActionControl, type CodingBeforeWrite } from "./route-entry.js";
import { rethrowIfCancelledOrDenied } from "./errors.js";
import { GIT_ACTIONS, gitAnswers } from "./git-actions.js";

/** The authoritative Git receipt survives page closure. Failed or unavailable reads preserve every binding. */
export async function withoutRemovedWriters<T extends { workspace_id: string; worktree?: { worktree_id: string }; writer_assignments?: readonly { worktree_id: string }[] }>(
  context: PluginStartContext, configuration: T, beforeWrite: CodingBeforeWrite): Promise<T> {
  if (!configuration.workspace_id || !gitAnswers(context.services?.actions, GIT_ACTIONS.writersRemoved)) return configuration;
  try {
    const removed = await context.services!.actions!.invoke(GIT_ACTIONS.writersRemoved, { workspace_id: configuration.workspace_id }, codingActionControl(beforeWrite));
    const next = { ...configuration };
    if (next.worktree && removed.includes(next.worktree.worktree_id)) delete next.worktree;
    if (next.writer_assignments) next.writer_assignments = next.writer_assignments.filter(row => !removed.includes(row.worktree_id));
    return next;
  } catch (error) { rethrowIfCancelledOrDenied(error); return configuration; }
}

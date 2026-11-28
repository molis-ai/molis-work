import { defineErrorCodes } from "@molis-ai/molis-work-plugin-sdk";

/** What Git refuses because the request does not fit the current state: the person reads the message and corrects the request (400). */
export const gitErrors = defineErrorCodes("git", {
  invalid: "invalid",
  /** The folder the call names is no longer the project's (or its folder no longer matches). */
  workspace_unavailable: "unavailable",
  /** The project's output folder is not made yet, or is no repository: there is nothing to stage or commit in. */
  not_a_repository: "invalid",
});

/** A writer's worktree (moved from the Host's `workspace_git.worktree.*`, batch 109-2). */
export const gitWorktreeErrors = defineErrorCodes("git.worktree", {
  unavailable: "invalid",
  not_a_repository: "invalid",
  failed: "invalid",
  not_owned: "invalid",
  dirty: "invalid",
});

/** Bringing a child's result back (moved from the Host's `workspace_git.writer.*`, batch 109-2). */
export const gitWriterErrors = defineErrorCodes("git.writer", {
  /** The output, or the child's worktree, is not (or no longer) what it was for this project. */
  workspace_unavailable: "invalid",
  /** The repository or its authorization changed after the preview a person is reviewing. */
  changed: "conflict",
});

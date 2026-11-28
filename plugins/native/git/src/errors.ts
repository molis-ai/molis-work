import { defineErrorCodes } from "@molis-ai/molis-work-plugin-sdk";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { gitSays } from "./review-text.js";

/** What Git refuses because the request does not fit the current state: the person reads the message and corrects the request (400). */
export const gitErrors = defineErrorCodes("git", {
  invalid: "invalid",
  /** The folder the call names is no longer the project's (or its folder no longer matches). */
  workspace_unavailable: "unavailable",
  /** The project's output folder is not made yet, or is no repository: there is nothing to stage or commit in. */
  not_a_repository: "invalid",
  /** The repository (or a file in it) moved after it was read or reviewed: the person reads it again. */
  changed: "conflict",
});

/**
 * A refusal in Git's own words: the code says what kind it is, the message is Git's sentence in the current language (the Host passes a
 * sentence in the reader's language on as it is), and `details.text` keeps the sentence's key, the same in every language.
 */
export function gitRefusal(key: string, args?: TextArgs, raise: typeof gitErrors.invalid = gitErrors.invalid) {
  return raise(gitSays(key, args), { text: key, ...(args ? { args } : {}) });
}
/** The repository moved since it was read or reviewed (`git.changed`), in Git's words. */
export const gitChanged = (key: string, args?: TextArgs) => gitRefusal(key, args, gitErrors.changed);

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

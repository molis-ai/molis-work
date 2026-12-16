import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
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
  /** The program answered with a non-zero exit; what it printed stays with the plugin (`runFailure` in vcs.ts), never in the error's details. */
  run_failed: "upstream",
  /** A repository read that cannot be shown as asked (binary, too large, changed while read); its read answers `details.outcome`. */
  read_failed: "invalid",
});

/**
 * A refusal in Git's own words: the code says what kind it is, the message is Git's sentence in the current language (the Host passes a
 * sentence in the reader's language on as it is), and `details.text` keeps the sentence's key, the same in every language.
 */
export function gitRefusal(key: string, args?: TextArgs, raise: typeof gitErrors.invalid = gitErrors.invalid, fallback?: string) {
  const said = gitSays(key, args);
  return raise(said === key && fallback ? fallback : said, undefined, { text: key, ...(args ? { args } : {}) });
}
/** The repository moved since it was read or reviewed (`git.changed`), in Git's words. */
export const gitChanged = (key: string, args?: TextArgs, fallback?: string) => gitRefusal(key, args, gitErrors.changed, fallback);
/** A platform refusal (`actions.connection_required`, `actions.input_invalid`) raised by Git, in Git's words, with the sentence's key in `details.text`. */
export const gitPlatformRefusal = (code: "actions.connection_required" | "actions.input_invalid", key: string) => new ActionError(code, gitSays(key), { details: { text: key } });

/** A writer's worktree (moved from the Host's `workspace_git.worktree.*`, batch 109-2). */
export const gitWorktreeErrors = defineErrorCodes("git.worktree", {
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
  /** The source session is another project's, or another plugin's or installation's than the one asking. */
  session_foreign: "forbidden",
  /** The source has nothing to bring back: its run is not in the session, or did not run in a worktree of its own. */
  source_missing: "not_found",
  /** The source has not settled: the run (or the parent of a child), a later run or a child still runs or awaits reconciling. */
  unsettled: "conflict",
});

/**
 * The platform's `source_run` refusals (`vcs.source_*`, the same checks for reading a source's place and for a review that names one) in
 * Git's words as `git.writer.*`; anything else is passed on as it is.
 */
export function writerSourceRefusal(error: unknown, source: { readonly subagent_id?: string }): unknown {
  const failure = (error && typeof error === "object" ? error : {}) as { code?: unknown; details?: { reason?: unknown } };
  const code = failure.code, reason = failure.details?.reason;
  if (code === "vcs.source_foreign") return gitRefusal(reason === "project" ? "git.error.writer.foreign-project" : "git.error.writer.foreign-installation", undefined, gitWriterErrors.session_foreign);
  if (code === "vcs.source_missing") return gitRefusal(reason === "run" ? "git.error.writer.run-missing" : "git.error.writer.not-worktree", undefined, gitWriterErrors.source_missing);
  // The run's folder is gone, or is not a worktree of this output (the platform's place checks, Git's own registry): nothing to bring back.
  if (code === "vcs.directory_denied" || code === "vcs.parent_repository" || code === "git.worktree.not_owned") {
    return gitRefusal("git.error.writer.worktree-unavailable", undefined, gitWriterErrors.workspace_unavailable);
  }
  if (code === "vcs.source_unsettled") return gitRefusal(reason === "recovery" ? "git.error.writer.recovery" : source.subagent_id === undefined ? "git.error.writer.running" : "git.error.writer.child-running",
    undefined, gitWriterErrors.unsettled);
  return error;
}

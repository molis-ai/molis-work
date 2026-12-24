import { ActionError, type ActionErrorText, pluginMayNameTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OwnedTextRef, TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { defineErrorCodes } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * Git's own words on a review card or in a record: a key in Git's language files with its arguments, drawn in the person's language. A text
 * argument (a path, a remote's addresses) is data and is cut to what a reference holds.
 */
const GIT_TEXT_OWNER = "920e5488-c8d1-41dc-a336-5bcfd3581a69";

export const gitText = (key: string, args?: TextArgs): OwnedTextRef => {
  const list = args ? textArgs(args) : [];
  return { owner: GIT_TEXT_OWNER, key, ...(list.length ? { args: list } : {}) };
};

/** A sentence for a read result in the current language, or its key outside a reader's language scope. */
export const gitSays = (key: string, args?: TextArgs): string => tryUiText(key, args) ?? key;

/**
 * The key of Git's sentence for how a stage or unstage review ended. A result carries it as its `summary`; the page draws the sentence from the
 * result's own outcome, action and reconciliation, so a result saved earlier reads the same way, in the viewer's language.
 */
export function indexResultKey(outcome: string, action: "stage" | "unstage", reconciled: boolean): string {
  switch (outcome) {
    case "succeeded": return action === "stage" ? "git.result.summary.staged" : "git.result.summary.unstaged";
    case "denied": return "git.result.summary.denied";
    case "cancelled": return "git.result.summary.cancelled";
    default: return reconciled ? "git.result.summary.reconciled" : "git.result.summary.failed";
  }
}

/** What Git refuses because the request does not fit the current state. */
export const gitErrors = defineErrorCodes("git", {
  invalid: "invalid",
  /** The folder the call names is no longer the project's (or its folder no longer matches). */
  workspace_unavailable: "unavailable",
  /** The project's output folder is not made yet, or is no repository: there is nothing to stage or commit in. */
  not_a_repository: "invalid",
  /** Reading pull requests takes an account the person chose for Git, and there is none. */
  account_required: "unavailable",
  /** The repository (or a file in it) moved after it was read or reviewed: the person reads it again. */
  changed: "conflict",
  /** The program answered with a non-zero exit; what it printed stays with the plugin (`runFailure` in vcs.ts), never in the error's details. */
  run_failed: "upstream",
  /** A repository read that cannot be shown as asked (binary, too large, changed while read); its read answers `details.outcome`. */
  read_failed: "invalid",
});

/** Git's callers also receive the key and arguments in the action's original details. */
export function gitRefusal(message: string, text: ActionErrorText, raise: typeof gitErrors.invalid = gitErrors.invalid) {
  return raise(message, text, { text: text.key, ...(text.args ? { args: text.args } : {}) });
}
export const gitChanged = (message: string, text: ActionErrorText) => gitRefusal(message, text, gitErrors.changed);

export const vcsUnavailable = () => new ActionError("actions.unavailable", "Git execution service is unavailable",
  { text_key: "common.error.unavailable", details: { text: "git.error.vcs-unconnected" } });

/** A read can return a reason for display or a later refusal. Keep the original key and arguments until then. */
export interface GitReadText {
  readonly text_key: string;
  readonly text_args?: ActionErrorText["args"];
}

export function gitFailureText(error: unknown, fallback: string): GitReadText {
  return error instanceof ActionError && error.text_key && pluginMayNameTextKey(error.text_key, "git")
    ? { text_key: error.text_key, text_args: error.text_args } : { text_key: fallback };
}

/** Git's own words in a refusal, to keep beside a record that is read later; `null` when they are somebody else's. */
export function ownFailure(error: unknown): OwnedTextRef | null {
  if (!(error instanceof ActionError) || !error.text_key || !pluginMayNameTextKey(error.text_key, "git") || !error.text_key.startsWith("git.")) return null;
  return { owner: GIT_TEXT_OWNER, key: error.text_key, ...(error.text_args ? { args: textArgs(error.text_args) } : {}) };
}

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
  if (code === "vcs.source_foreign") return gitRefusal("Source session belongs to another project or installation",
    { key: reason === "project" ? "git.error.writer.foreign-project" : "git.error.writer.foreign-installation" }, gitWriterErrors.session_foreign);
  if (code === "vcs.source_missing") return gitRefusal("Source run or its worktree is missing",
    { key: reason === "run" ? "git.error.writer.run-missing" : "git.error.writer.not-worktree" }, gitWriterErrors.source_missing);
  // The run's folder is gone, or is not a worktree of this output (the platform's place checks, Git's own registry): nothing to bring back.
  if (code === "vcs.directory_denied" || code === "vcs.parent_repository" || code === "git.worktree.not_owned") {
    return gitRefusal("Source worktree is unavailable", { key: "git.error.writer.worktree-unavailable" }, gitWriterErrors.workspace_unavailable);
  }
  if (code === "vcs.source_unsettled") return gitRefusal("Source run is still active or needs reconciliation",
    { key: reason === "recovery" ? "git.error.writer.recovery" : source.subagent_id === undefined ? "git.error.writer.running" : "git.error.writer.child-running" }, gitWriterErrors.unsettled);
  return error;
}

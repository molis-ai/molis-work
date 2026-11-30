import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * The codes of the platform's restricted version-control executor (`services.vcs`, S-git-plugin-command-scope). The Host's exits turn each
 * into the reader's language by its kind (`common.error.*`); `vcs.uncertain` reads as "the outcome is not known yet".
 */
export const vcsErrors = defineErrorCodes("vcs", {
  /** The installation is not one the executor serves now: not the Host's own build, stopped, or no longer holding `vcs:run`. */
  not_given: "forbidden",
  /** Called outside the call it must be bound to: reading outside a running action, writing outside a review's execution. */
  call_unbound: "forbidden",
  program_not_allowed: "invalid",
  subcommand_not_allowed: "invalid",
  /** An option outside the allow-list of this subcommand and mode, including an abbreviation of an allowed one. */
  option_not_allowed: "invalid",
  /** An option no subcommand may take (`--output`, `--upload-pack`, `--show-token`, …). */
  option_refused: "forbidden",
  value_invalid: "invalid",
  ref_invalid: "invalid",
  path_invalid: "invalid",
  stdin_invalid: "invalid",
  format_refused: "forbidden",
  remote_refused: "forbidden",
  config_refused: "forbidden",
  index_info_invalid: "invalid",
  args_too_large: "too_large",
  /** The directory is not one this call may run in: not the project's, not verified, not the output for writing, outside the derived area. */
  directory_denied: "forbidden",
  /** The directory's repository is another one: a parent repository found upward, or a `.git` pointer elsewhere. */
  parent_repository: "forbidden",
  not_a_repository: "unavailable",
  unavailable: "unavailable",
  scratch_invalid: "invalid",
  index_changed: "conflict",
  index_locked: "conflict",
  outside_review: "forbidden",
  fingerprint_mismatch: "conflict",
  link_refused: "forbidden",
  file_invalid: "invalid",
  output_too_large: "too_large",
  timeout: "timeout",
  cancelled: "cancelled",
  /** A write may have happened: the caller reconciles before trying again. */
  uncertain: "internal",
  /**
   * A `source_run` whose session is not the calling installation's: another project's (`details.reason: "project"`), or another plugin's or
   * installation's (`"installation"`). Shared with the reviews service's `source_run` checks (`plugin-reviews-service.ts`).
   */
  source_foreign: "forbidden",
  /** A `source_run` with nothing to take: the run is not in the session (`"run"`), or did not run in a worktree of its own (`"worktree"`). */
  source_missing: "not_found",
  /** A `source_run` that has not settled: the run, a later run of the session or a child still runs or awaits reconciling. */
  source_unsettled: "conflict",
});

export type VcsErrorCode = `vcs.${keyof typeof vcsErrors & string}`;

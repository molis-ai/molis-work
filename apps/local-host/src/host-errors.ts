import { defineErrorCodes } from "@molis-ai/molis-work-plugin-sdk";

/**
 * The Host's own error codes, every one `host.<reason>`: what the composition root, its HTTP edges and its project hosting raise
 * themselves, outside any one plugin. The kind is the sort of failure, and every edge turns it into the status (SDK `actionHttpStatus`).
 */
export const hostErrors = defineErrorCodes("host", {
  closed: "invalid",
  setting_conflict: "conflict",
  setting_invalid: "invalid",
  /** The caller's close deadline elapsed; the underlying resource cleanup and Home ownership continue. */
  close_timeout: "timeout",
  project_invalid: "invalid",
  /** The process that runs the Agent runtime finds no way in it to remove a deleted project's conversations: the step stays pending. */
  project_conversations_unremovable: "unavailable",
  /** Closing the home page's notice that an interrupted upgrade finished needs the round it is about (upgrade-continuity U3 §3). */
  upgrade_notice_invalid: "invalid",
  project_identity_conflict: "invalid",
  project_closing: "invalid",
  /**
   * A request to the local web host failed its Host, Origin or control-token check. One code for every one of those checks, so the answer
   * never says which check failed (docs/system/SECURITY-INVARIANTS.md S-02, S-03, S-05).
   */
  request_refused: "forbidden",
  /** A `project://` reference that cannot be opened: it is not a safe relative path inside the project, or not a text file the Host may read. */
  project_reference_invalid: "invalid",
  /** The workspace or the file a `project://` reference names is not there. */
  project_reference_not_found: "not_found",
  /** The file a `project://` reference names is over the size the Host opens. */
  project_reference_too_large: "too_large",
  /**
   * The action gateway refused a plugin's call (S-15): it carries no caller the Host issued, or one that was withdrawn (the
   * installation stopped, was disabled, uninstalled or revoked, its project closed, the Host restarted).
   */
  plugin_caller_invalid: "forbidden",
  /** The caller the Host issued belongs to another person, project or installation than the call. */
  plugin_caller_mismatch: "forbidden",
  catalog_unavailable: "invalid",
  workspace_unavailable: "invalid",
  /** The project has no linked folder with this id: unlinked already, or never this project's. */
  workspace_not_found: "not_found",
  /** A part of a request path that is not valid percent-encoding: the caller's mistake, never a Host fault. */
  request_path_invalid: "invalid",
  /** A service this composition starts on first use was not supplied: the caller learns which piece is missing (BL-221). */
  /** The project connection catalog was not composed; nothing can be refreshed through it (BL-221). */
  project_connection_unavailable: "unavailable",
  /** The project selection is committed; a related Runtime switch still needs reconciliation. */
  project_plugins_refresh_failed: "unavailable",
  /** The Agent runtime was never started, so its write checkers cannot be read (BL-221). */
  agent_runtime_unavailable: "unavailable",
  /** The runtime's inference client was not composed (BL-221). */
  inference_unavailable: "unavailable",
});

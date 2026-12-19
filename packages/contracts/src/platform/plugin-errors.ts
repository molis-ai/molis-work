import { defineErrorCodes } from "./action-errors.js";

/** Current Runtime and authoring refusals; the transport classification remains the prior default 400. */
export const pluginErrors = /* @__PURE__ */ defineErrorCodes("plugin", {
  capability_denied: "invalid",
  consent_required: "invalid",
  consent_unknown: "not_found",
  contribution_unredeemed: "invalid",
  declaration_invalid: "invalid",
  definition_conflict: "invalid",
  definition_missing: "invalid",
  entrypoint_missing: "invalid",
  event_type_missing: "invalid",
  event_type_undeclared: "invalid",
  executor_failed: "invalid",
  /** A package that cannot be exported (`details.reason`: `host_build`, `not_content_package`, `package_missing`; capability-pack §4.9). */
  export_unavailable: "not_found",
  grant_denied: "invalid",
  home_scope_unavailable: "invalid",
  id_namespace_conflict: "invalid",
  in_process_denied: "invalid",
  install_replaced: "invalid",
  integration_declaration_conflict: "invalid",
  integration_unavailable: "unavailable",
  manifest_invalid: "invalid",
  package_invalid: "invalid",
  /** The package an installation names is not in the package store: no bundle, or no entry file (BL-915). Not the same as one there and not valid. */
  package_missing: "not_found",
  /**
   * The release that preinstalled a package no longer ships it and the Home never kept one of that UUID (129-6 ②): the plugin does not
   * run; its installation and data stay until the person uninstalls it, and a later release shipping it again brings it back.
   */
  package_withdrawn: "unavailable",
  permission_invalid: "invalid",
  preview_unknown: "not_found",
  quarantined: "invalid",
  rule_key_reserved: "invalid",
  scene_not_declared: "forbidden",
  state_invalid: "invalid",
  /** An in-process stop hook still pending when the Host stopped waiting (BL-367); a local diagnostic, never a lifecycle failure. */
  stop_timeout: "timeout",
  storage_denied: "invalid",
  storage_input_invalid: "invalid",
  /** An uninstall stopped the installation and wrote its tombstone but did not finish the Host's cleanup (BL-915): kept on the row, listed, retried with the first data choice; nothing installs, enables or upgrades over it. */
  uninstall_cleanup_pending: "unavailable",
  upgrade_required: "invalid",
});

/**
 * One reason a declaration was refused, pointing at the Skill and the package file when there is one, e.g.
 * `{ skill_id: "meeting-notes", path: "skills/meeting-notes/SKILL.md", reason: "包里找不到" }`. A `plugin.declaration_invalid` from the
 * Manifest or package checks carries all of them as `details.problems`, in the order found; the page lists them as they are.
 */
export interface PluginDeclarationProblem {
  skill_id?: string;
  path?: string;
  reason: string;
}

import { defineErrorCodes } from "./action-errors.js";
import type { TextArgs } from "./ui-text.js";

/** Current Runtime and authoring refusals. Each kind says what the reason names: a denied grant or capability is forbidden (403), two claims on one id or definition conflict (409), an absent package or preview is not found (404), a scope or package that cannot run now is unavailable (503); the rest are the caller's or author's mistake (400). */
export const pluginErrors = /* @__PURE__ */ defineErrorCodes("plugin", {
  capability_denied: "forbidden",
  consent_required: "invalid",
  consent_unknown: "not_found",
  contribution_unredeemed: "invalid",
  declaration_invalid: "invalid",
  definition_conflict: "conflict",
  definition_missing: "invalid",
  entrypoint_missing: "invalid",
  event_type_missing: "invalid",
  event_type_undeclared: "invalid",
  executor_failed: "invalid",
  /** A package that cannot be exported (`details.reason`: `not_content_package`, `package_missing`; capability-pack §4.9). */
  export_unavailable: "not_found",
  grant_denied: "forbidden",
  home_scope_unavailable: "unavailable",
  id_namespace_conflict: "conflict",
  in_process_denied: "forbidden",
  install_replaced: "invalid",
  integration_declaration_conflict: "conflict",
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
  storage_denied: "forbidden",
  storage_input_invalid: "invalid",
  /** An uninstall stopped the installation and wrote its tombstone but did not finish the Host's cleanup (BL-915): kept on the row, listed, retried with the first data choice; nothing installs, enables or upgrades over it. */
  uninstall_cleanup_pending: "unavailable",
  upgrade_required: "invalid",
});

/**
 * One reason a declaration was refused, pointing at the Skill and the package file when there is one, e.g.
 * `{ skill_id: "meeting-notes", path: "skills/meeting-notes/SKILL.md", reason: "Missing in package" }`. A `plugin.declaration_invalid`
 * from the Manifest or package checks carries all of them as `details.problems`, in the order found; `reason` is the English developer
 * message, while optional `code` / `text_key` / `text_args` let author UIs render a localized sentence across all 3 languages.
 */
export interface PluginDeclarationProblem {
  skill_id?: string;
  path?: string;
  code?: string;
  text_key?: string;
  text_args?: TextArgs;
  reason: string;
}

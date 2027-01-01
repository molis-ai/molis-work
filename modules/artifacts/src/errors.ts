import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

// Keep the current HTTP classification while removing the Host-selected error factory (W3-02-I1).
export const artifactErrors = defineErrorCodes("artifacts.artifact", {
  board_mismatch: "invalid",
  content_invalid: "invalid",
  digest_invalid: "invalid",
  hash_mismatch: "invalid",
  input_invalid: "invalid",
  metadata_invalid: "invalid",
  not_found: "invalid",
  not_owner: "invalid",
  origin_invalid: "invalid",
  owner_invalid: "invalid",
  payload_invalid: "invalid",
  producer_mismatch: "invalid",
  scope_invalid: "invalid",
  supersession_invalid: "invalid",
  supersession_missing: "invalid",
  type_undeclared: "invalid",
  version_conflict: "invalid",
  version_not_increasing: "invalid",
});

/**
 * The Artifacts plugin's own error codes (the plugin-facing client's are `pluginArtifactErrors`), every one `artifacts.<reason>`.
 * The Host's edge turns the kind into HTTP status (SDK `actionHttpStatus`). Document import codes live next to the import (`documentErrors`).
 */
export const artifactsErrors = defineErrorCodes("artifacts", {
  /** A 成果 route names a version that is not a positive integer, or an id that does not decode. */
  reference_invalid: "invalid",
  /** The version a route names is not in this project. */
  version_not_found: "not_found",
  /** The version has no file to hand back. */
  file_missing: "not_found",
  /** The version cannot be continued in the plugin the person chose. */
  continue_unavailable: "invalid",
  /** A `project://` reference needs the project's workspace, and the project has none the Host can confirm. */
  workspace_unconfirmed: "conflict",
  /** An import to be taken back was replaced by a newer version or is used by now. */
  import_changed: "conflict",
  /** A plugin's own links to versions could not be read: whether it uses one is not known. */
  links_unread: "unavailable",
});

/** What the plugin-facing artifact client refuses with; every one `artifacts.<reason>`, and the Host's edge turns the kind into the status. */
export const pluginArtifactErrors = defineErrorCodes("artifacts", {
  /** The installation or actor may not use this artifact client. */
  plugin_denied: "forbidden",
  /** The declared artifact type/schema or exchange identity does not match. */
  plugin_incompatible: "invalid",
});

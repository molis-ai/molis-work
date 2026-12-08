import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

export const studioErrors = defineErrorCodes("plugin_builder", {
  /** C-03: a file, link or import leaves the draft's real directory. */
  build_path_escape: "invalid",
  /** The draft changed while it was being copied (a file or folder went away); building again reads it afresh. */
  build_draft_changed: "conflict",
  /** A file in the draft could not be read (permissions and the like); named inside the draft, never by an absolute path. */
  build_draft_unreadable: "invalid",
  draft_missing: "not_found",
  /** There is no build to package yet, or it has no Manifest or no plugin entry: build the draft first. */
  package_unbuilt: "not_found",
  /** A build replaced the one being packaged; packaging again reads the new one. */
  package_changed: "conflict",
  /** The Home's Agent service is not running in this Host (a forwarding CLI, a Host without a Home). */
  agent_unavailable: "unavailable",
  /** The Home's ExtensionHost, and with it the sandbox, is not available in this Host. */
  sandbox_unavailable: "unavailable",
  /** Only the person answers a question the builder stopped on. */
  answer_person_only: "forbidden",
  /** A control the builder's round cannot take as written. */
  control_invalid: "invalid",
});

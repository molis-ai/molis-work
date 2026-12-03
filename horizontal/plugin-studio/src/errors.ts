import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

export const studioErrors = defineErrorCodes("plugin_builder", {
  /** C-03: a file, link or import leaves the draft's real directory. */
  build_path_escape: "invalid",
  /** The draft changed while it was being copied (a file or folder went away); building again reads it afresh. */
  build_draft_changed: "conflict",
  /** A file in the draft could not be read (permissions and the like); named inside the draft, never by an absolute path. */
  build_draft_unreadable: "invalid",
  draft_missing: "not_found",
});

import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

export const studioErrors = defineErrorCodes("plugin_builder", {
  /** C-03: a file, link or import leaves the draft's real directory. */
  build_path_escape: "invalid",
  draft_missing: "not_found",
});

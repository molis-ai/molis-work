import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { SYNC_ERROR_KINDS, syncWaitsForDependencies } from "@molis-ai/molis-work-contracts/platform/plugin";

const errors = defineErrorCodes("issues", { sync_invalid: SYNC_ERROR_KINDS.sync_invalid, sync_scope: SYNC_ERROR_KINDS.sync_scope });

// The journal keeps the specific reason. Malformed records and scope checks use the shared words of their kind.
const diagnostics = {
  "issues.error.scope_other_user": "Synced issue ID belongs to another user",
  "issues.error.sync_image_encoding": "Invalid synced issue image encoding",
  "issues.error.sync_image_format": "Invalid synced issue image list",
  "issues.error.sync_image_ref": "Invalid synced issue image reference",
  "issues.error.sync_images_invalid": "Synced issue images failed validation",
  "issues.error.sync_invalid": "Invalid issue sync key or record",
  "issues.error.sync_scope": "Issue sync format or space mismatch",
};

export function syncError(kind: "invalid" | "scope", reason: keyof typeof diagnostics) {
  const details = { reason, sync_waiting: syncWaitsForDependencies(kind) };
  return kind === "scope"
    ? errors.sync_scope(diagnostics[reason], { key: "common.error.forbidden" }, details)
    : errors.sync_invalid(diagnostics[reason], { key: "common.error.invalid" }, details);
}

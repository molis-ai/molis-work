import { defineErrorCodes } from "../platform/action-errors.js";

/**
 * The Characters module's refusals, declared once. A character that is not there is not found (404); duplicate membership or reusing an adoption request
 * for different content is a conflict (409); other refusals are 400. The Host's door answers what the action answers (CHR-1).
 */
export const characterErrors = defineErrorCodes("characters", {
  not_found: "not_found",
  conflict: "conflict",
  deleted: "invalid",
  disabled: "invalid",
  invalid: "invalid",
});

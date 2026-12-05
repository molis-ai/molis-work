import { defineErrorCodes, type ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * The source reader's error codes, every one `material.source.<reason>`. The kind is the sort of failure; the Host's edges turn it into the
 * status (plugin SDK `actionHttpStatus`). A source that cannot be read answered 422 before, which has no kind, so it is a request that
 * cannot be done (400) unless the code says too large (413) or cancelled (499).
 */
export const materialSourceErrors = defineErrorCodes("material.source", {
  cancelled: "cancelled",
  dns_unavailable: "invalid",
  domain_not_allowed: "forbidden",
  subtitles_missing: "invalid",
  insufficient: "invalid",
  interrupted: "invalid",
  invalid_encoding: "invalid",
  invalid_json: "invalid",
  invalid_limit: "invalid",
  invalid_media: "invalid",
  invalid_url: "invalid",
  note_mismatch: "invalid",
  private_address: "invalid",
  redirect_invalid: "invalid",
  redirect_limit: "invalid",
  redirect_mismatch: "invalid",
  restricted: "invalid",
  timeout: "invalid",
  too_large: "too_large",
  unavailable: "invalid",
  unsupported: "invalid",
  unsupported_encoding: "invalid",
});
/** Whether a failure is one of the source reader's (read by its code, not its class). */
export function isMaterialSourceFailure(error: unknown): error is ActionError {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && code.startsWith("material.source.");
}

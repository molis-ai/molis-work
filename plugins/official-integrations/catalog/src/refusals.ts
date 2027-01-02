import { ActionError, actionErrorKind, isRecord, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";

/**
 * What a request that brought no answer means. The platform may have refused to send it, the account may need connecting again, or the answer was larger than one request may bring; only the rest
 * is the network.
 */
export function hostRefusal(error: unknown): "refused" | "reconnect" | "too_large" | undefined {
  const kind = actionErrorKind(error);
  if (kind === "too_large") return kind;
  return kind === "forbidden" || kind === "invalid" ? "refused" : kind === "conflict" ? "reconnect" : undefined;
}

/** Why Google refused with 403, by its documented reason codes. Its messages are not read. */
export type GoogleForbidden = "rate_limited" | "service_disabled" | "insufficient_scope";

const GOOGLE_REASONS: Readonly<Record<string, GoogleForbidden>> = {
  ratelimitexceeded: "rate_limited", userratelimitexceeded: "rate_limited", dailylimitexceeded: "rate_limited", quotaexceeded: "rate_limited",
  rate_limit_exceeded: "rate_limited",
  accessnotconfigured: "service_disabled", service_disabled: "service_disabled",
  insufficientpermissions: "insufficient_scope", access_token_scope_insufficient: "insufficient_scope",
};

export function googleForbidden(payload: unknown): GoogleForbidden | undefined {
  if (!isRecord(payload) || !isRecord(payload.error)) return undefined;
  for (const field of [payload.error.errors, payload.error.details]) {
    if (!Array.isArray(field)) continue;
    for (const entry of field) {
      const reason = isRecord(entry) && typeof entry.reason === "string" ? entry.reason.toLowerCase() : "";
      if (Object.hasOwn(GOOGLE_REASONS, reason)) return GOOGLE_REASONS[reason];
    }
  }
  return undefined;
}

/** Reads Google, which says with a 403 as well that it was asked too often: that is over by itself, and no permission that is missing. */
export const askingGoogle = (call: ServiceCall): ServiceCall => ({ ...call, request: (path, init) => call.request(path, init).catch((error: unknown) => {
  const reason = error instanceof ActionError ? error.details?.provider_code : undefined;
  if (typeof reason === "string" && Object.hasOwn(GOOGLE_REASONS, reason.toLowerCase()) && GOOGLE_REASONS[reason.toLowerCase()] === "rate_limited") return call.refuse("rate_limited");
  throw error;
}) });

/**
 * What a service's 401, 403 or 429 means for the person: wait, turn the API on, or sign in again. A 403 is a rate limit when its headers say
 * so (GitHub's rule, which others follow) or its body does (Google's); any other 403 is an account without the permission.
 */
export async function serviceRefusal(response: Response): Promise<"rate_limited" | "service_disabled" | "refused" | undefined> {
  if (response.status === 429) return "rate_limited";
  if (response.status === 401) return "refused";
  if (response.status !== 403) return undefined;
  if (response.headers.has("retry-after") || response.headers.get("x-ratelimit-remaining") === "0") return "rate_limited";
  let payload: unknown;
  try { payload = await response.json(); } catch { return "refused"; }
  const reason = googleForbidden(payload);
  return reason === "rate_limited" || reason === "service_disabled" ? reason : "refused";
}

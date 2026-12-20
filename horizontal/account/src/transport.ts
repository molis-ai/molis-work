import { accountErrors } from "./errors.js";
import { isRecord, parseOperationResponse, type AccountOperation } from "./operations.js";
import type { AccountEnvelope } from "@molis-ai/molis-work-contracts/services/account";

// R8 L5: cap JSON account request/response payloads to protect Host memory from unbounded bodies.
const MAX_BYTES = 4 * 1024 * 1024;
async function readBody(response: Response): Promise<unknown> {
  if (response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" || !response.body) throw accountErrors.upstream_invalid("Invalid account service response", { key: "common.error.upstream" });
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) throw accountErrors.upstream_invalid("Account service response exceeds its limit", { key: "common.error.upstream" });
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw accountErrors.upstream_invalid("Invalid account service response", { key: "common.error.upstream" }); }
}

// The status determines the local code. The validated Auth reason can be more specific about what to do.
const authWords: Readonly<Record<string, string>> = {
  SESSION_EXPIRED: "common.error.account-session-expired",
  INVALID_CREDENTIALS: "workbench.account.email-password-code-incorrect-please-try-again",
  FORBIDDEN: "workbench.account.do-not-have-permission-refresh-account-status",
  TENANT_DISABLED: "workbench.account.tenant-disabled-contact-platform-administrator",
  REAUTH_REQUIRED: "workbench.account.verify-current-account-again",
  VERSION_CONFLICT: "workbench.account.account-state-changed-go-back-reload-before-continuing",
  IDENTITY_IN_USE: "workbench.account.sign-method-belongs-another-account",
  LAST_LOGIN_METHOD: "workbench.account.keep-least-one-usable-sign-method-link-another",
  OWNER_TRANSFER_REQUIRED: "workbench.account.complete-ownership-transfer-before-leaving",
  PROOF_CONSUMED: "workbench.account.error.restart-verification",
  TRANSACTION_EXPIRED: "workbench.account.verification-expired-please-start-again",
};

function upstreamFailure(status: number, body: Record<string, unknown>): Error {
  const error = body.error as Record<string, unknown>;
  const details = { authCode: error.code, requestId: body.requestId,
    ...(error.fields === undefined ? {} : { fields: error.fields }),
    ...(error.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: error.retryAfterSeconds }) };
  const refusal = status === 400 ? { raise: accountErrors.invalid_request, key: "common.error.invalid" }
    : status === 401 ? { raise: accountErrors.login_required, key: "workbench.account.error.sign-in-required" }
    : status === 403 ? { raise: accountErrors.forbidden, key: "common.error.forbidden" }
    : status === 404 ? { raise: accountErrors.not_found, key: "workbench.account.record-unavailable-refresh-try-again" }
    : status === 409 ? { raise: accountErrors.conflict, key: "common.error.conflict" }
    : status === 429 ? { raise: accountErrors.rate_limited, key: "common.error.rate-limited" }
    : { raise: accountErrors.unavailable, key: "common.error.unavailable" };
  return refusal.raise("Account service rejected the operation", { key: authWords[String(error.code)] ?? refusal.key }, details);
}

// R8 L5: default wait for account calls so a hanging Auth service reads as offline instead of hanging forever; callers may override timeoutMs (for example on one-time exchangeToken).
export const ACCOUNT_REQUEST_TIMEOUT_MS = 15_000;

export async function sendOperation(fetcher: typeof fetch, url: URL, operation: AccountOperation, request: RequestInit, timeoutMs?: number): Promise<AccountEnvelope> {
  const encoded = request.body;
  if (typeof encoded === "string" && new TextEncoder().encode(encoded).length > MAX_BYTES) throw accountErrors.invalid_request("Account request exceeds its limit", { key: "common.error.too-large" });
  const caller = request.signal ?? undefined;
  if (caller?.aborted) throw accountErrors.cancelled("Account request was cancelled", { key: "common.error.cancelled" });
  const waitMs = timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : ACCOUNT_REQUEST_TIMEOUT_MS;
  const timeout = AbortSignal.timeout(waitMs);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  const failed = (unavailable: string) => caller?.aborted
    ? accountErrors.cancelled("Account request was cancelled", { key: "common.error.cancelled" })
    : timeout.aborted
      ? accountErrors.timeout("Account service timed out", { key: "common.error.timeout" })
      : accountErrors.unavailable(unavailable, { key: "common.error.account-service-unavailable" });
  let headers: Headers;
  try { headers = new Headers(request.headers); }
  catch { throw accountErrors.invalid_request("Invalid account request headers", { key: "common.error.invalid" }); }
  headers.set("Cache-Control", "no-store");
  let response: Response;
  try { response = await fetcher(url, { ...request, headers, signal, redirect: "manual", credentials: "omit" }); }
  catch { throw failed("Account service is unavailable"); }
  if (response.redirected || (response.url && response.url !== url.href) || (response.status >= 300 && response.status < 400)) throw accountErrors.upstream_invalid("Account service redirect rejected", { key: "common.error.upstream" });
  let body: unknown;
  try { body = await readBody(response); }
  catch (error) {
    if (isRecord(error) && error.code === "account.upstream_invalid") throw error;
    throw failed("Account service response could not be read");
  }
  let parsed: Record<string, unknown> | null;
  try { parsed = parseOperationResponse(operation, response.status, body); }
  catch { throw accountErrors.upstream_invalid("Account response does not match the contract", { key: "common.error.upstream" }); }
  if (!parsed) throw accountErrors.upstream_invalid("Account response does not match the contract", { key: "common.error.upstream" });
  if (response.status !== 200) throw upstreamFailure(response.status, parsed);
  return { requestId: String(parsed.requestId), data: parsed.data };
}

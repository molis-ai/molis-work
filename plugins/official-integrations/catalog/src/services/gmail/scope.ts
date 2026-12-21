import type { IntegrationProviderSyncResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isRecord, parseRetryAfter } from "@molis-ai/molis-work-plugin-sdk";
import { activeUiLocale, dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { catalogAction, catalogFallback } from "../../fallback-text.js";
import { gmailLocales } from "../../locale-files.js";
import { serviceWords } from "../../provider-words.js";

/** Gmail's own words (`providers/gmail/locales/`) in the reader's language, cycle-free. */
export const { says: gmailSays } = serviceWords("141b6974-4801-4c93-a485-4b4349aa2342", "gmail", gmailLocales);

export const gmailConnectionLinks = [
  { label: { key: "gmail.setup.enable-the-gmail-api" }, url: "https://console.cloud.google.com/apis/library/gmail.googleapis.com" },
  { label: { key: "gmail.setup.create-oauth-client" }, url: "https://console.cloud.google.com/apis/credentials" },
  { label: { key: "gmail.setup.get-a-token-in-oauth-playground" }, url: "https://developers.google.com/oauthplayground" },
] as const;

export const gmailConnectionGuide = [
  { kind: "oauth", support: "in_app", links: [{ label: { key: "gmail.guide.oauth-link" }, url: "https://console.cloud.google.com/apis/credentials" }] },
  { kind: "token", support: "paste", note: { key: "gmail.guide.token-note" }, links: [gmailConnectionLinks[2]] },
  { kind: "mcp", support: "external", connected_note: { key: "gmail.guide.mcp-connected-note" }, links: [{ label: { key: "gmail.guide.mcp-link" }, url: "https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server" }] },
] as const;

/** Gmail Provider scope presets owned by the Gmail plugin; their names are keys of Gmail's own words (`gmailSays`). */
export const GMAIL_SCOPE_PRESETS = [
  {
    value: "in:inbox is:unread",
    label_key: "gmail.scope.unread-inbox",
    description_key: "gmail.scope.unread-inbox-description",
    requiredLabels: ["INBOX", "UNREAD"],
  },
  {
    value: "in:inbox",
    label_key: "gmail.scope.inbox",
    description_key: "gmail.scope.inbox-description",
    requiredLabels: ["INBOX"],
  },
  {
    value: "is:starred",
    label_key: "gmail.scope.starred",
    description_key: "gmail.scope.starred-description",
    requiredLabels: ["STARRED"],
  },
  {
    value: "is:important",
    label_key: "gmail.scope.important",
    description_key: "gmail.scope.important-description",
    requiredLabels: ["IMPORTANT"],
  },
] as const;

export type GmailScope = typeof GMAIL_SCOPE_PRESETS[number]["value"];

export const GMAIL_DEFAULT_SCOPE: GmailScope = GMAIL_SCOPE_PRESETS[0].value;

export function parseGmailScope(value: unknown): GmailScope | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/\s+/g, " ").toLowerCase();
  const preset = GMAIL_SCOPE_PRESETS.find((entry) => entry.value === normalized);
  return preset?.value ?? null;
}

export function normalizeGmailScope(value: unknown): GmailScope {
  return parseGmailScope(value) ?? GMAIL_DEFAULT_SCOPE;
}

export function gmailScopeMatchesLabels(scope: GmailScope, labelIds: readonly string[]): boolean {
  const labels = new Set(labelIds.map((label) => label.toUpperCase()));
  const preset = GMAIL_SCOPE_PRESETS.find((entry) => entry.value === scope);
  return Boolean(preset?.requiredLabels.every((label) => labels.has(label)));
}

/** Interpret Gmail cursor identity and the read-only source-sync authorization shown to users. */
export function gmailAccountPresentation(cursor: unknown, accountLabel: string | null, scope: unknown) {
  if (!cursor || typeof cursor !== "object" || Array.isArray(cursor)) return null;
  const record = cursor as Record<string, unknown>;
  if (record.mode !== "live") return null;
  const accountEmail = typeof record.account_email === "string" && record.account_email.trim()
    ? record.account_email.trim().toLowerCase()
    : accountLabel;
  return {
    account_label: accountEmail,
    scope: normalizeGmailScope(record.scope ?? scope),
    authorization: {
      provider: "gmail",
      // Source sync reads only; separate write actions (draft, send, reply) require their own scopes.
      kind: "oauth_readonly",
      minimum_scopes: ["https://www.googleapis.com/auth/gmail.readonly", "openid", "email"],
      molis_work_http_methods: ["GET"],
    },
  };
}

// ── Closed HTTP / sync failure classification ───────────────────────────────

type ConnectorSyncFailure = Extract<IntegrationProviderSyncResult, { ok: false }>;
type GmailFailureStage = "profile" | "list" | "history" | "detail" | "unknown";

const STAGE_LABEL: Readonly<Record<GmailFailureStage, string>> = {
  profile: "profile",
  history: "history",
  detail: "message detail",
  list: "list",
  unknown: "list",
};

const STAGE_SUFFIX = (stage: GmailFailureStage) => (stage === "profile" || stage === "history" ? ` (${stage})` : "");

export type GmailForbiddenDisposition = "service_disabled" | "insufficient_scope" | "provider";

export function liveFailure(
  failure: ConnectorSyncFailure["failure"],
  message: string,
  opts?: { action?: string; httpStatus?: number; retryAfterAt?: string },
): ConnectorSyncFailure {
  return {
    ok: false,
    mode: "live",
    failure,
    message,
    action: opts?.action,
    httpStatus: opts?.httpStatus,
    ...(opts?.retryAfterAt ? { retryAfterAt: opts.retryAfterAt } : {}),
  };
}

export function networkFailure(stage: GmailFailureStage): ConnectorSyncFailure {
  return liveFailure("network", `Gmail ${STAGE_LABEL[stage]} network error`, { action: catalogAction("catalog.error.network") });
}

function authFailure(stage: GmailFailureStage, status: number): ConnectorSyncFailure {
  return liveFailure("needs_auth", `Gmail reauth required HTTP ${status}${STAGE_SUFFIX(stage)}`, {
    action: catalogAction("catalog.error.reconnect"),
    httpStatus: status,
  });
}

function configurationFailure(stage: GmailFailureStage, status: number): ConnectorSyncFailure {
  return liveFailure("configuration", `Gmail API is disabled for the selected Google Cloud project${STAGE_SUFFIX(stage)}`, {
    action: gmailSays("gmail.error.enable-mail"),
    httpStatus: status,
  });
}

/** Reads only Google's documented closed reason fields; messages are ignored. */
export function classifyGmailForbiddenPayload(payload: unknown): GmailForbiddenDisposition {
  if (!isRecord(payload) || !isRecord(payload.error)) return "provider";
  const reasons: string[] = [];
  for (const field of [payload.error.errors, payload.error.details]) {
    if (!Array.isArray(field)) continue;
    for (const item of field) {
      if (isRecord(item) && typeof item.reason === "string") reasons.push(item.reason.toLowerCase());
    }
  }
  if (reasons.includes("accessnotconfigured") || reasons.includes("service_disabled")) return "service_disabled";
  if (reasons.includes("insufficientpermissions") || reasons.includes("access_token_scope_insufficient")) return "insufficient_scope";
  return "provider";
}

function rateLimitedFailure(stage: GmailFailureStage, response: Response, now: number): ConnectorSyncFailure {
  const retryMs = parseRetryAfter(response.headers.get("retry-after"), now);
  const retryAfterAt = retryMs === undefined ? undefined : new Date(retryMs).toISOString();
  return liveFailure("rate_limited", `Gmail ${STAGE_LABEL[stage]} HTTP 429`, {
    action: retryAfterAt
      ? catalogFallback("catalog.error.retry-at", { at: dateArg(retryAfterAt, "datetime-with-seconds") }, activeUiLocale())
      : catalogAction("catalog.error.rate-limited"),
    httpStatus: 429,
    retryAfterAt,
  });
}

export async function classifyGmailHttpBoundaryFailure(
  response: Response,
  stage: GmailFailureStage,
  now: number | (() => number) = () => Date.now(),
): Promise<ConnectorSyncFailure | null> {
  if (response.status === 401) return authFailure(stage, response.status);
  if (response.status === 429) return rateLimitedFailure(stage, response, typeof now === "function" ? now() : now);
  if (response.status !== 403) return null;
  let payload: unknown = null;
  try { payload = await response.json(); } catch { /* Unparseable 403 stays a Provider decision. */ }
  const disposition = classifyGmailForbiddenPayload(payload);
  if (disposition === "service_disabled") return configurationFailure(stage, response.status);
  if (disposition === "insufficient_scope") return authFailure(stage, response.status);
  return providerFailure(stage, { httpStatus: response.status, reason: "http" });
}

export function providerFailure(
  stage: GmailFailureStage,
  opts: { httpStatus?: number; reason: "http" | "malformed" },
): ConnectorSyncFailure {
  if (opts.reason === "malformed") {
    return liveFailure("provider", `Gmail ${STAGE_LABEL[stage]} returned malformed response`, { action: catalogAction("catalog.error.retry") });
  }
  return liveFailure("provider", `Gmail ${STAGE_LABEL[stage]} HTTP ${opts.httpStatus ?? 0}`, {
    action: catalogAction("catalog.error.retry"),
    httpStatus: opts.httpStatus,
  });
}

export function staleHistoryFailure(): ConnectorSyncFailure {
  return liveFailure("stale_history", "Gmail history is too old to read - full resync required", {
    action: gmailSays("gmail.error.resync"),
    httpStatus: 404,
  });
}

export function invalidCursorFailure(message: string): ConnectorSyncFailure {
  return liveFailure("provider", message, { action: gmailSays("gmail.error.resync") });
}

export function safeFetchUnavailableFailure(): ConnectorSyncFailure {
  return liveFailure("provider", "Gmail fetch unavailable", { action: catalogAction("catalog.error.reconnect") });
}

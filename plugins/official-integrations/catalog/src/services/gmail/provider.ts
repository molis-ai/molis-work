import type { IntegrationProviderItem, IntegrationProviderPort, IntegrationProviderSyncResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { controlledConnectorFetch, parseRetryAfter } from "@molis-ai/molis-work-plugin-sdk";
import { catalogAction } from "../../fallback-text.js";
import { decideGmailScopeChangeRecovery, decideGmailSyncFromCursor } from "./history-cursor.js";
import { GMAIL_HOST, locateAttachment, PROFILE_PATH, runFullSync, runIncremental, type GmailFetchContext } from "./provider-sync.js";
import { classifyGmailHttpBoundaryFailure, invalidCursorFailure, liveFailure, normalizeGmailScope, safeFetchUnavailableFailure, type GmailScope } from "./scope.js";

export { classifyGmailForbiddenPayload, type GmailForbiddenDisposition } from "./scope.js";

const FIXTURE_MAIL: IntegrationProviderItem[] = [
  {
    externalId: "gmail-msg-a1",
    title: "Investor update - Q3 metrics",
    summary: "Please review the attached deck before Thursday call",
    body: "Hi - could you draft a short reply confirming attendance?",
    kind: "message",
    priority: "high",
    tags: ["gmail", "investor"],
    author: "partner@example.com",
  },
  {
    externalId: "gmail-msg-b2",
    title: "CI failure notification",
    summary: "relay main branch build failed on ubuntu-latest",
    kind: "notification",
    priority: "medium",
    tags: ["gmail", "ci"],
    author: "notifications@github.com",
  },
];

function fixtureSuccess(items: IntegrationProviderItem[]): Extract<IntegrationProviderSyncResult, { ok: true }> {
  return { ok: true, mode: "fixture", items: items.slice(0), cursor: { historyId: "fixture-complete", mode: "fixture" } };
}

/** Identity comes from the authenticated profile response, never from a saved display name. A 429 says it is a rate limit, and until when. */
export async function gmailHealthResponse(response: Response, now = Date.now()): ReturnType<IntegrationProviderPort["health"]> {
  if (response.status === 429) {
    const parsed = parseRetryAfter(response.headers.get("retry-after"), now);
    const at = parsed === undefined ? undefined : new Date(parsed).toISOString();
    return { ok: false, status: "error", message: "Gmail health HTTP 429", failure: "rate_limited", ...(at ? { retryAfterAt: at } : {}) };
  }
  if (!response.ok) return { ok: false, status: "error", message: `Gmail health HTTP ${response.status}` };
  let profile: unknown;
  try { profile = await response.json(); }
  catch { return { ok: false, status: "error", message: "Gmail health returned malformed response" }; }
  if (!profile || typeof profile !== "object" || Array.isArray(profile)) return { ok: false, status: "error", message: "Gmail health returned malformed profile" };
  const address = "emailAddress" in profile && typeof profile.emailAddress === "string" ? profile.emailAddress.trim() : "";
  return { ok: true, status: "connected", message: `Gmail live ${address}`.trim(),
    ...(address ? { account: { login: address.toLowerCase() } } : {}),
  };
}

/**
 * Gmail Connector - live mode by default; deterministic fixture mode is
 * available only in an explicit test/fixture process.
 * Live sync runs either full_sync (profile watermark + messages.list + details)
 * or incremental (history.list + bounded details) driven by history-cursor.ts.
 */
export type GmailUsableTokenResult =
  | { ok: true; accessToken: string }
  | { ok: false; status: "none" }
  | { ok: false; status: "needs_auth"; message: string; action: string; /** Google's token endpoint said no, not a network failure. */ refused?: true };

export type GmailFetch = (input: string, init?: RequestInit) => Promise<Response>;

interface GmailProviderOperations {
  fixture: IntegrationProviderItem[];
  allowFixture: boolean;
  fetchImpl: GmailFetch | undefined;
  scope: GmailScope;
  getNowMs: (() => number) | undefined;
  resolveUsable: (control: ConnectorCallControl) => Promise<GmailUsableTokenResult>;
  fetchForCall?: (control: ConnectorCallControl) => GmailFetch;
}

export function createGmailProvider(opts?: {
  fixture?: IntegrationProviderItem[];
  /** Explicitly allow deterministic fixture responses (tests only). */
  allowFixture?: boolean;
  authRef?: string;
  /** Direct access token for tests / env (not stored on Item) */
  accessToken?: string;
  /** One of the closed, incrementally enforceable Gmail range presets. */
  scope?: string;
  fetchImpl?: GmailFetch;
  /** Host adapter whose retry and refresh belong to this call, never mutable provider state. */
  fetchForCall?: (control: ConnectorCallControl) => GmailFetch;
  /** Deterministic clock for tests (epoch ms). */
  getNowMs?: () => number;
  /** Host-owned Secret reference resolver; never exposed to Signal/Feed data. */
  resolveAuthRef?: (authRef: string) => string | null | undefined;
  /** Host-owned OAuth refresh boundary for a connection's tokens. */
  resolveUsableToken?: (input: { control: ConnectorCallControl; fetchImpl?: GmailFetch; nowMs?: number }) => Promise<GmailUsableTokenResult>;
}): IntegrationProviderPort {
  const fixture = opts?.fixture ?? FIXTURE_MAIL;
  const allowFixture = opts?.allowFixture ?? false;
  const authRef = opts?.authRef;
  const scope = normalizeGmailScope(opts?.scope);
  const envToken = opts?.accessToken;
  const fetchImpl = opts?.fetchImpl ?? globalThis.fetch?.bind(globalThis);
  const getNowMs = opts?.getNowMs;

  const resolveUsable = async (control: ConnectorCallControl): Promise<GmailUsableTokenResult> => {
    control.current();
    if (envToken) return { ok: true, accessToken: envToken };
    if (authRef) {
      try {
        const t = opts?.resolveAuthRef?.(authRef);
        if (t?.trim()) return { ok: true, accessToken: t.trim() };
      } catch {
        control.current();
      }
      return { ok: false, status: "none" };
    }
    return opts?.resolveUsableToken?.({ control, fetchImpl, nowMs: getNowMs?.() }) ?? { ok: false, status: "none" };
  };

  const operations: GmailProviderOperations = { fixture, allowFixture, fetchImpl, scope, getNowMs, resolveUsable, ...(opts?.fetchForCall ? { fetchForCall: opts.fetchForCall } : {}) };
  return {
    type: "gmail",
    health: checkGmailHealth.bind(undefined, operations),
    sync: syncGmail.bind(undefined, operations),
    async attachment(input, control) {
      const request = operations.fetchForCall?.(control) ?? operations.fetchImpl;
      const usable = await operations.resolveUsable(control);
      await control.beforeEffect(); control.current();
      if (!usable.ok) return { refused: "needs_auth" };
      if (!request) throw new Error("Gmail request is unavailable");
      return locateAttachment({ fetchImpl: controlledConnectorFetch(request, control), token: usable.accessToken }, input);
    },
  };
}

async function checkGmailHealth(operations: GmailProviderOperations, control: ConnectorCallControl): Promise<Awaited<ReturnType<IntegrationProviderPort["health"]>>> {
  const request = operations.fetchForCall?.(control) ?? operations.fetchImpl;
  const fetchImpl = request ? controlledConnectorFetch(request, control) : undefined;
  const usable = await operations.resolveUsable(control);
  await control.beforeEffect(); control.current();
  if (!usable.ok) {
    if (usable.status === "needs_auth") {
      return { ok: false, status: "needs_auth", message: usable.message, action: usable.action };
    }
    if (!operations.allowFixture) {
      return { ok: false, status: "disconnected", message: "Gmail credentials missing", action: catalogAction("catalog.error.connect") };
    }
    return { ok: true, status: "mock", message: "Fixture mode - authorize Gmail in Settings wizard", action: "Sources → Gmail OAuth or paste token / MOLIS_WORK_GMAIL_ACCESS_TOKEN" };
  }
  if (!fetchImpl) return { ok: true, status: "connected", message: "Token bound (fetch unavailable)" };
  try {
    const res = await fetchImpl(`https://${GMAIL_HOST}${PROFILE_PATH}`, { headers: { Authorization: `Bearer ${usable.accessToken}` }, redirect: "error" });
    const boundaryFailure = await classifyGmailHttpBoundaryFailure(res, "profile", () => operations.getNowMs?.() ?? Date.now());
    if (boundaryFailure) {
      return {
        ok: false,
        status: boundaryFailure.failure === "needs_auth" ? "needs_auth" : "error",
        message: boundaryFailure.message,
        action: boundaryFailure.action,
        ...(boundaryFailure.failure === "rate_limited"
          ? { failure: "rate_limited" as const, ...(boundaryFailure.retryAfterAt ? { retryAfterAt: boundaryFailure.retryAfterAt } : {}) }
          : boundaryFailure.failure === "configuration" ? { failure: "configuration" as const } : {}),
      };
    }
    const result = await gmailHealthResponse(res);
    await control.beforeEffect(); control.current();
    return result;
  } catch {
    await control.beforeEffect(); control.current();
    return { ok: false, status: "error", message: "Gmail health network error" };
  }
}

async function syncGmail(operations: GmailProviderOperations, { cursor, mode }: Parameters<IntegrationProviderPort["sync"]>[0], control: ConnectorCallControl): Promise<IntegrationProviderSyncResult> {
  const request = operations.fetchForCall?.(control) ?? operations.fetchImpl;
  const fetchImpl = request ? controlledConnectorFetch(request, control) : undefined;
  const usable = await operations.resolveUsable(control);
  await control.beforeEffect(); control.current();
  if (!usable.ok) {
    if (usable.status === "needs_auth") return liveFailure("needs_auth", usable.message, { action: usable.action });
    if (!operations.allowFixture) return liveFailure("needs_auth", "Gmail credentials missing", { action: catalogAction("catalog.error.connect") });
    return fixtureSuccess(operations.fixture);
  }
  if (!fetchImpl) return safeFetchUnavailableFailure();
  const baseDecision = decideGmailSyncFromCursor(mode === "rebuild_cursor" ? null : cursor);
  const decision = baseDecision.decision === "incremental" && baseDecision.cursor.scope !== operations.scope
    ? decideGmailScopeChangeRecovery()
    : baseDecision;
  // A full sync of another range is not gone on with either.
  const from = decision.decision === "full_sync" && decision.from?.scope === operations.scope ? decision.from : undefined;
  const ctx: GmailFetchContext = { fetchImpl, token: usable.accessToken, scope: operations.scope, nowMs: operations.getNowMs?.() };
  try {
    const result = decision.decision === "full_sync" ? await runFullSync(ctx, from)
      : decision.decision === "incremental" ? await runIncremental(ctx, decision.cursor) : invalidCursorFailure(decision.message);
    await control.beforeEffect(); control.current();
    return result;
  } catch (e) {
    await control.beforeEffect(); control.current();
    void e;
    return liveFailure("provider", "Gmail sync failed", { action: catalogAction("catalog.error.retry") });
  }
}

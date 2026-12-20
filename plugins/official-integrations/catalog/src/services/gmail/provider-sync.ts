import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { IntegrationProviderItem, IntegrationProviderSyncResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { GmailFetch } from "./provider.js";
import {
  classifyGmailHttpBoundaryFailure, networkFailure, providerFailure, staleHistoryFailure,
} from "./errors.js";
import {
  GMAIL_HISTORY_PAGE_LIMIT,
  buildGmailLiveCursor, initialGmailHistoryReduceState, isValidGmailHistoryId, reduceGmailHistoryPage,
  type GmailHistoryReduceState, type GmailHistoryPageDecision, type GmailLiveCursor,
} from "./history-cursor.js";
import { gmailScopeMatchesLabels, type GmailScope } from "./scope.js";
import { classifyGmailPath, getLabelIds, mapMessageDetailToItem, nowIso } from "./provider-message.js";

type ConnectorIngestItem = IntegrationProviderItem;
type ConnectorSyncFailure = Extract<IntegrationProviderSyncResult, { ok: false }>;
type ConnectorSyncResult = IntegrationProviderSyncResult;

/** Gmail REST endpoints - kept exact for routing tests. */
export const GMAIL_HOST = "gmail.googleapis.com";

const GMAIL_BASE_PATH = "/gmail/v1/users/me";

export const PROFILE_PATH = `${GMAIL_BASE_PATH}/profile`;

const HISTORY_PATH = `${GMAIL_BASE_PATH}/history`;

const MESSAGES_PATH = `${GMAIL_BASE_PATH}/messages`;

/**
 * HistoryType enum values for the `historyTypes` query parameter (singular).
 * The response object's `history` rows expose the plural array fields
 * `messagesAdded` / `labelsAdded`, which the integrated reducer parses.
 * We deliberately request only added/inbox-relevant types so Feed never
 * deletes items on label churn or message deletion.
 */
const HISTORY_TYPES = ["messageAdded", "labelAdded"] as const;

const HISTORY_PAGE_RESULTS = 100;

const MESSAGE_DETAIL_HEADERS = [
  "Subject",
  "From",
  "To",
  "Cc",
  "Date",
  "Auto-Submitted",
  "Precedence",
  "List-Unsubscribe",
];

/**
 * Build an exact-URL-safe message list path with bounded query params.
 * Encodes `q` exactly once via URLSearchParams so tests can match the path
 * without depending on Google's unencoded URL form. No historyId is sent or
 * read here - the full-sync cursor comes from users.getProfile.
 */
function buildMessagesListUrl(opts: { pageToken?: string; query?: string }): string {
  const params = new URLSearchParams();
  if (opts.pageToken) params.set("pageToken", opts.pageToken);
  if (opts.query) params.set("q", opts.query);
  return `${MESSAGES_PATH}?${params.toString()}`;
}

function buildHistoryListUrl(opts: {
  startHistoryId: string;
  pageToken?: string;
  maxResults: number;
  historyTypes?: readonly string[];
}): string {
  const params = new URLSearchParams();
  params.set("startHistoryId", opts.startHistoryId);
  params.set("maxResults", String(opts.maxResults));
  if (opts.historyTypes && opts.historyTypes.length > 0) {
    for (const historyType of opts.historyTypes) {
      params.append("historyTypes", historyType);
    }
  }
  if (opts.pageToken) params.set("pageToken", opts.pageToken);
  return `${HISTORY_PATH}?${params.toString()}`;
}

function buildMessageDetailUrl(messageId: string): string {
  const params = new URLSearchParams();
  params.set("format", "metadata");
  for (const h of MESSAGE_DETAIL_HEADERS) params.append("metadataHeaders", h);
  return `${MESSAGES_PATH}/${encodeURIComponent(messageId)}?${params.toString()}`;
}

export interface GmailFetchContext {
  fetchImpl: GmailFetch;
  token: string;
  scope: GmailScope;
  /** Deterministic clock for the cursor timestamp (tests only). */
  nowMs?: number;
}

/**
 * Closed fetch outcomes use ConnectorSyncFailure's own `ok: false` as the
 * typed discriminator against a success branch with `ok: true`. This is a
 * sound, narrowing-friendly discriminator - never a shape-hiding cast or an
 * `Array.isArray` guard that cannot actually tell success from failure.
 */
type ProfileHistoryOutcome = {
  ok: true;
  historyId: string;
  emailAddress: string;
} | ConnectorSyncFailure;

type MessagesListOutcome = { ok: true; ids: string[]; nextPageToken?: string } | ConnectorSyncFailure;

type DetailFetchOutcome =
  | { ok: true; byId: Map<string, ConnectorIngestItem>; raceSkipped: Set<string> }
  | ConnectorSyncFailure;

// =============================================================================
// Full sync path - profile high-water mark + paginated message snapshot.
// =============================================================================

export async function runFullSync(ctx: GmailFetchContext): Promise<ConnectorSyncResult> {
  // Capture a real provider high-water mark BEFORE listing messages.
  //    Messages arriving during the scan are still covered by the next
  //    incremental sync (history.list returns changes after this id).
  const profile = await fetchProfileHighWaterMark(ctx);
  if (!profile.ok) return profile;

  const items: ConnectorIngestItem[] = [];
  const seen = new Set<string>();
  const pages = new Set<string>();
  let pageToken: string | undefined;
  do {
    const list = await fetchMessagesList(ctx, pageToken);
    if (!list.ok) return list;
    const ids = list.ids.filter(id => !seen.has(id));
    const details = await fetchDetails({ ctx, ids, accountEmail: profile.emailAddress });
    if (!details.ok) return details;
    items.push(...details.byId.values());
    for (const id of ids) seen.add(id);
    pageToken = list.nextPageToken;
    if (pageToken && pages.has(pageToken)) return providerFailure("list", { reason: "malformed" });
    if (pageToken) pages.add(pageToken);
  } while (pageToken);

  // Commit the profile watermark only after every page and detail has finished.
  const at = nowIso(ctx.nowMs);
  const cursor = buildGmailLiveCursor({
    historyId: profile.historyId,
    at,
    provenance: "full_sync",
    scope: ctx.scope,
    accountEmail: profile.emailAddress,
  });
  if (!cursor.ok) {
    return providerFailure("profile", { reason: "malformed" });
  }

  return {
    ok: true,
    mode: "live",
    items,
    cursor: cursor.cursor,
  };
}

/**
 * Fetch users.getProfile and validate its historyId as the full-sync
 * high-water mark. No placeholder; no list/historyId fallback.
 */
async function fetchProfileHighWaterMark(
  ctx: GmailFetchContext,
): Promise<ProfileHistoryOutcome> {
  const authHeaders: RequestInit = { headers: { Authorization: `Bearer ${ctx.token}` }, redirect: "error" };
  let res: Response;
  try {
    res = await ctx.fetchImpl(`https://${GMAIL_HOST}${PROFILE_PATH}`, authHeaders);
  } catch {
    return networkFailure("profile");
  }
  const boundaryFailure = await classifyGmailHttpBoundaryFailure(
    res,
    "profile",
    ctx.nowMs,
  );
  if (boundaryFailure) return boundaryFailure;
  if (!res.ok) {
    return providerFailure("profile", {
      httpStatus: res.status,
      reason: "http",
    });
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return providerFailure("profile", { reason: "malformed" });
  }
  if (!isRecord(json)) {
    return providerFailure("profile", { reason: "malformed" });
  }
  const historyId = (json as { historyId?: unknown }).historyId;
  const emailAddressRaw = (json as { emailAddress?: unknown }).emailAddress;
  if (!isValidGmailHistoryId(historyId)) {
    return providerFailure("profile", { reason: "malformed" });
  }
  if (
    typeof emailAddressRaw !== "string"
    || !emailAddressRaw.trim()
    || emailAddressRaw.length > 254
    || /\s/.test(emailAddressRaw.trim())
    || !emailAddressRaw.includes("@")
  ) {
    return providerFailure("profile", { reason: "malformed" });
  }
  return { ok: true, historyId, emailAddress: emailAddressRaw.trim().toLowerCase() };
}

/**
 * One users.messages.list page for the configured range. Returns deduped ids only;
 * never reads historyId from the list payload (the cursor comes from profile).
 */
async function fetchMessagesList(
  ctx: GmailFetchContext,
  pageToken?: string,
): Promise<MessagesListOutcome> {
  const authHeaders: RequestInit = { headers: { Authorization: `Bearer ${ctx.token}` }, redirect: "error" };
  const url = `https://${GMAIL_HOST}${buildMessagesListUrl({
    pageToken,
    query: ctx.scope,
  })}`;
  let res: Response;
  try {
    res = await ctx.fetchImpl(url, authHeaders);
  } catch {
    return networkFailure("list");
  }
  const boundaryFailure = await classifyGmailHttpBoundaryFailure(res, "list", ctx.nowMs);
  if (boundaryFailure) return boundaryFailure;
  if (!res.ok) {
    // 429 / 5xx / generic non-ok -> provider failure (no body content echoed).
    return providerFailure("list", { httpStatus: res.status, reason: "http" });
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return providerFailure("list", { reason: "malformed" });
  }
  if (!isRecord(json)) {
    return providerFailure("list", { reason: "malformed" });
  }
  const messages = json.messages === undefined ? [] : json.messages;
  if (!Array.isArray(messages)) return providerFailure("list", { reason: "malformed" });
  const ids = new Set<string>();
  for (const raw of messages) {
    if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id) return providerFailure("list", { reason: "malformed" });
    ids.add(raw.id);
  }
  const next = json.nextPageToken;
  if (next !== undefined && (typeof next !== "string" || !next)) return providerFailure("list", { reason: "malformed" });
  return { ok: true, ids: [...ids], ...(next ? { nextPageToken: next } : {}) };
}

// =============================================================================
// Incremental history path - paginated users.history.list with bounded detail.
// =============================================================================

export async function runIncremental(
  ctx: GmailFetchContext,
  startCursor: GmailLiveCursor,
): Promise<ConnectorSyncResult> {
  const profile = await fetchProfileHighWaterMark(ctx);
  if (!profile.ok) return profile;
  const authHeaders: RequestInit = { headers: { Authorization: `Bearer ${ctx.token}` }, redirect: "error" };
  let state: GmailHistoryReduceState = initialGmailHistoryReduceState(startCursor);
  let pageToken: string | undefined;
  let completed: Extract<GmailHistoryPageDecision, { kind: "complete" }> | undefined;

  for (let i = 0; i < GMAIL_HISTORY_PAGE_LIMIT; i += 1) {
    const url = buildHistoryListUrl({
      startHistoryId: startCursor.historyId,
      pageToken,
      maxResults: HISTORY_PAGE_RESULTS,
      historyTypes: HISTORY_TYPES,
    });

    let res: Response;
    try {
      res = await ctx.fetchImpl(`https://${GMAIL_HOST}${url}`, authHeaders);
    } catch {
      return networkFailure("history");
    }

    const boundaryFailure = await classifyGmailHttpBoundaryFailure(
      res,
      "history",
      ctx.nowMs,
    );
    if (boundaryFailure) return boundaryFailure;
    if (res.status === 404) {
      // Stale startHistoryId - typed stale_history failure, no items/cursor advance.
      return staleHistoryFailure();
    }
    if (!res.ok) {
      return providerFailure("history", {
        httpStatus: res.status,
        reason: "http",
      });
    }

    let pageJson: unknown;
    try {
      pageJson = await res.json();
    } catch {
      return providerFailure("history", { reason: "malformed" });
    }
    if (!isRecord(pageJson)) {
      return providerFailure("history", { reason: "malformed" });
    }

    const decision: GmailHistoryPageDecision = reduceGmailHistoryPage(state, {
      historyId: (pageJson as { historyId?: unknown }).historyId,
      nextPageToken: (pageJson as { nextPageToken?: unknown }).nextPageToken,
      history: (pageJson as { history?: unknown }).history,
    }, {
      at: nowIso(ctx.nowMs),
      scope: ctx.scope,
      accountEmail: profile.emailAddress,
    });

    if (decision.kind === "continue") {
      state = { messageIds: decision.messageIds, pagesSeen: decision.pagesSeen, cursor: decision.cursor, startHistoryId: decision.startHistoryId };
      pageToken = decision.nextPageToken;
    } else if (decision.kind === "complete") {
      completed = decision; break;
    } else return providerFailure("history", { reason: "malformed" });
  }
  if (!completed) return providerFailure("history", { reason: "malformed" });

  const details = await fetchDetails({
    ctx,
    ids: completed.messageIds,
    accountEmail: profile.emailAddress,
  });
  if (!details.ok) return details;

  const items: ConnectorIngestItem[] = [];
  for (const id of completed.messageIds) {
    if (details.raceSkipped.has(id)) continue;
    const item = details.byId.get(id);
    if (item) items.push(item);
  }

  return {
    ok: true,
    mode: "live",
    items,
    cursor: completed.candidateCursor,
  };
}

// =============================================================================
// Bounded detail fetch - exact URL routing, race-safe detail 404/410 skipping.
// =============================================================================

async function fetchDetails(opts: {
  ctx: GmailFetchContext;
  ids: string[];
  accountEmail: string;
}): Promise<DetailFetchOutcome> {
  const { ctx } = opts;
  const authHeaders: RequestInit = { headers: { Authorization: `Bearer ${ctx.token}` }, redirect: "error" };
  const byId = new Map<string, ConnectorIngestItem>();
  const raceSkipped = new Set<string>();

  for (const id of opts.ids) {
    const url = `https://${GMAIL_HOST}${buildMessageDetailUrl(id)}`;
    let det: Response;
    try {
      det = await ctx.fetchImpl(url, authHeaders);
    } catch {
      return networkFailure("detail");
    }

    const route = classifyGmailPath(url);
    // Defensive: never accept responses from the wrong endpoint.
    if (route.kind !== "messages_detail" || route.messageId !== id) {
      return providerFailure("detail", { reason: "malformed" });
    }

    if (det.status === 404 || det.status === 410) {
      raceSkipped.add(id);
      continue;
    }
    const boundaryFailure = await classifyGmailHttpBoundaryFailure(
      det,
      "detail",
      ctx.nowMs,
    );
    if (boundaryFailure) return boundaryFailure;
    if (!det.ok) {
      return providerFailure("detail", {
        httpStatus: det.status,
        reason: "http",
      });
    }

    let msgJson: unknown;
    try {
      msgJson = await det.json();
    } catch {
      return providerFailure("detail", { reason: "malformed" });
    }
    if (!isRecord(msgJson)) {
      return providerFailure("detail", { reason: "malformed" });
    }
    const labelIds = getLabelIds(msgJson);
    if (!labelIds) return providerFailure("detail", { reason: "malformed" });
    if (!gmailScopeMatchesLabels(ctx.scope, labelIds)) continue;
    const item = mapMessageDetailToItem(msgJson, id, {
      accountEmail: opts.accountEmail,
      labelIds,
      nowMs: ctx.nowMs,
    });
    if (!item) return providerFailure("detail", { reason: "malformed" });
    byId.set(id, item);
  }

  return { ok: true, byId, raceSkipped };
}

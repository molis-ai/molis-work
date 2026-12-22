import { Buffer } from "node:buffer";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { IntegrationProviderItem, IntegrationProviderSyncResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { MailFile, RecentMailReader } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import {
  buildGmailLiveCursor, GMAIL_HISTORY_PAGE_LIMIT, initialGmailHistoryReduceState, isValidGmailHistoryId, reduceGmailHistoryPage,
  type GmailHistoryPageDecision, type GmailHistoryReduceState, type GmailLiveCursor,
} from "./history-cursor.js";
import type { GmailFetch } from "./provider.js";
import {
  classifyGmailHttpBoundaryFailure, gmailSays, gmailScopeMatchesLabels, networkFailure, providerFailure, staleHistoryFailure,
  type GmailScope,
} from "./scope.js";

// ── Message parsing & recent mail reader ────────────────────────────────────

interface GmailPart { mimeType?: string; filename?: string; body?: { data?: string }; parts?: GmailPart[]; headers?: { name: string; value: string }[] }

const HTML_ENTITIES: Readonly<Record<string, string>> = { "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'" };

export function messageText(part: GmailPart, depth = 0): string {
  if (depth > 12 || part.filename) return "";
  if (part.parts?.length) {
    const text = part.parts.map(p => messageText(p, depth + 1)).filter(Boolean);
    return part.mimeType === "multipart/alternative" ? text[0] ?? "" : text.join("\n\n");
  }
  if (!part.body?.data || !["text/plain", "text/html"].includes(part.mimeType ?? "")) return "";
  const decoded = Buffer.from(part.body.data, "base64url").toString("utf8");
  return part.mimeType === "text/html"
    ? decoded
      .replace(/<!--[\s\S]*?-->/gu, " ")
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, "")
      .replace(/<[^>]+>/gu, " ")
      .replace(/&(?:nbsp|amp|lt|gt|quot|apos|#39);/gu, entity => HTML_ENTITIES[entity] ?? entity)
    : decoded;
}

const RECENT_MAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me/";

/** Gmail's recent mail: the 20 newest messages of the last 7 or 30 days, outside spam and trash, body text only. */
export const gmailRecentMail: RecentMailReader = {
  async read({ days }, control) {
    const account = control.account!;
    const label = (await account.describe()).display_name ?? "";
    const get = async (url: string) => {
      control.signal?.throwIfAborted();
      const { status, body } = await account.request({ url });
      if (status < 200 || status >= 300) throw new ActionError("gmail.read_failed", "Gmail request failed",
        { kind: "upstream", details: { status }, text_key: "common.error.upstream" });
      try { return JSON.parse(body) as Record<string, unknown>; }
      catch { throw new ActionError("gmail.read_failed", "Gmail returned invalid JSON", { kind: "upstream", text_key: "common.error.upstream" }); }
    };
    const query = `newer_than:${days}d -in:spam -in:trash`;
    const listed = await get(`${RECENT_MAIL_API}messages?maxResults=20&q=${encodeURIComponent(query)}`);
    const messages = Array.isArray(listed.messages) ? listed.messages.slice(0, 20) : [];
    const files: MailFile[] = [];
    for (const item of messages) {
      control.signal?.throwIfAborted();
      if (!item || typeof item.id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/u.test(item.id)) continue;
      const mail = await get(`${RECENT_MAIL_API}messages/${encodeURIComponent(item.id)}?format=full`);
      const payload = mail.payload as GmailPart | undefined;
      if (!payload) continue;
      const header = (name: string) => payload.headers?.find(h => h.name.toLowerCase() === name)?.value ?? "";
      const body = messageText(payload).trim();
      if (!body) {
        files.push({ path: `${item.id}.md`, reason: gmailSays("gmail.mail.no-body"), reason_ref: { key: "gmail.mail.no-body" } });
        continue;
      }
      const origin = `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(label)}#all/${item.id}`;
      const subject = header("subject") || gmailSays("gmail.mail.no-subject");
      files.push({
        path: `${item.id}.md`,
        text: `# ${subject}\n\n${gmailSays("gmail.mail.from", { from: header("from") })}\n${gmailSays("gmail.mail.date", { date: header("date") })}\n${gmailSays("gmail.mail.original", { url: origin })}\n\n${body}`,
      });
    }
    return files;
  },
};

function classifyGmailPath(url: string): { kind: "messages_list" } | { kind: "history_list" } | { kind: "messages_detail"; messageId: string } | { kind: "other" } {
  let pathname = "";
  try { pathname = new URL(url).pathname; } catch {
    const q = url.split("?")[0]!;
    pathname = q.startsWith("/") ? q : `/${q}`;
  }
  const segments = pathname.split("/").filter((s) => s.length > 0);
  if (segments.length === 0) return { kind: "other" };
  const last = segments[segments.length - 1]!;
  const parent = segments.length >= 2 ? segments[segments.length - 2]! : "";
  if (last === "history" && parent === "me") return { kind: "history_list" };
  if (last === "messages" && parent === "me") return { kind: "messages_list" };
  if (parent === "messages" && last !== "messages") return { kind: "messages_detail", messageId: decodeURIComponent(last) };
  return { kind: "other" };
}

function getLabelIds(msgJson: Record<string, unknown>): string[] | null {
  if (!Array.isArray(msgJson.labelIds)) return null;
  const labels: string[] = [];
  for (const label of msgJson.labelIds) {
    if (typeof label !== "string" || !label || label.length > 128) return null;
    if (!labels.includes(label)) labels.push(label);
  }
  return labels;
}

function pickHeader(headers: Array<{ name?: unknown; value?: unknown }>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const h of headers) {
    if (typeof h?.name !== "string" || h.name.toLowerCase() !== target) continue;
    if (typeof h.value === "string" && h.value.length > 0) return h.value;
  }
  return undefined;
}

function headerContainsEmail(value: string | undefined, email: string): boolean {
  if (!value) return false;
  const target = email.trim().toLowerCase();
  if (!target) return false;
  // Mailbox syntax: separators in quoted display names or nested comments do not divide the address list.
  let part = "", quote = false, escaped = false, comment = 0, angle = false;
  const matches = () => {
    const start = part.lastIndexOf("<"), end = part.lastIndexOf(">");
    const address = start < 0 ? part : end > start ? part.slice(start + 1, end) : "";
    return address.trim().toLowerCase() === target;
  };
  for (const ch of value) {
    if (escaped) { escaped = false; if (!comment) part += ch; continue; }
    if (ch === "\\" && (quote || comment)) { escaped = true; if (!comment) part += ch; continue; }
    if (comment) { if (ch === "(") comment++; else if (ch === ")") comment--; continue; }
    if (ch === '"') quote = !quote;
    if (!quote) {
      if (ch === "(") { comment++; continue; }
      if (ch === "<") angle = true;
      if (ch === ">") angle = false;
      if (!angle && (ch === "," || ch === ";" || ch === ":")) {
        if (ch !== ":" && matches()) return true;
        part = "";
        continue;
      }
    }
    part += ch;
  }
  return !comment && !quote && !angle && matches();
}

function isAutomatedMail(headers: Array<{ name?: unknown; value?: unknown }>): boolean {
  const autoSubmitted = pickHeader(headers, "auto-submitted")?.trim().toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") return true;
  const precedence = pickHeader(headers, "precedence")?.trim().toLowerCase();
  if (precedence && ["bulk", "list", "junk"].includes(precedence)) return true;
  return Boolean(pickHeader(headers, "list-unsubscribe"));
}

function nowIso(nowMs?: number): string {
  return new Date(typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString();
}

function gmailMessageOccurredAt(msgJson: Record<string, unknown>, headers: Array<{ name?: unknown; value?: unknown }>, nowMs?: number): string {
  if (typeof msgJson.internalDate === "string" && /^\d{1,16}$/.test(msgJson.internalDate)) {
    const internalDate = new Date(Number(msgJson.internalDate));
    if (Number.isFinite(internalDate.getTime())) return internalDate.toISOString();
  }
  const headerDate = pickHeader(headers, "date");
  if (headerDate) {
    const parsed = Date.parse(headerDate);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return nowIso(nowMs);
}

function mapMessageDetailToItem(
  msgJson: Record<string, unknown>,
  fallbackId: string,
  opts: { accountEmail: string; labelIds: string[]; nowMs?: number },
): IntegrationProviderItem | null {
  const payload = msgJson.payload;
  if (!isRecord(payload) || !Array.isArray(payload.headers)) return null;
  const headers = payload.headers as Array<{ name?: unknown; value?: unknown }>;
  const subject = pickHeader(headers, "subject") || gmailSays("gmail.mail.no-subject");
  const from = pickHeader(headers, "from");
  const directlyAddressed = headerContainsEmail(pickHeader(headers, "to"), opts.accountEmail)
    || headerContainsEmail(pickHeader(headers, "cc"), opts.accountEmail);
  const normalizedLabels = Array.from(new Set(opts.labelIds.map((label) => label.toUpperCase())));
  const attentionMatches = [
    ...(normalizedLabels.includes("STARRED") ? ["starred"] : []),
    ...(normalizedLabels.includes("IMPORTANT") ? ["important"] : []),
    ...(directlyAddressed && !isAutomatedMail(headers) ? ["direct_recipient"] : []),
  ];
  const snippet = typeof msgJson.snippet === "string" ? msgJson.snippet : "";
  const id = typeof msgJson.id === "string" && msgJson.id ? msgJson.id : fallbackId;
  return {
    externalId: `gmail-msg-${id}`,
    title: subject,
    summary: snippet || subject,
    url: `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(opts.accountEmail)}#all/${encodeURIComponent(id)}`,
    occurredAt: gmailMessageOccurredAt(msgJson, headers, opts.nowMs),
    kind: "message",
    priority: attentionMatches.length ? "high" : "medium",
    tags: [
      "gmail",
      ...normalizedLabels
        .filter((label) => ["INBOX", "UNREAD", "STARRED", "IMPORTANT"].includes(label))
        .map((label) => `label:${label.toLowerCase()}`),
    ],
    author: from,
    attention: attentionMatches.length
      ? {
          reason: "source_rule",
          detail: {
            rule: "gmail_attention_v1",
            matched_by: attentionMatches,
            system_labels: normalizedLabels.filter((label) => ["STARRED", "IMPORTANT"].includes(label)),
          },
        }
      : false,
  };
}

// ── Live sync (profile watermark, messages.list, history.list, details) ─────

type ConnectorSyncFailure = Extract<IntegrationProviderSyncResult, { ok: false }>;

/** Gmail REST endpoints - kept exact for routing tests. */
export const GMAIL_HOST = "gmail.googleapis.com";
const GMAIL_BASE_PATH = "/gmail/v1/users/me";
export const PROFILE_PATH = `${GMAIL_BASE_PATH}/profile`;
const HISTORY_PATH = `${GMAIL_BASE_PATH}/history`;
const MESSAGES_PATH = `${GMAIL_BASE_PATH}/messages`;
const HISTORY_TYPES = ["messageAdded", "labelAdded"] as const;
const HISTORY_PAGE_RESULTS = 100;
const MESSAGE_DETAIL_HEADERS = ["Subject", "From", "To", "Cc", "Date", "Auto-Submitted", "Precedence", "List-Unsubscribe"];

function buildMessagesListUrl(opts: { pageToken?: string; query?: string }): string {
  const params = new URLSearchParams();
  if (opts.pageToken) params.set("pageToken", opts.pageToken);
  if (opts.query) params.set("q", opts.query);
  return `${MESSAGES_PATH}?${params.toString()}`;
}

function buildHistoryListUrl(opts: { startHistoryId: string; pageToken?: string; maxResults: number; historyTypes?: readonly string[] }): string {
  const params = new URLSearchParams({ startHistoryId: opts.startHistoryId, maxResults: String(opts.maxResults) });
  for (const historyType of opts.historyTypes ?? []) params.append("historyTypes", historyType);
  if (opts.pageToken) params.set("pageToken", opts.pageToken);
  return `${HISTORY_PATH}?${params.toString()}`;
}

function buildMessageDetailUrl(messageId: string): string {
  const params = new URLSearchParams({ format: "metadata" });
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

async function gmailGetJson(
  ctx: GmailFetchContext,
  url: string,
  stage: "profile" | "list" | "history" | "detail",
  opts?: { checkRouteId?: string; skipStatuses?: readonly number[]; staleOn404?: boolean },
): Promise<{ ok: true; json: Record<string, unknown> } | { ok: true; skipped: true } | ConnectorSyncFailure> {
  let res: Response;
  try { res = await ctx.fetchImpl(url, { headers: { Authorization: `Bearer ${ctx.token}` }, redirect: "error" }); }
  catch { return networkFailure(stage); }
  if (opts?.checkRouteId !== undefined) {
    const route = classifyGmailPath(url);
    if (route.kind !== "messages_detail" || route.messageId !== opts.checkRouteId) return providerFailure(stage, { reason: "malformed" });
  }
  if (opts?.skipStatuses?.includes(res.status)) return { ok: true, skipped: true };
  const boundaryFailure = await classifyGmailHttpBoundaryFailure(res, stage, ctx.nowMs);
  if (boundaryFailure) return boundaryFailure;
  if (opts?.staleOn404 && res.status === 404) return staleHistoryFailure();
  if (!res.ok) return providerFailure(stage, { httpStatus: res.status, reason: "http" });
  let json: unknown;
  try { json = await res.json(); } catch { return providerFailure(stage, { reason: "malformed" }); }
  if (!isRecord(json)) return providerFailure(stage, { reason: "malformed" });
  return { ok: true, json };
}

export async function runFullSync(ctx: GmailFetchContext): Promise<IntegrationProviderSyncResult> {
  // Capture a real provider high-water mark BEFORE listing messages.
  const profile = await fetchProfileHighWaterMark(ctx);
  if (!profile.ok) return profile;

  const items: IntegrationProviderItem[] = [];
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

  const cursor = buildGmailLiveCursor({
    historyId: profile.historyId, at: nowIso(ctx.nowMs), provenance: "full_sync", scope: ctx.scope, accountEmail: profile.emailAddress,
  });
  if (!cursor.ok) return providerFailure("profile", { reason: "malformed" });
  return { ok: true, mode: "live", items, cursor: cursor.cursor };
}

async function fetchProfileHighWaterMark(ctx: GmailFetchContext): Promise<{ ok: true; historyId: string; emailAddress: string } | ConnectorSyncFailure> {
  const result = await gmailGetJson(ctx, `https://${GMAIL_HOST}${PROFILE_PATH}`, "profile");
  if (!result.ok) return result;
  if ("skipped" in result) return providerFailure("profile", { reason: "malformed" });
  const { historyId, emailAddress } = result.json;
  if (!isValidGmailHistoryId(historyId)) return providerFailure("profile", { reason: "malformed" });
  if (typeof emailAddress !== "string" || !emailAddress.trim() || emailAddress.length > 254 || /\s/.test(emailAddress.trim()) || !emailAddress.includes("@")) {
    return providerFailure("profile", { reason: "malformed" });
  }
  return { ok: true, historyId, emailAddress: emailAddress.trim().toLowerCase() };
}

async function fetchMessagesList(ctx: GmailFetchContext, pageToken?: string): Promise<{ ok: true; ids: string[]; nextPageToken?: string } | ConnectorSyncFailure> {
  const result = await gmailGetJson(ctx, `https://${GMAIL_HOST}${buildMessagesListUrl({ pageToken, query: ctx.scope })}`, "list");
  if (!result.ok) return result;
  if ("skipped" in result) return providerFailure("list", { reason: "malformed" });
  const messages = result.json.messages === undefined ? [] : result.json.messages;
  if (!Array.isArray(messages)) return providerFailure("list", { reason: "malformed" });
  const ids = new Set<string>();
  for (const raw of messages) {
    if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id) return providerFailure("list", { reason: "malformed" });
    ids.add(raw.id);
  }
  const next = result.json.nextPageToken;
  if (next !== undefined && (typeof next !== "string" || !next)) return providerFailure("list", { reason: "malformed" });
  return { ok: true, ids: [...ids], ...(next ? { nextPageToken: next } : {}) };
}

export async function runIncremental(ctx: GmailFetchContext, startCursor: GmailLiveCursor): Promise<IntegrationProviderSyncResult> {
  const profile = await fetchProfileHighWaterMark(ctx);
  if (!profile.ok) return profile;
  let state: GmailHistoryReduceState = initialGmailHistoryReduceState(startCursor);
  let pageToken: string | undefined;
  let completed: Extract<GmailHistoryPageDecision, { kind: "complete" }> | undefined;

  for (let i = 0; i < GMAIL_HISTORY_PAGE_LIMIT; i += 1) {
    const url = buildHistoryListUrl({ startHistoryId: startCursor.historyId, pageToken, maxResults: HISTORY_PAGE_RESULTS, historyTypes: HISTORY_TYPES });
    const result = await gmailGetJson(ctx, `https://${GMAIL_HOST}${url}`, "history", { staleOn404: true });
    if (!result.ok) return result;
    if ("skipped" in result) return providerFailure("history", { reason: "malformed" });
    const decision = reduceGmailHistoryPage(state, {
      historyId: result.json.historyId, nextPageToken: result.json.nextPageToken, history: result.json.history,
    }, { at: nowIso(ctx.nowMs), scope: ctx.scope, accountEmail: profile.emailAddress });
    if (decision.kind === "continue") {
      state = { messageIds: decision.messageIds, pagesSeen: decision.pagesSeen, cursor: decision.cursor, startHistoryId: decision.startHistoryId };
      pageToken = decision.nextPageToken;
    } else if (decision.kind === "complete") {
      completed = decision; break;
    } else return providerFailure("history", { reason: "malformed" });
  }
  if (!completed) return providerFailure("history", { reason: "malformed" });

  const details = await fetchDetails({ ctx, ids: completed.messageIds, accountEmail: profile.emailAddress });
  if (!details.ok) return details;
  const items: IntegrationProviderItem[] = [];
  for (const id of completed.messageIds) {
    if (details.raceSkipped.has(id)) continue;
    const item = details.byId.get(id);
    if (item) items.push(item);
  }
  return { ok: true, mode: "live", items, cursor: completed.candidateCursor };
}

async function fetchDetails(opts: { ctx: GmailFetchContext; ids: string[]; accountEmail: string }): Promise<{ ok: true; byId: Map<string, IntegrationProviderItem>; raceSkipped: Set<string> } | ConnectorSyncFailure> {
  const { ctx } = opts;
  const byId = new Map<string, IntegrationProviderItem>();
  const raceSkipped = new Set<string>();
  for (const id of opts.ids) {
    const result = await gmailGetJson(ctx, `https://${GMAIL_HOST}${buildMessageDetailUrl(id)}`, "detail", { checkRouteId: id, skipStatuses: [404, 410] });
    if (!result.ok) return result;
    if ("skipped" in result) { raceSkipped.add(id); continue; }
    const labelIds = getLabelIds(result.json);
    if (!labelIds) return providerFailure("detail", { reason: "malformed" });
    if (!gmailScopeMatchesLabels(ctx.scope, labelIds)) continue;
    const item = mapMessageDetailToItem(result.json, id, { accountEmail: opts.accountEmail, labelIds, nowMs: ctx.nowMs });
    if (!item) return providerFailure("detail", { reason: "malformed" });
    byId.set(id, item);
  }
  return { ok: true, byId, raceSkipped };
}

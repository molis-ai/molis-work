import { Buffer } from "node:buffer";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { IntegrationProviderItem, IntegrationProviderSyncResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SourceAttachment, SourceAttachmentLocation } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { MailFile, RecentMailReader } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import { actionErrorKind, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { htmlText, plainMarkdown } from "@molis-ai/molis-work-plugin-sdk/html-text";
import {
  buildGmailLiveCursor, GMAIL_HISTORY_PAGE_LIMIT, initialGmailHistoryReduceState, isValidGmailHistoryId, reduceGmailHistoryPage,
  type GmailHistoryPageDecision, type GmailHistoryReduceState, type GmailLiveCursor,
} from "./history-cursor.js";
import type { GmailFetch } from "./provider.js";
import {
  classifyGmailHttpBoundaryFailure, gmailSays, gmailScopeMatchesLabels, networkFailure, providerFailure,
  type GmailScope,
} from "./scope.js";

// ── Message parsing & recent mail reader ────────────────────────────────────

interface GmailPart { partId?: string; mimeType?: string; filename?: string; body?: { data?: string; size?: number; attachmentId?: string }; parts?: GmailPart[]; headers?: { name: string; value: string }[] }

/** A mail's parts nest a few levels; one made to nest without end is read this far. */
const PART_DEPTH = 12;

const partHeader = (part: GmailPart, name: string) => part.headers?.find(header => header.name.toLowerCase() === name)?.value ?? "";
/** A file of the mail, not words in it: it has a name, or its sender says it is one. */
const isFile = (part: GmailPart) => Boolean(part.filename) || /^\s*attachment\b/iu.test(partHeader(part, "content-disposition"));

const isText = (part: GmailPart) => part.mimeType === "text/plain" || part.mimeType === "text/html";

interface BodyText { text: string; incomplete: boolean }
const hasWholeBody = (part: BodyText) => !part.incomplete && !!part.text.trim();

/** An alternative is a whole representation of the mail. A readable first paragraph in a mixed part is not enough. */
function messageText(part: GmailPart, depth = 0): BodyText {
  if (depth > PART_DEPTH || isFile(part)) return { text: "", incomplete: false };
  if (part.parts?.length) {
    const parts = part.parts.map(child => messageText(child, depth + 1));
    if (part.mimeType === "multipart/alternative") {
      return parts.find(hasWholeBody) ?? parts.find(child => child.text.trim()) ?? { text: "", incomplete: parts.some(child => child.incomplete) };
    }
    return { text: parts.map(child => child.text).filter(text => text.trim()).join("\n\n"), incomplete: parts.some(child => child.incomplete) };
  }
  if (!isText(part)) return { text: "", incomplete: false };
  if (!part.body?.data) return { text: "", incomplete: !!part.body?.attachmentId || (part.body?.size ?? 0) > 0 };
  const decoded = Buffer.from(part.body.data, "base64url").toString("utf8");
  return { text: part.mimeType === "text/html" ? htmlText(decoded, { markdown: true, links: true }).text : plainMarkdown(decoded), incomplete: false };
}

/** Reading a yielded part fills its body before traversal resumes. Stop at the first complete format, never halfway through a mixed one. */
function* missingText(part: GmailPart, depth = 0): Generator<GmailPart> {
  if (depth > PART_DEPTH || isFile(part)) return;
  if (!part.parts?.length) {
    if (isText(part) && !part.body?.data && part.body?.attachmentId) yield part;
    return;
  }
  const alternative = part.mimeType === "multipart/alternative";
  if (alternative && hasWholeBody(messageText(part, depth))) return;
  for (const child of part.parts) {
    yield* missingText(child, depth + 1);
    if (alternative && hasWholeBody(messageText(child, depth + 1))) return;
  }
}

/** Only body text uses this path automatically. A file is located separately, on demand. */
async function readMissingText(id: string, payload: unknown, read: (path: string) => Promise<GmailAnswer>): Promise<ConnectorSyncFailure | null> {
  if (!isRecord(payload)) return null;
  for (const { body } of missingText(payload as GmailPart)) {
    if (!body?.attachmentId || typeof body.attachmentId !== "string") continue;
    // A dot segment survives encodeURIComponent and would change the path of the account request.
    if (id === "." || id === ".." || body.attachmentId === "." || body.attachmentId === "..") continue;
    const result = await read(partUrl(id, body.attachmentId));
    if (!result.ok) return result;
    if ("json" in result && typeof result.json.data === "string") body.data = result.json.data;
  }
  return null;
}

/** Both interactive readers use the current account's request, which throws its own errors. If Google left a gap, say so before the text. */
export async function readMessageBody(id: string, payload: GmailPart, get: (path: string) => Promise<Record<string, unknown>>) {
  await readMissingText(id, payload, async path => ({ ok: true, json: await get(path) }));
  const { text: body, incomplete } = messageText(payload);
  if (!incomplete) return { body };
  const notice = gmailSays("gmail.mail.incomplete");
  return body.trim() ? { body: `${notice}\n\n${body}` } : { body: "", reason: notice };
}

/** A mail that is itself one file has no part to name: Google's id of the whole mail is empty. */
const WHOLE_MAIL = "mail";

/**
 * The files a mail came with, by their `partId`: Google's own id of a part stays the same, while its `attachmentId` is another one on every
 * read. A picture the text itself shows (`multipart/related` with a content id) is part of the text and is not listed.
 */
export function messageAttachments(part: GmailPart, depth = 0, related = false): SourceAttachment[] {
  if (depth > PART_DEPTH) return [];
  const media_type = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/u.test(part.mimeType ?? "") ? part.mimeType!.toLowerCase() : "application/octet-stream";
  if (isFile(part)) {
    const attachment_id = part.partId || (depth === 0 ? WHOLE_MAIL : "");
    if (!attachment_id || related && media_type.startsWith("image/") && partHeader(part, "content-id")) return [];
    return [{ attachment_id, name: part.filename || "noname", media_type, byte_length: Number.isSafeInteger(part.body?.size) ? part.body!.size! : null }];
  }
  return (part.parts ?? []).flatMap(child => messageAttachments(child, depth + 1, part.mimeType === "multipart/related"));
}

function partOf(part: GmailPart, id: string, depth = 0): GmailPart | null {
  if (part.partId ? part.partId === id : depth === 0 && id === WHOLE_MAIL) return part;
  if (depth > PART_DEPTH) return null;
  for (const child of part.parts ?? []) { const found = partOf(child, id, depth + 1); if (found) return found; }
  return null;
}

/** Gmail's recent mail: the 20 newest messages of the last 7 or 30 days, outside spam and trash, body text only. */
export const gmailRecentMail: RecentMailReader = {
  async read({ days }, control) {
    const account = control.account!;
    const label = (await account.describe()).display_name ?? "";
    const get = async (path: string) => {
      control.signal?.throwIfAborted();
      const { status, body } = await account.request({ url: `https://${GMAIL_HOST}${path}` });
      if (status < 200 || status >= 300) throw new ActionError("gmail.read_failed", "Gmail request failed",
        { kind: "upstream", details: { status }, text_key: "common.error.upstream" });
      try { return JSON.parse(body) as Record<string, unknown>; }
      catch { throw new ActionError("gmail.read_failed", "Gmail returned invalid JSON", { kind: "upstream", text_key: "common.error.upstream" }); }
    };
    const query = `newer_than:${days}d -in:spam -in:trash`;
    const listed = await get(`${MESSAGES_PATH}?maxResults=20&q=${encodeURIComponent(query)}`);
    const messages = Array.isArray(listed.messages) ? listed.messages.slice(0, 20) : [];
    const files: MailFile[] = [];
    for (const item of messages) {
      control.signal?.throwIfAborted();
      if (!item || typeof item.id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/u.test(item.id)) continue;
      const mail = await get(buildMessageDetailUrl(item.id));
      const payload = mail.payload as GmailPart | undefined;
      if (!payload) continue;
      const header = (name: string) => payload.headers?.find(h => h.name.toLowerCase() === name)?.value ?? "";
      const result = await readMessageBody(item.id, payload, get);
      const body = result.body.trim();
      if (!body) {
        files.push({ path: `${item.id}.md`, reason: result.reason ?? gmailSays("gmail.mail.no-body") });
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

const EXTERNAL_ID = "gmail-msg-";
/** A conversation is waited for: a mail that begins one makes it, and each that comes into it changes it. */
export const GMAIL_THREAD = "gmail_thread";
/** A mail may be listed this much later than it is dated. */
const LATE_MS = 60 * 60_000;

function mapMessageDetailToItem(
  msgJson: Record<string, unknown>,
  fallbackId: string,
  opts: { accountEmail: string; labelIds: string[]; nowMs?: number; outline?: boolean; /** It came in from then on, by Google's clock: an older one is listed for what was done to it since, and is no news of its conversation. */ newSince?: number },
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
  const { text, incomplete } = messageText(payload as GmailPart);
  const body = text.trim(), attachments = messageAttachments(payload as GmailPart), occurredAt = gmailMessageOccurredAt(msgJson, headers, opts.nowMs), { threadId } = msgJson;
  return {
    ...(typeof threadId === "string" && threadId && !(opts.newSince !== undefined && Date.parse(occurredAt) < opts.newSince) ? { message: { kind: GMAIL_THREAD, id: threadId, revision: id, ...(threadId === id ? { what: "made" as const } : {}) } } : {}),
    externalId: `${EXTERNAL_ID}${id}`,
    title: subject,
    summary: snippet || subject,
    ...(body ? { body } : {}),
    // An outline goes a few levels down, so one without any text may have it deeper.
    ...(incomplete || opts.outline && !body ? { body_omitted: "too_large" } : {}),
    ...(attachments.length ? { attachments } : {}),
    url: `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(opts.accountEmail)}#all/${encodeURIComponent(id)}`,
    occurredAt,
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
/** Mails of one batch of a full sync: each is held whole until the batch is stored, and the next batch goes on from its cursor. */
const FULL_SYNC_BATCH = 50;
/** A page Google refuses sooner than this after it listed it was not forgotten: beginning again would list and be refused the same way, without end. */
const PAGE_KEPT_MS = 60 * 60 * 1_000;
/** A message without its words: who, what and which files, however large the text is. */
const PART_FIELDS = (depth: number): string => `partId,mimeType,filename,headers,body(size,attachmentId)${depth > 0 ? `,parts(${PART_FIELDS(depth - 1)})` : ""}`;
const MESSAGE_OUTLINE_FIELDS = `id,threadId,labelIds,snippet,internalDate,payload(${PART_FIELDS(5)})`;

function buildMessagesListUrl(opts: { pageToken?: string; query?: string }): string {
  const params = new URLSearchParams({ maxResults: String(FULL_SYNC_BATCH) });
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

function buildMessageDetailUrl(messageId: string, outline = false): string {
  const params = new URLSearchParams({ format: "full", ...(outline ? { fields: MESSAGE_OUTLINE_FIELDS } : {}) });
  return `${MESSAGES_PATH}/${encodeURIComponent(messageId)}?${params.toString()}`;
}

export interface GmailFetchContext {
  fetchImpl: GmailFetch;
  token: string;
  scope: GmailScope;
  /** Deterministic clock for the cursor timestamp (tests only). */
  nowMs?: number;
}

type GmailAnswer = { ok: true; json: Record<string, unknown>; outline?: true } | { ok: true; skipped: true } | ConnectorSyncFailure;

async function gmailGetJson(
  ctx: GmailFetchContext,
  url: string,
  stage: "profile" | "list" | "history" | "detail",
  opts?: { checkRouteId?: string; skipStatuses?: readonly number[]; tooLarge?: () => Promise<GmailAnswer> },
): Promise<GmailAnswer> {
  let res: Response;
  try { res = await ctx.fetchImpl(url, { headers: { Authorization: `Bearer ${ctx.token}` }, redirect: "error" }); }
  catch (error) { return opts?.tooLarge && actionErrorKind(error) === "too_large" ? opts.tooLarge() : networkFailure(stage, error); }
  if (opts?.checkRouteId !== undefined) {
    const route = classifyGmailPath(url);
    if (route.kind !== "messages_detail" || route.messageId !== opts.checkRouteId) return providerFailure(stage, { reason: "malformed" });
  }
  if (opts?.skipStatuses?.includes(res.status)) return { ok: true, skipped: true };
  const boundaryFailure = await classifyGmailHttpBoundaryFailure(res, stage, ctx.nowMs);
  if (boundaryFailure) return boundaryFailure;
  if (!res.ok) return providerFailure(stage, { httpStatus: res.status, reason: "http" });
  let json: unknown;
  try { json = await res.json(); } catch { return providerFailure(stage, { reason: "malformed" }); }
  if (!isRecord(json)) return providerFailure(stage, { reason: "malformed" });
  return { ok: true, json };
}

/** What came into the range from then on, for somebody who begins to wait, and the position the mailbox had just before it was asked. */
export async function runSince(ctx: GmailFetchContext, since: string): Promise<IntegrationProviderSyncResult> {
  const profile = await fetchProfileHighWaterMark(ctx);
  if (!profile.ok) return profile;
  const list = await fetchMessagesList(ctx, undefined, `after:${Math.floor(Date.parse(since) / 1_000)}`);
  if (!list.ok) return list;
  const details = await fetchDetails({ ctx, ids: "ids" in list ? list.ids : [], accountEmail: profile.emailAddress });
  if (!details.ok) return details;
  const cursor = buildGmailLiveCursor({ historyId: profile.historyId, at: nowIso(ctx.nowMs), provenance: "full_sync", scope: ctx.scope, accountEmail: profile.emailAddress, listing: undefined });
  return cursor.ok ? { ok: true, mode: "live", items: [...details.byId.values()].reverse(), cursor: cursor.cursor } : providerFailure("profile", { reason: "malformed" });
}

/**
 * One batch of everything in the range, from the start or from where the last batch ended (`from`). History is followed from the position the
 * mailbox had before the first page, so what changes while the batches are read is read after them.
 */
export async function runFullSync(ctx: GmailFetchContext, from?: GmailLiveCursor): Promise<IntegrationProviderSyncResult> {
  let start: { historyId: string; emailAddress: string };
  if (from?.account_email) start = { historyId: from.historyId, emailAddress: from.account_email };
  else {
    // Capture a real provider high-water mark BEFORE listing messages.
    const profile = await fetchProfileHighWaterMark(ctx);
    if (!profile.ok) return profile;
    start = profile;
  }
  const pageToken = from?.account_email ? from.listing : undefined;
  const list = await fetchMessagesList(ctx, pageToken);
  if (!list.ok) return list;
  // Google no longer knows the page (the app was closed for long): the range is read from its start again, and what is here already stays one.
  if ("expired" in list) return Math.abs(Date.parse(nowIso(ctx.nowMs)) - Date.parse(from!.at)) < PAGE_KEPT_MS ? providerFailure("list", { httpStatus: 400, reason: "http" }) : runFullSync(ctx);
  if (list.nextPageToken !== undefined && list.nextPageToken === pageToken) return providerFailure("list", { reason: "malformed" });
  const details = await fetchDetails({ ctx, ids: list.ids, accountEmail: start.emailAddress });
  if (!details.ok) return details;
  const cursor = buildGmailLiveCursor({
    historyId: start.historyId, at: nowIso(ctx.nowMs), provenance: "full_sync", scope: ctx.scope, accountEmail: start.emailAddress, listing: list.nextPageToken,
  });
  if (!cursor.ok) return providerFailure("profile", { reason: "malformed" });
  return { ok: true, mode: "live", items: [...details.byId.values()], cursor: cursor.cursor, ...(list.nextPageToken ? { more: true } : {}) };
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

async function fetchMessagesList(ctx: GmailFetchContext, pageToken?: string, within = ""): Promise<{ ok: true; ids: string[]; nextPageToken?: string } | { ok: true; expired: true } | ConnectorSyncFailure> {
  const result = await gmailGetJson(ctx, `https://${GMAIL_HOST}${buildMessagesListUrl({ pageToken, query: [ctx.scope, within].filter(Boolean).join(" ") })}`, "list", pageToken ? { skipStatuses: [400] } : undefined);
  if (!result.ok) return result;
  if ("skipped" in result) return { ok: true, expired: true };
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
    const result = await gmailGetJson(ctx, `https://${GMAIL_HOST}${url}`, "history", { skipStatuses: [404] });
    if (!result.ok) return result;
    // Gmail no longer keeps the position: history cannot say what changed since it, so the whole range is read again, once.
    if ("skipped" in result) return runFullSync(ctx);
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

  const details = await fetchDetails({ ctx, ids: completed.messageIds, accountEmail: profile.emailAddress, newSince: Date.parse(startCursor.at) - LATE_MS });
  if (!details.ok) return details;
  const items: IntegrationProviderItem[] = [];
  for (const id of completed.messageIds) {
    if (details.raceSkipped.has(id)) continue;
    const item = details.byId.get(id);
    if (item) items.push(item);
  }
  return { ok: true, mode: "live", items, cursor: completed.candidateCursor, ...(completed.more ? { more: true } : {}) };
}

async function fetchDetails(opts: { ctx: GmailFetchContext; ids: string[]; accountEmail: string; newSince?: number }): Promise<{ ok: true; byId: Map<string, IntegrationProviderItem>; raceSkipped: Set<string> } | ConnectorSyncFailure> {
  const { ctx } = opts;
  const byId = new Map<string, IntegrationProviderItem>();
  const raceSkipped = new Set<string>();
  for (const id of opts.ids) {
    const read = { checkRouteId: id, skipStatuses: [404, 410] };
    // One mail larger than a read may hold keeps its summary and its files, and does not stop the ones after it.
    const result = await gmailGetJson(ctx, `https://${GMAIL_HOST}${buildMessageDetailUrl(id)}`, "detail", { ...read, tooLarge: async () => {
      const outline = await gmailGetJson(ctx, `https://${GMAIL_HOST}${buildMessageDetailUrl(id, true)}`, "detail", read);
      return outline.ok && "json" in outline ? { ...outline, outline: true } : outline;
    } });
    if (!result.ok) return result;
    if ("skipped" in result) { raceSkipped.add(id); continue; }
    const labelIds = getLabelIds(result.json);
    if (!labelIds) return providerFailure("detail", { reason: "malformed" });
    if (!gmailScopeMatchesLabels(ctx.scope, labelIds)) continue;
    const failed = await readMissingText(id, result.json.payload, path =>
      gmailGetJson(ctx, `https://${GMAIL_HOST}${path}`, "detail", { skipStatuses: [404, 410], tooLarge: async () => ({ ok: true, skipped: true }) }));
    if (failed) return failed;
    const item = mapMessageDetailToItem(result.json, id, { accountEmail: opts.accountEmail, labelIds, nowMs: ctx.nowMs, outline: result.outline === true, newSince: opts.newSince });
    if (!item) return providerFailure("detail", { reason: "malformed" });
    byId.set(id, item);
  }
  return { ok: true, byId, raceSkipped };
}

const partUrl = (messageId: string, attachmentId: string) => `${MESSAGES_PATH}/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`;

/** Where one file of a mail is now. `null` when the mail or the part is gone. */
export async function locateAttachment(ctx: Pick<GmailFetchContext, "fetchImpl" | "token">, input: { item_id: string; attachment_id: string }): Promise<SourceAttachmentLocation | null> {
  const id = input.item_id.startsWith(EXTERNAL_ID) ? input.item_id.slice(EXTERNAL_ID.length) : "";
  if (!/^[a-zA-Z0-9_-]{1,128}$/u.test(id)) return null;
  const read = async (outline: boolean): Promise<{ kind: "part"; part: GmailPart | null } | { kind: "missing" } | { kind: "refused" }> => {
    const response = await ctx.fetchImpl(`https://${GMAIL_HOST}${buildMessageDetailUrl(id, outline)}`, { headers: { Authorization: `Bearer ${ctx.token}` }, redirect: "error" });
    if (response.status === 404 || response.status === 410) return { kind: "missing" };
    if (!response.ok) {
      if ((await classifyGmailHttpBoundaryFailure(response, "detail"))?.failure === "needs_auth") return { kind: "refused" };
      throw new Error(`Gmail message HTTP ${response.status}`);
    }
    const json: unknown = await response.json();
    return isRecord(json) && isRecord(json.payload) ? { kind: "part", part: partOf(json.payload as GmailPart, input.attachment_id) } : { kind: "missing" };
  };
  const outline = await read(true);
  if (outline.kind === "refused") return { refused: "needs_auth" };
  if (outline.kind === "missing") return null;
  let part = outline.part, full = false;
  // The outline goes a few levels down. A file deeper than that is looked for in the whole mail.
  if (!part) {
    const whole = await read(false);
    if (whole.kind === "refused") return { refused: "needs_auth" };
    if (whole.kind === "missing") return null;
    part = whole.part;
    full = true;
  }
  if (!part) return null;
  if (part.body?.attachmentId) {
    return { url: `https://${GMAIL_HOST}${partUrl(id, part.body.attachmentId)}`, json_field: { name: "data", encoding: "base64url" } };
  }
  // Google puts a very small file into the message itself.
  let data = part.body?.data;
  if (data === undefined && !full) {
    const whole = await read(false);
    if (whole.kind === "refused") return { refused: "needs_auth" };
    data = whole.kind === "part" ? whole.part?.body?.data : undefined;
  }
  return data === undefined ? null : { content_base64: Buffer.from(data, "base64url").toString("base64") };
}

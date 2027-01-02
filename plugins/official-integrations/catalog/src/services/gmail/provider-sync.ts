import { Buffer } from "node:buffer";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { IntegrationProviderItem, IntegrationProviderSyncResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SourceAttachment, SourceAttachmentLocation } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { MailFile, RecentMailReader } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import { actionErrorKind, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { htmlText, plainMarkdown } from "@molis-ai/molis-work-plugin-sdk/html-text";
import {
  buildGmailLiveCursor, GMAIL_HISTORY_PAGE_LIMIT, initialGmailHistoryReduceState, isGmailMessageId, isValidGmailHistoryId, normalizeAccountEmail, reduceGmailHistoryPage,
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

const mediaType = (part: GmailPart) => part.mimeType?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
const isText = (part: GmailPart) => ["text/plain", "text/html"].includes(mediaType(part));

interface BodyText { text: string; incomplete: boolean }
const hasWholeBody = (part: BodyText) => !part.incomplete && !!part.text.trim();

/** An alternative is a whole representation of the mail. A readable first paragraph in a mixed part is not enough. */
function messageText(part: GmailPart, depth = 0): BodyText {
  if (depth > PART_DEPTH || isFile(part)) return { text: "", incomplete: depth > PART_DEPTH };
  if (part.parts?.length) {
    const parts = part.parts.map(child => messageText(child, depth + 1));
    if (mediaType(part) === "multipart/alternative") {
      return parts.find(hasWholeBody) ?? parts.find(child => child.text.trim()) ?? { text: "", incomplete: parts.some(child => child.incomplete) };
    }
    return { text: parts.map(child => child.text).filter(text => text.trim()).join("\n\n"), incomplete: parts.some(child => child.incomplete) };
  }
  if (!isText(part)) return { text: "", incomplete: false };
  if (!part.body?.data) return { text: "", incomplete: !!part.body?.attachmentId || (part.body?.size ?? 0) > 0 };
  const decoded = Buffer.from(part.body.data, "base64url").toString("utf8");
  return { text: mediaType(part) === "text/html" ? htmlText(decoded, { markdown: true, links: true }).text : plainMarkdown(decoded), incomplete: false };
}

/** Reading a yielded part fills its body before traversal resumes. Stop at the first complete format, never halfway through a mixed one. */
function* missingText(part: GmailPart, depth = 0): Generator<GmailPart> {
  if (depth > PART_DEPTH || isFile(part)) return;
  if (!part.parts?.length) {
    if (isText(part) && !part.body?.data && part.body?.attachmentId) yield part;
    return;
  }
  const alternative = mediaType(part) === "multipart/alternative";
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
function* fileParts(part: GmailPart, depth = 0, related = false): Generator<{ id: string; part: GmailPart }> {
  if (depth > PART_DEPTH) return;
  if (isFile(part)) {
    const id = part.partId || (depth === 0 ? WHOLE_MAIL : "");
    if (id && !(related && mediaType(part).startsWith("image/") && partHeader(part, "content-id"))) yield { id, part };
    return;
  }
  for (const child of part.parts ?? []) yield* fileParts(child, depth + 1, mediaType(part) === "multipart/related");
}

export function messageAttachments(payload: GmailPart): SourceAttachment[] {
  return Array.from(fileParts(payload), ({ id, part }) => {
    const type = mediaType(part), size = part.body?.size;
    const media_type = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/u.test(type) ? type : "application/octet-stream";
    return { attachment_id: id, name: part.filename || gmailSays("gmail.mail.unnamed"), media_type,
      byte_length: size !== undefined && Number.isSafeInteger(size) && size >= 0 ? size : null };
  });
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
      if (!item || !isGmailMessageId(item.id)) continue;
      const mail = await get(buildMessageDetailUrl(item.id));
      if (mail.id !== undefined && mail.id !== item.id) throw new ActionError("gmail.read_failed", "Gmail returned a different message", { kind: "upstream", text_key: "common.error.upstream" });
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

function mapMessageDetailToItem(
  msgJson: Record<string, unknown>,
  id: string,
  opts: { accountEmail: string; labelIds: string[]; nowMs?: number; outline?: boolean },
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
  const { text, incomplete } = messageText(payload as GmailPart);
  const body = text.trim(), attachments = messageAttachments(payload as GmailPart);
  return {
    externalId: `${EXTERNAL_ID}${id}`,
    title: subject,
    summary: snippet || subject,
    ...(body ? { body } : {}),
    // An outline goes a few levels down, so one without any text may have it deeper.
    ...(incomplete || opts.outline && !body ? { body_omitted: "too_large" } : {}),
    ...(attachments.length ? { attachments } : {}),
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
/** Mails of one batch of a full sync: each is held whole until the batch is stored, and the next batch goes on from its cursor. */
const FULL_SYNC_BATCH = 50;
/** A page Google refuses sooner than this after it listed it was not forgotten: beginning again would list and be refused the same way, without end. */
const PAGE_KEPT_MS = 60 * 60 * 1_000;
/** A message without its words: who, what and which files, however large the text is. */
const PART_FIELDS = (depth: number): string => `partId,mimeType,filename,headers,body(size,attachmentId)${depth > 0 ? `,parts(${PART_FIELDS(depth - 1)})` : ""}`;
const MESSAGE_OUTLINE_FIELDS = `id,labelIds,snippet,internalDate,payload(${PART_FIELDS(5)})`;

function buildMessagesListUrl(opts: { pageToken?: string; query?: string }): string {
  const params = new URLSearchParams({ maxResults: String(FULL_SYNC_BATCH), fields: "nextPageToken,messages(id)" });
  if (opts.pageToken) params.set("pageToken", opts.pageToken);
  if (opts.query) params.set("q", opts.query);
  return `${MESSAGES_PATH}?${params.toString()}`;
}

function buildHistoryListUrl(opts: { startHistoryId: string; pageToken?: string; maxResults: number; historyTypes?: readonly string[] }): string {
  const params = new URLSearchParams({
    startHistoryId: opts.startHistoryId, maxResults: String(opts.maxResults),
    fields: "historyId,nextPageToken,history(id,messagesAdded(message(id)),labelsAdded(message(id)))",
  });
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
  if (opts?.checkRouteId !== undefined) {
    const route = classifyGmailPath(url);
    if (route.kind !== "messages_detail" || route.messageId !== opts.checkRouteId) return providerFailure(stage, { reason: "malformed" });
  }
  let res: Response;
  try { res = await ctx.fetchImpl(url, { headers: { Authorization: `Bearer ${ctx.token}` }, redirect: "error" }); }
  catch (error) { return opts?.tooLarge && actionErrorKind(error) === "too_large" ? opts.tooLarge() : networkFailure(stage, error); }
  if (opts?.skipStatuses?.includes(res.status)) return { ok: true, skipped: true };
  const boundaryFailure = await classifyGmailHttpBoundaryFailure(res, stage, ctx.nowMs);
  if (boundaryFailure) return boundaryFailure;
  if (!res.ok) return providerFailure(stage, { httpStatus: res.status, reason: "http" });
  let json: unknown;
  try { json = await res.json(); } catch { return providerFailure(stage, { reason: "malformed" }); }
  if (!isRecord(json) || opts?.checkRouteId !== undefined && json.id !== opts.checkRouteId) return providerFailure(stage, { reason: "malformed" });
  return { ok: true, json };
}

/**
 * One batch of everything in the range, from the start or from where the last batch ended (`from`). History is followed from the position the
 * mailbox had before the first page, so what changes while the batches are read is read after them.
 */
export async function runFullSync(ctx: GmailFetchContext, from?: GmailLiveCursor): Promise<IntegrationProviderSyncResult> {
  const profile = await fetchProfileHighWaterMark(ctx);
  if (!profile.ok) return profile;
  // A page token and the position before page one belong to the same mailbox.
  return listMailbox(ctx, profile, from?.account_email === profile.emailAddress ? from : undefined);
}

async function listMailbox(ctx: GmailFetchContext, start: { historyId: string; emailAddress: string }, from?: GmailLiveCursor): Promise<IntegrationProviderSyncResult> {
  const pageToken = from?.listing;
  const list = await fetchMessagesList(ctx, pageToken);
  if (!list.ok) return list;
  // Google no longer knows the page (the app was closed for long): the range is read from its start again, and what is here already stays one.
  if ("expired" in list) return Math.abs(Date.parse(nowIso(ctx.nowMs)) - Date.parse(from!.at)) < PAGE_KEPT_MS ? providerFailure("list", { httpStatus: 400, reason: "http" }) : runFullSync(ctx);
  if (list.nextPageToken !== undefined && list.nextPageToken === pageToken) return providerFailure("list", { reason: "malformed" });
  const details = await fetchDetails({ ctx, from: "listing", ids: list.ids, accountEmail: start.emailAddress });
  if (!details.ok) return details;
  const cursor = buildGmailLiveCursor({
    historyId: from?.historyId ?? start.historyId, at: nowIso(ctx.nowMs), provenance: "full_sync", scope: ctx.scope, accountEmail: start.emailAddress, listing: list.nextPageToken,
  });
  if (!cursor.ok) return providerFailure("profile", { reason: "malformed" });
  return { ok: true, mode: "live", items: [...details.byId.values()], cursor: cursor.cursor, ...(list.nextPageToken ? { more: true } : {}) };
}

async function fetchProfileHighWaterMark(ctx: GmailFetchContext): Promise<{ ok: true; historyId: string; emailAddress: string } | ConnectorSyncFailure> {
  const result = await gmailGetJson(ctx, `https://${GMAIL_HOST}${PROFILE_PATH}`, "profile");
  if (!result.ok) return result;
  if ("skipped" in result) return providerFailure("profile", { reason: "malformed" });
  const { historyId } = result.json, emailAddress = normalizeAccountEmail(result.json.emailAddress);
  if (!isValidGmailHistoryId(historyId) || !emailAddress) return providerFailure("profile", { reason: "malformed" });
  return { ok: true, historyId, emailAddress };
}

async function fetchMessagesList(ctx: GmailFetchContext, pageToken?: string): Promise<{ ok: true; ids: string[]; nextPageToken?: string } | { ok: true; expired: true } | ConnectorSyncFailure> {
  const result = await gmailGetJson(ctx, `https://${GMAIL_HOST}${buildMessagesListUrl({ pageToken, query: ctx.scope })}`, "list", pageToken ? { skipStatuses: [400] } : undefined);
  if (!result.ok) return result;
  if ("skipped" in result) return { ok: true, expired: true };
  const messages = result.json.messages === undefined ? [] : result.json.messages;
  if (!Array.isArray(messages)) return providerFailure("list", { reason: "malformed" });
  const ids = new Set<string>();
  for (const raw of messages) {
    if (!isRecord(raw) || !isGmailMessageId(raw.id)) return providerFailure("list", { reason: "malformed" });
    ids.add(raw.id);
  }
  const next = result.json.nextPageToken;
  if (next !== undefined && (typeof next !== "string" || !next)) return providerFailure("list", { reason: "malformed" });
  return { ok: true, ids: [...ids], ...(next ? { nextPageToken: next } : {}) };
}

export async function runIncremental(ctx: GmailFetchContext, startCursor: GmailLiveCursor): Promise<IntegrationProviderSyncResult> {
  const profile = await fetchProfileHighWaterMark(ctx);
  if (!profile.ok) return profile;
  if (startCursor.account_email && startCursor.account_email !== profile.emailAddress) return listMailbox(ctx, profile);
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

  const details = await fetchDetails({ ctx, from: "history", ids: completed.messageIds, accountEmail: profile.emailAddress });
  if (!details.ok) return details;
  const items: IntegrationProviderItem[] = [];
  for (const id of completed.messageIds) {
    if (details.raceSkipped.has(id)) continue;
    const item = details.byId.get(id);
    if (item) items.push(item);
  }
  return { ok: true, mode: "live", items, cursor: completed.candidateCursor, ...(completed.more ? { more: true } : {}) };
}

async function fetchDetails(opts: { ctx: GmailFetchContext; from: "listing" | "history"; ids: string[]; accountEmail: string }): Promise<{ ok: true; byId: Map<string, IntegrationProviderItem>; raceSkipped: Set<string> } | ConnectorSyncFailure> {
  const { ctx } = opts;
  const byId = new Map<string, IntegrationProviderItem>();
  const raceSkipped = new Set<string>();
  for (const id of opts.ids) {
    const read = { checkRouteId: id, skipStatuses: [404, 410] };
    // Gmail applies the query to messages.list, but history.list covers the mailbox. Check labels before requesting any content.
    if (opts.from === "history") {
      const path = `${MESSAGES_PATH}/${encodeURIComponent(id)}?format=minimal&fields=id,labelIds`;
      const current = await gmailGetJson(ctx, `https://${GMAIL_HOST}${path}`, "detail", read);
      if (!current.ok) return current;
      if ("skipped" in current) { raceSkipped.add(id); continue; }
      const labels = getLabelIds(current.json);
      if (!labels) return providerFailure("detail", { reason: "malformed" });
      if (!gmailScopeMatchesLabels(ctx.scope, labels)) continue;
    }
    // One mail larger than a read may hold keeps its summary and its files, and does not stop the ones after it.
    const result = await gmailGetJson(ctx, `https://${GMAIL_HOST}${buildMessageDetailUrl(id)}`, "detail", { ...read, tooLarge: async () => {
      const outline = await gmailGetJson(ctx, `https://${GMAIL_HOST}${buildMessageDetailUrl(id, true)}`, "detail", read);
      return outline.ok && "json" in outline ? { ...outline, outline: true } : outline;
    } });
    if (!result.ok) return result;
    if ("skipped" in result) { raceSkipped.add(id); continue; }
    // A label can change between requests. Do not read further parts or import a message that no longer matches.
    const labelIds = getLabelIds(result.json);
    if (!labelIds) return providerFailure("detail", { reason: "malformed" });
    if (!gmailScopeMatchesLabels(ctx.scope, labelIds)) continue;
    const failed = await readMissingText(id, result.json.payload, path =>
      gmailGetJson(ctx, `https://${GMAIL_HOST}${path}`, "detail", { skipStatuses: [404, 410], tooLarge: async () => ({ ok: true, skipped: true }) }));
    if (failed) return failed;
    const item = mapMessageDetailToItem(result.json, id, { accountEmail: opts.accountEmail, labelIds, nowMs: ctx.nowMs, outline: result.outline === true });
    if (!item) return providerFailure("detail", { reason: "malformed" });
    byId.set(id, item);
  }
  return { ok: true, byId, raceSkipped };
}

const partUrl = (messageId: string, attachmentId: string) => `${MESSAGES_PATH}/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`;

/** Where one file of a mail is now. `null` when the mail or the part is gone. */
export async function locateAttachment(ctx: Pick<GmailFetchContext, "fetchImpl" | "token">, input: { item_id: string; attachment_id: string }): Promise<SourceAttachmentLocation | null> {
  const id = input.item_id.startsWith(EXTERNAL_ID) ? input.item_id.slice(EXTERNAL_ID.length) : "";
  if (!isGmailMessageId(id)) return null;
  const read = async (outline: boolean): Promise<{ kind: "part"; part: GmailPart | null } | { kind: "missing" } | { kind: "refused" }> => {
    const response = await ctx.fetchImpl(`https://${GMAIL_HOST}${buildMessageDetailUrl(id, outline)}`, { headers: { Authorization: `Bearer ${ctx.token}` }, redirect: "error" });
    if (response.status === 404 || response.status === 410) return { kind: "missing" };
    if (!response.ok) {
      if ((await classifyGmailHttpBoundaryFailure(response, "detail"))?.failure === "needs_auth") return { kind: "refused" };
      throw new Error(`Gmail message HTTP ${response.status}`);
    }
    const json: unknown = await response.json();
    if (!isRecord(json) || json.id !== id || !isRecord(json.payload) || (!isRecord(json.payload.body) && !Array.isArray(json.payload.parts))) {
      throw new Error("Gmail message response is incomplete or mismatched");
    }
    for (const file of fileParts(json.payload as GmailPart)) if (file.id === input.attachment_id) return { kind: "part", part: file.part };
    return { kind: "part", part: null };
  };
  const outline = await read(true);
  if (outline.kind === "refused") return { refused: "needs_auth" };
  if (outline.kind === "missing") return null;
  let part = outline.part;
  // The outline omits inline data and deep parts. Use the complete response for both the content and its current download ID.
  if (!part || (!part.body?.attachmentId && part.body?.data === undefined)) {
    const whole = await read(false);
    if (whole.kind === "refused") return { refused: "needs_auth" };
    if (whole.kind === "missing") return null;
    part = whole.part;
  }
  if (!part) return null;
  const { attachmentId, data, size } = part.body ?? {};
  if (attachmentId !== undefined) {
    if (typeof attachmentId !== "string" || !attachmentId || attachmentId === "." || attachmentId === "..") throw new Error("Gmail attachment ID is invalid");
    return { url: `https://${GMAIL_HOST}${partUrl(id, attachmentId)}`, json_field: { name: "data", encoding: "base64url" } };
  }
  // Buffer.from skips invalid characters. Only accept the exact base64url representation, padded or unpadded.
  if (typeof data !== "string") throw new Error("Gmail attachment content is missing");
  const bytes = Buffer.from(data, "base64url"), encoded = bytes.toString("base64url");
  if ((size !== undefined && bytes.length !== size) || (data !== encoded && data !== encoded.padEnd(Math.ceil(encoded.length / 4) * 4, "="))) {
    throw new Error("Gmail attachment content is invalid or truncated");
  }
  return { content_base64: bytes.toString("base64") };
}

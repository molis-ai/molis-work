import { createHash } from "node:crypto";
import { createDefaultFeedParser } from "@adeptify/search-evidence-layer/feeds";
import { defineErrorCodes, type ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLocalOnlyHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { IntegrationProviderItem, IntegrationProviderPort, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SourcePresentation, SourcePresentationInput } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { isPublicAddress } from "@molis-ai/molis-work-contracts/platform/public-address";
import { pollingSource } from "@molis-ai/molis-work-plugin-sdk";

// ── Custom RSS & YouTube public feed validation ─────────────────────────────

/** What a custom RSS address is refused for: not a public https feed, or a feed that has its own source setup. */
export const rssErrors = defineErrorCodes("rss", {
  custom_url_invalid: "invalid",
  use_youtube_channel: "invalid",
});
export const CUSTOM_RSS_MAX_URL_LENGTH = 2048;

const IPV4_LITERAL = /^(?:\d{1,3}\.){3}\d{1,3}$/u;
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

function hostIsOrUnder(hostname: string, root: string): boolean {
  return hostname === root || hostname.endsWith(`.${root}`);
}

/**
 * The fetch form of a custom feed address: C-04 (SSRF) normalisation of the outgoing copy only (no fragment, no default port,
 * lower-case host). It is never the person's text: the owner that stores the source keeps the address exactly as typed beside it.
 */
export function normalizeCustomRssFeedUrl(value: string | undefined): string {
  const input = value?.trim() ?? "";
  const invalid = () => rssErrors.custom_url_invalid("Invalid public HTTPS feed URL", { key: "rss.error.address-invalid" });
  if (!input) throw invalid();
  if (input.length > CUSTOM_RSS_MAX_URL_LENGTH) {
    throw rssErrors.custom_url_invalid("Custom RSS URL exceeds the request limit", { key: "rss.error.address-too-long", args: { limit: CUSTOM_RSS_MAX_URL_LENGTH } });
  }
  let url: URL;
  try { url = new URL(input); } catch { throw invalid(); }
  if (url.protocol !== "https:" || url.username || url.password || (url.port !== "" && url.port !== "443")) throw invalid();
  url.hash = "";
  url.port = "";
  const host = url.hostname.replace(/\.$/u, "").toLowerCase();
  const labels = host.split(".");
  if (isLocalOnlyHostname(host) || IPV4_LITERAL.test(host) || labels.length < 2 || !labels.every(label => DNS_LABEL.test(label))) throw invalid();
  if (hostIsOrUnder(host, "youtube.com") || hostIsOrUnder(host, "youtu.be")) {
    throw rssErrors.use_youtube_channel("YouTube feed requires a public channel source", { key: "rss.error.use-channel" });
  }
  url.hostname = host;
  return url.toString();
}

/** A resolved address the fetch refuses: anything the platform's one table (S-10) does not call public (198.18.0.0/15 fake-IP proxy allowed). */
export function isDisallowedResolvedAddress(address: string): boolean {
  return !isPublicAddress(address.trim(), { fakeIpProxy: true });
}

/** What a YouTube channel is refused for: not a UC… channel id or a public channel address. */
export const youtubeErrors = defineErrorCodes("youtube", {
  channel_invalid: "invalid",
});
export const YOUTUBE_PUBLIC_FEED_HOST = "www.youtube.com";
export const YOUTUBE_PUBLIC_FEED_PATH = "/feeds/videos.xml";

const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/u;

/**
 * The channel id a public-channel pull fetches, read from what the person typed (a UC… id, or a /channel/ or feed address on
 * youtube.com only: C-04 SSRF host allowlist). It is the fetch form, never the person's text.
 */
export function normalizeYouTubeChannelId(value: string | undefined): string {
  const input = value?.trim() ?? "";
  let channelId = input;
  const invalid = (): ActionError => youtubeErrors.channel_invalid("Invalid YouTube channel ID or URL", { key: "rss.error.channel-invalid" });
  if (/^https?:\/\//iu.test(input)) {
    let url: URL;
    try { url = new URL(input); } catch { throw invalid(); }
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || !["youtube.com", "www.youtube.com"].includes(host) || url.username || url.password || url.port) throw invalid();
    const pathMatch = /^\/channel\/(UC[A-Za-z0-9_-]{22})\/?$/u.exec(url.pathname);
    if (pathMatch?.[1]) {
      channelId = pathMatch[1];
    } else if (host === YOUTUBE_PUBLIC_FEED_HOST && url.pathname === YOUTUBE_PUBLIC_FEED_PATH && url.searchParams.size === 1) {
      channelId = url.searchParams.get("channel_id") ?? "";
    } else {
      throw invalid();
    }
  }
  if (!CHANNEL_ID_RE.test(channelId)) throw invalid();
  return channelId;
}

export function youtubeChannelFeedUrl(channelId: string): string {
  return `https://${YOUTUBE_PUBLIC_FEED_HOST}${YOUTUBE_PUBLIC_FEED_PATH}?channel_id=${channelId}`;
}

// ── Feed body classification ────────────────────────────────────────────────

export type FeedBodyClass =
  | "rss_xml"
  | "html_waf_challenge"
  | "html_other"
  | "empty"
  | "unknown";

export interface FeedBodyClassification {
  class: FeedBodyClass;
  /** Safe machine code for lastErrorCode / SearchError.code */
  errorCode?: string;
  /** Diagnostic only. The source reports the failure by code. */
  reason: string;
}

/** Classify a response body (+ optional Content-Type). Does not throw; pure and deterministic. */
export function classifyFeedBody(
  body: string,
  contentType?: string | null,
): FeedBodyClassification {
  const trimmed = body.trim();
  if (!trimmed) {
    return { class: "empty", errorCode: "feed_empty_body", reason: "Feed response body is empty" };
  }
  const ct = (contentType ?? "").toLowerCase();
  const head = trimmed.slice(0, 800).toLowerCase();
  const looksXml =
    head.startsWith("<?xml") ||
    head.includes("<rss") ||
    head.includes("<feed") ||
    /application\/(rss|atom)\+xml|text\/xml|application\/xml/u.test(ct);

  // Classify the third-party envelope before inspecting embedded article HTML, including CDATA.
  const root = head.replace(/^(?:\s|<\?xml[^>]*>|<!--[\s\S]*?-->)+/u, "");
  if (/^<(?:rss|feed|rdf:rdf)(?:\s|>)/u.test(root) || (looksXml && !head.includes("<!doctype html") && !head.includes("<html"))) {
    return { class: "rss_xml", reason: "Feed response looks like RSS/Atom XML" };
  }
  if (head.includes("<!doctype html") || head.includes("<html") || ct.includes("text/html")) {
    // 兜底（决定 90）：第三方站点的拦截页不给结构化标记；命中只把这次抓取记为被拦，不做别的决定。
    const waf =
      /captcha|challenge|waf|security|verify|robot|access denied|ddos|火山|火山引擎|x-tt-system|geetest|cloudflare/iu.test(body.slice(0, 20_000)) ||
      /x-tt-system-error|proxy-status/iu.test(ct);
    return waf
      ? { class: "html_waf_challenge", errorCode: "feed_blocked_html", reason: "Feed response is an HTML verification challenge" }
      : { class: "html_other", errorCode: "feed_not_rss", reason: "Expected RSS or Atom but received HTML" };
  }
  return { class: "unknown", errorCode: "feed_parse_failed", reason: "Unrecognized feed response format" };
}

// ── Conditional HTTP cursor state & XML metadata ────────────────────────────

export interface RssFetchReceipt {
  status: number;
  not_modified: boolean;
  final_url: string;
  etag?: string;
  last_modified?: string;
  feed_title?: string;
  home_url?: string;
}

const RSS_HTTP_CURSOR_SCHEMA = "molis-work-rss-http-v1";
const MAX_HEADER_LENGTH = 1_024;
const MAX_URL_LENGTH = 2_048;
const MAX_TITLE_LENGTH = 240;
// Entries are remembered by a short hash, and only a document's first ones: a source cursor must stay within what a source presentation
// accepts (16 KB). Deeper entries are the feed's history.
const MARK_LENGTH = 8;
const MAX_MARKS = 800;
const markOf = (key: string): string => createHash("sha256").update(key).digest("base64url").slice(0, MARK_LENGTH);

export interface RssHttpState {
  readonly schema: typeof RSS_HTTP_CURSOR_SCHEMA;
  readonly etag?: string;
  readonly last_modified?: string;
  readonly final_url?: string;
  readonly feed_title?: string;
  readonly home_url?: string;
  readonly last_success_at?: string;
  /** Marks of the last document's entries a later pull does not owe: delivered, or already there when the feed was first read. */
  readonly read?: string;
  readonly consecutive_failures: number;
}

function plainRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function safeFailureCount(value: unknown): number {
  return Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 999 ? Number(value) : 0;
}
function optionalField<K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> {
  return value ? { [key]: value } as Partial<Record<K, string>> : {};
}
function safeText(value: unknown, maximum: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().replace(/\s+/gu, " ");
  return text && Array.from(text).length <= maximum ? text : undefined;
}
function safeHeader(value: unknown): string | undefined {
  const text = safeText(value, MAX_HEADER_LENGTH);
  return text && !/[\r\n]/u.test(text) ? text : undefined;
}
function safeHttpUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > MAX_URL_LENGTH) return undefined;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return undefined;
    url.hash = "";
    return url.toString();
  } catch {
    return undefined;
  }
}
function safeHttpsUrl(value: unknown): string | undefined {
  const url = safeHttpUrl(value);
  return url?.startsWith("https:") ? url : undefined;
}

const XML_ENTITIES: Readonly<Record<string, string>> = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&#39;": "'", "&amp;": "&" };
function decodeXmlText(value: string | undefined): string | undefined {
  return value?.replace(/<[^>]+>/gu, " ").replace(/&(?:lt|gt|quot|apos|#39|amp);/gu, entity => XML_ENTITIES[entity] ?? entity).replace(/\s+/gu, " ").trim();
}
function firstTagText(xml: string, tag: string): string | undefined {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "iu").exec(xml)?.[1]?.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gu, "$1").trim();
}
function atomLink(xml: string, rel: string): string | undefined {
  for (const match of xml.matchAll(/<link\b([^>]*?)\/?>/giu)) {
    const attrs = match[1] ?? "";
    const linkRel = /\brel\s*=\s*["']([^"']+)["']/iu.exec(attrs)?.[1] ?? "alternate";
    const href = /\bhref\s*=\s*["']([^"']+)["']/iu.exec(attrs)?.[1];
    if (linkRel === rel && href) return href;
  }
  return undefined;
}

export function readRssHttpState(cursor: unknown): RssHttpState {
  const state = plainRecord(plainRecord(cursor)?.rss_http);
  if (state?.schema !== RSS_HTTP_CURSOR_SCHEMA) return { schema: RSS_HTTP_CURSOR_SCHEMA, consecutive_failures: 0 };
  const lastSuccess = typeof state.last_success_at === "string" && Number.isFinite(Date.parse(state.last_success_at)) ? state.last_success_at : undefined;
  return {
    schema: RSS_HTTP_CURSOR_SCHEMA,
    ...optionalField("etag", safeText(state.etag, MAX_HEADER_LENGTH)),
    ...optionalField("last_modified", safeText(state.last_modified, MAX_HEADER_LENGTH)),
    ...optionalField("final_url", safeHttpsUrl(state.final_url)),
    ...optionalField("feed_title", safeText(state.feed_title, MAX_TITLE_LENGTH)),
    ...optionalField("home_url", safeHttpUrl(state.home_url)),
    ...optionalField("last_success_at", lastSuccess),
    ...(typeof state.read === "string" && state.read.length <= MAX_MARKS * MARK_LENGTH ? { read: state.read } : {}),
    consecutive_failures: safeFailureCount(state.consecutive_failures),
  };
}

/** `entries` is what a read document leaves: its marks, and whether entries the source owes are still unread. */
export function withRssHttpSuccess(cursor: unknown, receipt: RssFetchReceipt | null, completedAt: string, entries?: { read: string; unread: boolean }): unknown {
  const root = plainRecord(cursor) ?? {};
  const previous = readRssHttpState(cursor);
  const read = entries?.read ?? previous.read;
  const next: RssHttpState = {
    schema: RSS_HTTP_CURSOR_SCHEMA,
    // A validator kept over unread entries would be answered with 304 and hide them.
    ...(entries?.unread ? {} : {
      ...optionalField("etag", safeHeader(receipt?.etag) ?? (!receipt || receipt.not_modified ? previous.etag : undefined)),
      ...optionalField("last_modified", safeHeader(receipt?.last_modified) ?? (!receipt || receipt.not_modified ? previous.last_modified : undefined)),
    }),
    ...optionalField("final_url", safeHttpsUrl(receipt?.final_url) ?? previous.final_url),
    ...optionalField("feed_title", safeText(receipt?.feed_title, MAX_TITLE_LENGTH) ?? previous.feed_title),
    ...optionalField("home_url", safeHttpUrl(receipt?.home_url) ?? previous.home_url),
    ...(read === undefined ? {} : { read }),
    last_success_at: completedAt,
    consecutive_failures: 0,
  };
  return { ...root, rss_http: next };
}

export function withRssHttpFailure(cursor: unknown): { cursor: unknown; failures: number } {
  const root = plainRecord(cursor) ?? {};
  const previous = readRssHttpState(cursor);
  const failures = Math.min(previous.consecutive_failures + 1, 999);
  return { cursor: { ...root, rss_http: { ...previous, consecutive_failures: failures } }, failures };
}

export function extractRssDocumentMetadata(body: string, feedUrl: string): Pick<RssFetchReceipt, "feed_title" | "home_url"> {
  if (/<!DOCTYPE|<!ENTITY/iu.test(body)) return {};
  const isAtom = /<feed[\s>]/iu.test(body);
  const title = safeText(decodeXmlText(firstTagText(body, "title")), MAX_TITLE_LENGTH);
  const channel = /<channel(?:\s[^>]*)?>[\s\S]*?<\/channel>/iu.exec(body)?.[0];
  const rawHome = isAtom ? atomLink(body, "alternate") : firstTagText(channel ?? body, "link");
  let home: string | undefined;
  if (rawHome && rawHome.length <= MAX_URL_LENGTH) {
    try { home = safeHttpUrl(new URL(decodeXmlText(rawHome) ?? rawHome, feedUrl).toString()); } catch { /* ignore invalid link */ }
  }
  return { ...optionalField("feed_title", title), ...optionalField("home_url", home) };
}

// ── Polling source adapter ──────────────────────────────────────────────────

export function rssSourcePresentation({ cursor }: SourcePresentationInput): SourcePresentation {
  const state = readRssHttpState(cursor);
  return { conditional_request: state.etag ? "etag" : state.last_modified ? "last-modified" : state.last_success_at ? "unvalidated" : "not-fetched", home_url: state.home_url ?? null };
}

export function rssSources(manifest: PluginManifest) {
  return {
    "custom-rss": pollingSource({ manifest, normalize: values => ({ feed_url: normalizeCustomRssFeedUrl(values.feed_url) }), createProvider: () => reader(true) }),
    "youtube-channel": pollingSource({ manifest, normalize: values => ({ channel_id: normalizeYouTubeChannelId(values.channel_id) }), createProvider: () => reader(false) }),
  };
}

function reader(conditional: boolean): IntegrationProviderPort {
  return {
    type: "rss",
    async health() { return { ok: true, status: "connected", message: "" }; },
    async sync({ cursor }, control) {
      const previous = readRssHttpState(cursor);
      let receipt: RssFetchReceipt | undefined;
      const receipts = () => receipt ? [{ status: receipt.status, not_modified: receipt.not_modified, final_url: receipt.final_url,
        validator: receipt.etag ? "etag" : receipt.last_modified ? "last_modified" : "none",
        ...(receipt.feed_title ? { feed_title: receipt.feed_title } : {}), ...(receipt.home_url ? { home_url: receipt.home_url } : {}) }] : [];
      const limits = control.limits ?? {};
      const budget = { ...limits, providerCalls: 1, bytes: 0 };
      const failure = (error_code: string) => {
        const failed = conditional ? withRssHttpFailure(cursor) : undefined;
        const configuration = ["feed_parse_failed", "feed_not_rss", "provider_protocol_invalid", "plan_invalid"].includes(error_code);
        return { ok: false, mode: "live", failure: configuration ? "configuration" : "provider", message: error_code,
          httpStatus: receipt?.status, cursor: failed?.cursor,
          details: { outcome: "failed", requirement_met: false, error_code, receipts: receipts(), budget, warnings: [],
            recovery: !failed ? undefined : configuration ? "fix_configuration" : failed.failures >= 3 ? "retry" : undefined } } as const;
      };
      const items: IntegrationProviderItem[] = [];
      let partial = false;
      let entries: { read: string; unread: boolean } | undefined;
      try {
        const response = await control.request!(conditional ? {
          ...(previous.etag ? { etag: previous.etag } : {}), ...(previous.last_modified ? { last_modified: previous.last_modified } : {}),
        } : undefined);
        const { status, body, final_url, etag, last_modified, content_type } = response;
        receipt = { status, not_modified: status === 304, final_url, etag, last_modified };
        if (status !== 304) {
          if (status < 200 || status >= 300) return failure("provider_unavailable");
          const classification = classifyFeedBody(body, content_type ?? null);
          if (classification.class !== "rss_xml") return failure(classification.class === "empty" ? "feed_unavailable" : classification.errorCode ?? "feed_parse_failed");
          const parsed = await createDefaultFeedParser().parse({ xml: body, url: final_url });
          Object.assign(receipt, extractRssDocumentMetadata(body, final_url));
          const seen = new Set<string>();
          const found = parsed.entries.filter(entry => {
            const key = JSON.stringify([entry.url, entry.publishedAt ?? entry.updatedAt]);
            return !seen.has(key) && Boolean(seen.add(key));
          }).map(entry => ({ entry, mark: markOf(entry.id || entry.url) }));
          const tracked = found.slice(0, MAX_MARKS);
          // Nothing is remembered before the first read: it takes the newest entries, and what was older is not owed.
          const known = previous.read === undefined ? undefined : new Set(previous.read.match(/.{8}/gu) ?? []);
          const owed = known ? tracked.filter(row => !known.has(row.mark)) : found;
          const maxItems = limits.max_items ?? 20;
          // What is owed goes first; the rest of the batch reads the top of the document again, which is how an edit arrives.
          const order = known ? [...owed, ...tracked.slice(0, maxItems).filter(row => known.has(row.mark))] : owed;
          const taken = new Set<typeof found[number]>();
          for (const row of order) {
            const size = new TextEncoder().encode(row.entry.summary || row.entry.title).length;
            if (taken.size >= maxItems || limits.max_bytes && budget.bytes + size > limits.max_bytes) break;
            budget.bytes += size;
            taken.add(row);
          }
          partial = owed.some(row => !taken.has(row));
          entries = { unread: Boolean(known) && partial,
            read: tracked.filter(row => !known || known.has(row.mark) || taken.has(row)).map(row => row.mark).join("") };
          for (const { entry } of found.filter(row => taken.has(row))) {
            const published_at = entry.publishedAt ?? entry.updatedAt;
            const text = entry.summary || entry.title;
            items.push({ externalId: "feed:exact-1:" + (entry.id || entry.url), title: entry.title, summary: text, url: entry.url,
              author: entry.author, occurredAt: published_at, material: { text, content_type: "text/markdown", published_at,
                provenance: { providerId: "rss", feedUrl: final_url, author: entry.author, entryId: entry.id } } });
          }
        }
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
        return failure(receipt ? "feed_parse_failed" : ["provider_protocol_invalid", "content_too_large", "provider_not_configured"].includes(code) ? code : "feed_unavailable");
      }
      if (partial && !items.length) return failure("budget_exhausted");
      return { ok: true, mode: "live", items, cursor: conditional ? withRssHttpSuccess(cursor, receipt, new Date().toISOString(), entries) : cursor,
        details: { outcome: partial ? "partial" : "completed", requirement_met: true, receipts: receipts(), budget, warnings: partial ? ["budget_exhausted"] : [] } };
    },
  };
}

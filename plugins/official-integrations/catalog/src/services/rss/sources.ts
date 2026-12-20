import { createDefaultFeedParser } from "@adeptify/search-evidence-layer/feeds";
import type { IntegrationProviderItem, IntegrationProviderPort, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SourcePresentation, SourcePresentationInput } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import { normalizeCustomRssFeedUrl } from "./custom-rss.js";
import { normalizeYouTubeChannelId } from "./youtube-channel.js";
import { classifyFeedBody } from "./feed-body.js";
import { extractRssDocumentMetadata, readRssHttpState, withRssHttpFailure, withRssHttpSuccess, type RssFetchReceipt } from "./http-state.js";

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
          for (const entry of parsed.entries) {
            const published_at = entry.publishedAt ?? entry.updatedAt;
            const key = JSON.stringify([entry.url, published_at]);
            if (seen.has(key)) continue;
            seen.add(key);
            const text = entry.summary || entry.title;
            const size = new TextEncoder().encode(text).length;
            if (items.length >= (limits.max_items ?? 20) || limits.max_bytes && budget.bytes + size > limits.max_bytes) { partial = true; break; }
            budget.bytes += size;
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
      return { ok: true, mode: "live", items, cursor: conditional ? withRssHttpSuccess(cursor, receipt, new Date().toISOString()) : cursor,
        details: { outcome: partial ? "partial" : "completed", requirement_met: true, receipts: receipts(), budget, warnings: partial ? ["budget_exhausted"] : [] } };
    },
  };
}

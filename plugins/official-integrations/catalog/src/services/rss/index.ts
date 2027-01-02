import { pluginDefinition } from "../../account-fetch.js";
import { siteReaders } from "../../material-sites.js";
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { presets } from "./catalog.js";
import {
  rssSources, rssSourcePresentation, youtubeChannelFeedUrl, YOUTUBE_PUBLIC_FEED_HOST,
} from "./sources.js";
export {
  CUSTOM_RSS_MAX_URL_LENGTH, YOUTUBE_PUBLIC_FEED_HOST, YOUTUBE_PUBLIC_FEED_PATH,
  classifyFeedBody, extractRssDocumentMetadata, isDisallowedResolvedAddress,
  normalizeCustomRssFeedUrl, normalizeYouTubeChannelId, readRssHttpState,
  rssErrors, rssSourcePresentation, withRssHttpFailure, withRssHttpSuccess,
  youtubeChannelFeedUrl, youtubeErrors,
  type FeedBodyClass, type FeedBodyClassification, type RssFetchReceipt, type RssHttpState,
} from "./sources.js";
export * from "./catalog.js";

export const rssIntegrationManifest = {
  plugin_uuid: "92a2b080-d770-485a-b695-0bac9e9c0c46",
  name: "RSS",
  name_text: { key: "rss.directory.name" },
  summary: "Read updates from public RSS and Atom feeds you subscribe to.",
  summary_text: { key: "rss.directory.summary" },
  publisher: { publisher_id: "io.adeptify" },
  connection_services: [{
    service_id: "rss", auth_kind: "none", auth: { methods: [] }, group_id: "search",
    title: { key: "rss.directory.name" }, summary: { key: "rss.directory.summary" },
    origins: [...new Set([...presets.map(item => new URL(item.values.feed_url).origin), "https://" + YOUTUBE_PUBLIC_FEED_HOST])],
    capabilities: [{ label: { key: "rss.directory.summary" }, fulfillment: "live" }],
  }],
  integrations: [
    { integration_id: "bilibili", kind: "site_reader", hosts: ["b23.tv", "bilibili.com", "*.bilibili.com"] },
    { integration_id: "xiaohongshu", kind: "site_reader", hosts: ["xiaohongshu.com", "*.xiaohongshu.com"] },
    { integration_id: "custom-rss", kind: "source", service_id: "rss", title: { key: "rss.source.title" }, presentation: "rss-http",
      setup: { fields: [{ key: "feed_url", label: { key: "rss.source.address" }, editable: true }], presets, target: { transport: "https", url_field: "feed_url", reads_feeds: true } } },
    { integration_id: "youtube-channel", kind: "source", service_id: "rss", title: { key: "rss.channel.title" },
      setup: { fields: [{ key: "channel_id", label: { key: "rss.channel.address" }, pattern: "^UC[A-Za-z0-9_-]{22}$" }],
        target: { transport: "https", url_template: youtubeChannelFeedUrl("{channel_id}") } } },
  ],
  // R8 single-pull batch size; duration follows the caller's AbortSignal (no wall-clock deadline_ms kill).
  limits: { source_pull: { max_items: 20 } },
  source_presentations: ["rss-http"],
  runtime: { scope: "home" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "materials:fetch", reason: "Read public video subtitles and the titles, text, topics, and images of public posts", reason_text: { key: "rss.permission.pages.reason" } },
    { permission: "materials:read", reason: "Extract text from images in public posts", reason_text: { key: "rss.permission.images.reason" } },
    { permission: "sources:pull_public_feed", reason: "Read the public RSS and Atom feeds you subscribe to", reason_text: { key: "rss.permission.network.reason" } },
  ],
  artifacts: { produces: [], consumes: [] },
  ui: { contributions: ["settings.integration.rss"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "rss" } },
} as const satisfies PluginManifest;

export function createRssIntegrationPlugin(): PluginDefinition {
  return pluginDefinition({
    manifest: rssIntegrationManifest,
    async start() {
      return { site_readers: siteReaders, sources: rssSources(rssIntegrationManifest), presentSource: (_id, request) => rssSourcePresentation(request) };
    },
  });
}

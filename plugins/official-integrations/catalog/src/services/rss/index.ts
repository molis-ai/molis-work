import { siteReaders } from "../../material-sites/index.js";
import { providerLocale } from "../../provider-locale.js";
import type {
  PluginDefinition,
  PluginManifest,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { definePlugin } from "@molis-ai/molis-work-plugin-sdk";
import { presets } from "./catalog.js";
import { youtubeChannelFeedUrl, YOUTUBE_PUBLIC_FEED_HOST } from "./youtube-channel.js";
export { rssSourcePresentation } from "./sources.js";
import { rssSources, rssSourcePresentation } from "./sources.js";
export * from "./youtube-channel.js";

export const rssIntegrationManifest = {
  plugin_uuid: "92a2b080-d770-485a-b695-0bac9e9c0c46",
  name: "RSS",
  name_text: { key: "rss.directory.name" },
  summary: "读取你订阅的公开 RSS 与 Atom 源更新。",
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
      setup: { fields: [{ key: "feed_url", label: { key: "rss.source.address" }, editable: true }], presets, target: { transport: "https", url_field: "feed_url" } } },
    { integration_id: "youtube-channel", kind: "source", service_id: "rss", title: { key: "rss.channel.title" },
      setup: { fields: [{ key: "channel_id", label: { key: "rss.channel.address" }, pattern: "^UC[A-Za-z0-9_-]{22}$" }],
        target: { transport: "https", url_template: youtubeChannelFeedUrl("{channel_id}") } } },
  ],
  limits: { source_pull: { max_items: 20, deadline_ms: 60_000 } },
  source_presentations: ["rss-http"],
  runtime: { scope: "home" },
  entrypoints: [{ deployment: "local", entrypoint: "./dist/index.js" }],
  permissions: [
    { permission: "materials:fetch", reason: "读取公开视频字幕和笔记中的图片", reason_text: { key: "rss.permission.pages.reason" } },
    { permission: "materials:read", reason: "从公开笔记中的图片提取文字", reason_text: { key: "rss.permission.images.reason" } },
    { permission: "sources:pull_public_feed", reason: "读取你选择的公开 RSS 订阅地址", reason_text: { key: "rss.permission.network.reason" } },
  ],
  capabilities: {
    provides: ["connector.driver.rss.v1", "signal.adapter.rss.v1"],
  },
  artifacts: { produces: [], consumes: [] },
  ui: { contributions: ["settings.integration.rss"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "rss" } },
} as const satisfies PluginManifest;

export function createRssIntegrationPlugin() {
  const definition: PluginDefinition = definePlugin({
    manifest: rssIntegrationManifest,
    async start() {
      return { site_readers: siteReaders, sources: rssSources(rssIntegrationManifest), presentSource: (_id, request) => rssSourcePresentation(request) };
    },
  });
  return {
    ...definition,
    connectionText: {
      readLocale: (path: string) => providerLocale("rss", path),
    },
  };
}

export * from "./http-state.js";

export * from "./catalog.js";
export * from "./custom-rss.js";
export * from "./feed-body.js";

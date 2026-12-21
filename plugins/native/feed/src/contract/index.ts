// Feed's public contract (`@molis-ai/molis-work-plugin-feed/contract`, PG-111): its items, sources, signals and the listener's state.
// What the platform's source pull and an integration's adapter hand each other (`RawEventAdapter`, `RssFetchReceipt`) is the platform's.
export {
  FEED_CONTENT_REPLICA_ID,
  FEED_ITEM_PROVIDERS,
  feedErrors,
  type FeedApi,
  type FeedAttentionReason,
  type FeedAttentionRequest,
  type FeedCommands,
  type FeedEvent,
  type FeedEvents,
  type FeedItemDisposition,
  type FeedItemProvider,
  type FeedItemRecord,
  type FeedMaterialRecord,
  type FeedModuleDependencies,
  type FeedQuery,
  type IngestFeedItemInput,
} from "./feed.js";
export * from "./sources.js";
export * from "./signals.js";

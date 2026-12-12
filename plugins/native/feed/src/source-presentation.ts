import type { FeedSourceRecord } from "./projection.js";
import type { FeedItemProvider } from "./contract/feed.js";

export function feedSourceUiKind(source: Pick<FeedSourceRecord, "kind"> & Partial<Pick<FeedSourceRecord, "sync_kind">>): FeedItemProvider {
  if (source.kind === "research_library" || source.kind === "web_query") return "other";
  const provider = source.sync_kind ?? source.kind;
  if (provider === "github" || provider === "gmail" || provider === "connector") return provider;
  if (source.kind === "rss" || source.kind === "custom_rss" || provider === "public_source") return "rss";
  return "other";
}
/** Explicit public presentation references; the integration owns their interpretation. */
export function feedSourcePresentationId(source: Pick<FeedSourceRecord, "kind" | "sync_kind">): string | undefined {
  const kind = feedSourceUiKind(source);
  return kind === "rss" ? "rss-http" : kind === "gmail" ? "gmail-scope" : undefined;
}

import type { FeedSourceRecord, FeedSourceCatalogView } from "./projection.js";
import type { FeedItemProvider } from "./contract/feed.js";

export function feedSourceUiKind(source: Pick<FeedSourceRecord, "kind"> & Partial<Pick<FeedSourceRecord, "sync_kind">>): FeedItemProvider {
  if (source.kind === "web_query") return "other";
  const provider = source.sync_kind ?? source.kind;
  if (provider === "github" || provider === "gmail" || provider === "connector") return provider;
  if (provider === "public_source") return "subscription";
  return "other";
}
/** Explicit public presentation references; the integration owns their interpretation. */
export function feedSourcePresentationId(source: Pick<FeedSourceRecord, "definition_id" | "sync_kind">, catalog: readonly FeedSourceCatalogView[]): string | undefined {
  if (source.sync_kind === "gmail") return "gmail-scope";
  return catalog.find(item => item.id === source.definition_id)?.presentation;
}

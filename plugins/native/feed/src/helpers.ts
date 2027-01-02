import { DEFAULT_CONNECTION_SERVICE_CATEGORY, type ConnectionServiceCategory } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { safeExternalHref, t as uiText, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FeedItemProvider } from "./contract/feed.js";
import type { FeedItemRecord, FeedSourceCatalogView, FeedSourceRecord } from "./projection.js";

/** A source can be renamed after an article was captured. Both lists also search its current name. */
export function feedSourceMatches(name: string | undefined, query: string | undefined): boolean {
  return Boolean(query && name?.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
}

export function feedDisplayTitle(item: { item_id: string; title: string }): string {
  return item.title.trim() || tryUiText("feed.ui.untitled-message") || item.item_id;
}

/**
 * A project-journal row's reason in Feed's words (`feed.journal.*`): the reader's language when a call has one; a pull on a timer has
 * no reader, so there the reason is the sentence's key with its arguments, which names the same sentence in every language.
 */
export function journalReason(key: string, args?: TextArgs): string {
  return tryUiText(key, args) ?? (args ? `${key} ${JSON.stringify(args)}` : key);
}

/**
 * Puts a retained item's bodies back before it is shown. Handlers await it and never write after it.
 */
export type FeedHydrate = (item: FeedItemRecord) => FeedItemRecord | Promise<FeedItemRecord>;

/** A message can have its own body. For a pulled article, the retained body wins over its preview. */
export function feedItemBody(item: FeedItemRecord): string {
  return item.body || item.materials.map(material => material.content || material.preview).filter(Boolean).join("\n\n") || item.summary || "";
}

/** The text with the message's own web address under it, unless the text gives it already: what is made from the message can go back to it. */
export function withAddress(item: Pick<FeedItemRecord, "url">, text: string): string {
  const address = safeExternalHref(item.url);
  return address && !text.includes(item.url!) && !text.includes(address) ? [text, address].filter(Boolean).join("\n\n") : text;
}

/** The body as it is handed on, to a workflow or as chosen material: it says so when it is not the whole text. */
export const feedItemWhole = (item: FeedItemRecord): string => [feedItemBody(item), item.body_omitted ? uiText.text("feed.reader.body-omitted") : ""].filter(Boolean).join("\n\n");

/** Feed's built-in source types in previews and rule details. Custom source IDs belong to their providers. */
export function feedSourceKindName(kind: string): string {
  switch (kind) {
    case "web_query": return uiText.text("feed.sources.web-search");
    case "github": return uiText.text("feed.add-source.github");
    case "gmail": return uiText.text("feed.add-source.gmail");
    case "rss": return "RSS";
    default: return kind;
  }
}

/** BL-917: GitHub notifications and Gmail scopes have dedicated source kinds and setup forms. */
export function accountSyncKind(service: string, integration: string) {
  return service === integration && (service === "github" || service === "gmail") ? service : "connector";
}

/** The service whose record slot holds the person's binding. */
export function connectorSlotOf(source: Pick<FeedSourceRecord, "sync_kind" | "kind">): string | null {
  if (source.sync_kind === "github" || source.sync_kind === "gmail") return source.sync_kind;
  return source.sync_kind === "connector" ? source.kind : null;
}

/** The chosen source integration can have a different id from its connection service. */
export function integrationKeyOf(source: Pick<FeedSourceRecord, "sync_kind" | "kind" | "definition_id">): string | null {
  return source.sync_kind === "connector" ? source.definition_id : connectorSlotOf(source);
}

export type ServiceCategoryMap = ReadonlyMap<string, ConnectionServiceCategory | undefined>;

export function categoryForSource(categories: ServiceCategoryMap, source?: Pick<FeedSourceRecord, "sync_kind" | "kind">): ConnectionServiceCategory {
  const key = source && connectorSlotOf(source);
  return (key && categories.get(key)) || DEFAULT_CONNECTION_SERVICE_CATEGORY;
}

export function feedSourceUiKind(source: Pick<FeedSourceRecord, "kind"> & Partial<Pick<FeedSourceRecord, "sync_kind">>): FeedItemProvider {
  if (source.kind === "web_query") return "other";
  const provider = source.sync_kind ?? source.kind;
  if (provider === "github" || provider === "gmail" || provider === "connector") return provider;
  if (provider === "public_source") return "subscription";
  return "other";
}

/** Explicit public presentation references; the integration owns their interpretation. */
export function feedSourcePresentationId(source: Pick<FeedSourceRecord, "definition_id">, catalog: readonly FeedSourceCatalogView[]): string | undefined {
  return catalog.find(item => item.id === source.definition_id)?.presentation;
}

/** The pull intervals a source's settings offer, in minutes. */
const FEED_PULL_INTERVALS: readonly number[] = [15, 30, 60, 360, 720, 1440];

/** How often a source is pulled, said the way people say it. */
export function pullFrequencyText(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? uiText.text("feed.ui.every-day") : uiText.text("feed.ui.every-days", { count: minutes / 1440 });
  if (minutes % 60 === 0) return minutes === 60 ? uiText.text("feed.ui.hourly") : uiText.text("feed.ui.every-hours", { count: minutes / 60 });
  return uiText.text("feed.stage-ui.every-count-count", { count: minutes });
}

/** The choices of a frequency menu: the offered intervals, and the source's own among them where it has another. */
export function pullFrequencyChoices(current: number | null): number[] {
  return current === null || FEED_PULL_INTERVALS.includes(current) ? [...FEED_PULL_INTERVALS] : [...FEED_PULL_INTERVALS, current].sort((a, b) => a - b);
}

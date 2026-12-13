import { DEFAULT_CONNECTION_SERVICE_CATEGORY, type ConnectionServiceCategory } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { FeedSourceRecord } from "./projection.js";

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

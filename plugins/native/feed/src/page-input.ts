import { feedErrors } from "./contract/feed.js";
import type { FeedItemPage } from "./contract/feed-page.js";
import type { FeedPageRequest, StageRequest } from "./action-schema.js";
import { pageSize } from "./pagination.js";

export const FEED_PAGE_INPUTS = ["cursor", "page_size", "filter", "runs"];
export function routePage(input: StageRequest): FeedPageRequest {
  const size = input.page_size;
  if (typeof size === "string" && !/^[1-9][0-9]*$/.test(size)) throw feedErrors.invalid_transition("Invalid Feed page size", { key: "common.error.invalid" });
  return { ...(input.cursor === undefined ? {} : { cursor: input.cursor }), ...(input.filter === undefined ? {} : { filter: input.filter }),
    ...(size === undefined ? {} : { page_size: Number(size) }) };
}
const FILTER_KEYS = new Set(["item_id", "source_id", "search", "status", "unread", "since", "provider", "source_label", "sort"]);
function filters(value: string | undefined): Record<string, string> {
  if (value === undefined) return {};
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw feedErrors.invalid_transition("Feed filters are not valid JSON", { key: "common.error.invalid" }); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
    || Object.entries(parsed).some(([key, val]) => !FILTER_KEYS.has(key) || typeof val !== "string")) throw feedErrors.invalid_transition("Invalid Feed filter fields", { key: "common.error.invalid" });
  return parsed as Record<string, string>;
}
/** `runs`: one source whose earlier pulls continue from its run cursor, as `{"source_id":…,"cursor":…}`. */
export function earlierRunsInput(value: string | undefined): { source_id: string; cursor: string } | undefined {
  if (value === undefined) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw feedErrors.invalid_transition("Pull history cursor is not valid JSON", { key: "common.error.invalid" }); }
  const { source_id, cursor } = (parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}) as Record<string, unknown>;
  if (typeof source_id !== "string" || !source_id || typeof cursor !== "string" || !cursor || Object.keys(parsed as object).length !== 2)
    throw feedErrors.invalid_transition("Invalid pull history cursor", { key: "common.error.invalid" });
  return { source_id, cursor };
}
export function feedPageInput(page: FeedPageRequest): FeedItemPage {
  const input = filters(page.filter);
  const status = input.status ?? "all", sort = input.sort ?? "newest";
  if (!["all", "active", "feed", "saved", "promoted", "archived", "inbox"].includes(status)
    || !["newest", "oldest", "title", "source"].includes(sort) || input.unread !== undefined && !["true", "false"].includes(input.unread)
    || input.since !== undefined && !Number.isFinite(Date.parse(input.since))) throw feedErrors.invalid_transition("Invalid Feed filter value", { key: "common.error.invalid" });
  return { limit: pageSize(page), offset: 0, cursor: page.cursor, source_id: input.source_id, item_id: input.item_id, search: input.search,
    status: (status === "feed" ? "inbox" : status) as FeedItemPage["status"], sort: sort as FeedItemPage["sort"],
    unread: input.unread === undefined ? undefined : input.unread === "true",
    since: input.since, provider: input.provider, source_label: input.source_label };
}

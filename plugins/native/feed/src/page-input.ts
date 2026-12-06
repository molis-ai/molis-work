import { feedErrors } from "./contract/feed.js";
import type { FeedItemPage } from "./contract/feed-page.js";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageFields, pageSize } from "./pagination.js";

export type FeedPageRequest = PageRequest & { filter?: string };
export const FEED_PAGE_INPUTS = ["cursor", "page_size", "filter", "runs"];
export const feedPageSchema = { type: "object", properties: { ...pageFields, filter: { type: "string", maxLength: 2000 } } };
// Stage routes forward URL query parameters as strings. Direct action and HTTP callers use PageRequest.
export const stagePageFields = { ...pageFields, page_size: { anyOf: [pageFields.page_size, { type: "string", pattern: "^[1-9][0-9]*$" }] } };
export function routePage(input: { page_size?: number | string; cursor?: string | null; filter?: string }): FeedPageRequest {
  const size = input.page_size;
  if (typeof size === "string" && !/^[1-9][0-9]*$/.test(size)) throw feedErrors.invalid_transition("分页大小无效");
  return { ...(input.cursor === undefined ? {} : { cursor: input.cursor }), ...(input.filter === undefined ? {} : { filter: input.filter }),
    ...(size === undefined ? {} : { page_size: Number(size) }) };
}
const FILTER_KEYS = new Set(["item_id", "source_id", "search", "status", "unread", "since", "provider", "source_label", "sort"]);
function filters(value: string | undefined): Record<string, string> {
  if (value === undefined) return {};
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw feedErrors.invalid_transition("筛选参数无效"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
    || Object.entries(parsed).some(([key, val]) => !FILTER_KEYS.has(key) || typeof val !== "string")) throw feedErrors.invalid_transition("筛选参数无效");
  return parsed as Record<string, string>;
}
/** `runs`: one source whose earlier pulls continue from its run cursor, as `{"source_id":…,"cursor":…}`. */
export function earlierRunsInput(value: string | undefined): { source_id: string; cursor: string } | undefined {
  if (value === undefined) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw feedErrors.invalid_transition("拉取历史的分页位置无效"); }
  const { source_id, cursor } = (parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}) as Record<string, unknown>;
  if (typeof source_id !== "string" || !source_id || typeof cursor !== "string" || !cursor || Object.keys(parsed as object).length !== 2)
    throw feedErrors.invalid_transition("拉取历史的分页位置无效");
  return { source_id, cursor };
}
export function feedPageInput(page: FeedPageRequest): FeedItemPage {
  const input = filters(page.filter);
  const status = input.status ?? "all", sort = input.sort ?? "newest";
  if (!["all", "active", "feed", "saved", "promoted", "archived", "inbox"].includes(status)
    || !["newest", "oldest", "title", "source"].includes(sort) || input.unread !== undefined && !["true", "false"].includes(input.unread)
    || input.since !== undefined && !Number.isFinite(Date.parse(input.since))) throw feedErrors.invalid_transition("筛选参数无效");
  return { limit: pageSize(page), offset: 0, cursor: page.cursor, source_id: input.source_id, item_id: input.item_id, search: input.search,
    status: (status === "feed" ? "inbox" : status) as FeedItemPage["status"], sort: sort as FeedItemPage["sort"], unread: input.unread === "true",
    since: input.since, provider: input.provider, source_label: input.source_label };
}

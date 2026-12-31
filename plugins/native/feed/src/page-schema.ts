import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { pageSize as contractPageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { compareCodeUnits, finishCursorPage, isIsoTimestamp, isRecord, objectSchema as object, parseJsonTupleCursor } from "@molis-ai/molis-work-plugin-sdk";
import { FEED_PAGE_SIZE } from "./constants.js";
import { feedErrors, type FeedItemPage } from "./contract/feed.js";

export const cursorSchema = { anyOf: [{ type: "string" }, { type: "null" }] } as const;
export const pageFields = { cursor: cursorSchema, page_size: { type: "integer", minimum: 1 } } as const;

export function pageSize(request: PageRequest): number {
  try {
    return contractPageSize(request.page_size, FEED_PAGE_SIZE);
  } catch {
    throw feedErrors.invalid_transition("Invalid Feed page size", { key: "common.error.invalid" });
  }
}

export function pageOf<T>(rows: T[], size: number, key: (row: T) => string): Page<T> {
  return finishCursorPage(rows, size, key);
}

const invalidFeedCursor = (): never => {
  throw feedErrors.invalid_transition("Invalid Feed page cursor", { key: "common.error.invalid" });
};

export function cursorPair(cursor: string): [string, string] {
  return parseJsonTupleCursor(cursor, ["string", "string"], invalidFeedCursor) ?? invalidFeedCursor();
}

/** For directory projections whose provider supplies the complete authorized collection. */
export function keyedPage<T>(rows: readonly T[], request: PageRequest, key: (row: T) => string): Page<T> {
  const size = pageSize(request);
  const keys = rows.map(row => ({ row, id: key(row) }))
    .filter(entry => request.cursor == null || entry.id > request.cursor)
    .sort((a, b) => compareCodeUnits(a.id, b.id));
  return pageOf(keys.slice(0, size + 1).map(entry => entry.row), size, key);
}

export const text = { type: "string" } as const;
export const id = { type: "string", minLength: 1 } as const;
export const sourceId = { type: "string", minLength: 1, maxLength: 200 } as const;

const values = { type: "object", additionalProperties: text } as const;
/** A configured source's setup declares the fields inside values. */
export const registerInput = { type: "object", oneOf: [
  object({ kind: { const: "web_query" }, query: text, name: text }, ["kind", "query"]),
  object({ kind: { const: "address" }, url: { ...text, description: "The https address of an RSS or Atom feed itself, not of the page it belongs to. A feed the catalog has is added as that catalog source. YouTube's own feed addresses are not taken." },
    name: { ...text, description: "What the source is called in the list, such as the publication's name." } }, ["kind", "url"]),
  object({ kind: { const: "configured" }, integration_id: id, values, preset_id: id, name: text }, ["kind", "integration_id", "values"]),
] } as const;
export type FeedSourceRegistration = InferActionInput<typeof registerInput>;
/**
 * L5 / R8 physical upper bound for scheduled pull intervals (100 years in minutes):
 * keeps `now.getTime() + interval_minutes * 60_000` safely within JS `Date` physical range (`±8.64e15` ms)
 * and standard 4-digit ISO 8601 timestamps so oversized values fail cleanly at validation instead of throwing `RangeError`.
 */
export const MAX_FEED_INTERVAL_MINUTES = 52_560_000;
const manual = { mode: { const: "manual" } } as const;
const interval = { mode: { const: "interval" }, enabled: { type: "boolean" }, interval_minutes: { type: "integer", minimum: 1, maximum: MAX_FEED_INTERVAL_MINUTES } } as const;
export const scheduleInput = { type: "object", oneOf: [object({ source_id: sourceId, ...manual }), object({ source_id: sourceId, ...interval })] } as const;
const schedule = { oneOf: [object(manual), object(interval)] } as const;
export type ConfigureFeedSourceScheduleInput = InferActionInput<typeof schedule>;
export const addAccountInput = object({ service: { type: "string", minLength: 1 }, integration_id: { type: "string", minLength: 1 }, name: { type: "string", minLength: 1 } }, ["service", "name"]);
export type AddFeedAccountSourceInput = InferActionInput<typeof addAccountInput>;
export const updateSourceInput = object({ source_id: sourceId, name: text, description: text, scope: text, values }, ["source_id"]);
/** What a change of a source replaced: its settings, and how far its pulls had come. `values` are the person's own fields, checked again when they come back. */
export const sourceBefore = object({ name: text, description: text, scope: { type: ["string", "null"] }, values: { anyOf: [values, { type: "null" }] },
  status: { enum: ["active", "paused", "error", "disconnected"] }, enabled: { type: "boolean" },
  schedule: { oneOf: [object(manual), object({ ...interval, next_pull_at: { type: ["string", "null"] } })] },
  cursor: {}, last_sync_at: { type: ["string", "null"] }, last_outcome: { type: ["string", "null"] }, last_error_code: { type: ["string", "null"] } });
export type FeedSourceBefore = InferActionInput<typeof sourceBefore>;
/** What adding a source made. `former`: the same source deleted earlier with its history, whose capture rules the new one took over. */
export const sourceMade = object({ updated_at: id, former: { type: ["string", "null"] } });
export type FeedSourceMade = InferActionInput<typeof sourceMade>;
export type UpdateFeedSourceInput = Omit<InferActionInput<typeof updateSourceInput>, "source_id">;

export const reference = { type: "object", properties: { capability_id: id, provider_id: id }, required: ["capability_id", "provider_id"] } as const;
const match = { type: "object", description: "A new or enabled rule needs at least one nonblank condition in contains, source_id or source_kind.", properties: { contains: { type: "string" }, source_id: text, source_kind: text } } as const;
export type FeedOutRuleMatch = InferActionInput<typeof match>;
export const ruleFields = { name: { type: "string", minLength: 1 }, match, enabled: { type: "boolean" },
  judgment: { anyOf: [reference, { type: "null" }] }, admission: { enum: ["suggest", "inbox"] } } as const;
export const createRuleInput = object({ ...ruleFields, request_id: id }, ["name", "match"]);
export type FeedOutRuleWrite = Omit<InferActionInput<typeof createRuleInput>, "request_id">;

export const linkedContextInput = { type: "object", properties: { goal_id: { type: "string", minLength: 1 }, item_id: { type: "string", minLength: 1 } }, required: ["goal_id"] } as const;
export type LinkedContextInput = InferActionInput<typeof linkedContextInput>;
export const feedPageSchema = { type: "object", properties: { ...pageFields, filter: { type: "string" } } } as const;
export type FeedPageRequest = InferActionInput<typeof feedPageSchema>;
// Stage routes forward URL query parameters as strings. Direct action and HTTP callers use PageRequest.
export const stagePageFields = { ...pageFields, page_size: { anyOf: [pageFields.page_size, { type: "string", pattern: "^[1-9][0-9]*$" }] } } as const;
/** `runs`: the page read with one listed source's earlier runs, from that source's run cursor (see `earlierRunsInput`). */
export const stageInput = { type: "object", properties: { ...feedPageSchema.properties, ...stagePageFields, runs: { type: "string", maxLength: 2000 } } } as const;
export type StageRequest = InferActionInput<typeof stageInput>;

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
  if (!isRecord(parsed)
    || Object.entries(parsed).some(([key, val]) => !FILTER_KEYS.has(key) || typeof val !== "string")) throw feedErrors.invalid_transition("Invalid Feed filter fields", { key: "common.error.invalid" });
  return parsed as Record<string, string>;
}
/** `runs`: one source whose earlier pulls continue from its run cursor, as `{"source_id":…,"cursor":…}`. */
export function earlierRunsInput(value: string | undefined): { source_id: string; cursor: string } | undefined {
  if (value === undefined) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw feedErrors.invalid_transition("Pull history cursor is not valid JSON", { key: "common.error.invalid" }); }
  const { source_id, cursor } = isRecord(parsed) ? parsed : {};
  if (typeof source_id !== "string" || !source_id || typeof cursor !== "string" || !cursor || Object.keys(parsed as object).length !== 2)
    throw feedErrors.invalid_transition("Invalid pull history cursor", { key: "common.error.invalid" });
  return { source_id, cursor };
}
export function feedPageInput(page: FeedPageRequest): FeedItemPage {
  const input = filters(page.filter);
  const status = input.status ?? "all", sort = input.sort ?? "newest";
  if (!["all", "active", "feed", "saved", "promoted", "archived", "inbox"].includes(status)
    || !["newest", "oldest", "title", "source"].includes(sort) || input.unread !== undefined && !["true", "false"].includes(input.unread)
    || input.since !== undefined && !isIsoTimestamp(input.since)) throw feedErrors.invalid_transition("Invalid Feed filter value", { key: "common.error.invalid" });
  return { limit: pageSize(page), offset: 0, cursor: page.cursor, source_id: input.source_id, item_id: input.item_id, search: input.search,
    status: (status === "feed" ? "inbox" : status) as FeedItemPage["status"], sort: sort as FeedItemPage["sort"],
    unread: input.unread === undefined ? undefined : input.unread === "true",
    since: input.since, provider: input.provider, source_label: input.source_label };
}

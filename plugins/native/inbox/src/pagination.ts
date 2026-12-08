import type { ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { PAGE_REQUEST_PROPERTIES, pageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { collectPagesSync } from "@molis-ai/molis-work-plugin-sdk";
import { inboxErrors } from "./errors.js";

export const INBOX_PAGE_SIZE = 50;
export const pageFields = PAGE_REQUEST_PROPERTIES;
export const pageSchema = (item: ActionSchema) => ({ type: "object", properties: {
  items: { type: "array", items: item }, next_cursor: pageFields.cursor,
}, required: ["items", "next_cursor"] });

export function allInboxPages<T>(read: (request: PageRequest) => Page<T>, signal?: AbortSignal): T[] {
  return collectPagesSync(cursor => read({ cursor: cursor ?? null }), signal ? { signal } : undefined);
}

/** Pages and the judgment ledger return collections. Their cursors retain the sort values, even after a receipt disappears. */
export function recentPage<T>(records: readonly T[], request: PageRequest, at: (item: T) => string, id: (item: T) => string): Page<T> {
  const size = pageSize(request.page_size, INBOX_PAGE_SIZE);
  let after: readonly [string, string] | undefined;
  if (request.cursor != null) {
    let key: unknown;
    try { key = JSON.parse(request.cursor); } catch { /* Invalid cursor below. */ }
    if (!Array.isArray(key) || key.length !== 2 || typeof key[0] !== "string" || typeof key[1] !== "string") throw inboxErrors.invalid("翻页位置无效");
    after = [key[0], key[1]];
  }
  const compare = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
  const sorted = records.filter(item => !after || at(item) < after[0] || at(item) === after[0] && id(item) > after[1])
    .sort((a, b) => compare(at(b), at(a)) || compare(id(a), id(b)));
  const items = sorted.slice(0, size);
  const last = items.at(-1);
  return { items, next_cursor: last && items.length < sorted.length ? JSON.stringify([at(last), id(last)]) : null };
}

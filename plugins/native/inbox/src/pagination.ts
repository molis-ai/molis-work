import type { ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { inboxErrors } from "./errors.js";

export const INBOX_PAGE_SIZE = 50;
export const pageFields = { cursor: { type: ["string", "null"] }, page_size: { type: "integer", minimum: 1 } } as const;
export const pageSchema = (item: ActionSchema) => ({ type: "object", properties: {
  items: { type: "array", items: item }, next_cursor: pageFields.cursor,
}, required: ["items", "next_cursor"] });

export function allInboxPages<T>(read: (request: PageRequest) => Page<T>): T[] {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    const page = read({ cursor });
    for (const item of page.items) items.push(item);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return items;
}

/** Pages and the judgment ledger return collections. Their cursors retain the sort values, even after a receipt disappears. */
export function recentPage<T>(records: readonly T[], request: PageRequest, at: (item: T) => string, id: (item: T) => string): Page<T> {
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
  const items = sorted.slice(0, request.page_size ?? INBOX_PAGE_SIZE);
  const last = items.at(-1);
  return { items, next_cursor: last && items.length < sorted.length ? JSON.stringify([at(last), id(last)]) : null };
}

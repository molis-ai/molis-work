import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { compareCodeUnits, finishCursorPage } from "@molis-ai/molis-work-plugin-sdk";
import { FEED_PAGE_SIZE } from "./contract/feed-page.js";
import { feedErrors } from "./contract/feed.js";

export const cursorSchema = { anyOf: [{ type: "string" }, { type: "null" }] } as const;
export const pageFields = { cursor: cursorSchema, page_size: { type: "integer", minimum: 1 } } as const;

export function pageSize(request: PageRequest): number {
  const size = request.page_size ?? FEED_PAGE_SIZE;
  if (!Number.isSafeInteger(size) || size < 1) throw feedErrors.invalid_transition("Invalid Feed page size", { key: "common.error.invalid" });
  return Math.min(size, Number.MAX_SAFE_INTEGER - 1);
}

export function pageOf<T>(rows: T[], size: number, key: (row: T) => string): Page<T> {
  return finishCursorPage(rows, size, key);
}

export function cursorPair(cursor: string): [string, string] {
  let pair: unknown;
  try { pair = JSON.parse(cursor); } catch { /* Report the same input error for a malformed tuple. */ }
  if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || typeof pair[1] !== "string")
    throw feedErrors.invalid_transition("Invalid Feed page cursor", { key: "common.error.invalid" });
  return [pair[0], pair[1]];
}

/** For directory projections whose provider supplies the complete authorized collection. */
export function keyedPage<T>(rows: readonly T[], request: PageRequest, key: (row: T) => string): Page<T> {
  const size = pageSize(request);
  const keys = rows.map(row => ({ row, id: key(row) }))
    .filter(entry => request.cursor == null || entry.id > request.cursor)
    .sort((a, b) => compareCodeUnits(a.id, b.id));
  return pageOf(keys.slice(0, size + 1).map(entry => entry.row), size, key);
}

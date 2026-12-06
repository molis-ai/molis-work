import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { jellyAssert, jellyErrors } from "./error.js";

export const JELLY_PAGE_SIZE = 100;

export function pageSize(request: PageRequest): number {
  // Leave room for the lookahead row in SQLite's LIMIT.
  return Math.min(request.page_size ?? JELLY_PAGE_SIZE, Number.MAX_SAFE_INTEGER - 1);
}

/** The caller reads one extra row to distinguish a full final page from a page with a successor. */
export function pageOf<T>(rows: T[], size: number, cursorOf: (row: T) => string): Page<T> {
  if (rows.length <= size) return { items: rows, next_cursor: null };
  return { items: rows.slice(0, size), next_cursor: cursorOf(rows[size - 1]!) };
}

export function cursorFields(cursor: string): unknown[] {
  let value: unknown;
  try { value = JSON.parse(cursor); } catch { throw jellyErrors.invalid("分页游标无效"); }
  jellyAssert(Array.isArray(value), "分页游标无效");
  return value;
}

import { pageSize as validatePageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { finishCursorPage } from "@molis-ai/molis-work-plugin-sdk";
import { jellyAssert, jellyErrors } from "./error.js";

export const JELLY_PAGE_SIZE = 100;

export function pageSize(request: PageRequest): number {
  // Leave room for the lookahead row in SQLite's LIMIT.
  return Math.min(validatePageSize(request.page_size, JELLY_PAGE_SIZE), Number.MAX_SAFE_INTEGER - 1);
}

/** The caller reads one extra row to distinguish a full final page from a page with a successor. */
export function pageOf<T>(rows: T[], size: number, cursorOf: (row: T) => string): Page<T> {
  return finishCursorPage(rows, size, cursorOf);
}

export function cursorFields(cursor: string): unknown[] {
  let value: unknown;
  try { value = JSON.parse(cursor); } catch { throw jellyErrors.invalid("jelly.error.cursor-invalid", undefined, { key: "jelly.error.cursor-invalid" }); }
  jellyAssert(Array.isArray(value), "jelly.error.cursor-invalid");
  return value;
}

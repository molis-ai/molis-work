import { PAGE_REQUEST_PROPERTIES, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { arraySchema, finishCursorPage, objectSchema } from "@molis-ai/molis-work-plugin-sdk";
import { todoErrors } from "./error.js";

export const pageFields = PAGE_REQUEST_PROPERTIES;
export const pageOutput = (item: object) => objectSchema({ items: arraySchema(item), next_cursor: pageFields.cursor });

/** Read a page plus one lookahead row. Fifty is Todo's default, not a collection limit. */
export function pageSize(request: PageRequest): number {
  return Math.min(request.page_size ?? 50, Number.MAX_SAFE_INTEGER - 1);
}

export function cursorKey(request: PageRequest, length?: number): string[] | null {
  if (request.cursor == null) return null;
  try {
    const key: unknown = JSON.parse(request.cursor);
    if (Array.isArray(key) && key.length && (length === undefined || key.length === length) && key.every(part => typeof part === "string")) return key;
  } catch { /* Report malformed cursors through the action's normal error channel. */ }
  throw todoErrors.invalid("Invalid page cursor", { key: "common.error.invalid" });
}

export function finishPage<R, T>(rows: readonly R[], size: number, key: (row: R) => readonly string[], item: (row: R) => T): Page<T> {
  const page = finishCursorPage(rows, size, last => JSON.stringify(key(last)));
  return { items: page.items.map(item), next_cursor: page.next_cursor };
}

import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { datasetErrors } from "./error.js";

export const pageFields = { cursor: { type: ["string", "null"] }, page_size: { type: "integer", minimum: 1 } } as const;

export function pageSize(page: PageRequest): number {
  return Math.min(page.page_size ?? 50, Number.MAX_SAFE_INTEGER - 1);
}

export function cursorParts(cursor: string, count: number): string[] {
  try {
    const value: unknown = JSON.parse(cursor);
    if (Array.isArray(value) && value.length === count && value.every(part => typeof part === "string")) return value;
  } catch { /* invalid cursor */ }
  throw datasetErrors.invalid("分页游标无效");
}

export function pageOf<T>(rows: T[], size: number, key: (item: T) => string[]): Page<T> {
  return rows.length > size ? { items: rows.slice(0, size), next_cursor: JSON.stringify(key(rows[size - 1]!)) }
    : { items: rows, next_cursor: null };
}

/** Full projections, including the workflow picker and the search index, consume every page. */
export function allPages<T>(read: (page: PageRequest) => Page<T>): T[] {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    const page = read({ cursor });
    for (const item of page.items) items.push(item);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return items;
}

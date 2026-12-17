import { PAGE_REQUEST_PROPERTIES, pageSize as validatePageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { collectPagesSync, finishCursorPage } from "@molis-ai/molis-work-plugin-sdk";
import { datasetErrors } from "./error.js";

export const pageFields = PAGE_REQUEST_PROPERTIES;

export function pageSize(page: PageRequest): number {
  return Math.min(validatePageSize(page.page_size, 50), Number.MAX_SAFE_INTEGER - 1);
}

export function cursorParts(cursor: string, count: number): string[] {
  try {
    const value: unknown = JSON.parse(cursor);
    if (Array.isArray(value) && value.length === count && value.every(part => typeof part === "string")) return value;
  } catch { /* invalid cursor */ }
  throw datasetErrors.invalid("Invalid dataset page cursor", { key: "common.error.invalid" });
}

export function pageOf<T>(rows: T[], size: number, key: (item: T) => string[]): Page<T> {
  return finishCursorPage(rows, size, last => JSON.stringify(key(last)));
}

/** Full projections, including the workflow picker and the search index, consume every page. */
export function allPages<T>(read: (page: PageRequest) => Page<T>, signal?: AbortSignal): T[] {
  return collectPagesSync(cursor => read({ cursor: cursor ?? null }), signal ? { signal } : undefined);
}

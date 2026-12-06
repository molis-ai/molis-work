import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { scheduleErrors } from "./error.js";

/** Fifty rows is Schedule's default page, not a limit on what a project may hold. */
export const SCHEDULE_PAGE_SIZE = 50;

/** A page request as a read takes it. The stage passes its request parameters as text, so `page_size` may be a decimal string. */
export interface SchedulePageRequest extends Omit<PageRequest, "page_size"> {
  readonly page_size?: number | string;
}

export const pageFields = {
  cursor: { type: ["string", "null"], maxLength: 2000 },
  page_size: { anyOf: [{ type: "integer", minimum: 1 }, { type: "string", pattern: "^[1-9][0-9]{0,8}$" }] },
};

const invalid = () => scheduleErrors.task_invalid("分页位置无效", undefined, { key: "schedule.error.page-invalid" });

export function pageSize(request: SchedulePageRequest): number {
  const size = request.page_size === undefined ? SCHEDULE_PAGE_SIZE : Number(request.page_size);
  if (!Number.isSafeInteger(size) || size < 1) throw invalid();
  return Math.min(size, Number.MAX_SAFE_INTEGER - 1);
}

/** The sort key of the last row a page showed, or null for the first page. */
export function cursorKey(request: SchedulePageRequest): string[] | null {
  if (request.cursor == null) return null;
  try {
    const key: unknown = JSON.parse(request.cursor);
    if (Array.isArray(key) && key.length > 0 && key.every(part => typeof part === "string")) return key;
  } catch { /* A malformed cursor is the caller's to fix. */ }
  throw invalid();
}

/** `rows` holds up to one row past the page: it says whether another page follows. */
export function finishPage<T>(rows: readonly T[], size: number, key: (row: T) => readonly string[]): Page<T> {
  const more = rows.length > size;
  return { items: more ? rows.slice(0, size) : rows, next_cursor: more ? JSON.stringify(key(rows[size - 1]!)) : null };
}

/** Compares two sort keys part by part; `descending` marks the parts sorted from high to low. */
export function compareKeys(a: readonly string[], b: readonly string[], descending: readonly boolean[] = []): number {
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const left = a[index] ?? "", right = b[index] ?? "";
    if (left !== right) return (left < right ? -1 : 1) * (descending[index] ? -1 : 1);
  }
  return 0;
}

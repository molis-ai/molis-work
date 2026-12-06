import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { workflowsErrors } from "./error.js";

/** The paging fields of a list action's input, and the page it answers with. */
export const pageFields = {
  cursor: { type: ["string", "null"] },
  page_size: { type: "integer", minimum: 1 },
} as const;
export const pageOutput = (item: object) => ({ items: { type: "array", items: item }, next_cursor: pageFields.cursor });

/** Rows to read for one page. Fifty is Workflows' default, not a limit on the collection. */
export function pageSize(request: PageRequest): number {
  const size = request.page_size ?? 50;
  if (!Number.isInteger(size) || size < 1) throw workflowsErrors.invalid("每页条数必须是正整数");
  return Math.min(size, Number.MAX_SAFE_INTEGER - 1);
}

/** The sort key of the last row a previous page ended on, or null for the first page. */
export function cursorKey(request: PageRequest): readonly [string, string] | null {
  if (request.cursor == null) return null;
  try {
    const key: unknown = JSON.parse(request.cursor);
    if (Array.isArray(key) && key.length === 2 && typeof key[0] === "string" && typeof key[1] === "string") return [key[0], key[1]];
  } catch { /* Reported below, through the action's own error. */ }
  throw workflowsErrors.invalid("分页位置无效");
}

/** `rows` holds one row past the page when there is more; the cursor is the sort key of the page's last row. */
export function finishPage<R, T>(rows: readonly R[], size: number, key: (row: R) => readonly [string, string], item: (row: R) => T): Page<T> {
  const more = rows.length > size;
  return { items: (more ? rows.slice(0, size) : rows).map(item), next_cursor: more ? JSON.stringify(key(rows[size - 1]!)) : null };
}

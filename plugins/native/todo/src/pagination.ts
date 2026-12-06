import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { arraySchema, objectSchema } from "@molis-ai/molis-work-plugin-sdk";
import { todoErrors } from "./error.js";

export const pageFields = {
  cursor: { type: ["string", "null"] },
  page_size: { type: "integer", minimum: 1 },
};
export const pageOutput = (item: object) => objectSchema({ items: arraySchema(item), next_cursor: pageFields.cursor });

/** Read a page plus one lookahead row. Fifty is Todo's default, not a collection limit. */
export function pageSize(request: PageRequest): number {
  const size = request.page_size ?? 50;
  if (!Number.isInteger(size) || size < 1) throw todoErrors.invalid("每页条数必须是正整数");
  return Math.min(size, Number.MAX_SAFE_INTEGER - 1);
}

export function cursorKey(request: PageRequest, length?: number): string[] | null {
  if (request.cursor == null) return null;
  try {
    const key: unknown = JSON.parse(request.cursor);
    if (Array.isArray(key) && key.length && (length === undefined || key.length === length) && key.every(part => typeof part === "string")) return key;
  } catch { /* Report malformed cursors through the action's normal error channel. */ }
  throw todoErrors.invalid("分页位置无效");
}

export function finishPage<R, T>(rows: readonly R[], size: number, key: (row: R) => readonly string[], item: (row: R) => T): Page<T> {
  const more = rows.length > size;
  return { items: (more ? rows.slice(0, size) : rows).map(item), next_cursor: more ? JSON.stringify(key(rows[size - 1]!)) : null };
}

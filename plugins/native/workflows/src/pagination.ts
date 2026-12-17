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
  if (!Number.isInteger(size) || size < 1) throw workflowsErrors.invalid("Page size must be a positive integer", { key: "common.error.invalid" });
  return Math.min(size, Number.MAX_SAFE_INTEGER - 1);
}

/** The sort key of the last row a previous page ended on, or null for the first page. */
export function cursorKey(request: PageRequest): readonly [string, string] | null {
  if (request.cursor == null) return null;
  try {
    const key: unknown = JSON.parse(request.cursor);
    if (Array.isArray(key) && key.length === 2 && typeof key[0] === "string" && typeof key[1] === "string") return [key[0], key[1]];
  } catch { /* Reported below, through the action's own error. */ }
  throw workflowsErrors.invalid("Invalid workflow page cursor", { key: "common.error.invalid" });
}

/** `rows` holds one row past the page when there is more; the cursor is the sort key of the page's last row. */
export function finishPage<R, T>(rows: readonly R[], size: number, key: (row: R) => readonly [string, string], item: (row: R) => T): Page<T> {
  const more = rows.length > size;
  return { items: (more ? rows.slice(0, size) : rows).map(item), next_cursor: more ? JSON.stringify(key(rows[size - 1]!)) : null };
}

function compareTuple(left: readonly (string | number)[], right: readonly (string | number)[]): number {
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const a = left[index]!, b = right[index]!;
    if (typeof a !== typeof b) return typeof a < typeof b ? -1 : 1;
    if (a < b) return -1;
    if (a > b) return 1;
  }
  return left.length - right.length;
}

/**
 * Cursor-pages a list of choices (station start items, action steps, judgment rules) by a deterministic tuple key.
 * Validates `page_size` and `cursor` the same way SQL-backed pages do, and continues cleanly past a deleted boundary item.
 */
export function choicePage<T>(
  values: readonly T[],
  request: PageRequest,
  keyOf: (value: T) => readonly (string | number)[],
  keyTypes?: readonly ("string" | "number")[],
): Page<T> {
  const size = pageSize(request);
  let after: readonly (string | number)[] | null = null;
  if (request.cursor != null) {
    try {
      const parsed: unknown = JSON.parse(request.cursor);
      const valid = Array.isArray(parsed) && parsed.length > 0
        && (keyTypes ? parsed.length === keyTypes.length && parsed.every((part, index) => typeof part === keyTypes[index])
          : parsed.every(part => typeof part === "string" || typeof part === "number"));
      if (valid) after = parsed;
    } catch { /* Reported below through workflowsErrors.invalid. */ }
    if (after === null) throw workflowsErrors.invalid("Invalid choice page cursor", { key: "common.error.invalid" });
  }
  const entries = values.map(value => ({ value, key: keyOf(value) }))
    .filter(entry => after === null || compareTuple(entry.key, after) > 0)
    .sort((left, right) => compareTuple(left.key, right.key));
  const more = entries.length > size;
  return {
    items: (more ? entries.slice(0, size) : entries).map(entry => entry.value),
    next_cursor: more ? JSON.stringify(entries[size - 1]!.key) : null,
  };
}

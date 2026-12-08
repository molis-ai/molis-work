import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { arraySchema, objectSchema } from "@molis-ai/molis-work-plugin-sdk";
import { pagesErrors } from "./error.js";
import type { PagesSql, PagesSqlValue } from "./store.js";

export const pageFields = { cursor: { type: ["string", "null"] }, page_size: { type: "integer", minimum: 1 } } as const;
export const pageOutput = (item: object) => objectSchema({ items: arraySchema(item), next_cursor: pageFields.cursor });

export function pageSize(input: PageRequest): number {
  const size = input.page_size ?? 50;
  if (!Number.isInteger(size) || size < 1) throw pagesErrors.invalid("每页条数须为正整数");
  return Math.min(size, Number.MAX_SAFE_INTEGER - 1);
}

type Row = Readonly<Record<string, unknown>>;
type Key = string | number;

/** Each order expression comes from the store. The cursor contains its SQLite values, never its SQL or a row offset. */
export function readPage<T>(db: PagesSql, request: PageRequest, table: string, order: readonly string[], item: (row: Row) => T,
  options: { descending?: boolean; filter?: { column: string; value: string } } = {}): Page<T> {
  const size = pageSize(request), { filter, descending } = options;
  const predicates: string[] = [], values: PagesSqlValue[] = [];
  if (filter) { predicates.push(filter.column + " = ?"); values.push(filter.value); }
  if (request.cursor != null) {
    let key: unknown;
    try { key = JSON.parse(request.cursor); } catch { /* An opaque cursor must decode to this list's comparison tuple. */ }
    if (!Array.isArray(key) || key.length !== order.length || !key.every((part): part is Key => typeof part === "string" || Number.isFinite(part))) {
      throw pagesErrors.invalid("分页位置无效");
    }
    predicates.push(`(${order.join(", ")}) ${descending ? "<" : ">"} (${order.map(() => "?").join(", ")})`);
    values.push(...key);
  }
  const columns = order.map((column, i) => `${column} AS key${i}`);
  const ordering = order.map(column => column + (descending ? " DESC" : " ASC"));
  const where = predicates.length ? " WHERE " + predicates.join(" AND ") : "";
  const rows = db.all(`SELECT *, ${columns.join(", ")} FROM ${table}${where} ORDER BY ${ordering.join(", ")} LIMIT ?`, [...values, size + 1]);
  const more = rows.length > size;
  return { items: (more ? rows.slice(0, size) : rows).map(item),
    next_cursor: more ? JSON.stringify(order.map((_, i) => rows[size - 1]![`key${i}`])) : null };
}

/** Search, file entries and artifact backlinks have whole-collection contracts. */
export function allItems<T>(read: (request: PageRequest) => Page<T>): T[] {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    const page: Page<T> = read({ cursor });
    for (const item of page.items) items.push(item);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return items;
}

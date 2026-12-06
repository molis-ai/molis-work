import { pageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from "node:sqlite";


/** The SQL and ordered, non-null text columns come from the table owner. Together the columns uniquely identify a position. */
export function readSqliteKeysetPage(db: DatabaseSync, request: PageRequest, selectWhere: string,
  parameters: readonly SQLInputValue[], columns: readonly string[],
  reader: string, resource: readonly unknown[] = [selectWhere, parameters], key?: Uint8Array): Page<Record<string, SQLOutputValue>> {
  const size = pageSize(request.page_size, 200);
  const cursor = pageCursor(columns.map(() => "text" as const), reader, ["sqlite", columns, ...resource], key);
  const after = cursor.decode(request.cursor) ?? [];
  const order = columns.join(", ");
  const seek = after.length ? ` AND (${order}) > (${columns.map(() => "?").join(", ")})` : "";
  const items = db.prepare(`${selectWhere}${seek} ORDER BY ${order} LIMIT ?`).all(...parameters, ...after, BigInt(size) + 1n);
  if (items.length <= size) return { items, next_cursor: null };
  items.pop();
  const last = items[items.length - 1]!;
  return { items, next_cursor: cursor.encode(...columns.map(column => String(last[column]))) };
}

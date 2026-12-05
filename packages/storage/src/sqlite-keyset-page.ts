import type { DatabaseSync, SQLInputValue, SQLOutputValue } from "node:sqlite";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";

/** The SQL and ordered, non-null text columns come from the table owner. Together the columns uniquely identify a position. */
export function readSqliteKeysetPage(db: DatabaseSync, request: PageRequest, selectWhere: string,
  parameters: readonly SQLInputValue[], columns: readonly string[]): Page<Record<string, SQLOutputValue>> {
  const size = request.page_size ?? 200;
  if (!Number.isSafeInteger(size) || size < 1) throw new ActionError("actions.input_invalid", "每页条数必须为正整数");
  let after: string[] = [];
  if (request.cursor != null) {
    let value: unknown;
    try { value = JSON.parse(request.cursor); } catch { /* invalid position */ }
    if (!Array.isArray(value) || value.length !== columns.length || !value.every(part => typeof part === "string")) {
      throw new ActionError("actions.input_invalid", "分页游标无效");
    }
    after = value;
  }
  const order = columns.join(", ");
  const seek = after.length ? ` AND (${order}) > (${columns.map(() => "?").join(", ")})` : "";
  const items = db.prepare(`${selectWhere}${seek} ORDER BY ${order} LIMIT ?`).all(...parameters, ...after, BigInt(size) + 1n);
  if (items.length <= size) return { items, next_cursor: null };
  items.pop();
  const last = items[items.length - 1]!;
  return { items, next_cursor: JSON.stringify(columns.map(column => last[column])) };
}

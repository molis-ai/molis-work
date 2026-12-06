import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { DatasetSql } from "./store.js";
import { datasetErrors } from "./error.js";

export const pageFields = { cursor: { type: ["string", "null"] }, page_size: { type: "integer", minimum: 1 } };
export const nextCursor = { type: ["string", "null"] };

export function routePage({ query }: PluginRouteRequest): PageRequest {
  return { cursor: query.cursor ?? null, ...(query.page_size === undefined ? {} : { page_size: Number(query.page_size) }) };
}

// Use the values actually sorted by SQLite. A deleted boundary row is still a valid place to continue.
export function readPage<T>(db: DatasetSql, request: PageRequest, select: string, parameters: readonly (number | string | null)[],
  order: readonly string[], decode: (row: Readonly<Record<string, unknown>>) => T): Page<T> {
  const size = request.page_size ?? 50;
  let after: (string | number)[] = [];
  if (request.cursor != null) {
    try {
      const key: unknown = JSON.parse(request.cursor);
      if (!Array.isArray(key) || key.length !== order.length || !key.every(part => typeof part === "string" || typeof part === "number")) throw new Error();
      after = key;
    } catch { throw datasetErrors.invalid("分页位置无效"); }
  }
  const keys = order.join(", ");
  const where = after.length ? `WHERE (${keys}) > (${after.map(() => "?").join(", ")})` : "";
  const rows = db.all(`SELECT *, json_array(${keys}) AS page_cursor FROM (${select}) ${where} ORDER BY ${keys} LIMIT ?`,
    [...parameters, ...after, Math.min(size, Number.MAX_SAFE_INTEGER - 1) + 1]);
  return { items: rows.slice(0, size).map(decode), next_cursor: rows.length > size ? String(rows[size - 1]!.page_cursor) : null };
}

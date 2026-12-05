import type { SyncPortableRow } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { isRecord } from "./json-value.js";

/**
 * Splits a received object (D-03, "be liberal in what you accept") into the fields this version names and the rest. It must be a
 * non-null, non-array object; `invalid` is the owner's own refusal (it gets nothing here), so each owner keeps its error code.
 *
 * `fields` holds the named fields that are present; a field set to `undefined` counts as missing, `null` is present. `rest` holds
 * every other own field as it came: an owner that syncs keeps it and sends it back unchanged (decision 105), so a device on an older
 * version never drops what a newer one added. Both are fresh objects; `rest` is only ever data, so a key such as `__proto__` stays an
 * ordinary own field and never becomes a prototype, a column name or SQL. It checks no types and normalises nothing.
 */
export function splitFields<F extends string>(value: unknown, fields: readonly F[], invalid: (field?: string) => never): { fields: Partial<Record<F, unknown>>; rest: Record<string, unknown> } {
  if (!isRecord(value)) invalid();
  const named = new Set<string>(fields), result: Record<string, unknown> = {}, rest: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const item = value[key];
    if (item === undefined) continue;
    Object.defineProperty(named.has(key) ? result : rest, key, { value: item, enumerable: true, writable: true, configurable: true });
  }
  return { fields: result as Partial<Record<F, unknown>>, rest };
}

/**
 * `splitFields` where every named field must be present: a missing one goes to `invalid` with its name. Returns only the named
 * fields; an owner that keeps the rest calls `splitFields` itself.
 *
 * A device on a newer version reads an older copy that lacks a field it names. Where the owner can keep its local value, or the
 * column's default, it reads with `splitFields` and fills the gap (the platform's synced rows do: decision 105, recorded in
 * `docs/system/CONTRACT-CHANGES.md`); where it cannot, it reads with this and refuses.
 */
export function readFields<F extends string>(value: unknown, fields: readonly F[], invalid: (field?: string) => never): { [K in F]: unknown } {
  const { fields: result } = splitFields(value, fields, invalid);
  for (const field of fields) if (!Object.hasOwn(result, field)) invalid(field);
  return result as { [K in F]: unknown };
}

/** A cell a synced SQL row can carry: text, a finite number or null. */
export function portableCell(cell: unknown): cell is SyncPortableRow[string] {
  return cell === null || typeof cell === "string" || (typeof cell === "number" && Number.isFinite(cell));
}

/**
 * One received SQL row: `readFields` with every column, and each cell text, a finite number or null. A missing column
 * goes to `invalid`, a cell of another kind to `badCell` (defaults to `invalid`), so an owner can tell the two apart.
 */
export function readRow<C extends string>(
  value: unknown, columns: readonly C[], invalid: (field?: string) => never, badCell: (field?: string) => never = invalid,
): Record<C, SyncPortableRow[string]> {
  const row = readFields(value, columns, invalid);
  for (const column of columns) if (!portableCell(row[column])) badCell(column);
  return row as Record<C, SyncPortableRow[string]>;
}

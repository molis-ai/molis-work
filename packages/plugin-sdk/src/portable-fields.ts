import type { SyncPortableRow } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { isRecord } from "./json-value.js";

/**
 * Tolerant read of a received object (D-03, "be liberal in what you accept"): it must be a non-null, non-array object
 * and every named field must be present, but fields this version does not know are ignored. A field set to `undefined`
 * counts as missing; `null` is present.
 *
 * Returns a fresh object holding only the named fields, so unknown keys never reach comparison or storage. It checks
 * no types and normalises nothing: the owner runs its own checks on the returned object. `invalid` is the owner's own
 * refusal, so each owner keeps its error code; it gets the missing field's name, or nothing when `value` is not an object.
 *
 * Tolerance runs one way only. An older version ignores the fields a newer one added; a newer version reading an older
 * copy that lacks a field it needs still refuses. Reading older copies with a made-up default is a compatibility rule,
 * which needs its own entry in `docs/system/CONTRACT-CHANGES.md` and the user's approval first.
 */
export function readFields<F extends string>(value: unknown, fields: readonly F[], invalid: (field?: string) => never): { [K in F]: unknown } {
  if (!isRecord(value)) invalid();
  const result: Record<string, unknown> = {};
  for (const field of fields) {
    const item = Object.hasOwn(value, field) ? value[field] : undefined;
    if (item === undefined) invalid(field);
    result[field] = item;
  }
  return result as { [K in F]: unknown };
}

/**
 * One received SQL row: `readFields` with every column, and each cell text, a finite number or null. A missing column
 * goes to `invalid`, a cell of another kind to `badCell` (defaults to `invalid`), so an owner can tell the two apart.
 */
export function readRow<C extends string>(
  value: unknown, columns: readonly C[], invalid: (field?: string) => never, badCell: (field?: string) => never = invalid,
): Record<C, SyncPortableRow[string]> {
  const row = readFields(value, columns, invalid);
  for (const column of columns) {
    const cell = row[column];
    if (cell !== null && typeof cell !== "string" && (typeof cell !== "number" || !Number.isFinite(cell))) badCell(column);
  }
  return row as Record<C, SyncPortableRow[string]>;
}

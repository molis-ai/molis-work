import { compareCodeUnits, isNonBlankText, isPositiveSafeInteger, isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import type { SyncPortableRow } from "@molis-ai/molis-work-contracts/platform/plugin-sync";

export { compareCodeUnits, isNonBlankText, isPositiveSafeInteger, isRecord };

export function decodeMaterialHTMLEntities(source: string): string {
  const named: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return source.replace(/&(#(?:x[\da-f]+|\d+)|nbsp|amp|lt|gt|quot|apos);/giu, (whole, token: string) => { if (!token.startsWith("#")) return named[token.toLowerCase()] ?? whole; const code = token[1]?.toLowerCase() === "x" ? parseInt(token.slice(2), 16) : Number(token.slice(1)); return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ""; });
}

/** Parse stored JSON text, or answer `fallback` when the value is not a string or the text is not JSON. Owners read JSON
 * columns here: a broken or missing value must not take the reader down. The result is cast, not validated: pair it with
 * `isRecord` (or a declaration check) where the caller acts on fields. */
export function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/** Whether `value` is a non-empty string accepted as a finite timestamp by `Date.parse`. */
export function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && Number.isFinite(Date.parse(value));
}

/** Sort object keys recursively by raw UTF-16 code units; preserve values and array order. JavaScript still enumerates
 * integer-shaped keys first in numeric order, so they do not stay in that order; `canonicalJsonText` holds them to it.
 * Returns a new value; this does not validate or serialize non-JSON inputs. */
export function canonicalJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJsonValue);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => compareCodeUnits(left, right))
        .map(([key, item]) => [key, canonicalJsonValue(item)]),
    );
  }
  return value;
}

/** Stable JSON text with raw UTF-16 key order, including integer-shaped keys.
 * The default preserves JSON.stringify(canonicalJsonValue(value)) scalar and
 * toJSON behavior. Existing byte protocols can retain their own null or literal
 * treatment of unsupported scalars without invoking object toJSON methods. */
export function canonicalJsonText(value: unknown, unsupported: "null"): string;

export function canonicalJsonText(value: unknown, unsupported?: "omit" | "null" | "literal"): string | undefined;

export function canonicalJsonText(value: unknown, unsupported: "omit" | "null" | "literal" = "omit"): string | undefined {
  const serialize = (item: unknown): string | undefined => {
    if (Array.isArray(item)) {
      return `[${item.map(serialize).join(",")}]`;
    }
    if (item !== null && typeof item === "object") {
      const record = item as Record<string, unknown>;
      const fields = Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${serialize(record[key])}`);
      return `{${fields.join(",")}}`;
    }
    return JSON.stringify(item) ?? (unsupported === "null" ? "null" : undefined);
  };
  if (unsupported !== "omit") return serialize(value);
  const json = JSON.stringify(canonicalJsonValue(value));
  return json === undefined ? undefined : serialize(JSON.parse(json));
}

/**
 * A message with its `{name}` values filled in, the one way the platform and plugins fill them. `{name|one|other}` is the
 * word that agrees with the number given as `name`: `one` when it is 1, `other` otherwise, so English counts read right
 * ("{count} {count|file|files}" → "1 file", "3 files"). Chinese has no such word and does not write it. A name with no value
 * stays as written, and a value is put in as it is, never read again for names of its own. Self-contained, so a page's
 * script can carry it with `toString()`.
 */
export function fillMessage(text: string, values?: Readonly<Record<string, string | number>>): string {
  if (!values) return text;
  return text.replace(/\{([^{}|]+)(?:\|([^{}|]*)\|([^{}|]*))?\}/g, (all: string, name: string, one?: string, other?: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, name)) return all;
    const value = values[name]!;
    return one === undefined ? String(value) : Number(value) === 1 ? one : other!;
  });
}

/** Define an own enumerable, writable, configurable data property without triggering prototype setters (e.g. `__proto__`). */
export function setOwnProperty<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/** Merge preserved unknown `extras` under `known` fields via prototype-safe own-property definition (`known` wins on key collision). */
export function mergeOwnFields(
  extras: Readonly<Record<string, unknown>> | undefined,
  known: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  if (!extras) return { ...known };
  const merged: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(extras)) setOwnProperty(merged, key, value);
  for (const [key, value] of Object.entries(known)) setOwnProperty(merged, key, value);
  return merged;
}

/** Attach preserved unknown per-row `extras` keyed by `keyOf(row)` onto each row using prototype-safe own-property merging. */
export function mergeRowExtras<R extends Readonly<Record<string, unknown>>>(
  rows: readonly R[],
  keyOf: (row: R) => string,
  extras?: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): Record<string, unknown>[] {
  if (!extras) return rows.map(row => ({ ...row }));
  return rows.map(row => {
    const key = keyOf(row);
    return mergeOwnFields(Object.hasOwn(extras, key) ? extras[key] : undefined, row);
  });
}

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
    setOwnProperty(named.has(key) ? result : rest, key, item);
  }
  return { fields: result as Partial<Record<F, unknown>>, rest };
}

/**
 * `splitFields` where every named field must be present (a missing one goes to `invalid` with its name),
 * while still returning unknown `rest` fields for forward-compatible sync owners (decision 105).
 */
export function splitRequiredFields<F extends string>(
  value: unknown,
  fields: readonly F[],
  invalid: (field?: string) => never,
): { fields: { [K in F]: unknown }; rest: Record<string, unknown> } {
  const split = splitFields(value, fields, invalid);
  for (const field of fields) if (!Object.hasOwn(split.fields, field)) invalid(field);
  return split as { fields: { [K in F]: unknown }; rest: Record<string, unknown> };
}

/**
 * `splitFields` where every named field must be present: a missing one goes to `invalid` with its name. Returns only the named
 * fields; an owner that keeps the rest calls `splitRequiredFields` or `splitFields`.
 *
 * A device on a newer version reads an older copy that lacks a field it names. Where the owner can keep its local value, or the
 * column's default, it reads with `splitFields` and fills the gap (the platform's synced rows do: decision 105, recorded in
 * `docs/system/CONTRACT-CHANGES.md`); where it cannot, it reads with this and refuses.
 */
export function readFields<F extends string>(value: unknown, fields: readonly F[], invalid: (field?: string) => never): { [K in F]: unknown } {
  return splitRequiredFields(value, fields, invalid).fields;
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

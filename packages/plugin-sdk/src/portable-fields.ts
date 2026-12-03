import { isRecord } from "./json-value.js";

/** One SQL cell as it travels between devices: text, a finite number or null. */
export type PortableCell = string | number | null;

/**
 * Tolerant read of a received object (D-03, "be liberal in what you accept"): it must be a plain object and every
 * `required` field must be present, but fields this version does not know are ignored. A field set to `undefined`
 * counts as missing; `null` is present.
 *
 * Returns a fresh object holding only the named fields, so unknown keys never reach comparison or storage. It checks
 * no types and normalises nothing: the owner runs its own checks on the returned object. `invalid` is the owner's own
 * refusal, so each owner keeps its error code.
 */
export function readFields<R extends string, O extends string = never>(
  value: unknown, required: readonly R[], optional: readonly O[], invalid: () => never,
): { [K in R]: unknown } & { [K in O]?: unknown } {
  if (!isRecord(value)) invalid();
  const result: Record<string, unknown> = {};
  for (const field of required) {
    if (!Object.hasOwn(value, field) || value[field] === undefined) invalid();
    result[field] = value[field];
  }
  for (const field of optional) {
    if (Object.hasOwn(value, field) && value[field] !== undefined) result[field] = value[field];
  }
  return result as { [K in R]: unknown } & { [K in O]?: unknown };
}

/** One received SQL row: `readFields` with every column required, and each cell text, a finite number or null. */
export function readRow<C extends string>(value: unknown, columns: readonly C[], invalid: () => never): Record<C, PortableCell> {
  const row = readFields(value, columns, [], invalid);
  for (const column of columns) {
    const cell = row[column];
    if (cell !== null && typeof cell !== "string" && (typeof cell !== "number" || !Number.isFinite(cell))) invalid();
  }
  return row as Record<C, PortableCell>;
}

import { ActionError, type ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { finishCursorPage, pageSize as contractPageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { arraySchema, compareCodeUnits, objectSchema, parseJsonTupleCursor } from "@molis-ai/molis-work-plugin-sdk";

export const pageFields = { cursor: { type: ["string", "null"] }, page_size: { type: "integer", minimum: 1 } } as const;
export const pageSchema = (item: ActionSchema) => objectSchema({ items: arraySchema(item), next_cursor: pageFields.cursor });
export const pageSize = (request: PageRequest) => Math.min(contractPageSize(request.page_size, 50), Number.MAX_SAFE_INTEGER - 1);

/** A read fetches one extra row to distinguish a full last page from a page with a successor. */
export function finishPage<T>(rows: readonly T[], size: number, key: (item: T) => string): Page<T> {
  return finishCursorPage(rows, Math.min(contractPageSize(size, 50), Number.MAX_SAFE_INTEGER - 1), key);
}

/** The ledger returns arrays. Page by stable edge keys before requesting version headers from their owner. */
export function pageByKey<T>(rows: readonly T[], request: PageRequest, key: (item: T) => string): Page<T> {
  const keyed = rows.map(item => ({ item, key: key(item) }))
    .filter(row => request.cursor == null || row.key > request.cursor)
    .sort((a, b) => compareCodeUnits(a.key, b.key));
  const page = finishPage(keyed, pageSize(request), row => row.key);
  return { items: page.items.map(row => row.item), next_cursor: page.next_cursor };
}

/** The cursor carries the last sort tuple so continuation still works if that row has left the list. */
export function orderedCursor(cursor: PageRequest["cursor"], types: readonly ("number" | "string")[]): (number | string)[] | null {
  return parseJsonTupleCursor(cursor, types, () => {
    throw new ActionError("actions.input_invalid", "Invalid goal page cursor", { text_key: "common.error.invalid" });
  }) as (number | string)[] | null;
}

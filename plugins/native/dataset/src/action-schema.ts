import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectSchema as object, arraySchema as array } from "@molis-ai/molis-work-plugin-sdk";

export const text = { type: "string" } as const, id = { ...text, minLength: 1, pattern: "\\S" } as const, version = { type: "integer", minimum: 1 } as const;
export const stampFields = { added_at_version: { type: "integer", minimum: 0 }, changed_at_version: { type: "integer", minimum: 0 } } as const;
export const columnFields = { id: text, name: text, type: { enum: ["text", "number", "date"] }, order: { type: "integer" } } as const;
export const rowFields = { id: text, cells: { type: "object", additionalProperties: text } } as const;

/** One cell the person changed since the page read the table: a save keeps every other cell of that row as stored. */
const editedCell = object({ row_id: id, column_id: id });
export type DatasetEditedCell = InferActionInput<typeof editedCell>;

export const createInput = object({ title: text }, []);
export type DatasetCreate = InferActionInput<typeof createInput>;
export const updateInput = object({
  id,
  /** The table version the page or tool read; columns and rows saved with it keep what was added or changed after it. */
  read_version: version,
  /** The columns and rows the person added or changed since that read; without it, every sent one that differs counts. */
  edited: array(text),
  /** The cells the person changed since that read: of a row another writer also changed, only these are the person's. */
  edited_cells: array(editedCell),
  title: text, description: text,
  columns: array(object({ ...columnFields, ...stampFields }, [])),
  rows: array(object({ ...rowFields, ...stampFields }, [])),
}, ["id"]);
type DeepReadonly<T> = { readonly [K in keyof T]: DeepReadonly<T[K]> };
export type DatasetUpdate = DeepReadonly<InferActionInput<typeof updateInput>>;

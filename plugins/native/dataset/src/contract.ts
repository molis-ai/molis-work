import type { DatasetEdit, DatasetUpdate } from "./actions.js";

export const DATASET_PLUGIN_ID = "2c190cf4-acdf-4090-b805-ddfbc6327da3";
export const DATASET_ARTIFACT_TYPE_ID = "io.molis.work.dataset.table";
export const DATASET_ARTIFACT_SCHEMA_VERSION = 1;

/**
 * Request body bounds for Dataset's project routes (B2 Q3: the 1 MB and 8 MB caps stay), one copy read by the Manifest and the page.
 * Rows, columns and text have no bound of their own; a request over these bytes is refused whole, never cut. A CSV file and a save share
 * the table bound; a save carries only the cells and rows that changed, so a table may grow past it.
 */
export const DATASET_BODY_BYTES = 1_000_000;
export const DATASET_TABLE_BODY_BYTES = 8_000_000;

export type DatasetColumnType = "text" | "number" | "date";
export type DatasetStatus = "draft" | "ready";

/** The table version whose save first held a column or row, and the one that last changed it; the store's, a caller's values are replaced. */
interface DatasetStamps {
  readonly added_at_version?: number;
  readonly changed_at_version?: number;
}

export interface DatasetColumn extends DatasetStamps {
  readonly id: string;
  readonly name: string;
  readonly type: DatasetColumnType;
  readonly order: number;
}

export interface DatasetRow extends DatasetStamps {
  readonly id: string;
  readonly cells: Readonly<Record<string, string>>;
  /** The item this row was made from (one questionnaire answer, one delivery): a table takes each item once. */
  readonly source_item_key?: string;
}

export type { DatasetEditedCell } from "./actions.js";

type DatasetItems = { readonly columns: readonly DatasetColumn[]; readonly rows: readonly DatasetRow[] };
const unstamped = <I extends DatasetStamps>({ added_at_version: _added, changed_at_version: _changed, ...item }: I) => item;

/** What a rollback snapshot holds: no merge stamps. A row still says which item it came from, so putting it back does not let that item in twice. */
export function datasetSnapshot<T extends DatasetItems>(table: T): T {
  return { ...table, columns: table.columns.map(unstamped), rows: table.rows.map(unstamped) };
}

/** What an export holds: the columns and cells alone. */
export function datasetContent<T extends DatasetItems>(table: T): T {
  const snapshot = datasetSnapshot(table);
  return { ...snapshot, rows: snapshot.rows.map(({ source_item_key: _item, ...row }) => row) };
}

/** A column or row as a save sends it; one read back from storage or a carried table also has the store's stamps. */
export type DatasetColumnInput = NonNullable<DatasetUpdate["columns"]>[number] & DatasetStamps;
export type DatasetRowInput = NonNullable<DatasetUpdate["rows"]>[number] & DatasetStamps & Pick<DatasetRow, "source_item_key">;
export type { DatasetEdit };

export interface DatasetRecord {
  readonly id: string;
  readonly project_id: string;
  readonly title: string;
  readonly description: string;
  readonly status: DatasetStatus;
  readonly columns: readonly DatasetColumn[];
  readonly rows: readonly DatasetRow[];
  readonly created_at: string;
  readonly updated_at: string;
  readonly version: number;
}

/** One table without its rows: what a page of rows or a save of a few cells carries. */
export interface DatasetTable extends Omit<DatasetRecord, "rows"> {
  readonly row_count: number;
}

/** A page of rows in table order, and where it stands among the rows asked for. */
export interface DatasetRowsPage {
  readonly items: readonly DatasetRow[];
  /** Asks for this same page again; null for the first one. */
  readonly cursor: string | null;
  readonly next_cursor: string | null;
  /** Gives the page before this one; null when that is the first page, or when this is. */
  readonly previous_cursor: string | null;
  /** How many of the rows asked for come before this page. */
  readonly start: number;
  /** The rows asked for: the ones the query matches, or the whole table. */
  readonly row_count: number;
}

/** What a number column adds up to: the exact decimal, or null when no cell of it holds a number. `count` is the cells added. */
export interface DatasetTotal {
  readonly column_id: string;
  readonly count: number;
  readonly sum: string | null;
}

/** The rows whose cell in the grouping column says the same. */
export interface DatasetGroup {
  readonly value: string;
  readonly row_count: number;
  readonly totals: readonly DatasetTotal[];
}

/** One table as the directory lists it: what a row shows, with its size counted, not its columns and rows (those are read one table at a time with `get`). */
export interface DatasetSummary extends Omit<DatasetRecord, "columns" | "rows"> {
  /** Read from the platform for directory display only. The table and its rollback snapshots never carry it. */
  readonly fixed_ordinal?: number;
  readonly column_count: number;
  readonly row_count: number;
}

export interface DatasetVersionRecord {
  readonly id: string;
  readonly dataset_id: string;
  readonly note: string;
  readonly snapshot: DatasetRecord;
  readonly created_at: string;
}

export const DATASET_PLUGIN_ID = "2c190cf4-acdf-4090-b805-ddfbc6327da3";
export const DATASET_PROJECT_PLUGIN_ID = "dataset";
export const DATASET_ARTIFACT_TYPE_ID = "io.molis.work.dataset.table";
export const DATASET_ARTIFACT_SCHEMA_VERSION = 1;

/**
 * Request body bounds for Dataset's project routes (B2 Q3: the 1 MB and 8 MB caps stay), one copy read by the Manifest and the page.
 * Rows, columns and text have no bound of their own; a request over these bytes is refused whole, never cut. The routes that carry a
 * whole table (create, save, import) share the table bound. A saved table is keyed JSON (every row and cell carries its id), from
 * about 1.2 times its CSV for long cells to 5 times for very short ones, so an import is measured as the save body it becomes and
 * refused on the spot when that body would not fit.
 */
export const DATASET_BODY_BYTES = 1_000_000;
export const DATASET_TABLE_BODY_BYTES = 8_000_000;

/** Bytes of the body the page saves this table with (`POST /datasets/:id`): its fields, the version it read and the project. */
export function datasetSaveBodyBytes(table: Pick<DatasetRecord, "project_id" | "title" | "description" | "columns" | "rows" | "version">): number {
  const { project_id, title, description, columns, rows, version } = table;
  return new TextEncoder().encode(JSON.stringify({ title, description, columns, rows, read_version: version, project_id })).byteLength;
}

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
}

/** One cell the person changed since the page read the table: a save keeps every other cell of that row as stored. */
export interface DatasetEditedCell {
  readonly row_id: string;
  readonly column_id: string;
}

/** The table without the store's stamps: what a pinned version and an export hold, and a comparison looks at. */
export function datasetContent<T extends { readonly columns: readonly DatasetColumn[]; readonly rows: readonly DatasetRow[] }>(table: T): T {
  const strip = <I extends DatasetStamps>({ added_at_version: _added, changed_at_version: _changed, ...item }: I) => item;
  return { ...table, columns: table.columns.map(strip), rows: table.rows.map(strip) };
}

/**
 * A pinned version as a comparison reads it: the store's merge stamps are bookkeeping, not content, so they are left out of
 * the version too (a version holds whatever its writer put there); anything else in it is compared as it is.
 */
export function pinnedDatasetContent(payload: unknown): unknown {
  const table = payload && typeof payload === "object" ? payload as { columns?: unknown; rows?: unknown } : undefined;
  const items = (value: unknown) => Array.isArray(value) && value.every(item => item && typeof item === "object");
  return table && items(table.columns) && items(table.rows) ? datasetContent(table as { columns: DatasetColumn[]; rows: DatasetRow[] }) : payload;
}

export type DatasetColumnInput = Partial<DatasetColumn>;
export type DatasetRowInput = Partial<DatasetRow>;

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
  readonly artifact_id: string;
  readonly artifact_version: number;
  readonly publication_pending?: { readonly version: number; readonly source_version: number };
}

/** One table as the directory lists it: what a row shows, with its size counted, not its columns and rows (those are read one table at a time with `get`). */
export interface DatasetSummary extends Omit<DatasetRecord, "columns" | "rows"> {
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

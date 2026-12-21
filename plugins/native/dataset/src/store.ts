import { createHash } from "node:crypto";
import { PAGE_REQUEST_PROPERTIES, pageSize as validatePageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { collectPagesSync, defineErrorCodes, finishCursorPage, isRecord, mergeUnseenItems, stampItems } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sameCarriedRecord, type ActionExecutionContext, type PlacementExport, type PlacementRecord } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  DatasetColumn,
  DatasetColumnInput,
  DatasetColumnType,
  DatasetRecord,
  DatasetRow,
  DatasetRowInput,
  DatasetSummary,
  DatasetVersionRecord,
} from "./contract.js";
import type { DatasetCreate, DatasetEditedCell, DatasetUpdate } from "./actions.js";
import { DATASET_TABLE_BODY_BYTES, datasetContent, datasetSaveBodyBytes } from "./contract.js";

/**
 * Dataset's own error codes, every one `dataset.<reason>`. The kind is the sort of failure; the Host's edge turns it into the status
 * (SDK `actionHttpStatus`), so Dataset keeps no status table of its own. Every status is the one Dataset's own route answered before.
 */
export const datasetErrors = defineErrorCodes("dataset", {
  invalid: "invalid",
  not_found: "not_found",
  /** The record changed since the caller read it. */
  conflict: "conflict",
  /** The table would be larger than its save route takes, so it could not be saved again; refused before anything is written. */
  too_large: "too_large",
  unavailable: "conflict",
});

export const pageFields = PAGE_REQUEST_PROPERTIES;

const invalidInput = (message: string) => datasetErrors.invalid(message, { key: "common.error.invalid" });

function pageSize(page: PageRequest): number {
  return Math.min(validatePageSize(page.page_size, 50), Number.MAX_SAFE_INTEGER - 1);
}

function cursorParts(cursor: string, count: number): string[] {
  try {
    const value: unknown = JSON.parse(cursor);
    if (Array.isArray(value) && value.length === count && value.every(part => typeof part === "string")) return value;
  } catch { /* invalid cursor */ }
  throw invalidInput("Invalid dataset page cursor");
}

function pageOf<T>(rows: T[], size: number, key: (item: T) => string[]): Page<T> {
  return finishCursorPage(rows, size, last => JSON.stringify(key(last)));
}

/** Full projections, including the workflow picker and the search index, consume every page. */
function allPages<T>(read: (page: PageRequest) => Page<T>, signal?: AbortSignal): T[] {
  return collectPagesSync(cursor => read({ cursor: cursor ?? null }), signal ? { signal } : undefined);
}

function appendMapEntry<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function clearDatasetChildren(db: DatasetSql, id: string): void {
  db.run("DELETE FROM dataset_versions WHERE dataset_id = ?", [id]);
  db.run("DELETE FROM dataset_source_bindings WHERE dataset_id = ?", [id]);
}

function createWith(store: DatasetStore, title: string, patch: Omit<DatasetUpdate, "id">): DatasetRecord {
  const created = store.create({ title });
  return store.update(created.id, patch);
}

type DatasetRowDb = {
  id: string;
  title: string;
  description: string;
  status: string;
  columns_json: string;
  rows_json: string;
  created_at: string;
  updated_at: string;
  version: number;
};

const COLUMN_TYPES: readonly DatasetColumnType[] = ["text", "number", "date"];

/** The SQL the store runs: its own connection, or the library the Runtime gives the plugin, read or inside one write transaction. */
export type DatasetSqlValue = string | number | null;
export interface DatasetSql {
  get(sql: string, parameters?: readonly DatasetSqlValue[]): Readonly<Record<string, unknown>> | null | undefined;
  all(sql: string, parameters?: readonly DatasetSqlValue[]): readonly Readonly<Record<string, unknown>>[];
  run(sql: string, parameters?: readonly DatasetSqlValue[]): { changes: number | bigint };
}

/** Where the actions read and write: reads run on their own; a write waits for the call's authority and is one transaction. */
export interface DatasetStores {
  read<T>(run: (store: DatasetStore) => T): T;
  write<T>(caller: ActionExecutionContext, run: (store: DatasetStore) => T): Promise<T>;
}

/** Reads and writes on a store opened for each run, for tests and maintenance. */
export function ownDatasetStores(withStore: <T>(run: (store: DatasetStore) => T) => T): DatasetStores {
  return { read: withStore, async write(caller, run) { await caller.beforeEffect(); return withStore(run); } };
}

/** One partition's tables: the library is that partition's own, so a record's `project_id` is the partition this store was opened for. */
export class DatasetStore {
  constructor(private readonly db: DatasetSql, readonly partition: string, private readonly atomically: <T>(run: () => T) => T = run => run(), private readonly release: () => void = () => {}) {}

  close(): void {
    this.release();
  }

  /** Every table, counted in the library: a listing never parses or carries the tables' cells, however many rows they hold. */
  list(): DatasetSummary[] {
    return allPages(page => this.listPage(page));
  }

  listPage(page: PageRequest): Page<DatasetSummary> {
    const after = page.cursor == null ? null : cursorParts(page.cursor, 3);
    const size = pageSize(page);
    const rows = this.rows<Omit<DatasetRowDb, "columns_json" | "rows_json"> & { column_count: number; row_count: number }>(`SELECT id, title, description, status,
      created_at, updated_at, version,
      json_array_length(columns_json) AS column_count, json_array_length(rows_json) AS row_count
      FROM datasets ${after ? "WHERE updated_at < ? OR (updated_at = ? AND (title COLLATE NOCASE, id) > (?, ?))" : ""}
      ORDER BY updated_at DESC, title COLLATE NOCASE, id LIMIT ?`,
      after ? [after[0]!, after[0]!, after[1]!, after[2]!, size + 1] : [size + 1]).map(({ column_count, row_count, ...row }) => ({
      ...recordBase(row, this.partition),
      column_count: Number(column_count),
      row_count: Number(row_count),
    }));
    return pageOf(rows, size, row => [row.updated_at, row.title, row.id]);
  }

  get(id: string): DatasetRecord {
    const row = this.rows("SELECT * FROM datasets WHERE id = ?", [id])[0];
    if (!row) throw datasetErrors.not_found("Dataset not found", { key: "dataset.error.not-found" });
    return fromRow(row, this.partition);
  }

  create(input: DatasetCreate): DatasetRecord {
    const now = new Date().toISOString();
    const record: DatasetRecord = {
      id: crypto.randomUUID(),
      project_id: this.partition,
      title: (input.title ?? "").trim(),
      description: "",
      status: "draft",
      columns: [],
      rows: [],
      created_at: now,
      updated_at: now,
      version: 1,
    };
    this.write(record, true);
    return record;
  }

  update(id: string, patch: Omit<DatasetUpdate, "id">): DatasetRecord {
    const current = this.get(id);
    const version = current.version + 1;
    const edited = patch.edited || patch.edited_cells ? new Set([...patch.edited ?? [], ...(patch.edited_cells ?? []).map(cell => cell.row_id)]) : undefined;
    const columns = patch.columns !== undefined ? mergeColumns(current.columns, patch.columns, patch.read_version, edited, version) : current.columns;
    const rows = mergeRows(current.rows, patch.rows, columns, patch.read_version, edited, patch.edited_cells, version);
    const next: DatasetRecord = {
      ...current,
      title: patch.title !== undefined ? patch.title.trim() : current.title,
      description: patch.description !== undefined ? patch.description : current.description,
      status: columns.length > 0 ? "ready" : "draft",
      columns,
      rows,
      updated_at: new Date().toISOString(),
      version,
    };
    this.write(next, false);
    return next;
  }

  /** One table as the record placement carries to another partition (`placement.export`), with its rollback snapshots. The platform handles fixed versions separately. */
  exportRecord(id: string): PlacementExport {
    const current = this.get(id);
    // A saved version travels without what only means something here (its table's id and partition): the put gives it the target's.
    const versions = this.db.all("SELECT id, note, snapshot_json, created_at FROM dataset_versions WHERE dataset_id = ? ORDER BY created_at, id", [id]).map(row => {
      const snapshot = JSON.parse(String(row.snapshot_json)) as Record<string, unknown>;
      delete snapshot.id;
      delete snapshot.project_id;
      return JSON.stringify({ ...row, snapshot_json: JSON.stringify(snapshot) });
    });
    const { title, description, columns, rows, created_at, updated_at, version } = current;
    // A move must include child writes which do not advance the parent's edit version.
    const record = { title, description, columns_json: JSON.stringify(columns), rows_json: JSON.stringify(rows), created_at, updated_at, version, versions };
    const revision = createHash("sha256").update(JSON.stringify(record)).digest("hex");
    return { subject: { kind: "dataset", id }, revision, record };
  }

  /**
   * Writes a carried table here (`placement.put`). With `targetId` (a move) it keeps its id, version and saved versions, replacing what an
   * earlier attempt of the same move put; without (a copy) it is an independent copy of the current table (not its saved versions), and the
   * same request makes the same one.
   */
  putRecord(record: PlacementRecord, requestId: string, targetId?: string): DatasetRecord {
    const carried = carriedDataset(record);
    if (targetId === undefined) {
      return this.once("copy:" + requestId, () => createWith(this, carried.title, { description: carried.description, columns: carried.columns, rows: carried.rows }));
    }
    return this.atomically(() => {
      const columns = normalizeColumns(carried.columns), rows = normalizeRows(carried.rows, columns);
      // An earlier attempt of the same move already put it here: only that exact record is a replay; anything written since is kept (conflict).
      if (this.db.get("SELECT 1 FROM datasets WHERE id = ?", [targetId])) {
        // Compared with what this put would write (its own normalizing included), so a retry of the same move is found the same.
        const written = { ...record, title: carried.title, description: carried.description, columns_json: JSON.stringify(columns), rows_json: JSON.stringify(rows) };
        if (sameCarriedRecord(this.exportRecord(targetId).record, written)) return this.get(targetId);
        throw datasetErrors.conflict("The destination dataset or its snapshots differ", { key: "dataset.error.move-conflict" });
      }
      this.db.run("DELETE FROM dataset_versions WHERE dataset_id = ?", [targetId]);
      this.write({ id: targetId, project_id: this.partition, title: carried.title, description: carried.description, status: columns.length > 0 ? "ready" : "draft",
        columns, rows, created_at: carried.created_at, updated_at: carried.updated_at, version: carried.version }, true);
      for (const saved of carried.versions) {
        const snapshot = { ...saved.snapshot, id: targetId, project_id: this.partition };
        this.db.run("INSERT INTO dataset_versions (id, dataset_id, note, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?)",
          [saved.id, targetId, saved.note, JSON.stringify(snapshot), saved.created_at]);
      }
      return this.get(targetId);
    });
  }

  /** Lets a table that went to another partition go from here (`placement.remove`), only while it is still the version carried. */
  removeCarried(id: string, revision: string): boolean {
    return this.atomically(() => {
      const row = this.db.get("SELECT version FROM datasets WHERE id = ?", [id]);
      if (!row) return false;
      if (this.exportRecord(id).revision !== revision) throw datasetErrors.conflict("The source dataset changed during the move", { key: "dataset.error.changed-before-move" });
      clearDatasetChildren(this.db, id);
      return this.db.run("DELETE FROM datasets WHERE id = ? AND version = ?", [id, row.version as number]).changes === 1;
    });
  }

  /** A CSV delivery with a stable source updates its bound table in the current project. */
  receiveCsv(requestId: string, title: string, csv: string, sourceKey?: string): DatasetRecord {
    return this.once("receive:" + requestId, () => {
      const table = sourceKey && csv.trimStart().startsWith("{") ? parseKeyedTable(csv) : null;
      const parsed = table ?? parseCsv(csv);
      if (parsed.columns.length === 0) throw datasetErrors.invalid("The incoming CSV has no header", { key: "dataset.error.csv-header-required" });
      if (!sourceKey) return createWith(this, title, parsed);
      const binding = this.db.get(`SELECT dataset_source_bindings.dataset_id FROM dataset_source_bindings
        JOIN datasets ON datasets.id = dataset_source_bindings.dataset_id
        WHERE source_key = ?`, [sourceKey]);
      const existing = binding
        ? this.get(String(binding.dataset_id))
        : this.create({ title });
      const { columns, rows } = mergeAppendedCsvIntoDataset(existing, parsed, table !== null);
      const dataset = rows.length === existing.rows.length && columns.length === existing.columns.length
        ? existing
        : this.update(existing.id, { columns, rows });
      const now = new Date().toISOString();
      this.db.run(`INSERT INTO dataset_source_bindings (source_key, dataset_id, created_at, updated_at)
        VALUES (?, ?, ?, ?) ON CONFLICT(source_key)
        DO UPDATE SET dataset_id = excluded.dataset_id, updated_at = excluded.updated_at`,
        [sourceKey, dataset.id, now, now]);
      return dataset;
    });
  }

  createOnce(title: string, requestId?: string): DatasetRecord {
    return requestId ? this.once("create:" + requestId, () => this.create({ title })) : this.create({ title });
  }

  /** Start a new editable table. Column positions, including duplicate names, decide where each cell goes. */
  saveFixed(content: FixedDataset, versionUuid: string, requestId?: string): DatasetRecord {
    const make = () => {
      // Each cell repeats its column key in an edit request. Keep it table-local and short, as for CSV imports.
      const columns = content.columns.map(({ name, type }, i) => ({ id: "c" + i, name, type }));
      const rows = content.rows.map(cells => ({ cells: Object.fromEntries(columns.map((column, j) => [column.id, cells[j]!])) }));
      return createWith(this, content.title, { description: content.description, columns, rows });
    };
    return requestId ? this.once("continue:" + requestId, make, versionUuid) : this.atomically(make);
  }

  private once(requestId: string, make: () => DatasetRecord, versionUuid: string | null = null): DatasetRecord {
    return this.atomically(() => {
      const prior = this.db.get("SELECT dataset_id, version_uuid FROM dataset_receipts WHERE request_id = ?", [requestId]);
      if (prior) {
        if (prior.version_uuid !== versionUuid) throw datasetErrors.conflict("The copy request was already used for a different version", { key: "common.error.conflict" });
        return this.get(String(prior.dataset_id));
      }
      const made = make();
      this.db.run("INSERT INTO dataset_receipts (request_id, dataset_id, version_uuid, created_at) VALUES (?, ?, ?, ?)", [requestId, made.id, versionUuid, new Date().toISOString()]);
      return made;
    });
  }

  delete(id: string): void {
    this.atomically(() => {
      this.get(id);
      clearDatasetChildren(this.db, id);
      this.db.run("DELETE FROM datasets WHERE id = ?", [id]);
    });
  }

  generateColumn(id: string, prompt: string): DatasetRecord {
    const current = this.get(id);
    const name = prompt.trim() || defaultColumnName(current.columns.length + 1);
    const column: DatasetColumn = {
      id: crypto.randomUUID(),
      name,
      type: "text",
      order: current.columns.length + 1,
    };
    return this.update(id, { columns: [...current.columns, column] });
  }

  importCsv(id: string, csv: string): DatasetRecord {
    const parsed = parseCsv(csv);
    if (parsed.columns.length === 0) throw datasetErrors.invalid("The CSV import has no header", { key: "dataset.error.csv-header-required" });
    const current = this.get(id);
    const columns = normalizeColumns(parsed.columns);
    const rows = normalizeRows(parsed.rows, columns);
    // Measured as the page will save it, against the save route's own bound: a table that could not be saved is not imported.
    if (datasetSaveBodyBytes({ ...current, columns, rows }) > DATASET_TABLE_BODY_BYTES) throw datasetErrors.too_large("The imported dataset would exceed the save limit", { key: "dataset.error.too-large" });
    return this.update(id, { columns, rows });
  }

  saveVersion(id: string, note?: string): DatasetVersionRecord {
    return this.atomically(() => {
    // A snapshot keeps the table's content: the merge stamps belong to the live table, and a rollback stamps what it puts back.
    const snapshot = datasetContent(this.get(id));
    const record: DatasetVersionRecord = {
      id: crypto.randomUUID(),
      dataset_id: id,
      note: (note ?? "").trim(),
      snapshot,
      created_at: new Date().toISOString(),
    };
    this.db.run("INSERT INTO dataset_versions (id, dataset_id, note, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?)",
      [record.id, record.dataset_id, record.note, JSON.stringify(record.snapshot), record.created_at]);
    return record;
    });
  }

  versionPage(id: string, page: PageRequest): Page<DatasetVersionRecord> {
    if (!this.db.get("SELECT id FROM datasets WHERE id = ?", [id])) throw datasetErrors.not_found("Dataset not found", { key: "dataset.error.not-found" });
    const after = page.cursor == null ? null : cursorParts(page.cursor, 2);
    const size = pageSize(page);
    const rows = this.db.all(`SELECT id, dataset_id, note, snapshot_json, created_at FROM dataset_versions WHERE dataset_id = ?
      ${after ? "AND (created_at, id) < (?, ?)" : ""} ORDER BY created_at DESC, id DESC LIMIT ?`, [id, ...after ?? [], size + 1]);
    const versions = rows.map((row) => ({
      id: String(row.id),
      dataset_id: String(row.dataset_id),
      note: String(row.note),
      snapshot: JSON.parse(String(row.snapshot_json)) as DatasetRecord,
      created_at: String(row.created_at),
    }));
    return pageOf(versions, size, version => [version.created_at, version.id]);
  }

  rollback(id: string, versionId: string): DatasetRecord {
    const row = this.db.get("SELECT snapshot_json FROM dataset_versions WHERE dataset_id = ? AND id = ?", [id, versionId]);
    const target = row && JSON.parse(String(row.snapshot_json)) as DatasetRecord | undefined;
    if (!target) throw datasetErrors.not_found("Dataset snapshot not found", { key: "dataset.error.version-not-found" });
    return this.update(id, {
      title: target.title,
      description: target.description,
      columns: target.columns,
      rows: target.rows,
    });
  }

  /** The one cast from the SQL rows to this store's row shapes: the columns are the schema's (or a listing's counts of them). */
  private rows<Row = DatasetRowDb>(sql: string, parameters?: readonly DatasetSqlValue[]): Row[] {
    return this.db.all(sql, parameters) as unknown as Row[];
  }

  private write(record: DatasetRecord, insert: boolean): void {
    if (insert) {
      this.db.run("INSERT INTO datasets (id, title, description, status, columns_json, rows_json, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [record.id, record.title, record.description, record.status,
          JSON.stringify(record.columns), JSON.stringify(record.rows), record.created_at, record.updated_at, record.version]);
      return;
    }
    const result = this.db.run("UPDATE datasets SET title = ?, description = ?, status = ?, columns_json = ?, rows_json = ?, updated_at = ?, version = ? WHERE id = ? AND version = ?",
      [record.title, record.description, record.status, JSON.stringify(record.columns), JSON.stringify(record.rows),
        record.updated_at, record.version, record.id, record.version - 1]);
    if (result.changes !== 1) throw datasetErrors.conflict("The dataset changed before the update", { key: "dataset.error.changed-before-save" });
  }
}


/** Keyed table conversion preserves column identity independently of display labels, including duplicate headings. */
function parseKeyedTable(body: string) {
  let table: { format?: unknown; keys?: unknown; header?: unknown; rows?: unknown };
  try { table = JSON.parse(body); } catch { throw invalidInput("Could not parse the keyed response table"); }
  const { format, keys, header, rows } = table;
  const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(cell => typeof cell === "string");
  if (format !== "molis.keyed-table.v1" || !strings(keys) || keys[0] !== "request_id" || new Set(keys).size !== keys.length
    || !strings(header) || keys.length !== header.length || !Array.isArray(rows)
    || !rows.every(row => strings(row) && row.length === keys.length)) throw invalidInput("Invalid keyed response table structure");
  return rowsFromTable(header, rows, keys.map(key => "key-" + createHash("sha256").update(key).digest("hex")));
}

function mergeAppendedCsvIntoDataset(existing: DatasetRecord, parsed: { columns: DatasetColumn[]; rows: DatasetRow[] }, keyed: boolean) {
  const columns = [...existing.columns];
  const identity = (column: DatasetColumn) => keyed ? column.id : column.name.trim();
  const existingByKey = new Map<string, DatasetColumn[]>();
  for (const column of existing.columns) appendMapEntry(existingByKey, identity(column), column);
  const isRequestId = (column: DatasetColumn) => keyed ? column.id === parsed.columns[0]?.id : column.name.trim().toLowerCase() === "request_id";
  const incomingKey = parsed.columns.find(isRequestId);
  const existingKey = existing.columns.find(isRequestId);
  const targetByIncomingId = new Map<string, string>();
  for (const incoming of parsed.columns) {
    const matches = existingByKey.get(identity(incoming));
    const match = incoming === incomingKey && existingKey ? existingKey : matches?.find(column => column !== existingKey);
    if (match) {
      const matchList = existingByKey.get(identity(match));
      if (matchList) matchList.splice(matchList.indexOf(match), 1);
      targetByIncomingId.set(incoming.id, match.id);
      continue;
    }
    const id = keyed ? incoming.id : crypto.randomUUID();
    targetByIncomingId.set(incoming.id, id);
    columns.push({ ...incoming, id, order: columns.length + 1 });
  }

  const keys = new Set(existingKey ? existing.rows.map(row => (row.cells[existingKey.id] ?? "").trim()) : []);
  const rows = [...existing.rows];
  for (const row of parsed.rows) {
    const key = incomingKey ? (row.cells[incomingKey.id] ?? "").trim() : "";
    if (key && keys.has(key)) continue;
    if (key) keys.add(key);
    const cells = Object.fromEntries(columns.map(column => [column.id, ""]));
    for (const [incomingId, targetId] of targetByIncomingId) cells[targetId] = row.cells[incomingId] ?? "";
    rows.push({ id: row.id, cells });
  }
  return { columns, rows };
}

export function parseCsv(text: string): { columns: DatasetColumn[]; rows: DatasetRow[] } {
  // Spreadsheet exports (ours included) start with a byte-order mark; it is not part of the first column's name.
  const lines = csvRecords(text.replace(/^\ufeff/u, ""));
  if (lines.length === 0) return { columns: [], rows: [] };
  if (lines.some(row => row.length > lines[0]!.length)) throw datasetErrors.invalid("A CSV row has more fields than the header", { key: "dataset.error.csv-extra-columns" });
  return rowsFromTable(lines[0]!, lines.slice(1));
}

function rowsFromTable(headers: string[], data: string[][], ids?: string[]) {
  const columns = headers.map((name, index) => ({
    id: ids?.[index] ?? `col-${index + 1}`,
    name: name.trim() || defaultColumnName(index + 1),
    type: "text" as DatasetColumnType,
    order: index + 1,
  }));
  const rows = data.map((cells) => {
    return {
      id: crypto.randomUUID(),
      cells: Object.fromEntries(columns.map((column, index) => [column.id, cells[index] ?? ""])),
    };
  });
  return {
    columns: columns.map((column) => ({
      ...column,
      type: inferColumnType(rows.map((row) => row.cells[column.id] ?? "")),
    })),
    rows,
  };
}

function inferColumnType(values: readonly string[]): DatasetColumnType {
  const filled = values.map((value) => value.trim()).filter((value) => value.length > 0);
  if (filled.length === 0) return "text";
  if (filled.every((value) => /^-?\d+(?:\.\d+)?$/.test(value))) return "number";
  if (filled.every((value) => /^\d{4}-\d{2}-\d{2}$/.test(value))) return "date";
  return "text";
}

interface FixedDataset {
  title: string;
  description: string;
  columns: Pick<DatasetColumn, "name" | "type">[];
  rows: string[][];
}

/** Dataset's publication format. Only order and values cross partitions, never row/column IDs, stamps or bindings. */
export function fixedDatasetContent({ title, description, columns, rows }: DatasetRecord): FixedDataset {
  return {
    title, description,
    columns: columns.map(({ name, type }) => ({ name, type })),
    rows: rows.map(row => columns.map(column => row.cells[column.id] ?? "")),
  };
}

/** A version unreadable as a whole table cannot be previewed or saved as an empty or partial table. */
export function readFixedDataset(value: unknown): FixedDataset {
  if (!isRecord(value) || typeof value.title !== "string" || typeof value.description !== "string"
    || !Array.isArray(value.columns) || !Array.isArray(value.rows)) throw invalidInput("Invalid fixed dataset content");
  const width = value.columns.length;
  if (!value.columns.every(column => isRecord(column) && typeof column.name === "string" && column.name.trim()
    && COLUMN_TYPES.some(type => type === column.type))
    || !value.rows.every(row => Array.isArray(row) && row.length === width && row.every(cell => typeof cell === "string"))) throw invalidInput("Invalid fixed dataset content");
  return { title: value.title, description: value.description, columns: value.columns, rows: value.rows };
}

export function fixedDatasetCsv(content: FixedDataset, newline = "\r\n", spreadsheet = false): string {
  // C-05: only a downloaded spreadsheet can interpret data as a formula. Keep published data unmodified.
  const escape = (cell: string) => !cell && content.columns.length === 1 ? '""' : csvEscape(spreadsheet && /^[=+\-@\t\r]/u.test(cell) ? "'" + cell : cell);
  const header = content.columns.map(column => escape(column.name)).join(",");
  return [header, ...content.rows.map(row => row.map(escape).join(","))].join(newline);
}

export function toCsv(record: DatasetRecord, spreadsheet = false): string {
  return fixedDatasetCsv(fixedDatasetContent(record), "\n", spreadsheet);
}

function csvEscape(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

function csvRecords(text: string): string[][] {
  const records: string[][] = [];
  let row: string[] = [], cell = "", quoted = false, closed = false, started = false;
  const endRow = () => { if (started || row.length || cell) records.push([...row, cell]); row = []; cell = ""; closed = false; started = false; };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
      continue;
    }
    if (char === ",") { row.push(cell); cell = ""; closed = false; started = true; }
    else if (char === "\n" || char === "\r") { if (char === "\r" && text[i + 1] === "\n") i++; endRow(); }
    else if (char === '"' && cell === "" && !closed) { quoted = true; started = true; }
    else {
      if (closed || char === '"') throw datasetErrors.invalid("Invalid quoting in a CSV field", { key: "dataset.error.csv-invalid-quote" });
      cell += char; started = true;
    }
  }
  if (quoted) throw datasetErrors.invalid("Unterminated quoted CSV field", { key: "dataset.error.csv-unclosed-quote" });
  endRow();
  return records;
}

function recordBase(row: Omit<DatasetRowDb, "columns_json" | "rows_json">, partition: string): Omit<DatasetRecord, "columns" | "rows"> {
  return {
    id: row.id,
    project_id: partition,
    title: row.title,
    description: row.description,
    status: row.status as DatasetRecord["status"],
    created_at: row.created_at,
    updated_at: row.updated_at,
    version: row.version,
  };
}

function fromRow(row: DatasetRowDb, partition: string): DatasetRecord {
  return {
    ...recordBase(row, partition),
    columns: JSON.parse(row.columns_json) as DatasetColumn[],
    rows: JSON.parse(row.rows_json) as DatasetRow[],
  };
}

const stamp = (key: "added_at_version" | "changed_at_version", value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0 ? { [key]: value as number } : {};
/** A carried or stored item keeps its stamps; a save restamps through `stampItems`. */
const stamps = (item: DatasetColumnInput | DatasetRowInput) => ({ ...stamp("added_at_version", item.added_at_version), ...stamp("changed_at_version", item.changed_at_version) });

function normalizeColumns(value: readonly DatasetColumnInput[]): DatasetColumn[] {
  if (!Array.isArray(value)) throw invalidInput("Dataset columns must be an array");
  return value.map((column: DatasetColumnInput, index) => ({
    id: column.id || crypto.randomUUID(),
    name: normalizeColumnName(column.name, index),
    type: column.type && COLUMN_TYPES.includes(column.type) ? column.type : "text",
    order: index + 1,
    ...stamps(column),
  }));
}

/** Whether two columns define the same thing: position and stamps are not content. */
function sameColumn(a: DatasetColumn, b: DatasetColumn): boolean {
  return a.name === b.name && a.type === b.type;
}

/** Whether two rows hold the same cells; a cell one leaves out is empty. */
function sameRow(a: DatasetRow, b: DatasetRow): boolean {
  return [...new Set([...Object.keys(a.cells), ...Object.keys(b.cells)])].every(key => (a.cells[key] ?? "") === (b.cells[key] ?? ""));
}

/**
 * A saved column list on the latest table (decision 70): columns added or changed elsewhere after the read stay, a column both
 * changed takes the person's definition (columns are never copied), and every column is stamped.
 */
function mergeColumns(current: readonly DatasetColumn[], input: readonly DatasetColumnInput[], readVersion: number | undefined, edited: ReadonlySet<string> | undefined, version: number): DatasetColumn[] {
  const body = normalizeColumns(input);
  const fresh = body.filter((_, index) => !input[index]?.id).map(column => column.id);
  const merged = mergeUnseenItems({ server: current, body, readVersion, edited: edited && new Set([...edited, ...fresh]), same: sameColumn, bothChanged: "mine" }).items;
  return stampItems(current, merged.map((column, index) => ({ ...column, order: index + 1 })), version, sameColumn);
}

/**
 * The rows a save leaves, cell by cell (decision 70). Saved with the version it read, a row another writer changed since keeps that
 * writer's cells except the ones the person changed (`edited_cells`; without them, every cell the person sent); a cell both changed is
 * the person's; rows added elsewhere stay; a cell the save does not carry (a column it had not seen) keeps what is stored. Without a
 * read version the rows are taken as written. Every row fits the final columns and is stamped.
 */
function mergeRows(current: readonly DatasetRow[], input: readonly DatasetRowInput[] | undefined, columns: readonly DatasetColumn[], readVersion: number | undefined,
  edited: ReadonlySet<string> | undefined, editedCells: readonly DatasetEditedCell[] | undefined, version: number): DatasetRow[] {
  let rows: readonly DatasetRow[] = current;
  if (input !== undefined) {
    if (!Array.isArray(input)) throw invalidInput("Dataset rows must be an array");
    const body = input.map((row: DatasetRowInput) => ({ id: row.id || crypto.randomUUID(), cells: Object.fromEntries(Object.entries(row.cells ?? {}).map(([key, value]) => [key, String(value ?? "")])), ...stamps(row) }));
    const fresh = body.filter((_, index) => !input[index]?.id).map(row => row.id);
    const cellsOf = new Map<string, string[]>();
    for (const cell of editedCells ?? []) appendMapEntry(cellsOf, cell.row_id, cell.column_id);
    const combine = (theirs: DatasetRow, mine: DatasetRow): DatasetRow => {
      const changed = cellsOf.get(mine.id);
      const own = changed ? Object.fromEntries(changed.filter(key => key in mine.cells).map(key => [key, mine.cells[key]!])) : mine.cells;
      return { ...mine, cells: { ...theirs.cells, ...own } };
    };
    rows = mergeUnseenItems({ server: current, body, readVersion, edited: edited && new Set([...edited, ...fresh]), same: sameRow, bothChanged: combine }).items;
  }
  const stored = readVersion !== undefined || input === undefined ? new Map(current.map(row => [row.id, row])) : null;
  const fitted = rows.map(row => ({ ...row, cells: Object.fromEntries(columns.map(column => [column.id, String(row.cells[column.id] ?? stored?.get(row.id)?.cells[column.id] ?? "")])) }));
  return stampItems(current, fitted, version, sameRow);
}

function defaultColumnName(n: number): string {
  return tryUiText("dataset.column.default-name", { n }) ?? `Column ${n}`;
}

function normalizeColumnName(value: string | undefined, index: number): string {
  return String(value ?? "").trim() || defaultColumnName(index + 1);
}

function normalizeRows(rows: readonly DatasetRowInput[], columns: readonly DatasetColumn[]): DatasetRow[] {
  if (!Array.isArray(rows)) throw invalidInput("Dataset rows must be an array");
  return rows.map((row: DatasetRowInput) => ({
    id: row.id || crypto.randomUUID(),
    cells: Object.fromEntries(columns.map((column) => [column.id, String(row.cells?.[column.id] ?? "")])),
    ...stamps(row),
  }));
}

/** A carried table's record, as `exportRecord` wrote it; anything else is refused before a row is written. */
function carriedDataset(record: PlacementRecord): { title: string; description: string; columns: DatasetColumnInput[]; rows: DatasetRowInput[]; created_at: string;
  updated_at: string; version: number; versions: Array<{ id: string; note: string; snapshot: DatasetRecord; created_at: string }> } {
  const { title, description, columns_json, rows_json, created_at, updated_at, version, versions } = record;
  const invalid = () => invalidInput("Invalid dataset placement record");
  if (typeof title !== "string" || typeof description !== "string" || typeof columns_json !== "string" || typeof rows_json !== "string"
    || typeof created_at !== "string" || typeof updated_at !== "string" || !Number.isSafeInteger(version) || (version as number) < 1
    || !Array.isArray(versions) || versions.some(row => typeof row !== "string")) throw invalid();
  const parse = (text: string): unknown => { try { return JSON.parse(text); } catch { throw invalid(); } };
  const saved = (versions as string[]).map(text => {
    const row = parse(text) as { id?: unknown; note?: unknown; snapshot_json?: unknown; created_at?: unknown } | null;
    if (!row || typeof row.id !== "string" || !row.id || typeof row.note !== "string" || typeof row.snapshot_json !== "string" || typeof row.created_at !== "string") throw invalid();
    const snapshot = parse(row.snapshot_json) as DatasetRecord | null;
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) throw invalid();
    normalizeRows(snapshot.rows, normalizeColumns(snapshot.columns));
    return { id: row.id, note: row.note, snapshot, created_at: row.created_at };
  });
  return { title: title.trim(), description, columns: parse(columns_json) as DatasetColumnInput[],
    rows: parse(rows_json) as DatasetRowInput[], created_at, updated_at, version: version as number, versions: saved };
}

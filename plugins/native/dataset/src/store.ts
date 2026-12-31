import { createHash } from "node:crypto";
import { PAGE_REQUEST_PROPERTIES, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { ActionError, collectPagesSync, finishMappedPage, isRecord, madeOnce, mergeUnseenItems, ObjectChanges, pageWindow, sha256Json, spreadsheetCell, stampItems } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sameCarriedRecord, type WorkflowAppendColumn, type WorkflowAppendInput, type PlacementExport, type PlacementRecord } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRequestWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import type {
  DatasetColumn,
  DatasetColumnInput,
  DatasetColumnType,
  DatasetRecord,
  DatasetRow,
  DatasetRowInput,
  DatasetGroup,
  DatasetRowsPage,
  DatasetSummary,
  DatasetTable,
  DatasetTotal,
  DatasetVersionRecord,
} from "./contract.js";
import { withItemBack } from "@molis-ai/molis-work-plugin-sdk/merge";
import type { DatasetAppend, DatasetCreate, DatasetEdit, DatasetEditedCell, DatasetTaken, DatasetUpdate } from "./actions.js";
import { datasetSnapshot } from "./contract.js";
import { datasetErrors } from "./errors.js";
import { cellValue, DatasetRows, gather, type NewRow, type RowDb } from "./rows.js";

export const pageFields = PAGE_REQUEST_PROPERTIES;

const invalidInput = (message: string) => datasetErrors.invalid(message, { key: "common.error.invalid" });

const failDatasetPage = (reason: "page_size" | "cursor"): never => {
  if (reason === "cursor") throw invalidInput("Invalid dataset page cursor");
  throw new ActionError("actions.input_invalid", "Invalid page_size", { text_key: "common.error.invalid" });
};

/** Full projections, including the workflow picker and the search index, consume every page. */
function allPages<T>(read: (page: PageRequest) => Page<T>, signal?: AbortSignal): T[] {
  return collectPagesSync(cursor => read({ cursor: cursor ?? null }), signal ? { signal } : undefined);
}

function clearDatasetChildren(db: DatasetSql, id: string): void {
  db.run("DELETE FROM dataset_rows WHERE dataset_id = ?", [id]);
  db.run("DELETE FROM dataset_versions WHERE dataset_id = ?", [id]);
  db.run("DELETE FROM dataset_source_bindings WHERE dataset_id = ?", [id]);
  db.run("DELETE FROM dataset_undos WHERE dataset_id = ?", [id]);
}

/** How long a write can be taken back, and a deleted table is kept. */
const UNDO_KEPT_MS = 30 * 24 * 60 * 60_000;

type StoredRows = readonly Readonly<Record<string, DatasetSqlValue>>[];
/** `rows`: the ones a write changed or took out, as they were; `added`: the ones it made. */
interface ReplacedContent extends Pick<DatasetTable, "title" | "description" | "columns"> { readonly rows: readonly RowDb[]; readonly added: readonly string[] }
/** The write made the table. */
interface MadeTable { readonly made: true }
interface DeletedTable { readonly deleted: DatasetTable; readonly rows: readonly RowDb[]; readonly versions: StoredRows; readonly bindings: StoredRows }

type DatasetRowDb = {
  id: string;
  title: string;
  description: string;
  status: string;
  columns_json: string;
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
  readonly requests: PluginRequestWriter;
}

/** Where the actions read and write: reads run on their own; a write waits for the call's authority and is one transaction. */
export interface DatasetStores {
  read<T>(run: (store: DatasetStore) => T): T;
  write<T>(run: (store: DatasetStore) => T): Promise<T>;
}

/** One partition's tables: the library is that partition's own, so a record's `project_id` is the partition this store was opened for. */
export class DatasetStore {
  private readonly records: DatasetRows;
  /** What this write did to the tables, for whoever waits for one of them. A saved version beside a table is no change to it. */
  readonly changes = new ObjectChanges();
  /** The version this call's write made of a table, which `restore` takes back. A call answered again wrote nothing. */
  readonly wrote = new Map<string, number>();

  constructor(private readonly db: DatasetSql, readonly partition: string, private readonly atomically: <T>(run: () => T) => T = run => run(), private readonly release: () => void = () => {}) {
    this.records = new DatasetRows(db);
  }

  close(): void {
    this.release();
  }

  /** Every table, counted in the library: a listing never parses or carries the tables' cells, however many rows they hold. */
  list(): DatasetSummary[] {
    return allPages(page => this.listPage(page));
  }

  listPage(page: PageRequest): Page<DatasetSummary> {
    const { size, after } = pageWindow(page, 50, ["string", "string", "string"], failDatasetPage);
    const rows = this.rows<Omit<DatasetRowDb, "columns_json"> & { column_count: number; row_count: number }>(`SELECT id, title, description, status,
      created_at, updated_at, version, json_array_length(columns_json) AS column_count,
      (SELECT COUNT(*) FROM dataset_rows WHERE dataset_rows.dataset_id = datasets.id) AS row_count
      FROM datasets ${after ? "WHERE updated_at < ? OR (updated_at = ? AND (title COLLATE NOCASE, id) > (?, ?))" : ""}
      ORDER BY updated_at DESC, title COLLATE NOCASE, id LIMIT ?`,
      after ? [after[0], after[0], after[1], after[2], size + 1] : [size + 1]);
    return finishMappedPage(rows, size, row => [row.updated_at, row.title, row.id], ({ column_count, row_count, ...row }) => ({
      ...recordBase(row, this.partition),
      column_count: Number(column_count),
      row_count: Number(row_count),
    }));
  }

  get(id: string): DatasetRecord {
    const { row_count: _count, ...table } = this.table(id);
    return { ...table, rows: this.records.all(id, table.columns) };
  }

  /** The table without its rows. */
  table(id: string): DatasetTable {
    const row = this.rows("SELECT * FROM datasets WHERE id = ?", [id])[0];
    if (!row) throw datasetErrors.not_found("Dataset not found", { key: "dataset.error.not-found" });
    return { ...recordBase(row, this.partition), columns: JSON.parse(row.columns_json) as DatasetColumn[], row_count: this.records.count(id) };
  }

  rowPage(id: string, request: PageRequest & { readonly query?: string; readonly last?: boolean; readonly check_ids?: readonly string[] }): DatasetRowsPage & { dataset: DatasetTable; outside?: DatasetRow[] } {
    const dataset = this.table(id), page = this.records.page(id, dataset.columns, request);
    if (!request.check_ids) return { dataset, ...page };
    const shown = new Set(page.items.map(row => row.id));
    const outside = this.records.some(id, dataset.columns, request.check_ids.filter(key => !shown.has(key)));
    return { dataset, ...page, outside };
  }

  /** What the number columns add up to, over the whole table and, with `group_by`, for the rows that say the same in that column. */
  summary(id: string, { group_by, ...request }: PageRequest & { readonly group_by?: string }): { version: number; row_count: number; totals: DatasetTotal[]; groups: Page<DatasetGroup> | null } {
    const { columns, version, row_count } = this.table(id);
    if (group_by !== undefined && !columns.some(column => column.id === group_by)) throw noColumn(group_by);
    return { version, row_count, totals: this.records.totals(id, columns), groups: group_by === undefined ? null : this.records.groups(id, columns, group_by, request) };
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
    this.keepUndo(record.id, record.version, { made: true });
    return record;
  }

  private createWith(title: string, patch: Omit<DatasetUpdate, "id">): DatasetRecord {
    const made = this.update(this.create({ title }).id, patch);
    this.keepUndo(made.id, made.version, { made: true });
    return made;
  }

  /** Saves whole lists: the columns and the rows as they should be. A few cells or rows go through `edit`, which leaves the rest unread. */
  update(id: string, patch: Omit<DatasetUpdate, "id">): DatasetRecord {
    return this.undoable(id, undefined, () => {
      const current = this.get(id);
      const version = current.version + 1;
      const edited = patch.edited || patch.edited_cells ? new Set([...patch.edited ?? [], ...(patch.edited_cells ?? []).map(cell => cell.row_id)]) : undefined;
      const columns = patch.columns !== undefined ? mergeColumns(current.columns, patch.columns, patch.read_version, edited, version) : current.columns;
      const rows = mergeRows(current.rows, patch.rows, columns, patch.read_version, edited, patch.edited_cells, version);
      this.write({
        ...current,
        title: patch.title !== undefined ? patch.title.trim() : current.title,
        description: patch.description !== undefined ? patch.description : current.description,
        status: columns.length > 0 ? "ready" : "draft",
        columns,
        updated_at: new Date().toISOString(),
        version,
      }, false);
      this.records.replace(id, columns, rows);
      return this.get(id);
    });
  }

  /**
   * Saves only what changed since the version read: the cells typed in, the rows added and removed, and a field or the columns when they
   * changed. The rows not named stay as they are, whoever wrote them; a cell another writer also changed takes this edit.
   */
  edit(id: string, patch: Omit<DatasetEdit, "id">): { dataset: DatasetTable; rows: DatasetRow[]; removed?: DatasetTaken } {
    const sent = (patch.rows ?? []).map(row => ({ ...row, id: row.id || crypto.randomUUID() })), ids = sent.map(row => row.id);
    // Columns taken out or put back reach every row.
    return this.undoable(id, patch.columns || patch.restore ? undefined : [...ids, ...patch.removed_rows ?? []], () => {
      const current = this.table(id), version = current.version + 1;
      const merged = patch.columns !== undefined ? mergeColumns(current.columns, patch.columns, patch.read_version, patch.edited && new Set(patch.edited), version, patch.removed_columns) : current.columns;
      const columns = patch.restore?.columns.length ? columnsBack(current.columns, merged, patch.restore.columns, version) : merged;
      const touched = new Set(ids);
      if (touched.size !== ids.length) throw invalidInput("Two dataset rows share an id");
      const stored = this.records.some(id, current.columns, ids);
      // Check original targets before merging edits into them. A cell can also target a column added in this save.
      if (patch.added) {
        requireTargets(stored, suppliedIds(patch.rows), patch.added.rows);
        requireTargets(current.columns, patch.edited ?? suppliedIds(patch.columns), patch.added.columns);
      }
      requireTargets(columns, patch.edited_cells?.map(cell => cell.column_id));
      const rows = sent.length ? mergeRows(stored, sent, columns, patch.read_version, touched, patch.edited_cells, version) : [];
      this.write({ ...current, title: patch.title !== undefined ? patch.title.trim() : current.title, description: patch.description ?? current.description,
        status: columns.length > 0 ? "ready" : "draft", columns, updated_at: new Date().toISOString(), version }, false);
      const leaving = (patch.removed_rows ?? []).filter(row => !touched.has(row));
      const removed = patch.keep_removed ? this.taken(current, columns, leaving) : undefined;
      this.records.remove(id, leaving);
      this.records.patch(id, columns, rows);
      if (current.columns.some(column => !columns.some(kept => kept.id === column.id))) {
        // A removed column takes its cells with it, in every row.
        const held = this.records.all(id, [...columns, ...current.columns.filter(column => !columns.some(kept => kept.id === column.id))]);
        this.records.replace(id, columns, stampItems(held, held.map(row => ({ ...row, cells: Object.fromEntries(columns.map(column => [column.id, row.cells[column.id] ?? ""])) })), version, sameRow));
      }
      if (patch.restore) {
        // columnsBack validates every column. Only those actually reinserted here should bring back old cell values.
        const kept = new Set(merged.map(column => column.id));
        const back = patch.restore.columns.filter(column => !kept.has(column.id));
        if (back.length || patch.restore.rows.length) this.putBack(id, columns, { columns: back, rows: patch.restore.rows }, version);
      }
      return { dataset: this.table(id), rows: this.records.some(id, columns, rows.map(row => row.id)), ...(removed ? { removed } : {}) };
    });
  }

  /** What an edit is about to take out: the columns no longer among `columns`, with every row's value, and the rows `leaving`. */
  private taken(current: DatasetTable, columns: readonly DatasetColumn[], leaving: readonly string[]): DatasetTaken {
    const gone = current.columns.filter(column => !columns.some(kept => kept.id === column.id));
    const held = gone.length ? this.records.all(current.id, gone) : [];
    return {
      columns: gone.map(({ id, name, type }) => ({ id, name, type, before: current.columns.slice(0, current.columns.findIndex(column => column.id === id)).map(column => column.id),
        cells: Object.fromEntries(held.flatMap(row => row.cells[id] ? [[row.id, row.cells[id]]] : [])) })),
      rows: this.records.placed(current.id, current.columns, leaving),
    };
  }

  /** The rows of a removal go back to their places, and its columns' values into the rows that are still there. */
  private putBack(id: string, columns: readonly DatasetColumn[], { columns: back, rows: returning }: DatasetTaken, version: number): void {
    const stored = this.records.all(id, columns), here = new Set(stored.map(row => row.id));
    const rows = stored.map(row => ({ ...row, cells: { ...row.cells, ...Object.fromEntries(back.flatMap(column => Object.hasOwn(column.cells, row.id) ? [[column.id, column.cells[row.id]!]] : [])) } }));
    const held = this.records.heldItems(id, returning.flatMap(row => row.source_item_key ?? []));
    // From the last place to the first, so a place counted in the stored rows still holds.
    for (const { order, source_item_key: rawKey, ...row } of [...returning].sort((a, b) => b.order - a.order)) {
      if (!row.id.trim() || here.has(row.id)) continue;
      here.add(row.id);
      const key = rawKey?.trim() && !held.has(rawKey) ? rawKey : undefined;
      if (key) held.add(key);
      // The item may have been added again meanwhile: a table names each item once.
      rows.splice(this.records.countBefore(id, order), 0, { ...row, ...(key ? { source_item_key: key } : {}) });
    }
    this.records.replace(id, columns, stampItems(stored, rows, version, sameRow));
  }

  /** Adds rows at the end, reading none of the ones there. A cell names its column by id or by name; an item (`key`) already in the table is left out. */
  append(id: string, input: Pick<DatasetAppend, "rows">): { dataset: DatasetTable; row_ids: string[]; skipped: number } {
    return this.atomically(() => {
      const table = this.table(id), named = columnFinder(table.columns);
      const rows = input.rows.map(row => ({ id: crypto.randomUUID(), cells: Object.fromEntries(Object.entries(row.cells).map(([name, value]) => [named(name), value])),
        ...(row.key === undefined ? {} : { source_item_key: row.key }) }));
      const { dataset, row_ids } = this.add(table, table.columns, rows, new Set());
      return { dataset, row_ids, skipped: rows.length - row_ids.length };
    });
  }

  /** Rows another plugin hands over for this table (`content.append`), each named by the thing it is. */
  receiveRows(id: string, columns: readonly WorkflowAppendColumn[], rows: WorkflowAppendInput["rows"]): { dataset: DatasetTable; row_ids: string[] } {
    return this.atomically(() => {
      if (rows.some(row => row.cells.length !== columns.length)) throw invalidInput("A handed-over row does not match its columns");
      const table = this.table(id), taken = new Set<string>(), added: DatasetColumn[] = [];
      const targets = columns.map((): string | null => null);
      const claim = (wanted: (column: WorkflowAppendColumn) => boolean, held: (column: WorkflowAppendColumn, own: DatasetColumn) => boolean) => columns.forEach((column, index) => {
        if (targets[index] !== null || !wanted(column)) return;
        const match = table.columns.find(own => !taken.has(own.id) && held(column, own));
        if (match) taken.add(targets[index] = match.id);
      });
      const sameName = ({ title }: WorkflowAppendColumn, own: DatasetColumn) => own.name.trim() === title.trim();
      // The column that came with this key before; then one called the same, an answer before a fact the table may or may not keep.
      claim(() => true, (column, own) => own.id === keyedColumnId(column.key));
      claim(column => !column.optional, sameName);
      claim(column => Boolean(column.optional), sameName);
      columns.forEach(({ key, title, optional }, index) => {
        if (targets[index] !== null || optional) return;
        const own = keyedColumnId(key), order = table.columns.length + added.length + 1;
        if (taken.has(own)) throw invalidInput("Two handed-over columns have one key");
        taken.add(targets[index] = own);
        added.push({ id: own, name: title.trim() || defaultColumnName(order), type: inferColumnType(rows.map(row => row.cells[index]!)), order });
      });
      return this.add(table, added.length ? [...table.columns, ...added] : table.columns, rows.map(row => ({ id: crypto.randomUUID(), source_item_key: row.key,
        cells: Object.fromEntries(targets.flatMap((target, index) => target === null ? [] : [[target, row.cells[index]!]])) })), new Set());
    });
  }

  /** `held` names items the table has without saying so on the row. */
  private add(table: DatasetTable, columns: readonly DatasetColumn[], rows: readonly NewRow[], held: ReadonlySet<string>): { dataset: DatasetTable; row_ids: string[] } {
    const known = new Set([...held, ...this.records.heldItems(table.id, rows.flatMap(row => row.source_item_key ?? []))]);
    const fresh = rows.filter(({ source_item_key: key }) => {
      if (key === undefined) return true;
      if (known.has(key)) return false;
      known.add(key);
      return true;
    });
    if (!fresh.length && columns === table.columns) return { dataset: table, row_ids: [] };
    const version = table.version + 1, row_ids = fresh.map(row => row.id);
    return this.undoable(table.id, row_ids, () => {
      this.write({ ...table, status: columns.length > 0 ? "ready" : "draft", columns: stampItems(table.columns, columns, version, sameColumn), updated_at: new Date().toISOString(), version }, false);
      this.records.patch(table.id, columns, fresh.map(row => ({ ...row, added_at_version: version, changed_at_version: version })));
      return { dataset: this.table(table.id), row_ids };
    });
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
    const revision = sha256Json(record);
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
      return this.once("copy", requestId, null, () => this.createWith(carried.title, { description: carried.description, columns: carried.columns, rows: carried.rows }));
    }
    return this.atomically(() => {
      const columns = normalizeColumns(carried.columns), rows = normalizeRows(carried.rows, columns);
      // An earlier attempt of the same move already put it here: only that exact record is a replay; anything written since is kept (conflict).
      if (this.db.get("SELECT 1 FROM datasets WHERE id = ?", [targetId])) {
        // Compared with what this put would write (its own normalizing included), so a retry of the same move is found the same.
        const written = { ...record, title: carried.title, description: carried.description, columns_json: JSON.stringify(columns), rows_json: JSON.stringify(rows) };
        if (sameCarriedRecord(this.exportRecord(targetId).record, written,
          { json: ["columns_json", "rows_json"], rows: { versions: ["snapshot_json"] } })) return this.get(targetId);
        throw datasetErrors.conflict("The destination dataset or its snapshots differ", { key: "dataset.error.move-conflict" });
      }
      this.db.run("DELETE FROM dataset_versions WHERE dataset_id = ?", [targetId]);
      this.write({ id: targetId, project_id: this.partition, title: carried.title, description: carried.description, status: columns.length > 0 ? "ready" : "draft",
        columns, created_at: carried.created_at, updated_at: carried.updated_at, version: carried.version }, true);
      this.records.replace(targetId, columns, rows);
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
      this.changes.gone("dataset", id);
      return this.db.run("DELETE FROM datasets WHERE id = ? AND version = ?", [id, row.version as number]).changes === 1;
    });
  }

  /** A CSV delivery with a stable source updates its bound table in the current project. */
  receiveCsv(requestId: string, title: string, csv: string, sourceKey?: string): DatasetRecord {
    return this.once("receive", requestId, { title, csv, source_key: sourceKey ?? null }, () => {
      const table = sourceKey && csv.trimStart().startsWith("{") ? parseKeyedTable(csv) : null;
      const parsed = table ?? parseCsv(csv);
      if (parsed.columns.length === 0) throw datasetErrors.invalid("The incoming CSV has no header", { key: "dataset.error.csv-header-required" });
      if (!sourceKey) return this.createWith(title, parsed);
      const binding = this.db.get(`SELECT dataset_source_bindings.dataset_id FROM dataset_source_bindings
        JOIN datasets ON datasets.id = dataset_source_bindings.dataset_id
        WHERE source_key = ?`, [sourceKey]);
      const existing = this.table(binding ? String(binding.dataset_id) : this.create({ title }).id);
      const { columns, rows, keyColumn } = appendedCsv(existing.columns, parsed, table !== null);
      const { dataset } = this.add(existing, columns, rows, keyColumn ? this.records.unmarkedItems(existing.id, keyColumn) : new Set());
      const now = new Date().toISOString();
      this.db.run(`INSERT INTO dataset_source_bindings (source_key, dataset_id, created_at, updated_at)
        VALUES (?, ?, ?, ?) ON CONFLICT(source_key)
        DO UPDATE SET dataset_id = excluded.dataset_id, updated_at = excluded.updated_at`,
        [sourceKey, dataset.id, now, now]);
      if (!binding) this.keepUndo(dataset.id, dataset.version, { made: true });
      return this.get(dataset.id);
    });
  }

  createOnce(title: string, requestId?: string): DatasetRecord {
    return this.once("create", requestId, { title }, () => this.create({ title }));
  }

  /** Start a new editable table. Column positions, including duplicate names, decide where each cell goes. */
  saveFixed(content: FixedDataset, versionUuid: string, requestId?: string): DatasetRecord {
    const make = () => {
      // Each cell repeats its column key in an edit request. Keep it table-local and short, as for CSV imports.
      const columns = content.columns.map(({ name, type }, i) => ({ id: "c" + i, name, type }));
      const rows = content.rows.map(cells => ({ cells: Object.fromEntries(columns.map((column, j) => [column.id, cells[j]!])) }));
      return this.createWith(content.title, { description: content.description, columns, rows });
    };
    return this.once("continue", requestId, { version_uuid: versionUuid }, make);
  }

  private once(operation: string, key: string | undefined, input: unknown, make: () => DatasetRecord): DatasetRecord {
    return this.atomically(() => madeOnce(this.db.requests, { operation, key, input }, make, id => this.get(id)));
  }

  /** Runs one write of a table and keeps what it replaced, so that `restore` can take exactly it back. `ids` names the only rows it can touch. */
  private undoable<T>(id: string, ids: readonly string[] | undefined, run: () => T): T {
    return this.atomically(() => {
      const { title, description, columns } = this.table(id), before = this.records.stored(id, ids);
      const result = run();
      const after = new Map(this.records.stored(id, ids).map(row => [row.id, row])), had = new Set(before.map(row => row.id));
      this.keepUndo(id, this.table(id).version, { title, description, columns, added: [...after.keys()].filter(row => !had.has(row)),
        rows: before.filter(row => { const now = after.get(row.id); return !now || (Object.keys(row) as (keyof RowDb)[]).some(key => now[key] !== row[key]); }) });
      return result;
    });
  }

  private keepUndo(id: string, version: number, body: ReplacedContent | MadeTable | DeletedTable): void {
    this.db.run("DELETE FROM dataset_undos WHERE kept_at < ?", [Date.now() - UNDO_KEPT_MS]);
    this.db.run("INSERT OR REPLACE INTO dataset_undos (dataset_id, version, kept_at, body_json) VALUES (?, ?, ?, ?)", [id, version, Date.now(), JSON.stringify(body)]);
    this.wrote.set(id, version);
  }

  /** Takes back the write that made `version`, a deletion included, while nothing was written since. A table that write made is deleted. */
  restore(id: string, version: number): DatasetTable | undefined {
    return this.atomically(() => {
      const kept = this.db.get("SELECT body_json FROM dataset_undos WHERE dataset_id = ? AND version = ?", [id, version]);
      const body = kept && JSON.parse(String(kept.body_json)) as ReplacedContent | MadeTable | DeletedTable;
      const stored = this.db.get("SELECT version FROM datasets WHERE id = ?", [id]);
      if (!body || ("deleted" in body ? stored : stored?.version !== version)) throw datasetErrors.conflict("The table changed after that write", { key: "dataset.error.undo-changed" });
      if ("made" in body) { this.delete(id, version); return undefined; }
      this.db.run("DELETE FROM dataset_undos WHERE dataset_id = ?", [id]);
      const next = version + 1;
      if ("deleted" in body) {
        const { row_count: _count, ...table } = body.deleted;
        this.write({ ...table, version: next }, true);
        this.records.put(id, body.rows);
        for (const row of body.versions) this.db.run("INSERT INTO dataset_versions (id, dataset_id, note, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?)", [row.id!, id, row.note!, row.snapshot_json!, row.created_at!]);
        // A source that has since made itself another table keeps that one.
        for (const row of body.bindings) this.db.run("INSERT OR IGNORE INTO dataset_source_bindings (source_key, dataset_id, created_at, updated_at) VALUES (?, ?, ?, ?)", [row.source_key!, id, row.created_at!, row.updated_at!]);
        return this.table(id);
      }
      const table = this.table(id), here = new Set(this.records.stored(id, body.rows.map(row => row.id)).map(row => row.id));
      this.write({ ...table, title: body.title, description: body.description, status: body.columns.length > 0 ? "ready" : "draft",
        columns: stampItems(table.columns, body.columns, next, sameColumn), updated_at: new Date().toISOString(), version: next }, false);
      this.records.remove(id, body.added);
      this.records.put(id, body.rows.map(row => ({ ...row, changed_at_version: next, ...(here.has(row.id) ? {} : { added_at_version: next }) })));
      return this.table(id);
    });
  }

  /** Deletes a table and answers the version its deletion is taken back by. */
  delete(id: string, discardVersion?: number): number {
    return this.atomically(() => {
      const current = this.table(id);
      if (discardVersion !== undefined && (current.version !== discardVersion
        || this.db.get("SELECT 1 FROM dataset_versions WHERE dataset_id = ? LIMIT 1", [id]))) {
        throw datasetErrors.conflict("Cannot discard a changed table", { key: "dataset.error.discard-changed" });
      }
      const version = current.version + 1, deleted: DeletedTable = { deleted: current, rows: this.records.stored(id),
        versions: this.db.all("SELECT id, note, snapshot_json, created_at FROM dataset_versions WHERE dataset_id = ? ORDER BY created_at, id", [id]) as StoredRows,
        bindings: this.db.all("SELECT source_key, created_at, updated_at FROM dataset_source_bindings WHERE dataset_id = ?", [id]) as StoredRows };
      clearDatasetChildren(this.db, id);
      this.db.run("DELETE FROM datasets WHERE id = ?", [id]);
      this.keepUndo(id, version, deleted);
      this.changes.gone("dataset", id);
      return version;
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

  importCsv(id: string, csv: string, restoreExportQuotes = false): DatasetRecord {
    const parsed = parseCsv(csv);
    if (parsed.columns.length === 0) throw datasetErrors.invalid("The CSV import has no header", { key: "dataset.error.csv-header-required" });
    // A CSV from elsewhere can contain the very same apostrophes. Only undo a download guard on request.
    if (!restoreExportQuotes) return this.update(id, parsed);
    const restore = (text: string) => quotedFormula(text) ? text.slice(1) : text;
    return this.update(id, {
      columns: parsed.columns.map(column => ({ ...column, name: restore(column.name) })),
      rows: parsed.rows.map(row => ({ ...row, cells: Object.fromEntries(Object.entries(row.cells).map(([column, value]) => [column, restore(value)])) })),
    });
  }

  /**
   * Runs a write that takes the place of what the table holds (an import, a rollback, a whole rewrite) and first keeps what was there as
   * a version. `when: "lost"` keeps one only if a row or column of it is gone afterwards. An initial CSV import replaces nothing,
   * but a rollback can replace the title or description even after the last column has been removed.
   */
  replacing(id: string, run: () => DatasetRecord, when: "always" | "lost" = "always"): { dataset: DatasetRecord; replaced_version_id?: string } {
    return this.atomically(() => {
      const before = this.get(id), dataset = run();
      const gone = (were: readonly { id: string }[], now: readonly { id: string }[]) => { const kept = new Set(now.map(one => one.id)); return were.some(one => !kept.has(one.id)); };
      const keep = when === "always"
        ? before.columns.length > 0 || before.rows.length > 0 || before.title !== dataset.title || before.description !== dataset.description
        : gone(before.columns, dataset.columns) || gone(before.rows, dataset.rows);
      return { dataset, ...(keep ? { replaced_version_id: this.keepVersion(before, "").id } : {}) };
    });
  }

  saveVersion(id: string, note?: string): DatasetVersionRecord {
    return this.atomically(() => this.keepVersion(this.get(id), (note ?? "").trim()));
  }

  /** A snapshot keeps the table's content: the merge stamps belong to the live table, and a rollback stamps what it puts back. */
  private keepVersion(table: DatasetRecord, note: string): DatasetVersionRecord {
    const record: DatasetVersionRecord = {
      id: crypto.randomUUID(),
      dataset_id: table.id,
      note,
      snapshot: datasetSnapshot(table),
      created_at: new Date().toISOString(),
    };
    this.db.run("INSERT INTO dataset_versions (id, dataset_id, note, snapshot_json, created_at) VALUES (?, ?, ?, ?, ?)",
      [record.id, record.dataset_id, record.note, JSON.stringify(record.snapshot), record.created_at]);
    return record;
  }

  /** Takes back a snapshot just saved. */
  discardVersion(id: string, versionId: string): void {
    if (Number(this.db.run("DELETE FROM dataset_versions WHERE dataset_id = ? AND id = ?", [id, versionId]).changes) !== 1) {
      throw datasetErrors.not_found("Dataset snapshot not found", { key: "dataset.error.version-not-found" });
    }
  }

  versionPage(id: string, page: PageRequest): Page<DatasetVersionRecord> {
    if (!this.db.get("SELECT id FROM datasets WHERE id = ?", [id])) throw datasetErrors.not_found("Dataset not found", { key: "dataset.error.not-found" });
    const { size, after } = pageWindow(page, 50, ["string", "string"], failDatasetPage);
    const rows = this.db.all(`SELECT id, dataset_id, note, snapshot_json, created_at FROM dataset_versions WHERE dataset_id = ?
      ${after ? "AND (created_at, id) < (?, ?)" : ""} ORDER BY created_at DESC, id DESC LIMIT ?`, [id, ...after ?? [], size + 1]);
    return finishMappedPage(rows, size, row => [String(row.created_at), String(row.id)], (row) => ({
      id: String(row.id),
      dataset_id: String(row.dataset_id),
      note: String(row.note),
      snapshot: JSON.parse(String(row.snapshot_json)) as DatasetRecord,
      created_at: String(row.created_at),
    }));
  }

  /** Undo applies to just the change that kept the snapshot. An explicit restore from history has no such condition. */
  restoreVersion(id: string, versionId: string, undoOf?: number) {
    return this.atomically(() => {
      const target = this.snapshot(id, versionId);
      if (undoOf !== undefined && (target.version + 1 !== undoOf || this.table(id).version !== undoOf)) {
        return { dataset: this.get(id), undo_skipped: true as const };
      }
      const restored = this.replacing(id, () => this.applySnapshot(id, target));
      return { ...restored, revision: restored.dataset.version };
    });
  }

  rollback(id: string, versionId: string): DatasetRecord {
    return this.applySnapshot(id, this.snapshot(id, versionId));
  }

  private snapshot(id: string, versionId: string): DatasetRecord {
    const row = this.db.get("SELECT snapshot_json FROM dataset_versions WHERE dataset_id = ? AND id = ?", [id, versionId]);
    const target = row && JSON.parse(String(row.snapshot_json)) as DatasetRecord | undefined;
    if (!target) throw datasetErrors.not_found("Dataset snapshot not found", { key: "dataset.error.version-not-found" });
    return target;
  }

  private applySnapshot(id: string, target: DatasetRecord): DatasetRecord {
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

  /** The table's own record; its rows are written by `records`. */
  private write(record: Omit<DatasetTable, "row_count">, insert: boolean): void {
    this.changes.changed("dataset", record.id);
    if (insert) {
      this.db.run("INSERT INTO datasets (id, title, description, status, columns_json, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [record.id, record.title, record.description, record.status, JSON.stringify(record.columns), record.created_at, record.updated_at, record.version]);
      return;
    }
    const result = this.db.run("UPDATE datasets SET title = ?, description = ?, status = ?, columns_json = ?, updated_at = ?, version = ? WHERE id = ? AND version = ?",
      [record.title, record.description, record.status, JSON.stringify(record.columns), record.updated_at, record.version, record.id, record.version - 1]);
    if (result.changes !== 1) throw datasetErrors.conflict("The dataset changed before the update", { key: "dataset.error.changed-before-save" });
  }
}


/** A handed-over column keeps this id whatever it is called later. */
const keyedColumnId = (key: string) => "key-" + createHash("sha256").update(key).digest("hex");

/** Keyed table conversion preserves column identity independently of display labels, including duplicate headings. */
function parseKeyedTable(body: string) {
  let table: { format?: unknown; keys?: unknown; header?: unknown; rows?: unknown };
  try { table = JSON.parse(body); } catch { throw invalidInput("Could not parse the keyed response table"); }
  const { format, keys, header, rows } = table;
  const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(cell => typeof cell === "string");
  if (format !== "molis.keyed-table.v1" || !strings(keys) || keys[0] !== "request_id" || new Set(keys).size !== keys.length
    || !strings(header) || keys.length !== header.length || !Array.isArray(rows)
    || !rows.every(row => strings(row) && row.length === keys.length)) throw invalidInput("Invalid keyed response table structure");
  return rowsFromTable(header, rows, keys.map(keyedColumnId));
}

const noColumn = (name: string) => datasetErrors.invalid("The table has no such column", { key: "dataset.error.no-column", args: { name } });

/** A caller names a column by its id, or by its name when only one column has it. */
function columnFinder(columns: readonly DatasetColumn[]): (name: string) => string {
  const ids = new Set(columns.map(column => column.id)), byName = gather(columns, column => column.name);
  return name => {
    if (ids.has(name)) return name;
    const [found, another] = byName.get(name.trim()) ?? [];
    if (!found) throw noColumn(name);
    if (another) throw datasetErrors.invalid("Several columns have this name; use the column id", { key: "dataset.error.same-name-columns", args: { name } });
    return found.id;
  };
}

/** The columns a table has once a delivery's are matched with its own, and the delivery's rows under them. Rows carry the `request_id` they came with. */
function appendedCsv(existing: readonly DatasetColumn[], parsed: { columns: DatasetColumn[]; rows: DatasetRow[] }, keyed: boolean): { columns: readonly DatasetColumn[]; rows: NewRow[]; keyColumn?: string } {
  const added: DatasetColumn[] = [];
  const identity = (column: DatasetColumn) => keyed ? column.id : column.name.trim();
  const existingByKey = gather(existing, identity);
  const isRequestId = (column: DatasetColumn) => keyed ? column.id === parsed.columns[0]?.id : column.name.trim().toLowerCase() === "request_id";
  const incomingKey = parsed.columns.find(isRequestId);
  const existingKey = existing.find(isRequestId);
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
    added.push({ ...incoming, id, order: existing.length + added.length + 1 });
  }
  const rows = parsed.rows.map((row): NewRow => {
    const key = incomingKey ? (row.cells[incomingKey.id] ?? "").trim() : "";
    return { id: row.id, cells: Object.fromEntries([...targetByIncomingId].map(([from, to]) => [to, row.cells[from] ?? ""])), ...(key ? { source_item_key: key } : {}) };
  });
  return { columns: added.length ? [...existing, ...added] : existing, rows, ...(existingKey ? { keyColumn: existingKey.id } : {}) };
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

/** A download must distinguish =x, '=x, ''=x, etc. Keep the SDK's C-05 test, including its numeric exception. */
function quotedFormula(text: string): boolean {
  let start = 0;
  while (text[start] === "'") start++;
  if (!start) return false;
  const rest = text.slice(start);
  return spreadsheetCell(rest) !== rest;
}

export function fixedDatasetCsv(content: FixedDataset, newline = "\r\n", spreadsheet = false): string {
  // C-05: only a downloaded spreadsheet can interpret data as a formula. Keep published data unmodified.
  const download = (cell: string) => quotedFormula(cell) ? "'" + cell : spreadsheetCell(cell);
  const escape = (cell: string) => !cell && content.columns.length === 1 ? '""' : csvEscape(spreadsheet ? download(cell) : cell);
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

function recordBase(row: Omit<DatasetRowDb, "columns_json">, partition: string): Omit<DatasetRecord, "columns" | "rows"> {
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

const stamp = (key: "added_at_version" | "changed_at_version", value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0 ? { [key]: value as number } : {};
/** A carried or stored item keeps its stamps; a save restamps through `stampItems`. */
const stamps = (item: DatasetColumnInput | DatasetRowInput) => ({ ...stamp("added_at_version", item.added_at_version), ...stamp("changed_at_version", item.changed_at_version) });

/** Which item a carried, restored or stored row came from stays with it. */
const itemKey = (row: DatasetRowInput) => typeof row.source_item_key === "string" && row.source_item_key ? { source_item_key: row.source_item_key } : {};

function normalizeColumns(value: readonly DatasetColumnInput[]): DatasetColumn[] {
  if (!Array.isArray(value)) throw invalidInput("Dataset columns must be an array");
  const columns = value.map((column: DatasetColumnInput, index) => ({
    id: column.id || crypto.randomUUID(),
    name: normalizeColumnName(column.name, index),
    type: column.type && COLUMN_TYPES.includes(column.type) ? column.type : "text",
    order: index + 1,
    ...stamps(column),
  }));
  if (columns.some(column => !column.id.trim()) || new Set(columns.map(column => column.id)).size !== columns.length) throw invalidInput("Dataset column ids must be nonblank and unique");
  return columns;
}

/** Whether two columns define the same thing: position and stamps are not content. */
function sameColumn(a: DatasetColumn, b: DatasetColumn): boolean {
  return a.name === b.name && a.type === b.type;
}

/** Whether two rows hold the same cells; a cell one leaves out is empty. */
function sameRow(a: DatasetRow, b: DatasetRow): boolean {
  return [...new Set([...Object.keys(a.cells), ...Object.keys(b.cells)])].every(key => (cellValue(a.cells, key) ?? "") === (cellValue(b.cells, key) ?? ""));
}

/** Sync advances this device's table version independently of incoming item stamps. For the merge alone, items in the current
 * version have all been seen. With explicit removals, any other missing item is new to the page. Keep the stored stamps intact. */
function forMerge<T extends { readonly id: string }>(items: readonly T[], read: number | undefined, version: number, removed?: readonly string[]): readonly T[] {
  if (read === undefined || (!removed && read !== version - 1)) return items;
  const gone = removed && new Set(removed);
  return items.map(item => ({ ...item, added_at_version: gone && !gone.has(item.id) ? version : read }));
}

const suppliedIds = (items?: readonly { id?: string }[]) => items?.flatMap(item => item.id || []) ?? [];

/** Updating a deleted item must not turn it into an addition or silently discard part of the edit. */
function requireTargets(stored: readonly { id: string }[], edited?: readonly string[], added?: readonly string[]): void {
  if (!edited?.length) return;
  const present = new Set(added);
  for (const item of stored) present.add(item.id);
  if (edited.some(id => !present.has(id))) throw datasetErrors.conflict("An edited row or column no longer exists", { key: "dataset.error.changed-before-save" });
}

/**
 * A saved column list on the latest table (decision 70): columns added or changed elsewhere after the read stay, a column both
 * changed takes the person's definition (columns are never copied), and every column is stamped.
 */
function mergeColumns(current: readonly DatasetColumn[], input: readonly DatasetColumnInput[], readVersion: number | undefined, edited: ReadonlySet<string> | undefined, version: number, removed?: readonly string[]): DatasetColumn[] {
  const body = normalizeColumns(input);
  const fresh = body.filter((_, index) => !input[index]?.id).map(column => column.id);
  const merged = mergeUnseenItems({ server: forMerge(current, readVersion, version, removed), body, readVersion, edited: edited && new Set([...edited, ...fresh]), same: sameColumn, bothChanged: "mine" }).items;
  return stampItems(current, merged.map((column, index) => ({ ...column, order: index + 1 })), version, sameColumn);
}

/** `columns` with the removed ones back at their places. One that is there already stays as it is. */
function columnsBack(current: readonly DatasetColumn[], columns: readonly DatasetColumn[], back: DatasetTaken["columns"], version: number): DatasetColumn[] {
  if (back.some(column => !column.id.trim() || !column.name.trim())) throw invalidInput("Restored columns need an id and name");
  const next = back.reduce<readonly DatasetColumn[]>((list, { id, name, type, before }) => withItemBack(list, { id, name, type, order: 0 }, before), columns);
  return stampItems(current, next.map((column, index) => ({ ...column, order: index + 1 })), version, sameColumn);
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
  const stored = readVersion !== undefined || input === undefined ? new Map(current.map(row => [row.id, row])) : null;
  if (input !== undefined) {
    if (!Array.isArray(input)) throw invalidInput("Dataset rows must be an array");
    const cellsOf = gather(editedCells ?? [], cell => cell.row_id);
    const body = input.map((row: DatasetRowInput) => {
      const id = row.id || crypto.randomUUID(), cells = row.cells ?? {};
      // Keep only the specified edits for an existing row. A stamp from another device cannot tell which cells changed.
      const changed = stored?.has(id) && cellsOf.get(id);
      const keys = changed ? changed.map(cell => cell.column_id).filter(key => Object.hasOwn(cells, key)) : Object.keys(cells);
      return { id, cells: Object.fromEntries(keys.map(key => [key, String(cells[key] ?? "")])), ...stamps(row), ...itemKey(row) };
    });
    if (body.some(row => !row.id.trim())) throw invalidInput("Dataset row ids must be nonblank");
    const fresh = body.filter((_, index) => !input[index]?.id).map(row => row.id);
    rows = mergeUnseenItems({ server: forMerge(current, readVersion, version), body, readVersion, edited: edited && new Set([...edited, ...fresh]), same: sameRow, bothChanged: "mine" }).items;
  }
  const fitted = rows.map(row => ({ ...row, cells: Object.fromEntries(columns.map(({ id }) => [id, cellValue(row.cells, id) ?? cellValue(stored?.get(row.id)?.cells, id) ?? ""])) }));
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
    cells: Object.fromEntries(columns.map(({ id }) => [id, String(cellValue(row.cells, id) ?? "")])),
    added_at_version: 0, changed_at_version: 0, ...stamps(row), ...itemKey(row),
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
    if (!isRecord(snapshot)) throw invalid();
    normalizeRows(snapshot.rows, normalizeColumns(snapshot.columns));
    return { id: row.id, note: row.note, snapshot, created_at: row.created_at };
  });
  return { title: title.trim(), description, columns: parse(columns_json) as DatasetColumnInput[],
    rows: parse(rows_json) as DatasetRowInput[], created_at, updated_at, version: version as number, versions: saved };
}

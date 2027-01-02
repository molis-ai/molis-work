import { ActionError, decimalSum, finishMappedPage, isDecimal, pageWindow } from "@molis-ai/molis-work-plugin-sdk";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { DatasetColumn, DatasetGroup, DatasetRow, DatasetRowsPage, DatasetTotal } from "./contract.js";
import { datasetErrors } from "./errors.js";
import type { DatasetSql, DatasetSqlValue } from "./store.js";

/** Rows in their table's order: the next page starts after the last one's place. */
const PLACE = ["number", "string"] as const;
const ROW_COLUMNS = "id, row_order, cells_json, source_item_key, added_at_version, changed_at_version";
/** Rows sent to SQLite in one statement: a table of any length is written in a few statements, not one per row. */
const WRITE_CHUNK = 1_000;
/** Rows read at a time while a filter goes through the table. */
const SCAN_CHUNK = 1_000;

export type RowDb = {
  id: string;
  row_order: number;
  cells_json: string;
  source_item_key: string | null;
  added_at_version: number;
  changed_at_version: number;
};

/** A row to be added at the end. `source_item_key` is the item it came from: one table holds each item once. */
export interface NewRow {
  readonly id: string;
  readonly cells: Readonly<Record<string, string>>;
  readonly source_item_key?: string;
}

const badPage = (reason: "page_size" | "cursor"): never => {
  if (reason === "cursor") throw datasetErrors.invalid("Invalid dataset page cursor", { key: "common.error.invalid" });
  throw new ActionError("actions.input_invalid", "Invalid page_size", { text_key: "common.error.invalid" });
};

/** A row can omit a cell. Column ids are caller supplied, so a property inherited from Object is never a cell. */
export const cellValue = (cells: DatasetRow["cells"] | undefined, id: string): string | undefined =>
  cells && Object.hasOwn(cells, id) ? cells[id] : undefined;

/** Only filled cells are stored, so a new column costs nothing per row and an empty cell stays distinct from a zero. */
const packCells = (columns: readonly DatasetColumn[], cells: Readonly<Record<string, string>>): string =>
  JSON.stringify(Object.fromEntries(columns.flatMap(({ id }) => cellValue(cells, id) ? [[id, cells[id]]] : [])));

/** Every row a caller reads has a cell for every current column. */
const readRow = (columns: readonly DatasetColumn[]) => (row: RowDb): DatasetRow => {
  const cells = JSON.parse(row.cells_json) as Record<string, string>;
  return {
    id: row.id,
    cells: Object.fromEntries(columns.map(({ id }) => [id, cellValue(cells, id) ?? ""])),
    added_at_version: row.added_at_version,
    changed_at_version: row.changed_at_version,
    ...(row.source_item_key === null ? {} : { source_item_key: row.source_item_key }),
  };
};

/** The rows of one partition's tables, one record each: a cell, a page or a new row is read and written without the rest of its table. */
export class DatasetRows {
  constructor(private readonly db: DatasetSql) {}

  all(table: string, columns: readonly DatasetColumn[]): DatasetRow[] {
    return this.select(`SELECT ${ROW_COLUMNS} FROM dataset_rows WHERE dataset_id = ? ORDER BY row_order, id`, [table]).map(readRow(columns));
  }

  some(table: string, columns: readonly DatasetColumn[], ids: readonly string[]): DatasetRow[] {
    if (!ids.length) return [];
    return this.select(`SELECT ${ROW_COLUMNS} FROM dataset_rows WHERE dataset_id = ? AND id IN (SELECT value FROM json_each(?)) ORDER BY row_order, id`,
      [table, JSON.stringify(ids)]).map(readRow(columns));
  }

  /** The rows named, each with its place in the table. */
  placed(table: string, columns: readonly DatasetColumn[], ids: readonly string[]) {
    if (!ids.length) return [];
    return this.select(`SELECT ${ROW_COLUMNS} FROM dataset_rows WHERE dataset_id = ? AND id IN (SELECT value FROM json_each(?)) ORDER BY row_order, id`,
      [table, JSON.stringify(ids)]).map(row => {
      const { id, cells, source_item_key } = readRow(columns)(row);
      return { id, cells, order: row.row_order, ...(source_item_key === undefined ? {} : { source_item_key }) };
    });
  }

  countBefore(table: string, order: number): number {
    return this.number("SELECT COUNT(*) AS n FROM dataset_rows WHERE dataset_id = ? AND row_order < ?", [table, order]);
  }

  count(table: string): number {
    return this.number("SELECT COUNT(*) AS n FROM dataset_rows WHERE dataset_id = ?", [table]);
  }

  /** One page in table order; `last` is the page a new row lands on. A query keeps the rows with a cell that contains it, whatever the case. */
  page(table: string, columns: readonly DatasetColumn[], request: PageRequest & { readonly query?: string; readonly last?: boolean }): DatasetRowsPage {
    const { size, after } = pageWindow(request, 50, PLACE, badPage);
    const query = request.query?.trim().toLowerCase();
    const matching = query ? this.matching(table, columns, query) : null;
    const scope = matching ? "dataset_id = ? AND id IN (SELECT value FROM json_each(?))" : "dataset_id = ?";
    const values = matching ? [table, JSON.stringify(matching)] : [table];
    const row_count = matching ? matching.length : this.count(table);
    const start = request.last ? Math.max(0, Math.ceil(row_count / size) - 1) * size
      : after ? this.number(`SELECT COUNT(*) AS n FROM dataset_rows WHERE ${scope} AND (row_order, id) <= (?, ?)`, [...values, ...after]) : 0;
    const rows = this.select(`SELECT ${ROW_COLUMNS} FROM dataset_rows WHERE ${scope} ${!request.last && after ? "AND (row_order, id) > (?, ?)" : ""}
      ORDER BY row_order, id LIMIT ? ${request.last ? "OFFSET ?" : ""}`,
    [...values, ...(!request.last && after ? after : []), size + 1, ...(request.last ? [start] : [])]);
    // A page starts after the row before its first one; the top of the table has none.
    const startingAt = (index: number) => {
      const row = index > 0 && this.select(`SELECT ${ROW_COLUMNS} FROM dataset_rows WHERE ${scope} ORDER BY row_order, id LIMIT 1 OFFSET ?`, [...values, index - 1])[0];
      return row ? JSON.stringify([row.row_order, row.id]) : null;
    };
    const { items, next_cursor } = finishMappedPage(rows, size, row => [row.row_order, row.id], readRow(columns));
    return {
      items,
      cursor: startingAt(start),
      next_cursor,
      previous_cursor: startingAt(start - size),
      start,
      row_count,
    };
  }

  /** Makes the table hold exactly these rows in this order, writing only the ones that differ. */
  replace(table: string, columns: readonly DatasetColumn[], rows: readonly DatasetRow[]): void {
    const stored = new Map(this.select(`SELECT ${ROW_COLUMNS} FROM dataset_rows WHERE dataset_id = ?`, [table]).map(row => [row.id, row]));
    const next: RowDb[] = [];
    const seen = new Set<string>();
    let place = 0;
    for (const row of rows) {
      if (seen.has(row.id)) throw datasetErrors.invalid("Two dataset rows share an id", { key: "common.error.invalid" });
      seen.add(row.id);
      const was = stored.get(row.id);
      // A row keeps its place while the places still rise, so removing or adding a row leaves the others alone.
      place = was && was.row_order > place ? was.row_order : place + 1;
      const made: RowDb = { id: row.id, row_order: place, cells_json: packCells(columns, row.cells), source_item_key: row.source_item_key ?? was?.source_item_key ?? null,
        added_at_version: row.added_at_version ?? 0, changed_at_version: row.changed_at_version ?? 0 };
      if (!was || (Object.keys(made) as (keyof RowDb)[]).some(key => made[key] !== was[key])) next.push(made);
    }
    this.remove(table, [...stored.keys()].filter(id => !seen.has(id)));
    this.put(table, next);
  }

  /** Writes stored rows in place and adds the new ones after the last. */
  patch(table: string, columns: readonly DatasetColumn[], rows: readonly DatasetRow[]): void {
    const places = new Map(this.select(`SELECT ${ROW_COLUMNS} FROM dataset_rows WHERE dataset_id = ? AND id IN (SELECT value FROM json_each(?))`,
      [table, JSON.stringify(rows.map(row => row.id))]).map(row => [row.id, row]));
    let end = this.number("SELECT COALESCE(MAX(row_order), 0) AS n FROM dataset_rows WHERE dataset_id = ?", [table]);
    this.put(table, rows.map(row => ({ id: row.id, row_order: places.get(row.id)?.row_order ?? ++end, cells_json: packCells(columns, row.cells),
      source_item_key: row.source_item_key ?? places.get(row.id)?.source_item_key ?? null, added_at_version: row.added_at_version ?? 0, changed_at_version: row.changed_at_version ?? 0 })));
  }

  /** The items already in the table, of the ones named. */
  heldItems(table: string, keys: readonly string[]): Set<string> {
    if (!keys.length) return new Set();
    return new Set(this.db.all("SELECT source_item_key FROM dataset_rows WHERE dataset_id = ? AND source_item_key IN (SELECT value FROM json_each(?))",
      [table, JSON.stringify(keys)]).map(row => String(row.source_item_key)));
  }

  /** What the key column says in rows that do not name their item themselves (a table replaced by its own CSV). */
  unmarkedItems(table: string, column: string): Set<string> {
    return new Set(this.db.all(`SELECT TRIM(cell.value) AS key FROM dataset_rows, json_each(dataset_rows.cells_json) AS cell
      WHERE dataset_id = ? AND source_item_key IS NULL AND cell.key = ?`, [table, column]).map(row => String(row.key)));
  }

  remove(table: string, ids: readonly string[]): void {
    if (ids.length) this.db.run("DELETE FROM dataset_rows WHERE dataset_id = ? AND id IN (SELECT value FROM json_each(?))", [table, JSON.stringify(ids)]);
  }

  /** What each number column adds up to over the whole table, and how many of its cells hold a number. */
  totals(table: string, columns: readonly DatasetColumn[]): DatasetTotal[] {
    const cells = this.db.all(`SELECT cell.key AS column_id, cell.value AS value, COUNT(*) AS n FROM dataset_rows, json_each(dataset_rows.cells_json) AS cell
      WHERE dataset_id = ? AND cell.key IN (SELECT value FROM json_each(?)) GROUP BY cell.key, cell.value`, [table, numbersOf(columns)]);
    return totalsOf(columns, cells);
  }

  /** The rows gathered by what one column says, in the order each value first appears. */
  groups(table: string, columns: readonly DatasetColumn[], by: string, request: PageRequest): { items: readonly DatasetGroup[]; next_cursor: string | null } {
    const { size, after } = pageWindow(request, 50, ["number"], badPage);
    const said = "COALESCE((SELECT value FROM json_each(dataset_rows.cells_json) WHERE key = ?), '')";
    const groups = this.db.all(`SELECT ${said} AS value, COUNT(*) AS row_count, MIN(row_order) AS first FROM dataset_rows WHERE dataset_id = ?
      GROUP BY 1 ${after ? "HAVING first > ?" : ""} ORDER BY first LIMIT ?`, [by, table, ...after ?? [], size + 1]);
    const page = finishMappedPage(groups, size, row => [Number(row.first)], row => ({ value: String(row.value), row_count: Number(row.row_count) }));
    const cells = this.db.all(`SELECT ${said} AS said, cell.key AS column_id, cell.value AS value, COUNT(*) AS n FROM dataset_rows, json_each(dataset_rows.cells_json) AS cell
      WHERE dataset_id = ? AND cell.key IN (SELECT value FROM json_each(?)) AND ${said} IN (SELECT value FROM json_each(?)) GROUP BY 1, 2, 3`,
    [by, table, numbersOf(columns), by, JSON.stringify(page.items.map(item => item.value))]);
    const byValue = gather(cells, cell => String(cell.said));
    return { ...page, items: page.items.map(item => ({ ...item, totals: totalsOf(columns, byValue.get(item.value) ?? []) })) };
  }

  private matching(table: string, columns: readonly DatasetColumn[], query: string): string[] {
    const found: string[] = [];
    let after: readonly [number, string] = [Number.MIN_SAFE_INTEGER, ""];
    for (;;) {
      const rows = this.select(`SELECT ${ROW_COLUMNS} FROM dataset_rows WHERE dataset_id = ? AND (row_order, id) > (?, ?) ORDER BY row_order, id LIMIT ?`, [table, ...after, SCAN_CHUNK]);
      for (const row of rows) {
        const cells = JSON.parse(row.cells_json) as Record<string, string>;
        if (columns.some(({ id }) => cellValue(cells, id)?.toLowerCase().includes(query))) found.push(row.id);
      }
      const last = rows.at(-1);
      if (!last || rows.length < SCAN_CHUNK) return found;
      after = [last.row_order, last.id];
    }
  }

  /** The rows as they are stored, all of them or the ones named. */
  stored(table: string, ids?: readonly string[]): RowDb[] {
    return this.select(`SELECT ${ROW_COLUMNS} FROM dataset_rows WHERE dataset_id = ? ${ids ? "AND id IN (SELECT value FROM json_each(?))" : ""} ORDER BY row_order, id`,
      ids ? [table, JSON.stringify(ids)] : [table]);
  }

  put(table: string, rows: readonly RowDb[]): void {
    for (let from = 0; from < rows.length; from += WRITE_CHUNK) {
      const values = rows.slice(from, from + WRITE_CHUNK).map(row => [row.id, row.row_order, row.cells_json, row.source_item_key, row.added_at_version, row.changed_at_version]);
      this.db.run(`INSERT INTO dataset_rows (dataset_id, ${ROW_COLUMNS})
        SELECT ?, ${[0, 1, 2, 3, 4, 5].map(i => `json_extract(value, '$[${i}]')`).join(", ")} FROM json_each(?) WHERE 1
        ON CONFLICT(dataset_id, id) DO UPDATE SET row_order = excluded.row_order, cells_json = excluded.cells_json, source_item_key = excluded.source_item_key,
          added_at_version = excluded.added_at_version, changed_at_version = excluded.changed_at_version`, [table, JSON.stringify(values)]);
    }
  }

  private select(sql: string, parameters: readonly DatasetSqlValue[]): RowDb[] {
    return this.db.all(sql, parameters) as unknown as RowDb[];
  }

  private number(sql: string, parameters: readonly DatasetSqlValue[]): number {
    return Number(this.db.get(sql, parameters)?.n ?? 0);
  }
}

/** The items under what each says, in order. */
export function gather<T>(items: readonly T[], says: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = says(item), group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

const numbersOf = (columns: readonly DatasetColumn[]) => JSON.stringify(columns.filter(column => column.type === "number").map(column => column.id));

/** SQLite gathers equal cells; the adding is done on the decimals as written, so 0.1 and 0.2 make 0.3 and a long number keeps every digit. */
function totalsOf(columns: readonly DatasetColumn[], cells: readonly Readonly<Record<string, unknown>>[]): DatasetTotal[] {
  const byColumn = gather(cells, cell => String(cell.column_id));
  return columns.filter(column => column.type === "number").map(({ id }) => {
    const numbers = (byColumn.get(id) ?? []).map(cell => ({ value: String(cell.value).trim(), times: Number(cell.n) })).filter(({ value }) => isDecimal(value));
    return { column_id: id, count: numbers.reduce((sum, { times }) => sum + times, 0), sum: numbers.length ? decimalSum(numbers) : null };
  });
}

import { randomBytes } from "node:crypto";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { type PluginDatabaseTransaction, type PluginSqlRow } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { JellyNotesRequest } from "./action-schema.js";
import type { JellyCategory, JellyItem, JellyNote, JellyOccurrence, JellySeries } from "./contract.js";
import { JELLY_UNCATEGORIZED_ID, assertJellyDateRange, compareJellyOccurrences, compareOccurrenceOrder, jellyDate, jellyOccurrences, occurrenceOrder, validateJellyEntry, validateJellySeries, type JellyCategoryIds, type OccurrenceOrder } from "./calendar.js";
import { cursorFields, JELLY_PAGE_SIZE, pageOf, pageSize } from "./pagination.js";
import { jellyAssert, jellyErrors } from "./error.js";
import type { OverviewRowsWriter } from "@molis-ai/molis-work-plugin-sdk";
import { JELLY_DATABASE } from "./database.js";
import { removeJellyOverview, removeJellySeriesOverview, writeJellyOverview, writeJellySeriesOverview } from "./overview.js";
export { JELLY_DATABASE };

/** The one category every calendar has. It is a row only once someone changes its colour; until then it is this. */
export const JELLY_UNCATEGORIZED: JellyCategory = { id: JELLY_UNCATEGORIZED_ID, name: "未分类", color: "#8E8E93", sort_index: 0, revision: 0, other_name: null };
export const JELLY_TABLES = { category: "jelly_categories", item: "jelly_items", series: "jelly_series", note: "jelly_notes" } as const;
const MISSING_ROW_KEYS = {
  category: "jelly.error.category-missing", item: "jelly.error.item-missing",
  series: "jelly.error.series-missing", note: "jelly.error.note-missing",
} as const;
export type JellyRowKind = keyof typeof JELLY_TABLES;
/** A one-off entry and a series share the same published subject kind and open target. */
export function otherEntryKind(kind: JellyRowKind) {
  return kind === "item" ? "series" : kind === "series" ? "item" : null;
}
export interface JellyRows { category: JellyCategory; item: JellyItem; series: JellySeries; note: JellyNote }
const COLUMNS = {
  category: ["id", "name", "color", "sort_index", "revision", "other_name"],
  item: ["id", "title", "kind", "category_id", "start_date", "end_date", "start_time", "end_time", "time_zone", "reminder_minutes", "notes", "completed_at", "revision", "created_at", "updated_at"],
  series: ["id", "title", "kind", "category_id", "start_date", "end_date", "start_time", "end_time", "time_zone", "reminder_minutes", "notes", "weekdays", "until", "exceptions", "completions", "revision", "created_at", "updated_at"],
  note: ["id", "title", "body", "day", "revision", "created_at", "updated_at", "other_title", "body_marks"],
} as const satisfies Record<JellyRowKind, readonly string[]>;
const JSON_COLUMNS = new Set(["weekdays", "exceptions", "completions", "body_marks"]);

/** Every column of `kind` was read: the row is that kind's shape (its values are checked where they are used). */
function hasColumns<K extends JellyRowKind>(kind: K, record: Record<string, unknown>): record is Record<string, unknown> & JellyRows[K] {
  return COLUMNS[kind].every(column => column in record);
}
/** A row as stored: the series' rule fields are JSON text. */
export function jellyRowColumns(kind: JellyRowKind): readonly string[] { return COLUMNS[kind]; }
export function encodeJellyRow<K extends JellyRowKind>(kind: K, row: JellyRows[K]): (string | number | null)[] {
  const record: Record<string, unknown> = Object.fromEntries(Object.entries(row));
  return COLUMNS[kind].map(column => { const value = record[column] ?? null; return JSON_COLUMNS.has(column) ? JSON.stringify(value) : value as string | number | null; });
}
export function decodeJellyRow<K extends JellyRowKind>(kind: K, row: PluginSqlRow): JellyRows[K] {
  let record: Record<string, unknown>;
  try { record = Object.fromEntries(COLUMNS[kind].map(column => [column, JSON_COLUMNS.has(column) ? JSON.parse(String(row[column])) : row[column] ?? null])); }
  catch { throw jellyErrors.corrupt("jelly.error.row-unreadable", undefined, { key: "jelly.error.row-unreadable" }); }
  if (!hasColumns(kind, record)) throw jellyErrors.corrupt("jelly.error.row-unreadable", undefined, { key: "jelly.error.row-unreadable" });
  return record;
}
/** The shape every row of `kind` must have. `categories` checks an entry's category; sync passes none, since a category may arrive after its entries. */
export function validateJellyRow<K extends JellyRowKind>(kind: K, row: JellyRows[K], categories?: JellyCategoryIds): void {
  const anyCategory: JellyCategoryIds = { has: () => true };
  if (kind === "item") validateJellyEntry(row as JellyItem, categories ?? anyCategory);
  else if (kind === "series") validateJellySeries(row as JellySeries, categories ?? anyCategory);
  else if (kind === "category") {
    const category = row as JellyCategory;
    jellyAssert(typeof category.id === "string" && category.id.length > 0 && category.id.length <= 200, "jelly.error.category-id-invalid");
    jellyAssert(typeof category.name === "string" && category.name.trim().length > 0, "jelly.error.category-name-empty");
    jellyAssert(/^#[\da-fA-F]{6}$/.test(category.color) && Number.isSafeInteger(category.sort_index) && Number.isSafeInteger(category.revision) && category.revision >= 0, "jelly.error.category-style-invalid");
    jellyAssert(category.other_name === null || typeof category.other_name === "string", "jelly.error.category-other-name-invalid");
  } else {
    const note = row as JellyNote;
    jellyAssert(typeof note.id === "string" && note.id.length > 0 && note.id.length <= 200, "jelly.error.note-id-invalid");
    jellyAssert(typeof note.title === "string" && typeof note.body === "string" && (note.other_title === null || typeof note.other_title === "string"), "jelly.error.note-text-invalid");
    jellyAssert(Array.isArray(note.body_marks) && note.body_marks.every(mark => Number.isSafeInteger(mark?.start) && mark.start >= 0 && typeof mark.text === "string"), "jelly.error.note-marks-invalid");
    if (note.day !== null) jellyDate(note.day);
    jellyAssert(Number.isSafeInteger(note.revision) && note.revision >= 1 && Number.isFinite(Date.parse(note.created_at)) && Number.isFinite(Date.parse(note.updated_at)), "jelly.error.note-revision-invalid");
  }
}

export interface JellyStores {
  read<T>(run: (store: JellyStore) => T): T;
  /** One transaction per command: every row it changes is written together, or none is. */
  write<T>(caller: ActionExecutionContext, run: (store: JellyStore) => T): Promise<T>;
}

type ProjectionDatabase = OverviewRowsWriter & Pick<PluginDatabaseTransaction, "all">;

/** Roll the occurrences of every recurring series in one transaction. */
export function rollJellySeriesOverview(db: ProjectionDatabase, nowMs = Date.now()): void {
  for (const row of db.all("SELECT * FROM jelly_series ORDER BY start_date, id")) writeJellySeriesOverview(db, decodeJellyRow("series", row), nowMs);
}

/** Project local and replicated changes in the same transaction as the business row. */
export function updateJellyOverview<K extends JellyRowKind>(db: OverviewRowsWriter, kind: K, id: string, row: JellyRows[K] | null): void {
  if (kind !== "item" && kind !== "series") return;
  if (kind === "item") {
    if (row) writeJellyOverview(db, row as JellyItem); else removeJellyOverview(db, id);
  } else {
    if (row) writeJellySeriesOverview(db, row as JellySeries); else removeJellySeriesOverview(db, id);
  }
}

/** Reads and writes rows. A write names the revision it was made on; a row that moved on since is a conflict for that row alone. */
export class JellyStore {
  constructor(private readonly db: PluginDatabaseTransaction) {}
  private one<K extends JellyRowKind>(kind: K, sql: string, parameters: readonly unknown[] = []): JellyRows[K] | null {
    const row = this.db.get(sql, parameters as never);
    return row ? decodeJellyRow(kind, row) : null;
  }
  private many<K extends JellyRowKind>(kind: K, sql: string, parameters: readonly unknown[] = []): JellyRows[K][] {
    return this.db.all(sql, parameters as never).map(row => decodeJellyRow(kind, row));
  }
  get<K extends JellyRowKind>(kind: K, id: string): JellyRows[K] | null {
    if (kind === "category" && id === JELLY_UNCATEGORIZED_ID) return (this.one("category", `SELECT * FROM jelly_categories WHERE id = ?`, [id]) ?? JELLY_UNCATEGORIZED) as JellyRows[K];
    return this.one(kind, `SELECT * FROM ${JELLY_TABLES[kind]} WHERE id = ?`, [id]);
  }
  require<K extends JellyRowKind>(kind: K, id: string): JellyRows[K] {
    const row = this.get(kind, id);
    jellyAssert(row, MISSING_ROW_KEYS[kind], jellyErrors.not_found);
    return row;
  }
  categories(): JellyCategory[] {
    const rows = this.many("category", "SELECT * FROM jelly_categories ORDER BY sort_index, id");
    return rows.some(row => row.id === JELLY_UNCATEGORIZED_ID) ? rows : [JELLY_UNCATEGORIZED, ...rows];
  }
  categoryIds(): Set<string> { return new Set(this.categories().map(category => category.id)); }
  /** One-off entries that touch `start`..`end`. */
  items(start: string, end: string): JellyItem[] {
    return this.many("item", "SELECT * FROM jelly_items WHERE start_date <= ? AND end_date >= ? ORDER BY start_date, id", [end, start]);
  }
  calendarPage(start: string, end: string, request: PageRequest): Page<JellyOccurrence> {
    assertJellyDateRange(start, end);
    const size = pageSize(request);
    let after: OccurrenceOrder | undefined;
    if (request.cursor != null) {
      const fields = cursorFields(request.cursor);
      const [singleDay, minute, date, created, id] = fields;
      jellyAssert(fields.length === 5 && typeof singleDay === "number" && typeof minute === "number" &&
        typeof date === "string" && typeof created === "string" && typeof id === "string", "jelly.error.cursor-invalid");
      after = [singleDay, minute, date, created, id];
    }
    const order = "(start_date = end_date), coalesce(start_time, -1), start_date, created_at, id";
    const single = this.many("item", `SELECT * FROM jelly_items WHERE start_date <= ? AND end_date >= ?
      ${after ? `AND (${order}) > (?, ?, ?, ?, ?)` : ""} ORDER BY ${order} LIMIT ?`, [end, start, ...(after ?? []), size + 1]);
    const items: JellyOccurrence[] = single.map(row => ({ ...row, series_id: null, original_date: null }));
    // Even an old series can move an exception into this period. Use the same expansion as the calendar and reminders.
    let seriesCursor = "";
    for (;;) {
      const series = this.many("series", `SELECT * FROM jelly_series WHERE id > ? AND
        (exceptions <> '{}' OR (start_date <= ? AND (until IS NULL OR julianday(until) + julianday(end_date) - julianday(start_date) >= julianday(?))))
        ORDER BY id LIMIT ?`, [seriesCursor, end, start, JELLY_PAGE_SIZE]);
      for (const entry of jellyOccurrences([], series, start, end)) {
        if (!after || compareOccurrenceOrder(occurrenceOrder(entry), after) > 0) items.push(entry);
      }
      // Later candidates are still reachable with the next cursor. Keep only this page and its lookahead in memory.
      items.sort(compareJellyOccurrences);
      if (items.length > size + 1) items.length = size + 1;
      if (series.length < JELLY_PAGE_SIZE) break;
      seriesCursor = series[series.length - 1]!.id;
    }
    return pageOf(items, size, row => JSON.stringify(occurrenceOrder(row)));
  }
  itemsInCategory(id: string): JellyItem[] { return this.many("item", "SELECT * FROM jelly_items WHERE category_id = ?", [id]); }
  seriesInCategory(id: string): JellySeries[] {
    const escaped = JSON.stringify(id).replace(/[\\%_]/gu, "\\$&");
    return this.many("series", "SELECT * FROM jelly_series WHERE category_id = ? OR exceptions LIKE ? ESCAPE '\\'", [id, `%"category_id":${escaped}%`]);
  }
  noteDays(start: string, end: string, request: PageRequest): Page<string> {
    const size = pageSize(request);
    const days = this.db.all("SELECT DISTINCT day FROM jelly_notes WHERE day BETWEEN ? AND ? AND day > ? ORDER BY day LIMIT ?",
      [start, end, request.cursor == null ? "" : jellyDate(request.cursor), size + 1]).map(row => String(row.day));
    return pageOf(days, size, day => day);
  }
  /** Notes newest first. `after` continues from the workflow station's position; paged action readers use notesPage. */
  notes(filter: { after?: { at: string | null; item_id: string }; limit?: number } = {}): JellyNote[] {
    const parameters: unknown[] = filter.after ? [filter.after.at ?? "", filter.after.at ?? "", filter.after.item_id] : [];
    if (filter.limit !== undefined) parameters.push(filter.limit);
    return this.many("note", `SELECT * FROM jelly_notes${filter.after ? " WHERE (updated_at < ? OR (updated_at = ? AND id > ?))" : ""} ORDER BY updated_at DESC, id${filter.limit === undefined ? "" : " LIMIT ?"}`, parameters);
  }
  notesPage(filter: JellyNotesRequest): Page<JellyNote> {
    const where: string[] = [], parameters: unknown[] = [];
    if (filter.day !== undefined) { where.push(filter.day === null ? "day IS NULL" : "day = ?"); if (filter.day !== null) parameters.push(filter.day); }
    const needle = filter.query?.trim().toLowerCase();
    if (filter.cursor != null) {
      const fields = cursorFields(filter.cursor), [stamp, id] = fields;
      jellyAssert(fields.length === 2 && typeof stamp === "string" && typeof id === "string", "jelly.error.cursor-invalid");
      where.push("(updated_at < ? OR (updated_at = ? AND id > ?))");
      parameters.push(stamp, stamp, id);
    }
    const size = pageSize(filter);
    // SQLite lower() only folds ASCII. Read bounded keyset pages and compare both sides with the same Unicode mapping.
    const notes: JellyNote[] = [];
    let after: JellyNote | undefined;
    const take = size + 1;
    do {
      const conditions = [...where], values = [...parameters];
      if (after) {
        conditions.push("(updated_at < ? OR (updated_at = ? AND id > ?))");
        values.push(after.updated_at, after.updated_at, after.id);
      }
      const batch: JellyNote[] = this.many("note", `SELECT * FROM jelly_notes${conditions.length ? ` WHERE ${conditions.join(" AND ")}` : ""} ORDER BY updated_at DESC, id LIMIT ?`, [...values, take]);
      for (const note of batch) if (!needle || note.title.toLowerCase().includes(needle) || note.body.toLowerCase().includes(needle)) notes.push(note);
      if (batch.length < take) break;
      after = batch.at(-1);
    } while (notes.length < take);
    return pageOf(notes, size, note => JSON.stringify([note.updated_at, note.id]));
  }
  /** The index token covers all identities and revisions. Only the requested page needs the corresponding bodies. */
  searchKeys() {
    return (["item", "series", "note"] as const).flatMap(kind =>
      this.db.all(`SELECT id, revision, updated_at FROM ${JELLY_TABLES[kind]}`).map(row => ({
        kind, id: String(row.id), revision: String(row.revision), updated_at: String(row.updated_at),
      })));
  }

  insert<K extends JellyRowKind>(kind: K, row: JellyRows[K]): JellyRows[K] {
    validateJellyRow(kind, row, kind === "item" || kind === "series" ? this.categoryIds() : undefined);
    const other = otherEntryKind(kind);
    const exists = (table: JellyRowKind) => this.db.get(`SELECT 1 FROM ${JELLY_TABLES[table]} WHERE id = ?`, [row.id]);
    jellyAssert(!exists(kind) && !(other && exists(other)), "jelly.error.id-taken");
    const columns = COLUMNS[kind];
    this.db.run(`INSERT INTO ${JELLY_TABLES[kind]} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, encodeJellyRow(kind, row));
    updateJellyOverview(this.db, kind, row.id, row);
    return row;
  }
  /** Writes `row` over the stored one only if that is still at `expected`; `row.revision` is the new revision. */
  replace<K extends JellyRowKind>(kind: K, row: JellyRows[K], expected: number): JellyRows[K] {
    validateJellyRow(kind, row, this.keptCategories(kind, row.id));
    if (kind === "category" && row.id === JELLY_UNCATEGORIZED_ID && expected === 0 && !this.db.get("SELECT 1 FROM jelly_categories WHERE id = ?", [row.id])) return this.insert(kind, row);
    const columns = COLUMNS[kind].filter(column => column !== "id");
    const changed = this.db.run(`UPDATE ${JELLY_TABLES[kind]} SET ${columns.map(column => `${column} = ?`).join(", ")} WHERE id = ? AND revision = ?`,
      [...encodeJellyRow(kind, row).slice(1), row.id, expected]);
    if (changed.changes !== 1) this.conflict(kind, row.id);
    updateJellyOverview(this.db, kind, row.id, row);
    return row;
  }
  /**
   * The categories a changed entry may name: those that exist, and any its stored row already names. A row that arrived by sync before its
   * category, or whose category was deleted meanwhile, can still be edited or ticked without first picking a new one.
   */
  private keptCategories(kind: JellyRowKind, id: string): JellyCategoryIds | undefined {
    if (kind !== "item" && kind !== "series") return undefined;
    const ids = this.categoryIds(), stored = kind === "item" ? this.get("item", id) : this.get("series", id);
    if (stored) ids.add(stored.category_id);
    if (stored && "exceptions" in stored) for (const exception of Object.values(stored.exceptions)) if (exception.patch?.category_id) ids.add(exception.patch.category_id);
    return ids;
  }
  /** Record a one-time creation token so only the call that made this item can discard it while unchanged (C-08, Decision 88 / Ruling 28 D1). */
  keepItemCreation(item: Pick<JellyItem, "id" | "revision">): string {
    const token = randomBytes(32).toString("base64url");
    this.db.run(
      "INSERT INTO jelly_item_creations (token, item_id, created_revision, created_at) VALUES (?, ?, ?, ?)",
      [token, item.id, item.revision, new Date().toISOString()],
    );
    return token;
  }
  /** Take back a single entry just created: requires the one-time creation token and deletes only while unchanged (C-08, Decision 88 / Ruling 28 D1). */
  discardItem(id: string, creationToken: string): void {
    if (typeof creationToken !== "string" || !creationToken.trim()) {
      throw jellyErrors.invalid("jelly.error.undo-token-missing", undefined, { key: "jelly.error.undo-token-missing" });
    }
    const row = this.db.get("SELECT item_id, created_revision FROM jelly_item_creations WHERE token = ?", [creationToken]);
    if (!row || String(row.item_id) !== id) {
      throw jellyErrors.not_found("jelly.error.undo-token-invalid", undefined, { key: "jelly.error.undo-token-invalid" });
    }
    const before = this.require("item", id);
    const createdRevision = Number(row.created_revision);
    jellyAssert(before.revision === createdRevision, "jelly.error.undo-edited", jellyErrors.conflict, { title: before.title });
    const consumed = this.db.run("DELETE FROM jelly_item_creations WHERE token = ? AND item_id = ?", [creationToken, id]);
    if (consumed.changes !== 1) {
      throw jellyErrors.not_found("jelly.error.undo-token-invalid", undefined, { key: "jelly.error.undo-token-invalid" });
    }
    this.delete("item", before.id, createdRevision);
  }
  delete(kind: JellyRowKind, id: string, expected: number): void {
    const changed = this.db.run(`DELETE FROM ${JELLY_TABLES[kind]} WHERE id = ? AND revision = ?`, [id, expected]);
    if (changed.changes !== 1) this.conflict(kind, id);
    if (kind === "item") this.db.run("DELETE FROM jelly_item_creations WHERE item_id = ?", [id]);
    updateJellyOverview(this.db, kind, id, null);
  }
  /** The row is gone or moved on: say which, and its revision now, so the page can reload that one row. */
  conflict(kind: JellyRowKind, id: string): never {
    const current = this.db.get(`SELECT revision FROM ${JELLY_TABLES[kind]} WHERE id = ?`, [id]);
    if (!current) throw jellyErrors.not_found("jelly.error.entry-gone-elsewhere", undefined, { key: "jelly.error.entry-gone-elsewhere" });
    throw jellyErrors.conflict("jelly.error.entry-changed-elsewhere", { id, revision: Number(current.revision) }, { key: "jelly.error.entry-changed-elsewhere" });
  }
}

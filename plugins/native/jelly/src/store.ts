import { createHash } from "node:crypto";
import { OVERVIEW_REFRESH_ENTRY_KEY, OVERVIEW_TABLE, OVERVIEW_TABLE_SQL, type OverviewEventRow, type PartitionPluginDatabaseDeclaration, type PluginDatabaseTransaction, type PluginDueClient, type PluginDueOutcome, type PluginSqlRow, type PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { PluginSyncCollectionDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { clockInstant, createCreationTokenStore, definePluginSyncErrors, definePublishedKind, finishMappedPage, isIsoTimestamp, isRecord, localDate, ObjectChanges, overviewRows, type OverviewRowsWriter, parseJsonTupleCursor, sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { CATEGORY_COLORS, dateArg, format, recurrenceTimingText, t, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { JellyNotesRequest } from "./actions.js";
import { assertJellyDateRange, compareJellyOccurrences, compareOccurrenceOrder, JELLY_PAGE_SIZE, JELLY_UNCATEGORIZED_ID, jellyAddDays, jellyAssert, jellyDate, jellyDaysBetween, jellyEntryIdFits, jellyErrors, jellyOccurrences, occurrenceOrder, pageOf, pageSize, validateJellyEntry, validateJellySeries, type JellyCategoryIds } from "./calendar.js";
import { JELLY_PLUGIN_ID, type JellyCategory, type JellyItem, type JellyNote, type JellyOccurrence, type JellySeries } from "./contract.js";
import { JELLY_CATEGORY_SUBJECT_KIND, JELLY_ITEM_SUBJECT_KIND, JELLY_NOTE_SUBJECT_KIND, clockLabel } from "./ui.js";

/**
 * The Jelly store's one current schema (repository-anti-corruption §4.1): one row per category, entry, repeating series and note, each with
 * its own revision, so a note and an entry are saved without touching each other. Each partition it is enabled in keeps its own copy
 * (`<partition>/libraries/<plugin_uuid>.db`, specs/unified-partition-plugins §4.2, batch 108), with the platform's overview table beside it.
 */
export const JELLY_DATABASE: PartitionPluginDatabaseDeclaration = { version: 1, read_permission: "jelly:read", write_permission: "jelly:write", schema: `
  CREATE TABLE jelly_categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, sort_index INTEGER NOT NULL, revision INTEGER NOT NULL, other_name TEXT);
  CREATE TABLE jelly_items (id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('task', 'event')), category_id TEXT NOT NULL,
    start_date TEXT NOT NULL, end_date TEXT NOT NULL, start_time INTEGER, end_time INTEGER, time_zone TEXT, reminder_minutes INTEGER CHECK (reminder_minutes BETWEEN 0 AND 10080), notes TEXT NOT NULL,
    completed_at TEXT, revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX jelly_items_dates ON jelly_items (start_date, end_date);
  -- One-time undo tokens bind to the action that created the row and its revision (C-08, Decision 88 / Ruling 28 D1).
  CREATE TABLE jelly_creations (token TEXT PRIMARY KEY, entry_id TEXT NOT NULL, purpose TEXT NOT NULL, created_revision INTEGER NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE jelly_series (id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('task', 'event')), category_id TEXT NOT NULL,
    start_date TEXT NOT NULL, end_date TEXT NOT NULL, start_time INTEGER, end_time INTEGER, time_zone TEXT, reminder_minutes INTEGER CHECK (reminder_minutes BETWEEN 0 AND 10080), notes TEXT NOT NULL,
    rule TEXT NOT NULL, exceptions TEXT NOT NULL, completions TEXT NOT NULL, revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE jelly_notes (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, day TEXT, revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    other_title TEXT, body_marks TEXT NOT NULL);
  CREATE INDEX jelly_notes_day ON jelly_notes (day, updated_at DESC, id);
  CREATE INDEX jelly_notes_updated ON jelly_notes (updated_at DESC, id);
  ${OVERVIEW_TABLE_SQL}
` };

export const JELLY_OVERVIEW = { kinds: ["event"], rolling_window: true, event_window_days: 90, refresh: { revalidate_on_visible: true } } as const;

/** Shorten only keys whose native id and delivery prefix together exceed the platform limit. User ids cannot contain @. */
const overviewId = (id: string): string => (id.length <= 175 ? id : "@" + createHash("sha256").update(id).digest("hex"));
const seriesPrefix = (id: string) => overviewId(id) + "@";
/** A day and a minute of it in the entry's zone, as an instant. A time the clock skips rings later by what was skipped, never not at all. */
const instant = (date: string, minute: number, zone: string | null): string =>
  clockInstant(date, `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`, zone);
function jellyOverviewRow(item: JellyItem, rowId = overviewId(item.id)): OverviewEventRow | null {
  if (item.completed_at !== null) return null;
  const starts_at = instant(item.start_date, item.start_time ?? 0, item.time_zone);
  const ends_at = instant(item.end_date, item.end_time ?? 1439, item.time_zone);
  return { row_id: rowId, title: item.title.trim() || item.id, updated_at: item.updated_at, starts_at, ends_at,
    all_day: item.start_time === null, time_zone: item.time_zone, remind_at: item.reminder_minutes == null ? null : new Date(Date.parse(starts_at) - item.reminder_minutes * 60_000).toISOString() };
}
function writeJellyOverview(db: OverviewRowsWriter, item: JellyItem, id = overviewId(item.id)): void {
  const rows = overviewRows(db), row = jellyOverviewRow(item, id);
  if (row === null) rows.remove("event", id);
  else rows.upsert("event", row);
}
const removeJellyOverview = (db: OverviewRowsWriter, id: string): void => overviewRows(db).remove("event", overviewId(id));
const removeJellySeriesOverview = (db: OverviewRowsWriter, id: string): void => overviewRows(db).removePrefix("event", seriesPrefix(id));

/** How long a repeating entry's past dates keep their row, once they had one: as long as what a reminder told is news. Without it, it is taken down. */
const PAST_DAYS = 2;
/** Expand in civil dates; the calendar owner already handles deleted, moved, completed and multi-day occurrences. */
function writeJellySeriesOverview(db: OverviewRowsWriter, series: JellySeries, nowMs = Date.now()): void {
  const start = localDate(new Date(nowMs), series.time_zone ?? undefined);
  const prefix = seriesPrefix(series.id);
  // User 12-06 §5.3 ("错过的定时任务不补"): project from today forward only; missed reminders during shutdown are not caught up.
  const occurrences = jellyOccurrences([], [series], jellyAddDays(start, -PAST_DAYS), jellyAddDays(start, JELLY_OVERVIEW.event_window_days - 1))
    .filter(item => item.end_date >= start || Boolean(db.get(`SELECT 1 AS found FROM ${OVERVIEW_TABLE} WHERE kind = 'event' AND row_id = ?`, [prefix + item.original_date])));
  removeJellySeriesOverview(db, series.id);
  for (const item of occurrences) writeJellyOverview(db, item, prefix + item.original_date);
}

/** A series' last date, when its rule has one. A counted rule is read as open: its dates are the calendar's to work out. */
const SERIES_UNTIL = "json_extract(rule, '$.until')";
/** Only recurring series need to advance their projection with civil time. */
export function jellyWindowNeeded(database: Pick<OverviewRowsWriter, "get">, today: string): boolean {
  return Boolean(database.get(`SELECT 1 FROM jelly_series
    WHERE ${SERIES_UNTIL} IS NULL OR julianday(${SERIES_UNTIL}) + julianday(end_date) - julianday(start_date) >= julianday(?)
       OR EXISTS (SELECT 1 FROM json_each(exceptions) AS moved
         WHERE json_extract(moved.value, '$.patch.start_date') >= ? OR json_extract(moved.value, '$.patch.end_date') >= ?)
    LIMIT 1`, [today, today, today]));
}
export function jellyWindowPending(due: PluginDueClient): boolean {
  let cursor: string | null = null;
  do {
    const page = due.list({ cursor });
    if (page.items.some(entry => entry.entry_key === OVERVIEW_REFRESH_ENTRY_KEY)) return true;
    cursor = page.next_cursor;
  } while (cursor !== null);
  return false;
}
/** Re-arm on committed calendar writes, including a first series received while the partition sleeps. Keep overdue work until its delivery. */
export function armJellyWindow(database: Pick<OverviewRowsWriter, "get">, due: PluginDueClient | undefined, advancing = false, nowMs = Date.now()): void {
  if (!due) return;
  const now = new Date(nowMs), today = localDate(now);
  const pending = jellyWindowPending(due);
  if (!jellyWindowNeeded(database, today)) {
    if (pending) due.cancel(OVERVIEW_REFRESH_ENTRY_KEY);
    return;
  }
  if (pending && !advancing) return;
  // The next local midnight, when "today" next changes.
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  due.register({ entry_key: OVERVIEW_REFRESH_ENTRY_KEY, due_at: next.toISOString() });
}
/** When it begins, which is what the person has to know: the reminder comes ahead of it, by as much as they chose. */
function startsText({ starts_at, all_day, time_zone }: { starts_at: string; all_day: number; time_zone: string | null }, dueAt: string): TextRef {
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // A whole day is a date of the entry's own zone; a clock time is read by the clock of this computer.
  if (all_day) return { key: "jelly.reminder.all-day", args: textArgs({ date: dateArg(starts_at, "month-day", { time_zone: time_zone ?? here }) }) };
  const today = localDate(new Date(starts_at)) === localDate(new Date(dueAt));
  return { key: "jelly.reminder.starts", args: textArgs({ at: dateArg(starts_at, today ? "time" : "month-day-time", { time_zone: here }) }) };
}
export function jellyDue(db: OverviewRowsWriter, key: string, dueAt: string): PluginDueOutcome {
  if (!key.startsWith("event:")) return { reminder: null };
  const id = key.slice(6);
  const row = db.get(`SELECT title, remind_at, starts_at, all_day, time_zone FROM ${OVERVIEW_TABLE} WHERE kind = 'event' AND row_id = ?`, [id]) as
    { title: string; remind_at: string | null; starts_at: string; all_day: number; time_zone: string | null } | undefined;
  if (typeof row?.title !== "string" || Date.parse(String(row.remind_at)) !== Date.parse(dueAt)) return { reminder: null };
  return { reminder: { title: row.title, body: startsText(row, dueAt), ...(id.startsWith("@") ? {} : { open: { surface: JELLY_PLUGIN_ID, id } }) } };
}

/** The one category every calendar has. It is a row only once someone changes its colour; until then it is this. */
export const JELLY_UNCATEGORIZED: JellyCategory = { id: JELLY_UNCATEGORIZED_ID, name: "未分类", color: CATEGORY_COLORS.grey, sort_index: 0, revision: 0, other_name: null };
export const JELLY_TABLES = { category: "jelly_categories", item: "jelly_items", series: "jelly_series", note: "jelly_notes" } as const;
const MISSING_ROW_KEYS = {
  category: "jelly.error.category-missing", item: "jelly.error.item-missing",
  series: "jelly.error.series-missing", note: "jelly.error.note-missing",
} as const;
export type JellyRowKind = keyof typeof JELLY_TABLES;
/** What the platform calls each kind of row: one entry of the calendar is the same kind of thing whether it repeats or not. */
const SUBJECT_KINDS: Record<JellyRowKind, string> = { category: JELLY_CATEGORY_SUBJECT_KIND, item: JELLY_ITEM_SUBJECT_KIND, series: JELLY_ITEM_SUBJECT_KIND, note: JELLY_NOTE_SUBJECT_KIND };
/** A one-off entry and a series share the same published subject kind and open target. */
export function otherEntryKind(kind: JellyRowKind) {
  return kind === "item" ? "series" : kind === "series" ? "item" : null;
}
export interface JellyRows { category: JellyCategory; item: JellyItem; series: JellySeries; note: JellyNote }
const COLUMNS = {
  category: ["id", "name", "color", "sort_index", "revision", "other_name"],
  item: ["id", "title", "kind", "category_id", "start_date", "end_date", "start_time", "end_time", "time_zone", "reminder_minutes", "notes", "completed_at", "revision", "created_at", "updated_at"],
  series: ["id", "title", "kind", "category_id", "start_date", "end_date", "start_time", "end_time", "time_zone", "reminder_minutes", "notes", "rule", "exceptions", "completions", "revision", "created_at", "updated_at"],
  note: ["id", "title", "body", "day", "revision", "created_at", "updated_at", "other_title", "body_marks"],
} as const satisfies Record<JellyRowKind, readonly string[]>;
const JSON_COLUMNS = new Set(["rule", "exceptions", "completions", "body_marks"]);
const hasColumns = <K extends JellyRowKind>(kind: K, record: Record<string, unknown>): record is Record<string, unknown> & JellyRows[K] =>
  COLUMNS[kind].every(column => column in record);

/** A row as stored: the series' rule fields are JSON text. */
export const jellyRowColumns = (kind: JellyRowKind): readonly string[] => COLUMNS[kind];
export function encodeJellyRow<K extends JellyRowKind>(kind: K, row: JellyRows[K]): (string | number | null)[] {
  const record: Record<string, unknown> = Object.fromEntries(Object.entries(row));
  return COLUMNS[kind].map(column => { const value = record[column] ?? null; return JSON_COLUMNS.has(column) ? JSON.stringify(value) : value as string | number | null; });
}
export function decodeJellyRow<K extends JellyRowKind>(kind: K, row: PluginSqlRow): JellyRows[K] {
  let record: Record<string, unknown>;
  try { record = Object.fromEntries(COLUMNS[kind].map(column => [column, JSON_COLUMNS.has(column) ? JSON.parse(String(row[column])) : row[column] ?? null])); }
  catch { throw jellyErrors.corrupt("jelly.error.row-unreadable", { key: "jelly.error.row-unreadable" }); }
  if (!hasColumns(kind, record)) throw jellyErrors.corrupt("jelly.error.row-unreadable", { key: "jelly.error.row-unreadable" });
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
    jellyAssert(Number.isSafeInteger(note.revision) && note.revision >= 1 && isIsoTimestamp(note.created_at) && isIsoTimestamp(note.updated_at), "jelly.error.note-revision-invalid");
  }
}

export interface JellyStores {
  read<T>(run: (store: JellyStore) => T): T;
  /** One transaction per command: every row it changes is written together, or none is. */
  write<T>(run: (store: JellyStore) => T): Promise<T>;
}

/** Roll the occurrences of every recurring series in one transaction. */
export function rollJellySeriesOverview(db: OverviewRowsWriter & Pick<PluginDatabaseTransaction, "all">, nowMs = Date.now()): void {
  for (const row of db.all("SELECT * FROM jelly_series ORDER BY start_date, id")) writeJellySeriesOverview(db, decodeJellyRow("series", row), nowMs);
}

/** Project local and replicated changes in the same transaction as the business row. */
export function updateJellyOverview<K extends JellyRowKind>(db: OverviewRowsWriter, kind: K, id: string, row: JellyRows[K] | null): void {
  if (kind === "item") {
    if (row) writeJellyOverview(db, row as JellyItem); else removeJellyOverview(db, id);
  } else if (kind === "series") {
    if (row) writeJellySeriesOverview(db, row as JellySeries); else removeJellySeriesOverview(db, id);
  }
}

/** Stopping a series creates an item that can only be taken back together with the series. */
type CreationScope = "item.create" | "note.create" | "series.stop";
const creationScopes = (kind: "item" | "note"): CreationScope[] => kind === "note" ? ["note.create"] : ["item.create", "series.stop"];
const JELLY_CREATION_TOKENS = createCreationTokenStore({
  table: "jelly_creations",
  idColumn: "entry_id",
  scopeColumn: "purpose",
  versionColumn: "created_revision",
  errors: {
    missingToken: () => jellyErrors.invalid("jelly.error.undo-token-missing", { key: "jelly.error.undo-token-missing" }),
    invalidToken: () => jellyErrors.not_found("jelly.error.undo-token-invalid", { key: "jelly.error.undo-token-invalid" }),
    edited: () => jellyErrors.conflict("jelly.error.undo-edited", { key: "jelly.error.undo-edited" }),
  },
});

const invalidJellyCursor = (): never => {
  throw jellyErrors.invalid("jelly.error.cursor-invalid", { key: "jelly.error.cursor-invalid" });
};

/** Reads and writes rows. A write names the revision it was made on; a row that moved on since is a conflict for that row alone. */
export class JellyStore {
  constructor(private readonly db: PluginDatabaseTransaction) {}
  /** What this write did to the entries and notes, for whoever waits for one of them. */
  readonly changes = new ObjectChanges();
  get requests() { return this.db.requests; }
  private one<K extends JellyRowKind>(kind: K, sql: string, parameters: readonly unknown[] = []): JellyRows[K] | null {
    const row = this.db.get(sql, parameters as never);
    return row ? decodeJellyRow(kind, row) : null;
  }
  private many<K extends JellyRowKind>(kind: K, sql: string, parameters: readonly unknown[] = []): JellyRows[K][] {
    return this.db.all(sql, parameters as never).map(row => decodeJellyRow(kind, row));
  }
  get<K extends JellyRowKind>(kind: K, id: string): JellyRows[K] | null {
    if (kind === "category" && id === JELLY_UNCATEGORIZED_ID) return (this.one("category", "SELECT * FROM jelly_categories WHERE id = ?", [id]) ?? JELLY_UNCATEGORIZED) as JellyRows[K];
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
  private categoryIds(): Set<string> { return new Set(this.categories().map(category => category.id)); }
  /** One-off entries that touch `start`..`end`. */
  items(start: string, end: string): JellyItem[] {
    return this.many("item", "SELECT * FROM jelly_items WHERE start_date <= ? AND end_date >= ? ORDER BY start_date, id", [end, start]);
  }
  calendarPage(start: string, end: string, request: PageRequest): Page<JellyOccurrence> {
    assertJellyDateRange(start, end);
    const size = pageSize(request);
    const after = parseJsonTupleCursor(request.cursor, ["number", "number", "string", "string", "string"] as const, invalidJellyCursor);
    const order = "(start_date = end_date), coalesce(start_time, -1), start_date, created_at, id";
    const single = this.many("item", `SELECT * FROM jelly_items WHERE start_date <= ? AND end_date >= ?
      ${after ? `AND (${order}) > (?, ?, ?, ?, ?)` : ""} ORDER BY ${order} LIMIT ?`, [end, start, ...(after ?? []), size + 1]);
    const items: JellyOccurrence[] = single.map(row => ({ ...row, series_id: null, original_date: null }));
    // Even an old series can move an exception into this period. Use the same expansion as the calendar and reminders.
    let seriesCursor = "";
    for (;;) {
      const series = this.many("series", `SELECT * FROM jelly_series WHERE id > ? AND
        (exceptions <> '{}' OR (start_date <= ? AND (${SERIES_UNTIL} IS NULL OR julianday(${SERIES_UNTIL}) + julianday(end_date) - julianday(start_date) >= julianday(?))))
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
    return finishMappedPage(items, size, occurrenceOrder);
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
    const cursorPos = parseJsonTupleCursor(filter.cursor, ["string", "string"] as const, invalidJellyCursor);
    if (cursorPos) {
      where.push("(updated_at < ? OR (updated_at = ? AND id > ?))");
      parameters.push(cursorPos[0], cursorPos[0], cursorPos[1]);
    }
    const size = pageSize(filter);
    // SQLite lower() only folds ASCII. Read bounded keyset pages and compare both sides with the same Unicode mapping.
    const notes: JellyNote[] = [];
    let after: JellyNote | undefined;
    const take = size + 1;
    do {
      const conditions = [...where], values = [...parameters];
      if (after) { conditions.push("(updated_at < ? OR (updated_at = ? AND id > ?))"); values.push(after.updated_at, after.updated_at, after.id); }
      const batch = this.many("note", `SELECT * FROM jelly_notes${conditions.length ? ` WHERE ${conditions.join(" AND ")}` : ""} ORDER BY updated_at DESC, id LIMIT ?`, [...values, take]);
      for (const note of batch) if (!needle || note.title.toLowerCase().includes(needle) || note.body.toLowerCase().includes(needle)) notes.push(note);
      if (batch.length < take) break;
      after = batch.at(-1);
    } while (notes.length < take);
    return finishMappedPage(notes, size, note => [note.updated_at, note.id]);
  }
  /** The index token covers all identities and revisions. Only the requested page needs the corresponding bodies. */
  searchKeys() {
    return (["item", "series", "note"] as const).flatMap(kind =>
      this.db.all(`SELECT id, revision, updated_at FROM ${JELLY_TABLES[kind]}`).map(row => ({
        kind, id: String(row.id), revision: String(row.revision), updated_at: String(row.updated_at),
      })));
  }
  private allowedCategories(kept?: Iterable<string>): Set<string> {
    const ids = this.categoryIds();
    if (kept) for (const id of kept) ids.add(id);
    return ids;
  }
  validate<K extends JellyRowKind>(kind: K, row: JellyRows[K], keptCategories?: Iterable<string>): void {
    validateJellyRow(kind, row, kind === "item" || kind === "series" ? this.allowedCategories(keptCategories) : undefined);
  }
  insert<K extends JellyRowKind>(kind: K, row: JellyRows[K], keptCategories?: Iterable<string>): JellyRows[K] {
    this.validate(kind, row, keptCategories);
    const other = otherEntryKind(kind);
    const exists = (table: JellyRowKind) => this.db.get(`SELECT 1 FROM ${JELLY_TABLES[table]} WHERE id = ?`, [row.id]);
    jellyAssert(!exists(kind) && !(other && exists(other)), "jelly.error.id-taken");
    const columns = COLUMNS[kind];
    this.db.run(`INSERT INTO ${JELLY_TABLES[kind]} (${columns.join(", ")}) VALUES (${sqlPlaceholders(columns.length)})`, encodeJellyRow(kind, row));
    updateJellyOverview(this.db, kind, row.id, row);
    this.changes.changed(SUBJECT_KINDS[kind], row.id);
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
    this.changes.changed(SUBJECT_KINDS[kind], row.id);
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
  /** Record a one-time creation token so only the call that made this event or note can discard it while unchanged (C-08, Decision 88 / Ruling 28 D1). */
  keepCreation(scope: CreationScope, entry: Pick<JellyItem | JellyNote, "id" | "revision">): string {
    return JELLY_CREATION_TOKENS.keep(this.db, entry.id, entry.revision, { scope });
  }
  /** Take back a single event or note just created: requires the one-time creation token and deletes only while unchanged (C-08, Decision 88 / Ruling 28 D1). */
  discardCreated(scope: CreationScope, id: string, creationToken: string): void {
    const kind = scope === "note.create" ? "note" : "item";
    const createdRevision = JELLY_CREATION_TOKENS.consume(this.db, id, creationToken, {
      scope,
      readCurrentVersion: created => {
        const before = this.require(kind, id);
        jellyAssert(before.revision === created, "jelly.error.undo-edited", jellyErrors.conflict, { title: before.title });
        return before.revision;
      },
    });
    this.delete(kind, id, createdRevision);
  }
  delete(kind: JellyRowKind, id: string, expected: number): void {
    const changed = this.db.run(`DELETE FROM ${JELLY_TABLES[kind]} WHERE id = ? AND revision = ?`, [id, expected]);
    if (changed.changes !== 1) this.conflict(kind, id);
    if (kind === "item" || kind === "note") {
      for (const scope of creationScopes(kind)) JELLY_CREATION_TOKENS.clear(this.db, id, scope);
    }
    updateJellyOverview(this.db, kind, id, null);
    this.changes.gone(SUBJECT_KINDS[kind], id);
  }
  /** The row is gone or moved on: say which, and its revision now, so the page can reload that one row. */
  conflict(kind: JellyRowKind, id: string): never {
    const current = this.db.get(`SELECT revision FROM ${JELLY_TABLES[kind]} WHERE id = ?`, [id]);
    if (!current) throw jellyErrors.not_found("jelly.error.entry-gone-elsewhere", { key: "jelly.error.entry-gone-elsewhere" });
    throw jellyErrors.conflict("jelly.error.entry-changed-elsewhere", { key: "jelly.error.entry-changed-elsewhere" }, { id, revision: Number(current.revision) });
  }
}

const syncError = definePluginSyncErrors("jelly", {
  "jelly.error.sync_entry_pending": "jelly.error.sync-entry-pending",
  "jelly.error.sync_invalid": "jelly.error.sync-invalid",
  "jelly.error.sync_limit": "jelly.error.sync-limit",
  "jelly.error.sync_record_invalid": "jelly.error.sync-record-invalid",
  "jelly.error.sync_scope": "jelly.error.sync-scope",
} as const);

const SYNC_KINDS = Object.keys(JELLY_TABLES) as JellyRowKind[];
const SYNC_LIMIT = 1_000_000;
/** One synced key per row: `["jelly", <kind>, <id>]`, so a note and an entry travel, conflict and arrive on their own. */
export const jellyTracking: PluginSyncCollectionDefinition["tracking"] = SYNC_KINDS.map(kind => ({ table: JELLY_TABLES[kind], key: [{ literal: "jelly" }, { literal: kind }, { column: "id" }] }));

function syncInvalid(reason: Parameters<typeof syncError>[1] = "jelly.error.sync_invalid", code: Parameters<typeof syncError>[0] = "invalid"): never { throw syncError(code, reason); }
function parseSyncKey(key: string): { kind: JellyRowKind; id: string } {
  let parts: unknown;
  try { parts = JSON.parse(key); } catch { syncInvalid(); }
  if (!Array.isArray(parts) || parts.length !== 3 || parts[0] !== "jelly" || !SYNC_KINDS.includes(parts[1]) || typeof parts[2] !== "string" || !parts[2]) syncInvalid();
  const kind = parts[1] as JellyRowKind, id = parts[2];
  if (kind === "item" || kind === "series" ? !jellyEntryIdFits(id) : id.length > 200) syncInvalid();
  return { kind, id };
}

/** Only the row travels; the platform's tracking observes owner writes. An arriving row is a new revision here: a page that then saves a note or category from the old one merges by line (roadmap item 75), other edits land field by field. */
export function jellyCollection(projectId: string): PluginSyncCollectionDefinition {
  return {
    statusScope: "library",
    tracking: jellyTracking,
    workProduct(value) {
      if (!isRecord(value) || !isRecord(value.record)) return null;
      const row = value.record;
      if (value.kind === "note") return { kind: "note", title: String(row.title ?? ""), content: String(row.body ?? "") };
      if (value.kind === "item" || value.kind === "series")
        return { kind: "task", title: String(row.title), content: String(row.notes ?? "") };
      return null;
    },
    create(db, context) {
      const local = (kind: JellyRowKind, id: string) => db.prepare(`SELECT * FROM ${JELLY_TABLES[kind]} WHERE id = ?`).get(id);
      const overview = { get: (sql: string, parameters: readonly (string | number | null)[] = []) => db.prepare(sql).get(...parameters),
        run: (sql: string, parameters: readonly (string | number | null)[] = []) => db.prepare(sql).run(...parameters) };
      return {
        authorizeKey(key) { parseSyncKey(key); context.authorize(); context.project(projectId); },
        canUpload(key) { parseSyncKey(key); return context.canUploadProject(projectId) !== false; },
        belongsToProject(key, target) { parseSyncKey(key); return target === projectId; },
        read(key) {
          const { kind, id } = parseSyncKey(key), row = local(kind, id);
          return row ? { format: 1, spaceId: context.spaceId, kind, record: decodeJellyRow(kind, row) } : null;
        },
        apply(key, value) {
          const { kind, id } = parseSyncKey(key), table = JELLY_TABLES[kind];
          if (value === null) {
            if (kind === "item" || kind === "note") {
              const clear = db.prepare("DELETE FROM jelly_creations WHERE entry_id = ? AND purpose = ?");
              for (const scope of creationScopes(kind)) clear.run(id, scope);
            }
            db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
            updateJellyOverview(overview, kind, id, null);
            return;
          }
          if (Buffer.byteLength(JSON.stringify(value)) > SYNC_LIMIT) syncInvalid("jelly.error.sync_limit", "limit");
          if (!isRecord(value)) syncInvalid();
          const wire = value;
          if (Object.keys(wire).sort().join(",") !== "format,kind,record,spaceId" || wire.format !== 1 || wire.kind !== kind) syncInvalid();
          if (wire.spaceId !== context.spaceId) syncInvalid("jelly.error.sync_scope", "scope");
          const record = wire.record as JellyRows[typeof kind], columns = jellyRowColumns(kind);
          if (!record || typeof record !== "object" || Object.keys(record).sort().join(",") !== [...columns].sort().join(",") || record.id !== id) syncInvalid();
          try { validateJellyRow(kind, record); } catch { syncInvalid("jelly.error.sync_record_invalid"); }
          const other = otherEntryKind(kind);
          if (other && local(other, id)) syncInvalid("jelly.error.sync_entry_pending", "dependencies");
          const previous = local(kind, id), revision = Math.max(Number(previous?.revision ?? 0), record.revision) + 1;
          db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${sqlPlaceholders(columns.length)}) ON CONFLICT(id) DO UPDATE SET ${columns.filter(column => column !== "id").map(column => `${column} = excluded.${column}`).join(", ")}`).run(...encodeJellyRow(kind, { ...record, revision } as JellyRows[typeof kind]));
          const stored = local(kind, id);
          if (stored) updateJellyOverview(overview, kind, id, decodeJellyRow(kind, stored));
        },
      };
    },
  };
}

export const jellySync: PluginSyncDeclaration = {
  protocol_version: 1,
  // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
  collections: [{ id: "entries",
    adapter: { projection: "owner", conflict: "keep-both", location: { surface: JELLY_PLUGIN_ID, project: false } },
    title: "Jelly 日程与随手记", schema_version: 1, requires: [], tracking: jellyTracking }],
};

function noteSnapshot({ title, body, day }: JellyNote) {
  return { title, body, day };
}
// Both the series itself and an override for a single day may carry private categories and reminders.
function calendarSnapshot(row: JellyItem | JellySeries) {
  const { title, kind, notes, start_date, end_date, start_time, end_time, time_zone } = row;
  const fields = { title, kind, notes, start_date, end_date, start_time, end_time, time_zone };
  if ("completed_at" in row) return { ...fields, completed_at: row.completed_at };
  const exceptions: JellySeries["exceptions"] = {};
  for (const [day, exception] of Object.entries(row.exceptions)) {
    if (exception.patch) {
      const { category_id: _, reminder_minutes: __, ...patch } = exception.patch;
      exceptions[day] = { patch };
    } else exceptions[day] = exception;
  }
  return { ...fields, rule: row.rule, exceptions, completions: row.completions };
}
/** Keep wall times in the calendar's zone. A civil date must not move with the reader's clock. */
function previewSpan({ start_date, end_date, start_time, end_time }: Pick<JellyItem, "start_date" | "end_date" | "start_time" | "end_time">) {
  const start = format.date(start_date, "date"), end = end_date === start_date ? "" : format.date(end_date, "date");
  if (start_time === null) return (end ? start + " – " + end : start) + " " + t.text("jelly.item.all-day");
  const from = start + " " + clockLabel(start_time);
  return from + (end ? " – " + end + " " : "–") + clockLabel(end_time);
}

function calendarPreview(value: ReturnType<typeof calendarSnapshot>): string {
  const lines = [value.title, previewSpan(value), value.time_zone, value.notes];
  if ("rule" in value) {
    lines.push(recurrenceTimingText({ rule: value.rule }));
    const length = jellyDaysBetween(value.start_date, value.end_date);
    for (const [day, { deleted, patch }] of Object.entries(value.exceptions)) {
      const original = format.date(day, "date");
      if (deleted) { lines.push(original + " ×"); continue; }
      if (!patch || !Object.keys(patch).length) continue;
      let when = original;
      if (patch.start_date || patch.end_date || patch.start_time !== undefined || patch.end_time !== undefined) {
        const span = previewSpan({ ...value, start_date: day, end_date: jellyAddDays(day, length), ...patch });
        when = patch.start_date && patch.start_date !== day ? original + " → " + span : span;
      }
      const kind = patch.kind && t.text(patch.kind === "task" ? "jelly.kind.task" : "jelly.kind.event");
      lines.push([when, patch.title, kind, patch.notes].filter(Boolean).join(" "));
    }
    for (const day of Object.keys(value.completions).sort()) {
      const actual = value.exceptions[day]?.patch?.start_date ?? day;
      lines.push("✓ " + format.date(actual, "date") + " · " + format.date(value.completions[day]!, "datetime"));
    }
  } else if (value.completed_at) lines.push("✓ " + format.date(value.completed_at, "datetime"));
  return lines.filter(Boolean).join("\n");
}

const pubPermissions = { read: ["jelly:read"], write: ["jelly:write"] };
const notePub = definePublishedKind<ReturnType<typeof noteSnapshot>>({
  ...pubPermissions, kind: JELLY_NOTE_SUBJECT_KIND, artifact_type_id: "jelly.note", title: "随手记", title_text: { key: "jelly.note.artifact" },
});
const calendarPub = definePublishedKind<ReturnType<typeof calendarSnapshot>>({
  ...pubPermissions, kind: JELLY_ITEM_SUBJECT_KIND, artifact_type_id: "jelly.item", title: "日程", title_text: { key: "jelly.item.artifact" },
});
export const jellyPublications = [notePub, calendarPub];

const createdStamp = (id: string) => {
  const now = new Date().toISOString();
  return { id, created_at: now, updated_at: now, revision: 1 };
};
export function publicationHandlers(fixed: PluginFixedVersionsClient, stores: JellyStores) {
  return [
    ...notePub.bind(fixed, {
      snapshot: id => stores.read(store => noteSnapshot(store.require("note", id))),
      preview: value => ({ media_type: "text/markdown", text: [value.title, value.day, value.body].filter(Boolean).join("\n\n") }),
      save: (value, _caller, id) => stores.write(store => {
        const row = store.get("note", id) ?? store.insert("note", { ...value, ...createdStamp(id), other_title: null, body_marks: [] });
        return { surface: JELLY_PLUGIN_ID, id, title: row.title };
      }),
    }),
    ...calendarPub.bind(fixed, {
      snapshot: id => stores.read(store => calendarSnapshot(store.get("item", id) ?? store.require("series", id))),
      preview: value => ({ media_type: "text/plain", text: calendarPreview(value) }),
      save: (value, _caller, id) => stores.write(store => {
        const fields = { ...createdStamp(id), category_id: JELLY_UNCATEGORIZED_ID, reminder_minutes: null };
        const row = "rule" in value
          ? store.get("series", id) ?? store.insert("series", { ...value, ...fields })
          : store.get("item", id) ?? store.insert("item", { ...value, ...fields });
        return { surface: JELLY_PLUGIN_ID, id, title: row.title };
      }),
    }),
  ];
}

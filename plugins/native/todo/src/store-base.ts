import { addDays } from "./dates.js";
import type { TodoChange, TodoItem, TodoLink, TodoView } from "./contract.js";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { itemWritten, type RecordChange } from "./refresh.js";
import { TODO_BATCH_SUBJECT_KIND } from "./batch-kind.js";
import { cursorKey, finishPage, pageSize } from "./pagination.js";
import { sortKey, viewCounts, viewPage, type ListView, type ViewItem } from "./views.js";
import { todoErrors } from "./error.js";
import { writeTodoOverview, removeTodoOverview } from "./overview.js";
import { changeFromRow, fromRow, itemRows, toRow, type ChangeRow, type ItemRow } from "./store-support.js";
import type { TodoAccess, TodoSql } from "./store-types.js";

type ViewRow = Pick<ItemRow, keyof Omit<ViewItem, "waiting"> | "waiting_json">;
type SearchRow = ViewRow & Pick<ItemRow, "title" | "notes" | "sources_json">;

/** The todo store's connection and plumbing: reading, and the three statements every write is made of. */
export abstract class TodoStoreBase {
  /** `atomically` runs a write that takes several statements as one: a transaction of its own, or nothing more inside one. */
  constructor(protected readonly db: TodoSql, protected readonly atomically: <T>(run: () => T) => T = run => run(),
    protected readonly release: () => void = () => {}, protected readonly now: () => Date = () => new Date(),
    protected readonly recordChange?: RecordChange) {}

  close(): void {
    this.release();
  }

  /** The complete partition collection for consumers that need it, including the organizer and shared search index. */
  list(_access: TodoAccess): TodoItem[] {
    return itemRows(this.db.all("SELECT * FROM todo_items ORDER BY created_at")).map(fromRow);
  }

  /** The active picker and unfiltered "all" view share the six-part view cursor. Only the requested rows leave SQLite. */
  private activePage(day: string, request: PageRequest) {
    const cursor = cursorKey(request, 6), size = pageSize(request);
    const active = "status IN ('open','doing','waiting') AND archived_at IS NULL";
    const follow = "CASE WHEN status='waiting' THEN waiting_json ->> '$.follow_up_on' END";
    const counts = this.db.get(`SELECT
      count(*) FILTER (WHERE ${active} AND (status='doing' OR planned_date<=? OR due_date<=? OR (${follow})<=?)) AS today,
      count(*) FILTER (WHERE status='waiting' AND archived_at IS NULL) AS waiting,
      count(*) FILTER (WHERE status='open' AND archived_at IS NULL AND planned_date IS NULL AND due_date IS NULL) AS unscheduled,
      count(*) FILTER (WHERE ${active} AND due_date>? AND due_date<=?) AS upcoming,
      count(*) FILTER (WHERE ${active}) AS "all",
      count(*) FILTER (WHERE status IN ('done','cancelled') AND archived_at IS NULL) AS closed FROM todo_items`,
      [day, day, day, day, addDays(day, 7)]) as Record<TodoView, number>;
    const order = `CASE WHEN important=1 THEN '0' ELSE '1' END, coalesce(due_date,'9999-99-99'),
      coalesce(planned_date,'9999-99-99'), coalesce(${follow},'9999-99-99'), created_at, id`;
    const rows = itemRows(this.db.all(`SELECT * FROM todo_items WHERE ${active}
      ${cursor ? `AND (${order}) > (?,?,?,?,?,?)` : ""} ORDER BY ${order} LIMIT ?`, [...(cursor ?? []), size + 1])).map(fromRow);
    return { ...finishPage(rows, size, row => sortKey("all", row), row => row), total: counts.all, counts };
  }

  relatedStatuses(ids: readonly string[]): Pick<TodoItem, "id" | "status">[] {
    if (!ids.length) return [];
    return this.db.all("SELECT id, status FROM todo_items WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id",
      [JSON.stringify(ids)]) as Pick<TodoItem, "id" | "status">[];
  }

  /** Counts need the whole view index. Read bodies only for the returned ids, and searchable text only for a text search. */
  listPage(_access: TodoAccess, view: ListView, query: string, day: string, request: PageRequest) {
    const words = query.trim().toLocaleLowerCase();
    if (view === "all" && !words) return this.activePage(day, request);
    const rows = this.db.all(`SELECT id, status, archived_at, important, due_date, planned_date, waiting_json, completed_at, updated_at, created_at
      ${words ? ", title, notes, sources_json" : ""} FROM todo_items`) as readonly (ViewRow | SearchRow)[];
    const candidates: ViewItem[] = [];
    for (const row of rows) {
      const waiting: TodoItem["waiting"] = row.waiting_json ? JSON.parse(row.waiting_json) : null;
      if ("sources_json" in row) {
        const sources: TodoItem["sources"] = JSON.parse(row.sources_json);
        if (![row.title, row.notes, waiting?.who ?? "", waiting?.what ?? "", ...sources.map(source => source.title)]
          .some(value => value.toLocaleLowerCase().includes(words))) continue;
      }
      candidates.push({ id: row.id, status: row.status as TodoItem["status"], important: row.important === 1, waiting,
        due_date: row.due_date, planned_date: row.planned_date, archived_at: row.archived_at, completed_at: row.completed_at,
        updated_at: row.updated_at, created_at: row.created_at });
    }
    const ids = viewPage(candidates, view, day, request);
    const items = itemRows(this.db.all(`SELECT todo_items.* FROM json_each(?) AS picked
      JOIN todo_items ON todo_items.id = picked.value ORDER BY picked.key`, [JSON.stringify(ids.items)])).map(fromRow);
    return { ...ids, items, counts: viewCounts(candidates, day) };
  }

  get(id: string, _access: TodoAccess): TodoItem {
    const row = this.db.get("SELECT * FROM todo_items WHERE id = ?", [id]) as ItemRow | undefined;
    if (!row) throw todoErrors.not_found("To-do not found", { key: "todo.error.not-found" });
    return fromRow(row);
  }

  /** The todo, or null when there is none of that id here (a reminder that fell due after it went). */
  find(id: string): TodoItem | null {
    const row = this.db.get("SELECT * FROM todo_items WHERE id = ?", [id]) as ItemRow | undefined;
    return row ? fromRow(row) : null;
  }

  /** Other todos whose links point at this one, so the relation reads from both ends. */
  backlinks(id: string, _access: TodoAccess): { item: TodoItem; link: TodoLink }[] {
    const rows = this.db.all(`SELECT * FROM todo_items WHERE EXISTS (SELECT 1 FROM json_each(links_json) AS link
      WHERE link.value ->> '$.kind' = 'todo' AND link.value ->> '$.subject.id' = ?) ORDER BY created_at, id`, [id]);
    return itemRows(rows).map(fromRow).flatMap(item => item.links
      .filter(link => link.kind === "todo" && link.subject.id === id)
      .map(link => ({ item, link })));
  }

  history(id: string, access: TodoAccess, request: PageRequest = {}): Page<TodoChange> {
    this.get(id, access);
    const cursor = cursorKey(request, 3), size = pageSize(request);
    const rows = this.db.all(`SELECT *, rowid AS position FROM todo_changes WHERE item_id = ?
      ${cursor ? "AND (revision_after, at, rowid) < (?, ?, ?)" : ""}
      ORDER BY revision_after DESC, at DESC, rowid DESC LIMIT ?`,
    [id, ...(cursor ? [Number(cursor[0]), cursor[1]!, Number(cursor[2])] : []), size + 1]) as readonly (ChangeRow & { position: number })[];
    const total = Number(this.db.get("SELECT count(*) AS total FROM todo_changes WHERE item_id = ?", [id])!.total);
    return { ...finishPage(rows, size, row => [String(row.revision_after), row.at, String(row.position)], changeFromRow), total };
  }

  batchChanged(id: string): void {
    this.recordChange?.({ kind: TODO_BATCH_SUBJECT_KIND, id }, ["self"]);
  }

  /** A deleted or restored adoption changes its candidate, even in a batch the receiving page cannot currently see. */
  protected adoptedItemChanged(id: string): void {
    if (!this.recordChange) return;
    const batches = this.db.all(`SELECT batch_id FROM todo_batches WHERE EXISTS (
      SELECT 1 FROM json_each(body_json, '$.candidates') AS candidate
      WHERE candidate.value ->> '$.decision.action' = 'added' AND candidate.value ->> '$.decision.item_id' = ?)`, [id]);
    for (const row of batches) this.batchChanged(String(row.batch_id));
  }

  protected itemChanged(before: TodoItem | null, after: TodoItem | null): void {
    if (this.recordChange) itemWritten(this.recordChange, before, after);
  }

  /** Run several store operations as one transaction (organizing applies a person's choices this way). */
  inTransaction<T>(run: () => T): T {
    return this.atomically(run);
  }

  /** The same database, for the organizing records that live beside the todos. */
  database(): TodoSql {
    return this.db;
  }

  clock(): Date {
    return this.now();
  }

  /** Every write of a todo also writes its overview row, in the same transaction (`overview.ts`). */
  protected insert(item: TodoItem): void {
    this.db.run(`INSERT INTO todo_items (id, title, notes, status, due_date, due_time, planned_date, remind_at, important,
      waiting_json, sources_json, links_json, edited_fields_json, archived_at, completed_at, created_at, updated_at, revision, reminder_acknowledged_at, other_title, notes_marks_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, toRow(item));
    writeTodoOverview(this.db, item);
    this.itemChanged(null, item);
  }

  protected write(current: TodoItem, next: TodoItem): void {
    const values = toRow(next);
    const result = this.db.run(`UPDATE todo_items SET id = ?, title = ?, notes = ?, status = ?, due_date = ?, due_time = ?,
      planned_date = ?, remind_at = ?, important = ?, waiting_json = ?, sources_json = ?, links_json = ?, edited_fields_json = ?, archived_at = ?,
      completed_at = ?, created_at = ?, updated_at = ?, revision = ?, reminder_acknowledged_at = ?, other_title = ?, notes_marks_json = ? WHERE id = ? AND revision = ?`, [...values, current.id, current.revision]);
    if (result.changes !== 1) throw todoErrors.conflict("To-do revision changed before update", { key: "todo.error.changed" });
    writeTodoOverview(this.db, next);
    this.itemChanged(current, next);
  }

  /** A todo deleted here: its overview row goes with it. */
  protected overviewGone(item: TodoItem): void {
    removeTodoOverview(this.db, item.id);
    this.itemChanged(item, null);
    this.adoptedItemChanged(item.id);
  }

  protected record(change: Omit<TodoChange, "reverted_by">): void {
    this.db.run(`INSERT INTO todo_changes (change_id, item_id, batch_id, kind, actor, at, before_json, after_json, revision_after)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [change.change_id, change.item_id, change.batch_id, change.kind, change.actor, change.at,
      change.before === null ? null : JSON.stringify(change.before), JSON.stringify(change.after), change.revision_after]);
  }

  protected transaction(run: () => void): void {
    this.atomically(run);
  }
}

import { uuidFromDigest } from "@molis-ai/molis-work-contracts/platform/uuid";
import { ActionError, sameCarriedRecord, type PlacementExport, type PlacementRecord } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { canonicalJsonText, liveMarks, mergeLine, mergeLines, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { addDays, cursorKey, finishPage, isTodoDate, localDate, pageSize, todoErrors, type TodoBatchChange, type TodoCreateInput, type TodoFields, type TodoLinkChange, type TodoLinkInput, type TodoRevertInput } from "./action-schema.js";
import { REMINDER_LATE_MINUTES, TODO_SUBJECT_KIND, type TodoChange, type TodoItem, type TodoLink, type TodoRepeat, type TodoSourceInput, type TodoStatus, type TodoView, type TodoWaitingPerson } from "./contract.js";
import { noteFollowUp, type FollowUpChanges } from "./reminders.js";
import { nextRepeat, repeatWithReminder, startRepeat } from "./repeat.js";
import { carriedTodo, todoRecord, validRepeat } from "./replication.js";
import { TODO_BATCH_SUBJECT_KIND, showsText } from "./shared.js";
import { EDITABLE, TODO_DATABASE, changeFromRow, findTodo, fromRow, itemWritten, normalizeFields, normalizeOpen, normalizeSources, overviewRemindAt, removeTodoOverview, restore, text, toRow, todoRequestKey, typedRows, writeTodoOverview, type ChangeRow, type ItemRow, type RecordChange, type TodoAccess, type TodoRead, type TodoSql } from "./store-support.js";
import { compareKeys, sortKey, viewCounts, viewPage, waitingKeys, type ListView, type ViewItem } from "./views.js";
import { mailContact, waitingFrom } from "./waiting.js";

export { TODO_DATABASE, todoRequestKey };
export type { TodoAccess, TodoSql, TodoSqlValue } from "./store-support.js";
export type { TodoBatchChange, TodoCreateInput, TodoFields, TodoLinkInput } from "./action-schema.js";

/** Where the actions read and write: reads run on their own; a write waits for the call's authority and is one transaction. */
export interface TodoStores {
  read<T>(run: (store: TodoStore) => T): T;
  write<T>(run: (store: TodoStore) => T): Promise<T>;
}

type ViewRow = Pick<ItemRow, keyof Omit<ViewItem, "waiting"> | "waiting_json">;
type ShownRow = Pick<ItemRow, "id" | "title" | "status" | "due_date" | "due_time" | "revision">;
type SearchRow = ViewRow & Pick<ItemRow, "title" | "notes" | "sources_json">;

const viewItem = (row: ViewRow): ViewItem => ({ id: row.id, status: row.status as TodoItem["status"], important: row.important === 1,
  waiting: row.waiting_json ? JSON.parse(row.waiting_json) : null, due_date: row.due_date, planned_date: row.planned_date,
  archived_at: row.archived_at, completed_at: row.completed_at, updated_at: row.updated_at, created_at: row.created_at });
const VIEW_COLUMNS = "id, status, archived_at, important, due_date, planned_date, waiting_json, completed_at, updated_at, created_at";
const ACTIVE = "status IN ('open','doing','waiting') AND archived_at IS NULL";

/**
 * The unfiltered "all" view: first what the person does, read from SQLite only as far as the page goes, then what they wait on. The people
 * are told apart over every wait, so those are read whole once the page reaches them.
 */
function readActivePage(db: TodoSql, day: string, request: PageRequest) {
  const cursor = cursorKey(request, 6), size = pageSize(request);
  const follow = "CASE WHEN status='waiting' THEN waiting_json ->> '$.follow_up_on' END";
  const counts = db.get(`SELECT
    count(*) FILTER (WHERE ${ACTIVE} AND (status='doing' OR planned_date<=? OR due_date<=? OR (${follow})<=?)) AS today,
    count(*) FILTER (WHERE status='waiting' AND archived_at IS NULL) AS waiting,
    count(*) FILTER (WHERE status='open' AND archived_at IS NULL AND planned_date IS NULL AND due_date IS NULL) AS unscheduled,
    count(*) FILTER (WHERE ${ACTIVE} AND due_date>? AND due_date<=?) AS upcoming,
    count(*) FILTER (WHERE ${ACTIVE}) AS "all",
    count(*) FILTER (WHERE status IN ('done','cancelled') AND archived_at IS NULL) AS closed FROM todo_items`,
  [day, day, day, day, addDays(day, 7)]) as Record<TodoView, number>;
  const order = `CASE WHEN important=1 THEN '0' ELSE '1' END, coalesce(due_date,'9999-99-99'), coalesce(planned_date,'9999-99-99'), created_at, id`;
  const own = cursor?.[0] === "1" ? [] : typedRows<ItemRow>(db.all(`SELECT * FROM todo_items WHERE status IN ('open','doing') AND archived_at IS NULL
    ${cursor ? `AND (${order}) > (?,?,?,?,?)` : ""} ORDER BY ${order} LIMIT ?`, [...(cursor?.slice(1) ?? []), size + 1])).map(fromRow);
  const entries: { key: string[]; item: TodoItem; person: TodoWaitingPerson | null }[] = own.map(item => ({ key: sortKey("all", item), item, person: null }));
  if (own.length <= size && counts.waiting) {
    const waits = (db.all(`SELECT ${VIEW_COLUMNS} FROM todo_items WHERE status='waiting' AND archived_at IS NULL`) as unknown as ViewRow[]).map(viewItem);
    const keyed = waits.map(waitingKeys(waits)).sort((a, b) => compareKeys("all", a.key, b.key)).filter(entry => cursor?.[0] !== "1" || compareKeys("all", entry.key, cursor) > 0);
    const page = keyed.slice(0, size + 1 - own.length), rows = rowsOf(db, page.map(entry => entry.key.at(-1)!));
    entries.push(...page.map((entry, index) => ({ ...entry, item: rows[index]! })));
  }
  const page = finishPage(entries, size, entry => entry.key, entry => entry);
  return { ...page, items: page.items.map(entry => entry.item), persons: page.items.map(entry => entry.person), total: counts.all, counts };
}

// Sync can renumber the history when adopting a version from another device. The change IDs stay with that version.
const latestWaitChange = `SELECT change_id FROM todo_changes WHERE item_id = todo_items.id
  AND (kind = 'create' OR json_type(after_json, '$.status') IS NOT NULL OR json_type(after_json, '$.waiting') IS NOT NULL)
  ORDER BY revision_after DESC, change_id DESC LIMIT 1`;

/** The items of these ids, in the order asked for. Only a person's follow-up list needs to identify each wait. */
const rowsOf = (db: TodoSql, ids: readonly string[], forLetter = false) =>
  typedRows<ItemRow & { wait_change_id?: string | null }>(db.all(`SELECT todo_items.*${forLetter ? `, (${latestWaitChange}) AS wait_change_id` : ""}
    FROM json_each(?) AS picked JOIN todo_items ON todo_items.id = picked.value ORDER BY picked.key`, [JSON.stringify(ids)]))
    .map(row => row.wait_change_id ? { ...fromRow(row), wait_change_id: row.wait_change_id } : fromRow(row));

/** The todo store's connection and plumbing: reading, transactions, and the statements every write shares. */
export abstract class TodoStoreBase {
  constructor(protected readonly db: TodoSql, protected readonly atomically: <T>(run: () => T) => T = run => run(),
    protected readonly release: () => void = () => {}, protected readonly now: () => Date = () => new Date(),
    protected readonly recordChange?: RecordChange,
    /** What this store's writes did to follow-ups, for `keepFollowUps` once they are committed. */
    readonly followUps: FollowUpChanges = new Map()) {}

  close(): void { this.release(); }
  inTransaction<T>(run: () => T): T { return this.atomically(run); }
  database(): TodoSql { return this.db; }
  clock(): Date { return this.now(); }

  list(_access: TodoAccess): TodoItem[] {
    return typedRows<ItemRow>(this.db.all("SELECT * FROM todo_items ORDER BY created_at")).map(fromRow);
  }

  /** Every to-do still to be done, as the views read it: no title and no notes. */
  active(): ViewItem[] {
    return (this.db.all(`SELECT ${VIEW_COLUMNS} FROM todo_items WHERE ${ACTIVE}`) as unknown as ViewRow[]).map(viewItem);
  }

  /** What is drawn of these to-dos outside the page, by id. An archived one is not there, as for the object reader. */
  shown(ids: readonly string[]): ReadonlyMap<string, ShownRow> {
    const rows = typedRows<ShownRow>(this.db.all(`SELECT id, title, status, due_date, due_time, revision FROM todo_items
      WHERE archived_at IS NULL AND id IN (SELECT value FROM json_each(?))`, [JSON.stringify(ids)]));
    return new Map(rows.map(row => [row.id, row]));
  }

  relatedStatuses(ids: readonly string[]): Pick<TodoItem, "id" | "status">[] {
    if (!ids.length) return [];
    return this.db.all("SELECT id, status FROM todo_items WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id", [JSON.stringify(ids)]) as Pick<TodoItem, "id" | "status">[];
  }

  listPage(_access: TodoAccess, view: ListView, query: string, day: string, request: PageRequest, person?: string) {
    const words = query.trim().toLocaleLowerCase();
    if (view === "all" && !words && person === undefined) return readActivePage(this.db, day, request);
    const rows = this.db.all(`SELECT ${VIEW_COLUMNS}
      ${words ? ", title, notes, sources_json" : ""} FROM todo_items`) as readonly (ViewRow | SearchRow)[];
    const candidates: ViewItem[] = [];
    for (const row of rows) {
      const candidate = viewItem(row), { waiting } = candidate;
      if ("sources_json" in row) {
        const sources: TodoItem["sources"] = JSON.parse(row.sources_json);
        if (![row.title, row.notes, waiting?.who ?? "", waiting?.contact?.address ?? "", waiting?.what ?? "", ...sources.map(source => source.title)]
          .some(value => value.toLocaleLowerCase().includes(words))) continue;
      }
      candidates.push(candidate);
    }
    const ids = viewPage(candidates, view, day, request, person);
    return { ...ids, items: rowsOf(this.db, ids.items, person !== undefined), counts: viewCounts(candidates, day) };
  }

  get(id: string, _access: TodoAccess): TodoItem {
    const row = this.db.get("SELECT * FROM todo_items WHERE id = ?", [id]) as ItemRow | undefined;
    if (!row) throw todoErrors.not_found("To-do not found", { key: "todo.error.not-found" });
    return fromRow(row);
  }

  /** A receipt belongs to the wait seen before sending. Editing an unrelated field such as notes does not start a new wait. */
  sameWaitSince(id: string, waitChangeId: string | undefined): boolean {
    if (!waitChangeId) return false;
    const row = this.db.get(`SELECT (${latestWaitChange}) AS wait_change_id FROM todo_items WHERE id = ?`, [id]);
    return row?.wait_change_id === waitChangeId;
  }

  /** What the same nudge asked about and is still waited on until the same day, `item` included, the oldest first. */
  nudgedTogether(item: TodoItem): string[] {
    return this.db.all(`SELECT id FROM todo_items WHERE status = 'waiting' AND archived_at IS NULL AND waiting_json ->> '$.nudged_at' = ?
      AND waiting_json ->> '$.follow_up_on' = ? ORDER BY waiting_json ->> '$.since', created_at, id`, [item.waiting?.nudged_at ?? "", item.waiting?.follow_up_on ?? ""]).map(row => String(row.id));
  }

  find(id: string): TodoItem | null { return findTodo(this.db, id); }
  overviewRemindAt(id: string): string | null { return overviewRemindAt(this.db, id); }

  backlinks(id: string, _access: TodoAccess): { item: TodoItem; link: TodoLink }[] {
    const rows = this.db.all(`SELECT * FROM todo_items WHERE EXISTS (SELECT 1 FROM json_each(links_json) AS link
      WHERE link.value ->> '$.kind' = 'todo' AND link.value ->> '$.subject.id' = ?) ORDER BY created_at, id`, [id]);
    return typedRows<ItemRow>(rows).map(fromRow).flatMap(item => item.links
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

  batchChanged(id: string): void { this.recordChange?.({ kind: TODO_BATCH_SUBJECT_KIND, id }, ["self"]); }

  protected adoptedItemChanged(id: string): void {
    if (!this.recordChange) return;
    const batches = this.db.all(`SELECT batch_id FROM todo_batches WHERE EXISTS (
      SELECT 1 FROM json_each(body_json, '$.candidates') AS candidate
      WHERE candidate.value ->> '$.decision.action' = 'added' AND candidate.value ->> '$.decision.item_id' = ?)`, [id]);
    for (const row of batches) this.batchChanged(String(row.batch_id));
  }

  protected itemChanged(before: TodoItem | null, after: TodoItem | null): void {
    noteFollowUp(this.followUps, before, after);
    if (this.recordChange) itemWritten(this.recordChange, before, after);
  }

  protected insert(item: TodoItem): void {
    this.db.run(`INSERT INTO todo_items (id, title, notes, status, due_date, due_time, planned_date, remind_at, important,
      waiting_json, repeat_json, sources_json, links_json, edited_fields_json, archived_at, completed_at, created_at, updated_at, revision, reminder_acknowledged_at, other_title, notes_marks_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, toRow(item));
    writeTodoOverview(this.db, null, item, this.now());
    this.itemChanged(null, item);
  }

  protected write(current: TodoItem, next: TodoItem): void {
    const result = this.db.run(`UPDATE todo_items SET id = ?, title = ?, notes = ?, status = ?, due_date = ?, due_time = ?,
      planned_date = ?, remind_at = ?, important = ?, waiting_json = ?, repeat_json = ?, sources_json = ?, links_json = ?, edited_fields_json = ?, archived_at = ?,
      completed_at = ?, created_at = ?, updated_at = ?, revision = ?, reminder_acknowledged_at = ?, other_title = ?, notes_marks_json = ? WHERE id = ? AND revision = ?`, [...toRow(next), current.id, current.revision]);
    if (result.changes !== 1) throw todoErrors.conflict("To-do revision changed before update", { key: "todo.error.changed" });
    writeTodoOverview(this.db, current, next, this.now());
    this.itemChanged(current, next);
  }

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
}

/** How long a deleted to-do is kept to be put back. */
const REMOVAL_RETENTION_DAYS = 30;
const sameJson = (a: unknown, b: unknown) => canonicalJsonText(a) === canonicalJsonText(b);

interface StoreWriter {
  get(id: string, access: TodoAccess): TodoItem;
  /** Whether a to-do with this id was ever here. */
  known(id: string): boolean;
  /** Whether the wait kept on this to-do is one that ended: its status left waiting after the wait was last written. */
  waitEnded(id: string): boolean;
  insert(item: TodoItem): void;
  write(current: TodoItem, next: TodoItem): void;
  record(change: Omit<TodoChange, "reverted_by">): void;
  now(): Date;
}

function applyUpdate(w: StoreWriter, id: string, patch: TodoFields, access: TodoAccess, batchId: string | null, read?: TodoRead): { item: TodoItem; change_id: string | null } {
  const current = w.get(id, access);
  const stale = read !== undefined && read.revision !== current.revision;
  const title = typeof patch.title === "string"
    ? stale ? mergeLine({ base: read.title?.trim(), mine: patch.title.trim(), theirs: current.title }) : { text: patch.title, other: null }
    : { text: current.title, other: current.other_title };
  const notes = typeof patch.notes === "string" && stale ? mergeLines({ base: read.notes, mine: patch.notes, theirs: current.notes }) : null;
  const merged: TodoFields = { ...patch, ...(typeof patch.title === "string" ? { title: title.text } : {}), ...(notes ? { notes: notes.text } : {}) };
  const now = w.now(), day = localDate(now);
  let next: TodoItem = { ...current, ...normalizeFields(merged, current, access, day) };
  next = { ...next, waiting: waitingFrom(next.status, next.waiting, day) };
  if (patch.repeat === null) next = { ...next, repeat: null };
  else if (next.repeat && next.remind_at !== current.remind_at) next = { ...next, repeat: repeatWithReminder(next.repeat, current.remind_at, next.remind_at, now) };
  if (patch.repeat && !sameJson(patch.repeat, current.repeat?.rule)) next = startRepeat(next, patch.repeat, Boolean(patch.due_date || patch.planned_date), day);
  if (!showsText(next.title)) throw todoErrors.invalid("A to-do needs a title", { key: "todo.error.title-empty" });
  if (next.due_time && !next.due_date) throw todoErrors.invalid("A due time requires a due date", { key: "todo.error.due-date-required" });
  next = { ...next, other_title: title.other, notes_marks: liveMarks(next.notes, [...current.notes_marks, ...(notes?.marks ?? [])]) };
  return saveFields(w, current, next, access, batchId, now);
}

/** Writes the fields that differ as one change; nothing is written when none does. */
function saveFields(w: StoreWriter, current: TodoItem, wanted: TodoItem, access: TodoAccess, batchId: string | null, now: Date): { item: TodoItem; change_id: string | null } {
  let next = wanted;
  const before: Record<string, unknown> = {}, after: Record<string, unknown> = {};
  for (const field of [...EDITABLE, "other_title", "notes_marks"] as const) {
    if (JSON.stringify(current[field]) !== JSON.stringify(next[field])) { before[field] = current[field]; after[field] = next[field]; }
  }
  if (!Object.keys(after).length) return { item: current, change_id: null };
  if ("remind_at" in after) next = { ...next, reminder_acknowledged_at: null };
  const edited = access.actor === "user" ? [...new Set([...current.edited_fields, ...EDITABLE.filter(field => field in after)])] : current.edited_fields;
  const at = now.toISOString();
  const saved: TodoItem = { ...next, edited_fields: edited, updated_at: at, revision: current.revision + 1 };
  const changeId = crypto.randomUUID();
  w.write(current, saved);
  w.record({ change_id: changeId, item_id: current.id, batch_id: batchId, kind: "update", actor: access.actor, at, before, after, revision_after: saved.revision });
  return { item: saved, change_id: changeId };
}

/** The todo that follows a completed repeating one: the same work on the rule's next date, not started, with nobody asked yet. */
function followingTodo(w: StoreWriter, item: TodoItem, now: Date): TodoItem | null {
  const dates = nextRepeat(item, now, localDate(now)), at = now.toISOString();
  if (!dates) return null;
  // Named after what it follows and its date, so completing the same one on two devices apart makes one next to-do, not two.
  const named = uuidFromDigest(sha256Json(["todo.next", item.id, dates.repeat!.on]));
  return { ...item, ...dates, id: w.known(named) ? crypto.randomUUID() : named, status: "open", waiting: null, reminder_acknowledged_at: null,
    sources: item.sources.map(source => ({ ...source, source_id: crypto.randomUUID() })),
    links: item.links.filter(link => link.kind === "goal" || link.kind === "material").map(link => ({ ...link, link_id: crypto.randomUUID() })),
    archived_at: null, completed_at: null, created_at: at, updated_at: at, revision: 1, other_title: null };
}

function applyStatus(w: StoreWriter, id: string, status: TodoStatus, access: TodoAccess, batchId: string | null): { item: TodoItem; change_id: string | null; next: TodoItem | null } {
  const current = w.get(id, access);
  if (current.status === status) return { item: current, change_id: null, next: null };
  const now = w.now(), at = now.toISOString();
  const closed = status === "done" || status === "cancelled";
  const following = status === "done" && current.repeat ? followingTodo(w, current, now) : null;
  // Waiting again after it had ended is another wait: counted from today, with nobody nudged yet.
  const again = status === "waiting" && current.waiting !== null && w.waitEnded(id);
  const waiting = again ? { ...current.waiting!, since: localDate(now), follow_up_on: null, nudged_at: null } : waitingFrom(status, current.waiting, localDate(now));
  const next: TodoItem = { ...current, status, waiting, repeat: following ? null : current.repeat,
    completed_at: status === "done" ? at : null, archived_at: closed ? current.archived_at : null, updated_at: at, revision: current.revision + 1 };
  const changeId = crypto.randomUUID();
  // What the status brought with it is part of the same change, so undoing it takes all of it back.
  const also = (item: TodoItem) => ({ ...(next.waiting !== current.waiting ? { waiting: item.waiting } : {}), ...(following ? { repeat: item.repeat } : {}) });
  w.write(current, next);
  w.record({ change_id: changeId, item_id: id, batch_id: batchId, kind: "status", actor: access.actor, at,
    before: { status: current.status, completed_at: current.completed_at, archived_at: current.archived_at, ...also(current) },
    after: { status, completed_at: next.completed_at, archived_at: next.archived_at, ...also(next), ...(following ? { next_id: following.id } : {}) }, revision_after: next.revision });
  if (following) {
    w.insert(following);
    w.record({ change_id: crypto.randomUUID(), item_id: following.id, batch_id: batchId, kind: "create", actor: access.actor, at, before: null, after: { title: following.title }, revision_after: 1 });
  }
  return { item: next, change_id: changeId, next: following };
}

function applyArchive(w: StoreWriter, id: string, archived: boolean, access: TodoAccess, batchId: string | null): { item: TodoItem; change_id: string | null } {
  const current = w.get(id, access);
  if ((current.archived_at !== null) === archived) return { item: current, change_id: null };
  if (archived && current.status !== "done" && current.status !== "cancelled") throw todoErrors.invalid("Cannot archive an active to-do",
    { key: "todo.error.archive-active", args: { title: current.title } });
  const at = w.now().toISOString();
  const next: TodoItem = { ...current, archived_at: archived ? at : null, updated_at: at, revision: current.revision + 1 };
  const changeId = crypto.randomUUID();
  w.write(current, next);
  w.record({ change_id: changeId, item_id: id, batch_id: batchId, kind: archived ? "archive" : "unarchive", actor: access.actor, at,
    before: { archived_at: current.archived_at }, after: { archived_at: next.archived_at }, revision_after: next.revision });
  return { item: next, change_id: changeId };
}

function normalizeLink(w: StoreWriter, input: TodoLinkInput, ownerId: string, access: TodoAccess): TodoLink {
  const subject = input.subject;
  if (!text(subject.kind, 80) || !text(subject.id, 200)) throw todoErrors.invalid("Invalid link subject", { key: "common.error.invalid" });
  const title = String(input.title ?? "").trim();
  if (!title) throw todoErrors.invalid("A link needs a title", { key: "todo.error.link-title-required" });
  if (input.kind === "todo") {
    if (subject.kind !== TODO_SUBJECT_KIND) throw todoErrors.invalid("A to-do link requires a to-do subject", { key: "todo.error.link-todo-required" });
    if (subject.id === ownerId) throw todoErrors.invalid("A to-do cannot link to itself", { key: "todo.error.link-self" });
    w.get(subject.id, access);
  }
  return { link_id: crypto.randomUUID(), kind: input.kind, subject: { kind: subject.kind, id: subject.id }, title,
    relation: input.kind === "todo" ? input.relation ?? "related" : null, outcome: input.kind === "outcome" ? input.outcome ?? "draft" : null,
    open: normalizeOpen(input.open), added_at: w.now().toISOString() };
}

export class TodoStore extends TodoStoreBase {
  private writer(): StoreWriter {
    return { get: (id, access) => this.get(id, access),
      known: id => this.db.get("SELECT 1 FROM todo_items WHERE id = ? UNION ALL SELECT 1 FROM todo_editor_versions WHERE id = ?", [id, id]) !== undefined,
      waitEnded: id => {
        const at = this.db.get(`SELECT MAX(CASE WHEN before_json ->> '$.status' = 'waiting' THEN revision_after END) AS ended, MAX(CASE WHEN after_json -> '$.waiting' IS NOT NULL THEN revision_after END) AS written
          FROM todo_changes WHERE item_id = ? AND reverted_by IS NULL AND kind <> 'revert'`, [id]) as { ended: number | null; written: number | null };
        return at.ended !== null && at.ended > (at.written ?? 0);
      },
      insert: item => this.insert(item), write: (cur, next) => this.write(cur, next), record: change => this.record(change), now: this.now };
  }

  /** A writer on this same transaction, with a receipt belonging only to this call. */
  recordingChanges(record: RecordChange): TodoStore {
    return new TodoStore(this.db, this.atomically, undefined, this.now, record, this.followUps);
  }

  /** `series` is the repeat of the to-do this one is a copy of: it goes on where it was instead of starting the rule again. */
  create(input: TodoCreateInput, access: TodoAccess, batchId: string | null = null, series: TodoRepeat | null = null): { item: TodoItem; change_id: string; replayed: boolean } {
    const requestKey = todoRequestKey(access, input.request_id);
    if (requestKey) {
      const seen = this.db.get("SELECT item_id FROM todo_requests WHERE request_id = ?", [requestKey]) as { item_id: string } | undefined;
      if (seen) {
        const change = this.db.get("SELECT change_id FROM todo_changes WHERE item_id = ? AND kind = 'create'", [seen.item_id]) as { change_id: string } | undefined;
        return { item: this.get(seen.item_id, access), change_id: change?.change_id ?? "", replayed: true };
      }
    }
    const now = this.now(), at = now.toISOString(), day = localDate(now), fields = normalizeFields(input, null, access, day);
    const status = input.status ?? (fields.waiting ? "waiting" : "open");
    let item: TodoItem = {
      id: crypto.randomUUID(), title: fields.title ?? "", notes: fields.notes ?? "", status,
      due_date: fields.due_date ?? null, due_time: fields.due_time ?? null, planned_date: fields.planned_date ?? null,
      remind_at: fields.remind_at ?? null, reminder_acknowledged_at: null, important: fields.important ?? false,
      waiting: waitingFrom(status, fields.waiting ?? null, day), repeat: null, sources: normalizeSources(input.sources, access, at), links: [], edited_fields: [],
      other_title: null, notes_marks: [], archived_at: null, completed_at: status === "done" ? at : null, created_at: at, updated_at: at, revision: 1,
    };
    if (!showsText(item.title)) throw todoErrors.invalid("A to-do needs a title", { key: "todo.error.title-empty" });
    if (item.due_time && !item.due_date) throw todoErrors.invalid("A due time requires a due date", { key: "todo.error.due-date-required" });
    if (!validRepeat(series)) throw todoErrors.invalid("Repeat rule cannot be used", { key: "todo.error.repeat-invalid" });
    if (series) item = { ...item, repeat: series };
    else if (input.repeat) item = startRepeat(item, input.repeat, Boolean(item.due_date || item.planned_date), day);
    const changeId = crypto.randomUUID();
    this.atomically(() => {
      this.insert(item);
      this.record({ change_id: changeId, item_id: item.id, batch_id: batchId, kind: "create", actor: access.actor, at, before: null,
        after: { title: item.title }, revision_after: 1 });
      if (requestKey) this.db.run("INSERT INTO todo_requests (request_id, item_id, created_at) VALUES (?, ?, ?)", [requestKey, item.id, at]);
    });
    return { item, change_id: changeId, replayed: false };
  }

  update(id: string, patch: TodoFields, access: TodoAccess, batchId: string | null = null, read?: TodoRead) {
    return this.atomically(() => applyUpdate(this.writer(), id, patch, access, batchId, read));
  }
  /** They were just nudged about these, and are followed up on the day chosen, if any. The person's own reminder stays as it is. */
  nudged(ids: readonly string[], { follow_up_on: followUpOn, address }: { follow_up_on: string | null; address?: string }, access: TodoAccess): { items: TodoItem[]; batch_id: string | null } {
    const batchId = crypto.randomUUID(), now = this.now(), w = this.writer();
    if (followUpOn !== null && (!isTodoDate(followUpOn) || followUpOn <= localDate(now))) throw todoErrors.invalid("Invalid follow-up date", { key: "todo.error.follow-up-date-invalid" });
    const items = this.atomically(() => ids.map(id => {
      const current = this.get(id, access), waiting = { ...current.waiting!, contact: address === undefined ? current.waiting!.contact : mailContact(address), follow_up_on: followUpOn, nudged_at: now.toISOString() };
      return saveFields(w, current, { ...current, waiting }, access, batchId, now).item;
    }));
    return { items, batch_id: items.length ? batchId : null };
  }
  setStatus(id: string, status: TodoStatus, access: TodoAccess, batchId: string | null = null) {
    return this.atomically(() => applyStatus(this.writer(), id, status, access, batchId));
  }
  setArchived(id: string, archived: boolean, access: TodoAccess) {
    return this.atomically(() => applyArchive(this.writer(), id, archived, access, null));
  }

  /** Taken out of every list with its history, and kept to be put back by the id answered. */
  delete(id: string, access: TodoAccess, readRevision?: number): string {
    const removalId = crypto.randomUUID(), now = this.now();
    this.atomically(() => {
      const current = this.get(id, access);
      if (readRevision !== undefined && readRevision !== current.revision) throw todoErrors.conflict("To-do changed since confirmation", { key: "todo.error.changed" });
      this.db.run("DELETE FROM todo_removals WHERE at < ?", [new Date(now.getTime() - REMOVAL_RETENTION_DAYS * 86_400_000).toISOString()]);
      const rows = (sql: string) => JSON.stringify(this.db.all(sql, [id]));
      this.db.run("INSERT INTO todo_removals (removal_id, item_id, item_json, changes_json, requests_json, at) VALUES (?, ?, ?, ?, ?, ?)", [removalId, id, JSON.stringify(current),
        rows("SELECT * FROM todo_changes WHERE item_id = ? ORDER BY rowid"), rows("SELECT * FROM todo_requests WHERE item_id = ?"), now.toISOString()]);
      this.db.run("DELETE FROM todo_changes WHERE item_id = ?", [id]);
      this.db.run("DELETE FROM todo_requests WHERE item_id = ?", [id]);
      const removed = this.db.run("DELETE FROM todo_items WHERE id = ? AND revision = ?", [id, current.revision]);
      if (removed.changes !== 1) throw todoErrors.conflict("To-do revision changed before deletion", { key: "todo.error.changed" });
      this.overviewGone(current);
    });
    return removalId;
  }

  /** A deleted to-do as it was, with its history, so that a change made before can still be undone. */
  restoreRemoved(removalId: string): TodoItem {
    return this.atomically(() => {
      const row = this.db.get("SELECT * FROM todo_removals WHERE removal_id = ?", [removalId]);
      if (!row) throw todoErrors.not_found("Deleted to-do is no longer kept", { key: "todo.error.removal-gone" });
      const item = JSON.parse(String(row.item_json)) as TodoItem;
      if (this.find(item.id)) throw todoErrors.conflict("To-do is there again", { key: "todo.error.already-undone" });
      this.insert(item);
      this.adoptedItemChanged(item.id);
      for (const change of JSON.parse(String(row.changes_json)) as (ChangeRow & { reverted_by: string | null })[]) this.keepChange(change);
      for (const request of JSON.parse(String(row.requests_json)) as { request_id: string; item_id: string; created_at: string }[])
        this.db.run("INSERT INTO todo_requests (request_id, item_id, created_at) VALUES (?, ?, ?)", [request.request_id, request.item_id, request.created_at]);
      this.db.run("DELETE FROM todo_removals WHERE removal_id = ?", [removalId]);
      return item;
    });
  }
  private keepChange(change: ChangeRow & { reverted_by: string | null }): void {
    this.db.run(`INSERT INTO todo_changes (change_id, item_id, batch_id, kind, actor, at, before_json, after_json, revision_after, reverted_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [change.change_id, change.item_id, change.batch_id, change.kind, change.actor, change.at,
      change.before_json, change.after_json, change.revision_after, change.reverted_by]);
  }

  link(id: string, change: TodoLinkChange, access: TodoAccess, batchId: string | null = null): { item: TodoItem; change_id: string } {
    const current = this.get(id, access);
    let links = [...current.links], after: Record<string, unknown>, before: Record<string, unknown>;
    if (change.add) {
      const link = normalizeLink(this.writer(), change.add, id, access);
      if (links.some(existing => existing.kind === link.kind && existing.subject.kind === link.subject.kind && existing.subject.id === link.subject.id)) {
        throw todoErrors.invalid("Duplicate to-do link", { key: "todo.error.link-duplicate" });
      }
      links.push(link);
      before = { link_removed: null };
      after = { link_added: link };
    } else {
      const link = links.find(existing => existing.link_id === change.remove_link_id);
      if (!link) throw todoErrors.not_found("To-do link not found", { key: "todo.error.link-not-found" });
      links = links.filter(existing => existing.link_id !== change.remove_link_id);
      before = { link_added: link };
      after = { link_removed: link.link_id };
    }
    const at = this.now().toISOString(), next: TodoItem = { ...current, links, updated_at: at, revision: current.revision + 1 };
    const changeId = crypto.randomUUID();
    this.atomically(() => {
      this.write(current, next);
      this.record({ change_id: changeId, item_id: id, batch_id: batchId, kind: "link", actor: access.actor, at, before, after, revision_after: next.revision });
    });
    return { item: next, change_id: changeId };
  }

  addSource(id: string, source: TodoSourceInput, access: TodoAccess, batchId: string | null = null): { item: TodoItem; change_id: string } {
    const current = this.get(id, access), at = this.now().toISOString();
    const [added] = normalizeSources([source], access, at);
    const next: TodoItem = { ...current, sources: [...current.sources, added!], updated_at: at, revision: current.revision + 1 };
    const changeId = crypto.randomUUID();
    this.atomically(() => {
      this.write(current, next);
      this.record({ change_id: changeId, item_id: id, batch_id: batchId, kind: "source", actor: access.actor, at, before: { source_removed: null }, after: { source_added: added }, revision_after: next.revision });
    });
    return { item: next, change_id: changeId };
  }

  dueReminders(_access: TodoAccess, now: Date = this.now(), request: PageRequest = {}): Page<{ item: TodoItem; late: boolean }> {
    const cursor = cursorKey(request, 2), size = pageSize(request);
    const instant = "strftime('%Y-%m-%dT%H:%M:%fZ', remind_at)";
    const rows = this.db.all(`SELECT *, ${instant} AS due_key FROM todo_items WHERE reminder_acknowledged_at IS NULL AND archived_at IS NULL
      AND status IN ('open','doing','waiting') AND ${instant} <= ?
      ${cursor ? `AND (${instant}, id) > (?, ?)` : ""} ORDER BY ${instant}, id LIMIT ?`,
    [now.toISOString(), ...(cursor ?? []), size + 1]) as readonly (ItemRow & { due_key: string })[];
    return finishPage(rows, size, row => [row.due_key, row.id],
      row => ({ item: fromRow(row), late: Date.parse(row.remind_at!) < now.getTime() - REMINDER_LATE_MINUTES * 60_000 }));
  }

  acknowledgeReminder(id: string, observedAt: string, access: TodoAccess): TodoItem {
    const current = this.get(id, access);
    if (current.remind_at !== observedAt) throw todoErrors.conflict("Reminder time changed before acknowledgment", { key: "todo.error.reminder-changed" });
    if (current.reminder_acknowledged_at) return current;
    const at = this.now().toISOString();
    const written = this.db.run("UPDATE todo_items SET reminder_acknowledged_at = ? WHERE id = ? AND remind_at = ? AND revision = ? AND reminder_acknowledged_at IS NULL", [at, id, observedAt, current.revision]);
    if (Number(written.changes) !== 1) throw todoErrors.conflict("Reminder changed during acknowledgment", { key: "todo.error.reminder-changed" });
    const acknowledged = { ...current, reminder_acknowledged_at: at };
    writeTodoOverview(this.db, current, acknowledged, this.now());
    this.itemChanged(current, acknowledged);
    return acknowledged;
  }

  batch(ids: readonly string[], change: TodoBatchChange, access: TodoAccess): { items: TodoItem[]; changed_count: number; batch_id: string | null } {
    const unique = [...new Set(ids)], batchId = crypto.randomUUID(), items: TodoItem[] = [], w = this.writer();
    let changed = 0;
    const collect = (result: { item: TodoItem; change_id: string | null }) => { items.push(result.item); if (result.change_id) changed++; };
    this.atomically(() => {
      for (const id of unique) {
        if ("status" in change) collect(applyStatus(w, id, change.status, access, batchId));
        else if ("archive" in change) collect(applyArchive(w, id, change.archive, access, batchId));
        else if ("shift_days" in change) {
          const current = this.get(id, access), from = current.planned_date ?? current.due_date;
          if (!from) { items.push(current); continue; }
          const patch: TodoFields = current.planned_date ? { planned_date: addDays(current.planned_date, change.shift_days) } : { due_date: addDays(from, change.shift_days) };
          collect(applyUpdate(w, id, patch, access, batchId));
        } else collect(applyUpdate(w, id, change, access, batchId));
      }
    });
    return { items, changed_count: changed, batch_id: changed ? batchId : null };
  }

  /**
   * Done was taken back by the person: the finishing is undone, with the next one it made, while nothing has come after it. Otherwise it is open again
   * as it stands, a change of its own that can be undone.
   */
  reopen(id: string, access: TodoAccess): string | null {
    if (this.get(id, access).status !== "done") return null;
    if (access.actor !== "user") return this.setStatus(id, "open", access).change_id;
    const last = this.history(id, access, { page_size: 1 }).items[0];
    if (last?.kind === "status" && !last.reverted_by) {
      try { this.revert({ change_id: last.change_id }, access); return null; }
      catch (error) { if (!(error instanceof ActionError) || error.code !== "todo.conflict") throw error; }
    }
    return this.setStatus(id, "open", access).change_id;
  }

  revert(target: TodoRevertInput, access: TodoAccess): { items: TodoItem[]; removed_ids: string[] } {
    const rows = target.batch_id
      ? typedRows<ChangeRow>(this.db.all("SELECT * FROM todo_changes WHERE batch_id = ? ORDER BY revision_after, rowid", [target.batch_id]))
      : typedRows<ChangeRow>(this.db.all("SELECT * FROM todo_changes WHERE change_id = ?", [target.change_id ?? ""]));
    if (!rows.length) throw todoErrors.not_found("Change to undo not found", { key: "todo.error.change-not-found" });
    const picked = rows.map(changeFromRow);
    // Undoing the completion of a repeating todo also takes back the next one it made; one the person has since worked on stops the undo below.
    const made = picked.map(change => change.after.next_id).filter((id): id is string => typeof id === "string" && !picked.some(change => change.item_id === id));
    const changes = [...picked, ...made.flatMap(id => typedRows<ChangeRow>(this.db.all("SELECT * FROM todo_changes WHERE item_id = ? AND kind = 'create'", [id])).map(changeFromRow))];
    if (changes.some(change => change.reverted_by)) throw todoErrors.conflict("Change already reverted", { key: "todo.error.already-undone" });
    if (changes.some(change => change.kind === "revert")) throw todoErrors.invalid("Cannot revert an undo", { key: "todo.error.undo-of-undo" });
    const groups = new Map<string, TodoChange[]>();
    for (const change of changes) groups.set(change.item_id, [...(groups.get(change.item_id) ?? []), change]);
    const items: TodoItem[] = [], removed: string[] = [];
    this.atomically(() => {
      for (const [itemId, group] of groups) {
        const current = this.get(itemId, access), latest = Math.max(...group.map(change => change.revision_after));
        if (current.revision !== latest) throw todoErrors.conflict("Later edits prevent undo", { key: "todo.error.undo-later-edits", args: { title: current.title } });
        if (group.some(change => change.kind === "create")) {
          this.db.run("DELETE FROM todo_changes WHERE item_id = ?", [current.id]);
          this.db.run("DELETE FROM todo_requests WHERE item_id = ?", [current.id]);
          this.db.run("DELETE FROM todo_items WHERE id = ?", [current.id]);
          this.overviewGone(current);
          removed.push(current.id);
          continue;
        }
        const at = this.now().toISOString();
        let next = current;
        for (const change of [...group].reverse()) next = restore(next, change, at, access);
        this.write(current, next);
        const revertId = crypto.randomUUID();
        this.record({ change_id: revertId, item_id: current.id, batch_id: null, kind: "revert", actor: access.actor, at,
          before: Object.assign({}, ...group.map(change => change.after)), after: Object.assign({}, ...[...group].reverse().map(change => change.before ?? {})), revision_after: next.revision });
        for (const change of group) this.db.run("UPDATE todo_changes SET reverted_by = ? WHERE change_id = ?", [revertId, change.change_id]);
        items.push(next);
      }
    });
    return { items, removed_ids: removed };
  }

  exportRecord(id: string): PlacementExport {
    const item = this.get(id, { actor: "other", actorId: "" });
    if (item.archived_at) throw todoErrors.not_found("To-do is archived", { key: "todo.error.archived" });
    const changes = typedRows<ChangeRow>(this.db.all("SELECT * FROM todo_changes WHERE item_id = ? ORDER BY revision_after, at, rowid", [id])).map(changeFromRow);
    return { subject: { kind: "todo_item", id }, revision: String(item.revision), record: todoRecord(item, changes) };
  }

  putRecord(record: PlacementRecord, requestId: string, targetId?: string): TodoItem {
    const carried = carriedTodo(record, targetId ?? null);
    if (targetId === undefined) {
      return this.create({ title: carried.item.title, notes: carried.item.notes, status: carried.item.status, due_date: carried.item.due_date,
        due_time: carried.item.due_time, planned_date: carried.item.planned_date, remind_at: carried.item.remind_at, important: carried.item.important,
        waiting: carried.item.waiting, sources: carried.item.sources.map(({ source_id: _id, added_at: _at, ...source }) => source), request_id: `copy:${requestId}` },
      { actor: "user", actorId: "placement" }, null, carried.item.repeat).item;
    }
    return this.atomically(() => {
      const here = this.find(targetId);
      if (here) {
        if (sameCarriedRecord(this.exportRecord(targetId).record, todoRecord(carried.item, carried.changes),
          { json: ["waiting_json", "repeat_json", "sources_json", "links_json", "edited_fields_json", "notes_marks_json", "changes_json"] })) return here;
        throw todoErrors.conflict("Destination has a different version of the to-do", { key: "todo.error.destination-conflict" });
      }
      this.insert(carried.item);
      this.adoptedItemChanged(carried.item.id);
      for (const { before, after, ...change } of carried.changes) this.keepChange({ ...change, before_json: before === null ? null : JSON.stringify(before), after_json: JSON.stringify(after) });
      return carried.item;
    });
  }

  removeCarried(id: string, revision: string): boolean {
    return this.atomically(() => {
      const current = this.find(id);
      if (!current) return false;
      if (String(current.revision) !== revision) throw todoErrors.conflict("To-do changed during move", { key: "todo.error.move-changed" });
      this.db.run("DELETE FROM todo_changes WHERE item_id = ?", [id]);
      this.db.run("DELETE FROM todo_requests WHERE item_id = ?", [id]);
      const removed = Number(this.db.run("DELETE FROM todo_items WHERE id = ? AND revision = ?", [id, current.revision]).changes) === 1;
      if (removed) this.overviewGone(current);
      return removed;
    });
  }
}

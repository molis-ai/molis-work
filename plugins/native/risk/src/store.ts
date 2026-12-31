import { createCreationTokenStore, defineErrorCodes, pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { pageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { randomUUID } from "node:crypto";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PartitionPluginDatabaseDeclaration, PluginDatabaseReader, PluginDatabaseTransaction, PluginSqlRow } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { RiskChanges, RiskFields, RiskListFilter } from "./actions.js";
import { RISK_EDIT_FIELDS, RISK_PAGE_SIZE, type RiskEvent, type RiskEventKind, type RiskLevel, type RiskLink,
  type RiskRecord, type RiskRow, type RiskStatus } from "./model.js";

export { RISK_PAGE_SIZE };

/** Risk's own error codes, every one `risk.<reason>`; the kind decides the status at the Host's edge (SDK `actionHttpStatus`). */
export const riskErrors = defineErrorCodes("risk", {
  invalid: "invalid",
  not_found: "not_found",
  /** A closed risk is read-only until it is reopened. */
  closed: "conflict",
  /** What is to be taken back changed again since. */
  changed: "conflict",
  undo_missing: "not_found",
  /** Schedule, which keeps a risk's reviews, is not installed in the project or does not answer. */
  review_unavailable: "conflict",
});

/**
 * Risk's own library in each partition (`<partition>/libraries/<plugin_uuid>.db`): the risks themselves, what each is linked to, and its
 * history; deleting a project takes the whole file. Only this plugin reads and writes them. A risk's reviews are not here: they are Schedule's tasks, found by the risk they
 * are about (specs/archive/risk-plugin/implementation.md §4.5), so no second copy of their time or state is kept.
 */
export const RISK_DATABASE: PartitionPluginDatabaseDeclaration = {
  deletion: { label: { key: "risk.project-deletion.data" }, order: 70 },
  version: 1,
  schema: `
    CREATE TABLE IF NOT EXISTS risk_items (
      risk_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      statement TEXT NOT NULL,
      impact TEXT NOT NULL CHECK (impact IN ('high', 'medium', 'low')),
      likelihood TEXT NOT NULL CHECK (likelihood IN ('high', 'medium', 'low')),
      treatment TEXT NOT NULL,
      owner_name TEXT,
      status TEXT NOT NULL CHECK (status IN ('open', 'mitigating', 'accepted', 'closed')),
      revision INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      closed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS risk_items_status_idx ON risk_items(status, updated_at);
    CREATE TABLE IF NOT EXISTS risk_links (
      risk_id TEXT NOT NULL REFERENCES risk_items(risk_id) ON DELETE CASCADE,
      subject_kind TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      added_by TEXT NOT NULL,
      added_at TEXT NOT NULL,
      PRIMARY KEY (risk_id, subject_kind, subject_id)
    );
    CREATE INDEX IF NOT EXISTS risk_links_subject_idx ON risk_links(subject_kind, subject_id);
    CREATE TABLE IF NOT EXISTS risk_events (
      event_id TEXT PRIMARY KEY,
      risk_id TEXT NOT NULL REFERENCES risk_items(risk_id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('created', 'updated', 'status', 'note', 'linked', 'unlinked')),
      detail_json TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS risk_events_risk_idx ON risk_events(risk_id, at);
    -- One-time tokens a new risk or note answers with, for risk.discard and risk.notes.discard (C-08).
    CREATE TABLE risk_creations (token TEXT PRIMARY KEY, object_id TEXT NOT NULL, created_revision INTEGER NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE risk_editor_versions (risk_id TEXT PRIMARY KEY, revision INTEGER NOT NULL);
  `,
  read_permission: "storage:private",
  write_permission: "storage:private",
};

const ITEM_COLUMNS = "risk_id, title, statement, impact, likelihood, treatment, owner_name, status, revision, created_by, created_at, updated_at, closed_at";
const ITEMS_SQL = `SELECT ${ITEM_COLUMNS} FROM risk_items`;

const text = (row: PluginSqlRow, key: string) => String(row[key]);
const maybe = (row: PluginSqlRow, key: string) => (row[key] === null ? null : String(row[key]));
const subjectOf = (row: PluginSqlRow): ActionSubject => ({ kind: text(row, "subject_kind"), id: text(row, "subject_id") });
const sameSubject = (a: ActionSubject, b: ActionSubject) => a.kind === b.kind && a.id === b.id;

export const changedSince = () => riskErrors.changed("Changed again since the change to take back", { key: "risk.error.undo-changed" });
const CREATIONS = createCreationTokenStore({ table: "risk_creations", idColumn: "object_id", versionColumn: "created_revision", errors: {
  invalidToken: () => riskErrors.undo_missing("Creation token is missing or does not match", { key: "risk.error.undo-missing" }),
  edited: changedSince,
} });

function recordOf(row: PluginSqlRow): RiskRecord {
  return { risk_id: text(row, "risk_id"), title: text(row, "title"), statement: text(row, "statement"), impact: text(row, "impact") as RiskLevel,
    likelihood: text(row, "likelihood") as RiskLevel, treatment: text(row, "treatment"), owner_name: maybe(row, "owner_name"), status: text(row, "status") as RiskStatus,
    revision: Number(row.revision), created_by: text(row, "created_by"), created_at: text(row, "created_at"), updated_at: text(row, "updated_at"),
    closed_at: maybe(row, "closed_at") };
}

function checked(fields: RiskFields): RiskFields {
  const title = fields.title.trim();
  if (!title) throw riskErrors.invalid("A risk needs a title", { key: "risk.error.title-required" });
  return { ...fields, title, owner_name: fields.owner_name?.trim() || null };
}

function unique(subjects: readonly ActionSubject[]): ActionSubject[] {
  return subjects.filter((subject, index) => subjects.findIndex(other => sameSubject(other, subject)) === index);
}

/**
 * Risk's reads and writes over its own tables in its partition library (`libraries/<plugin_uuid>.db`). Reads go through the read-only connection; each write is
 * one step inside the caller's transaction (`services.database.transaction`), so a write and its history row commit together.
 */
export class RiskStore {
  constructor(private readonly db: PluginDatabaseReader) {}

  /**
   * One page of the overview: one statement for the risks and one for their links, never one request per risk (N42–N56). Newest
   * change first; `cursor` is the last row of the page before (`next_cursor`), so a page stays put while risks are added.
   */
  list(filter: RiskListFilter, page: PageRequest, reader: string): Page<RiskRow> {
    const where: string[] = [], parameters: (string | number)[] = [];
    const status = filter.status ?? "open";
    if (status === "open") where.push("status <> 'closed'");
    else if (status === "closed") where.push("status = 'closed'");
    if (filter.impact) { where.push("impact = ?"); parameters.push(filter.impact); }
    if (filter.owner_name) { where.push("owner_name = ?"); parameters.push(filter.owner_name); }
    if (filter.keyword) {
      where.push("(instr(title, ?) > 0 OR instr(statement, ?) > 0 OR instr(treatment, ?) > 0)");
      parameters.push(filter.keyword, filter.keyword, filter.keyword);
    }
    if (filter.linked) { where.push("risk_id IN (SELECT risk_id FROM risk_links WHERE subject_kind = ? AND subject_id = ?)"); parameters.push(filter.linked.kind, filter.linked.id); }
    if (filter.unlinked !== undefined) where.push(`${filter.unlinked ? "NOT " : ""}EXISTS (SELECT 1 FROM risk_links WHERE risk_links.risk_id = risk_items.risk_id)`);
    const cursor = pageCursor(["text", "text"], reader, ["risk.list", where, parameters]);
    const after = cursor.decode(page.cursor, () => riskErrors.invalid("Page cursor is not valid", { key: "common.error.invalid" }, { field: "cursor" }));
    if (after) {
      const [updatedAt, riskId] = after;
      where.push("(updated_at < ? OR (updated_at = ? AND risk_id > ?))"); parameters.push(updatedAt, updatedAt, riskId);
    }
    const limit = pageSize(page.page_size, RISK_PAGE_SIZE);
    const rows = this.db.all(`${ITEMS_SQL} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC, risk_id LIMIT ?`, [...parameters, limit + 1]).map(recordOf);
    const more = rows.length > limit, shown = rows.slice(0, limit);
    if (shown.length === 0) return { items: [], next_cursor: null };
    const links = new Map<string, ActionSubject[]>();
    for (const row of this.db.all(`SELECT risk_id, subject_kind, subject_id FROM risk_links WHERE risk_id IN (SELECT value FROM json_each(?))
        ORDER BY added_at, subject_kind, subject_id`, [JSON.stringify(shown.map(risk => risk.risk_id))])) {
      const id = text(row, "risk_id");
      links.set(id, [...links.get(id) ?? [], subjectOf(row)]);
    }
    const last = shown[shown.length - 1]!;
    return { items: shown.map(risk => ({ ...risk, links: links.get(risk.risk_id) ?? [] })),
      next_cursor: more ? cursor.encode(last.updated_at, last.risk_id) : null };
  }

  /** Every risk of the project, closed ones too, for the search source (which pages them itself). */
  all(): RiskRecord[] {
    return this.db.all(`${ITEMS_SQL} ORDER BY updated_at DESC, risk_id`).map(recordOf);
  }

  /** The names people have given as owners in this project, for the overview's filter. */
  owners(): string[] {
    return this.db.all("SELECT DISTINCT owner_name FROM risk_items WHERE owner_name IS NOT NULL ORDER BY owner_name")
      .map(row => text(row, "owner_name"));
  }

  find(riskId: string, reader: PluginDatabaseReader = this.db): RiskRecord | null {
    const row = reader.get(`${ITEMS_SQL} WHERE risk_id = ?`, [riskId]);
    return row ? recordOf(row) : null;
  }

  get(riskId: string, reader: PluginDatabaseReader = this.db): RiskRecord {
    const risk = this.find(riskId, reader);
    if (!risk) throw riskErrors.not_found("Risk not found", { key: "risk.error.not-found" }, { risk_id: riskId });
    return risk;
  }

  links(riskId: string, reader: PluginDatabaseReader = this.db): RiskLink[] {
    return reader.all("SELECT subject_kind, subject_id, added_by, added_at FROM risk_links WHERE risk_id = ? ORDER BY added_at, subject_kind, subject_id", [riskId])
      .map(row => ({ subject: subjectOf(row), added_by: text(row, "added_by"), added_at: text(row, "added_at") }));
  }

  events(riskId: string): RiskEvent[] {
    // All notes restored from one copy have the same time. Their insertion order is the original timeline.
    return this.db.all("SELECT event_id, kind, detail_json, actor_id, at FROM risk_events WHERE risk_id = ? ORDER BY at DESC, rowid DESC", [riskId])
      .map(row => ({ event_id: text(row, "event_id"), kind: text(row, "kind") as RiskEventKind, detail: JSON.parse(text(row, "detail_json")) as RiskEvent["detail"],
        actor_id: text(row, "actor_id"), at: text(row, "at") }));
  }

  create(tx: PluginDatabaseTransaction, input: RiskFields & { links: readonly ActionSubject[] }, actorId: string, now: string, riskId = `risk-${randomUUID()}`): RiskRecord {
    const fields = checked(input);
    tx.run(`INSERT INTO risk_items (${ITEM_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', 1, ?, ?, ?, NULL)`,
      [riskId, fields.title, fields.statement, fields.impact, fields.likelihood, fields.treatment, fields.owner_name, actorId, now, now]);
    this.event(tx, riskId, "created", {}, actorId, now);
    for (const subject of unique(input.links)) this.link(tx, riskId, subject, actorId, now, false);
    return this.get(riskId, tx);
  }

  /** Changes the fields given; on this machine the last save wins (spec slimming §5.8), and a closed risk is refused. */
  update(tx: PluginDatabaseTransaction, riskId: string, changes: RiskChanges, actorId: string, now: string): RiskRecord {
    const current = this.requireOpen(tx, riskId, "editing");
    const next = checked({ ...current, ...changes });
    const fields = RISK_EDIT_FIELDS.filter(key => next[key] !== current[key]);
    if (fields.length === 0) return current;
    tx.run(`UPDATE risk_items SET title = ?, statement = ?, impact = ?, likelihood = ?, treatment = ?, owner_name = ?, revision = revision + 1, updated_at = ?
      WHERE risk_id = ?`, [next.title, next.statement, next.impact, next.likelihood, next.treatment, next.owner_name, now, riskId]);
    this.event(tx, riskId, "updated", { fields }, actorId, now);
    return this.get(riskId, tx);
  }

  /** Puts the fields one update replaced back, only while each still holds what that update left. */
  restore(tx: PluginDatabaseTransaction, riskId: string, previous: RiskChanges, left: RiskRecord, actorId: string, now: string): RiskRecord {
    const current = this.get(riskId, tx);
    if (RISK_EDIT_FIELDS.some(key => previous[key] !== undefined && current[key] !== left[key])) throw changedSince();
    return this.update(tx, riskId, previous, actorId, now);
  }

  /** The one-time token that takes back what was just made: a risk at its first revision, or a note, which never changes. */
  keepCreation(tx: PluginDatabaseTransaction, objectId: string, now: string): string {
    return CREATIONS.keep(tx, objectId, 1, { createdAt: now });
  }

  discard(tx: PluginDatabaseTransaction, riskId: string, token: string): void {
    CREATIONS.consume(tx, riskId, token, { readCurrentVersion: () => this.get(riskId, tx).revision });
    tx.run("DELETE FROM risk_items WHERE risk_id = ?", [riskId]);
  }

  discardNote(tx: PluginDatabaseTransaction, riskId: string, eventId: string, token: string, now: string): void {
    this.requireOpen(tx, riskId, "removing a note");
    CREATIONS.consume(tx, eventId, token, { readCurrentVersion: () => 1 });
    if (Number(tx.run("DELETE FROM risk_events WHERE event_id = ? AND risk_id = ? AND kind = 'note'", [eventId, riskId]).changes) !== 1) throw changedSince();
    this.touch(tx, riskId, now);
  }

  setStatus(tx: PluginDatabaseTransaction, riskId: string, status: RiskStatus, note: string | null, actorId: string, now: string): RiskRecord {
    const current = this.get(riskId, tx);
    if (current.status === status) return current;
    tx.run("UPDATE risk_items SET status = ?, closed_at = ?, revision = revision + 1, updated_at = ? WHERE risk_id = ?",
      [status, status === "closed" ? now : null, now, riskId]);
    this.event(tx, riskId, "status", { status, previous_status: current.status, ...(note ? { text: note } : {}) }, actorId, now);
    return this.get(riskId, tx);
  }

  addNote(tx: PluginDatabaseTransaction, riskId: string, note: string, actorId: string, now: string): RiskEvent {
    this.requireOpen(tx, riskId, "a note");
    if (!note.trim()) throw riskErrors.invalid("A note cannot be empty", { key: "risk.error.note-empty" });
    const eventId = this.event(tx, riskId, "note", { text: note }, actorId, now);
    this.touch(tx, riskId, now);
    return { event_id: eventId, kind: "note", detail: { text: note }, actor_id: actorId, at: now };
  }

  /** Links an object; linking one already there changes nothing. A closed risk keeps its links as they were. */
  link(tx: PluginDatabaseTransaction, riskId: string, subject: ActionSubject, actorId: string, now: string, touch = true): void {
    if (touch) this.requireOpen(tx, riskId, "changing links");
    else this.get(riskId, tx);
    if (this.links(riskId, tx).some(link => sameSubject(link.subject, subject))) return;
    tx.run("INSERT INTO risk_links (risk_id, subject_kind, subject_id, added_by, added_at) VALUES (?, ?, ?, ?, ?)", [riskId, subject.kind, subject.id, actorId, now]);
    if (!touch) return;
    this.event(tx, riskId, "linked", { subject }, actorId, now);
    this.touch(tx, riskId, now);
  }

  /** `addedAt` takes back one link: one made again since is another link, and stays. */
  unlink(tx: PluginDatabaseTransaction, riskId: string, subject: ActionSubject, actorId: string, now: string, addedAt?: string): void {
    this.requireOpen(tx, riskId, "changing links");
    if (addedAt !== undefined && this.links(riskId, tx).some(link => sameSubject(link.subject, subject) && link.added_at !== addedAt)) throw changedSince();
    const removed = tx.run("DELETE FROM risk_links WHERE risk_id = ? AND subject_kind = ? AND subject_id = ?", [riskId, subject.kind, subject.id]).changes;
    if (Number(removed) === 0) return;
    this.event(tx, riskId, "unlinked", { subject }, actorId, now);
    this.touch(tx, riskId, now);
  }

  private requireOpen(tx: PluginDatabaseTransaction, riskId: string, what: string): RiskRecord {
    const risk = this.get(riskId, tx);
    if (risk.status === "closed") throw riskErrors.closed(`The risk is closed; ${what} needs it reopened`, { key: "risk.error.closed" });
    return risk;
  }

  private touch(tx: PluginDatabaseTransaction, riskId: string, now: string): void {
    tx.run("UPDATE risk_items SET revision = revision + 1, updated_at = ? WHERE risk_id = ?", [now, riskId]);
  }

  private event(tx: PluginDatabaseTransaction, riskId: string, kind: RiskEventKind, detail: RiskEvent["detail"], actorId: string, now: string): string {
    const eventId = `riskevt-${randomUUID()}`;
    tx.run("INSERT INTO risk_events (event_id, risk_id, kind, detail_json, actor_id, at) VALUES (?, ?, ?, ?, ?, ?)", [eventId, riskId, kind, JSON.stringify(detail), actorId, now]);
    return eventId;
  }
}

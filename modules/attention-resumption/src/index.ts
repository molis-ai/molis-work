import { parseJson } from "@molis-ai/molis-work-plugin-sdk";
import { assertAttentionTransition, attentionErrors, isAttentionId, isAttentionName } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { ATTENTION_ENTRIES_TABLE, ATTENTION_ENTRY_COLUMNS, type AttentionHandling, type PluginAttentionEntryRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createHash, randomUUID } from "node:crypto";

import type {
  AttentionApi,
  AttentionEntryRecord,
  AttentionEvent,
  AttentionOwnedEntry,
  AttentionReason,
  AttentionStatus,
  AttentionSubjectResolver,
  AttentionSubjectType,
  CreateAttentionEntryInput,
} from "@molis-ai/molis-work-contracts/modules/attention-resumption";

type Row = Record<string, unknown>;
type Statement = {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): { changes: number | bigint };
};
export interface AttentionSqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): Statement;
  transaction<T>(operation: () => T): (() => T) & { immediate(): T };
}

/** The project journal's record of an entry change; the journal keeps its own event names. */
export interface AttentionJournalEvent {
  project_id: string;
  entry_id: string;
  type: string;
  reason: string;
  payload: Record<string, unknown>;
  at: string;
}

export interface AttentionModuleOptions {
  now?: () => Date;
  eventSink?: (event: AttentionJournalEvent) => void;
}


/**
 * What the person did with each entry (batch 113 item 20): the platform's own table in the partition's main database, written only by
 * `services.attention.setStatus` with the call's actor and the platform clock. It outlives where the owner keeps its entries.
 */
export const ATTENTION_DISPOSITIONS_SQL = `
    CREATE TABLE IF NOT EXISTS attention_dispositions (
      project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
      owner_plugin_uuid TEXT NOT NULL,
      entry_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open', 'in_progress', 'done', 'dismissed')),
      seen_revision INTEGER NOT NULL CHECK (seen_revision >= 1),
      seen_incarnation TEXT NOT NULL,
      content_digest TEXT NOT NULL,
      by_actor TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (project_id, owner_plugin_uuid, entry_id)
    );
`;

/**
 * The entries of owners whose tables are in the shared project library (`databases.project`), in the platform's table; an owner with its
 * own library keeps them there (`ATTENTION_TABLE_SQL`). Deleted, with `attention_events`, by the Goals-move PR (batch 113 item 20).
 */
export const ATTENTION_SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS attention_entries (
      project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
      entry_id TEXT NOT NULL,
      owner_plugin_uuid TEXT NOT NULL,
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open', 'in_progress', 'done', 'dismissed')),
      detail_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      incarnation TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      PRIMARY KEY (project_id, entry_id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS attention_entries_owned_subject_idx
      ON attention_entries(project_id, owner_plugin_uuid, subject_type, subject_id, reason);
    CREATE INDEX IF NOT EXISTS attention_entries_owner_idx
      ON attention_entries(project_id, owner_plugin_uuid, entry_id);

    CREATE TABLE IF NOT EXISTS attention_events (
      event_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      entry_id TEXT NOT NULL,
      owner_plugin_uuid TEXT NOT NULL,
      type TEXT NOT NULL,
      subject_type TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS attention_events_project_entry_idx
      ON attention_events(project_id, entry_id, at, event_id);
${ATTENTION_DISPOSITIONS_SQL}`;

/**
 * The entries of shared-library owners in the platform's `attention_entries` (deleted by the Goals-move PR, batch 113 item 20). Every
 * query and command is one owner's: the owner is the trusted installation the caller passes, never read from the entry.
 */
export class AttentionModule implements AttentionApi {
  readonly query = {
    list: (projectId: string) => this.list(projectId),
    get: (projectId: string, entryId: string) => this.get(projectId, entryId),
    findActiveForSubject: (projectId: string, subjectType: AttentionSubjectType, subjectId: string, ownerPluginUuid: string) =>
      this.findActiveForSubject(projectId, subjectType, subjectId, ownerPluginUuid),
    findForSubject: (projectId: string, subjectType: AttentionSubjectType, subjectId: string, ownerPluginUuid: string) =>
      this.findForSubject(projectId, subjectType, subjectId, ownerPluginUuid),
  };

  readonly commands = {
    create: (input: CreateAttentionEntryInput) => this.create(input),
    setStatus: (projectId: string, entryId: string, status: AttentionStatus, expectedRevision?: number) =>
      this.setStatus(projectId, entryId, status, expectedRevision),
    deleteSubject: (projectId: string, subjectType: AttentionSubjectType, subjectId: string, ownerPluginUuid: string) =>
      this.deleteSubject(projectId, subjectType, subjectId, ownerPluginUuid),
  };

  readonly events = {
    list: (projectId: string, entryId?: string) => this.listEvents(projectId, entryId),
  };

  constructor(
    private readonly db: AttentionSqliteDatabase,
    private readonly subjects: AttentionSubjectResolver,
    private readonly options: AttentionModuleOptions = {},
  ) {}

  private list(projectId: string): AttentionEntryRecord[] {
    return (this.db.prepare(
      "SELECT * FROM attention_entries WHERE project_id = ? ORDER BY updated_at DESC, entry_id",
    ).all(projectId) as Row[]).map(mapAttentionEntry);
  }

  private get(projectId: string, entryId: string): AttentionEntryRecord {
    const row = this.db.prepare(
      "SELECT * FROM attention_entries WHERE project_id = ? AND entry_id = ?",
    ).get(projectId, entryId) as Row | undefined;
    if (!row) throw attentionErrors.entry_not_found("找不到这个 Inbox Entry");
    return mapAttentionEntry(row);
  }

  private findActiveForSubject(projectId: string, subjectType: AttentionSubjectType, subjectId: string, owner: string): AttentionEntryRecord | null {
    const row = this.db.prepare(`
      SELECT * FROM attention_entries
      WHERE project_id = ? AND subject_type = ? AND subject_id = ? AND owner_plugin_uuid = ?
        AND status IN ('open', 'in_progress')
      ORDER BY CASE reason WHEN 'manual' THEN 0 ELSE 1 END, updated_at DESC, entry_id
      LIMIT 1
    `).get(projectId, subjectType, subjectId, owner) as Row | undefined;
    return row ? mapAttentionEntry(row) : null;
  }

  private findForSubject(projectId: string, subjectType: AttentionSubjectType, subjectId: string, owner: string): AttentionEntryRecord[] {
    return (this.db.prepare(`
      SELECT * FROM attention_entries
      WHERE project_id = ? AND subject_type = ? AND subject_id = ? AND owner_plugin_uuid = ?
      ORDER BY updated_at DESC, entry_id
    `).all(projectId, subjectType, subjectId, owner) as Row[]).map(mapAttentionEntry);
  }

  private create(input: CreateAttentionEntryInput): { entry: AttentionEntryRecord; created: boolean } {
    return this.db.transaction(() => {
      if (!isAttentionId(input.subject_id) || !isAttentionName(input.subject_type)) throw attentionErrors.invalid_reference("Inbox Entry 必须引用一个有效对象");
      if (!isAttentionName(input.reason)) throw attentionErrors.invalid_transition("Inbox Entry 的原因必须是它的主人声明过的名字");
      if (!this.subjects.exists(input.project_id, input.subject_type, input.subject_id)) {
        throw attentionErrors.invalid_reference(`这个 ${input.subject_type} 不在当前项目里，不能进入 Inbox`);
      }
      const owner = ownerOf(input.owner_plugin_uuid);
      const existing = this.db.prepare(`
        SELECT * FROM attention_entries
        WHERE project_id = ? AND subject_type = ? AND subject_id = ? AND reason = ? AND owner_plugin_uuid = ?
      `).get(input.project_id, input.subject_type, input.subject_id, input.reason, owner) as Row | undefined;
      if (existing) return { entry: mapAttentionEntry(existing), created: false };
      const at = input.at ?? this.now().toISOString();
      const entry: AttentionEntryRecord = {
        project_id: input.project_id, entry_id: input.entry_id ?? `inboxentry-${randomUUID()}`, owner_plugin_uuid: owner,
        subject_type: input.subject_type, subject_id: input.subject_id, reason: input.reason, status: "open", detail: input.detail ?? {},
        revision: 1, incarnation: randomUUID(), created_at: at, updated_at: at, completed_at: null,
      };
      assertShape(entry);
      this.db.prepare(`
        INSERT INTO attention_entries (
          project_id, entry_id, owner_plugin_uuid, subject_type, subject_id, reason, status,
          detail_json, revision, incarnation, created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(entry.project_id, entry.entry_id, entry.owner_plugin_uuid, entry.subject_type, entry.subject_id, entry.reason, entry.status,
        JSON.stringify(entry.detail), entry.revision, entry.incarnation, entry.created_at, entry.updated_at, entry.completed_at);
      this.appendEvent(entry, "attention_entry.created", at, "对象已加入 Inbox");
      return { entry, created: true };
    }).immediate();
  }

  /** The owner's write: always a new revision, the same status included, so it takes effect over the person's earlier handling. */
  private setStatus(projectId: string, entryId: string, status: AttentionStatus, expectedRevision?: number): AttentionEntryRecord {
    return this.db.transaction(() => {
      const current = this.get(projectId, entryId);
      if (expectedRevision != null && current.revision !== expectedRevision) {
        throw attentionErrors.revision_conflict("这条 Inbox Entry 已经变化，请刷新后重试");
      }
      assertAttentionTransition(current.status, status);
      const at = this.now().toISOString();
      const completedAt = status === "done" || status === "dismissed" ? at : null;
      this.db.prepare(`
        UPDATE attention_entries
        SET status = ?, revision = revision + 1, updated_at = ?, completed_at = ?
        WHERE project_id = ? AND entry_id = ?
      `).run(status, at, completedAt, projectId, entryId);
      const updated = this.get(projectId, entryId);
      this.appendEvent(updated, `attention_entry.${status}`, at, `Inbox Entry 已标记为 ${status}`);
      return updated;
    }).immediate();
  }

  private deleteSubject(projectId: string, subjectType: AttentionSubjectType, subjectId: string, owner: string): number {
    return this.db.transaction(() => {
      const entries = this.findForSubject(projectId, subjectType, subjectId, owner);
      if (entries.length === 0) return 0;
      const at = this.now().toISOString();
      this.db.prepare(
        "DELETE FROM attention_entries WHERE project_id = ? AND subject_type = ? AND subject_id = ? AND owner_plugin_uuid = ?",
      ).run(projectId, subjectType, subjectId, owner);
      for (const entry of entries) this.appendEvent(entry, "attention_entry.deleted", at, "Inbox 引用已删除");
      return entries.length;
    }).immediate();
  }

  private listEvents(projectId: string, entryId?: string): AttentionEvent[] {
    const rows = entryId == null
      ? this.db.prepare("SELECT * FROM attention_events WHERE project_id = ? ORDER BY at, event_id").all(projectId)
      : this.db.prepare("SELECT * FROM attention_events WHERE project_id = ? AND entry_id = ? ORDER BY at, event_id").all(projectId, entryId);
    return (rows as Row[]).map(mapAttentionEvent);
  }

  private appendEvent(entry: AttentionEntryRecord, type: AttentionEvent["type"], at: string, reason: string): void {
    this.db.prepare(`
      INSERT INTO attention_events (event_id, project_id, entry_id, owner_plugin_uuid, type, subject_type, subject_id, at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(`attention-event-${randomUUID()}`, entry.project_id, entry.entry_id, entry.owner_plugin_uuid, type, entry.subject_type, entry.subject_id, at);
    this.options.eventSink?.({
      project_id: entry.project_id, entry_id: entry.entry_id, type, reason,
      payload: { owner_plugin_uuid: entry.owner_plugin_uuid, subject_type: entry.subject_type, subject_id: entry.subject_id, reason: entry.reason },
      at,
    });
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }
}

const OWNED_COLUMNS = ATTENTION_ENTRY_COLUMNS.join(", ");

/**
 * One owner's entries as the merged read takes them (batch 113 item 20): raw rows, each checked again by the caller against the owner's
 * declaration (`checkAttentionEntry`) before it is shown. `page` is in `entry_id` order, `limit` at a time after `after`.
 */
export interface AttentionOwnerRows {
  page(after: string | null, limit: number): Row[];
  entry(entryId: string): Row | undefined;
  subject(subjectType: string, subjectId: string): Row[];
}

/** An owner's entries in its own library (`molis_attention_entries`); a library that has no such table yet holds none. */
export function ownedAttentionRows(db: Pick<AttentionSqliteDatabase, "prepare">): AttentionOwnerRows {
  const present = db.prepare("SELECT 1 AS found FROM sqlite_schema WHERE type = 'table' AND name = ?").get(ATTENTION_ENTRIES_TABLE) !== undefined;
  const from = `SELECT ${OWNED_COLUMNS} FROM ${ATTENTION_ENTRIES_TABLE}`;
  return {
    page: (after, limit) => present ? db.prepare(`${from} WHERE entry_id > ? ORDER BY entry_id LIMIT ?`).all(after ?? "", limit) as Row[] : [],
    entry: entryId => present ? db.prepare(`${from} WHERE entry_id = ?`).get(entryId) as Row | undefined : undefined,
    subject: (subjectType, subjectId) => present
      ? db.prepare(`${from} WHERE subject_type = ? AND subject_id = ? ORDER BY entry_id`).all(subjectType, subjectId) as Row[] : [],
  };
}

/**
 * A shared-library owner's entries in the platform's `attention_entries`, one owner's only. Legacy: deleted with that table by the
 * Goals-move PR (batch 113 item 20).
 */
export function sharedAttentionRows(db: Pick<AttentionSqliteDatabase, "prepare">, projectId: string, owner: string): AttentionOwnerRows {
  const from = `SELECT ${OWNED_COLUMNS} FROM attention_entries WHERE project_id = ? AND owner_plugin_uuid = ?`;
  return {
    page: (after, limit) => db.prepare(`${from} AND entry_id > ? ORDER BY entry_id LIMIT ?`).all(projectId, owner, after ?? "", limit) as Row[],
    entry: entryId => db.prepare(`${from} AND entry_id = ?`).get(projectId, owner, entryId) as Row | undefined,
    subject: (subjectType, subjectId) => db.prepare(`${from} AND subject_type = ? AND subject_id = ? ORDER BY entry_id`)
      .all(projectId, owner, subjectType, subjectId) as Row[],
  };
}

/** A recorded handling, with the entry's creation and the digest of its content as the person saw them. */
export interface AttentionDisposition extends AttentionHandling {
  /** The entry's `incarnation` the person acted on: an entry deleted and created again under the same id is another one, with no handling. */
  readonly seen_incarnation: string;
  readonly content_digest: string;
}

/** The platform's records of the person's handling, one per owner and entry, in the partition's main database. */
export class AttentionDispositions {
  constructor(private readonly db: Pick<AttentionSqliteDatabase, "prepare">) {}

  get(projectId: string, owner: string, entryId: string): AttentionDisposition | null {
    const row = this.db.prepare(`SELECT status, seen_revision, seen_incarnation, content_digest, by_actor, at FROM attention_dispositions
      WHERE project_id = ? AND owner_plugin_uuid = ? AND entry_id = ?`).get(projectId, owner, entryId) as Row | undefined;
    return row ? { status: text(row.status) as AttentionStatus, seen_revision: Number(row.seen_revision), seen_incarnation: text(row.seen_incarnation),
      content_digest: text(row.content_digest),
      by: text(row.by_actor), at: text(row.at) } : null;
  }

  record(projectId: string, owner: string, entryId: string, disposition: AttentionDisposition): void {
    if (!Number.isSafeInteger(disposition.seen_revision) || disposition.seen_revision < 1) throw attentionErrors.revision_conflict("处理所对应的修订号无效");
    if (!isAttentionId(disposition.seen_incarnation)) throw attentionErrors.revision_conflict("处理所对应的条目创建号无效");
    this.db.prepare(`INSERT INTO attention_dispositions (project_id, owner_plugin_uuid, entry_id, status, seen_revision, seen_incarnation,
      content_digest, by_actor, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, owner_plugin_uuid, entry_id) DO UPDATE SET
      status = excluded.status, seen_revision = excluded.seen_revision, seen_incarnation = excluded.seen_incarnation,
      content_digest = excluded.content_digest, by_actor = excluded.by_actor, at = excluded.at`)
      .run(projectId, owner, entryId, disposition.status, disposition.seen_revision, disposition.seen_incarnation, disposition.content_digest,
        disposition.by, disposition.at);
  }

  /** An uninstalled owner's handling records go with it. */
  forgetOwner(owner: string): void {
    this.db.prepare("DELETE FROM attention_dispositions WHERE owner_plugin_uuid = ?").run(owner);
  }
}

/** The digest of what an entry says (its subject, reason, detail and the owner's status), to tell a changed entry at the same revision. */
export function attentionContentDigest(entry: Pick<AttentionOwnedEntry, "subject_type" | "subject_id" | "reason" | "detail" | "status">): string {
  return createHash("sha256").update(JSON.stringify([entry.subject_type, entry.subject_id, entry.reason, entry.detail, entry.status])).digest("hex");
}

/**
 * The entry with the status in effect (batch 113 item 20), decided by creation and revision and never by a time the owner wrote: the
 * person's handling holds while the entry is the one they acted on (same `incarnation`) and the owner's revision is not past the one they
 * saw; a later revision is the owner's new state and is shown, and an entry created again under the same id has no handling at all. `drift` is set when
 * the owner changed the entry's content without a new revision: the person's handling still holds, and the caller logs it without content.
 */
export function effectiveAttention(projectId: string, owner: string, entry: AttentionOwnedEntry, disposition: AttentionDisposition | null): {
  readonly record: PluginAttentionEntryRecord;
  readonly drift: boolean;
} {
  const base = { ...entry, project_id: projectId, owner_plugin_uuid: owner, owner_status: entry.status };
  if (!disposition || disposition.seen_incarnation !== entry.incarnation) return { record: { ...base, handling: null }, drift: false };
  if (entry.revision > disposition.seen_revision) return { record: { ...base, handling: handlingOf(disposition) }, drift: false };
  const closed = disposition.status === "done" || disposition.status === "dismissed";
  return {
    record: { ...base, status: disposition.status, completed_at: closed ? disposition.at : null, handling: handlingOf(disposition) },
    drift: disposition.content_digest !== attentionContentDigest(entry),
  };
}

const handlingOf = ({ status, seen_revision, by, at }: AttentionDisposition): AttentionHandling => ({ status, seen_revision, by, at });

export { assertAttentionEntryShape, attentionContentReplicationDefinition } from "./replication.js";
import { assertAttentionEntryShape } from "./replication.js";

const assertShape = assertAttentionEntryShape;

function mapAttentionEntry(row: Row): AttentionEntryRecord {
  const entry: AttentionEntryRecord = {
    project_id: text(row.project_id),
    entry_id: text(row.entry_id),
    owner_plugin_uuid: text(row.owner_plugin_uuid),
    subject_type: text(row.subject_type) as AttentionSubjectType,
    subject_id: text(row.subject_id),
    reason: text(row.reason) as AttentionReason,
    status: text(row.status) as AttentionStatus,
    detail: parseJson<Record<string, unknown>>(row.detail_json, {}),
    revision: Number(row.revision ?? 0),
    incarnation: text(row.incarnation),
    created_at: text(row.created_at),
    updated_at: text(row.updated_at),
    completed_at: optionalText(row.completed_at),
  };
  assertShape(entry);
  return entry;
}

function mapAttentionEvent(row: Row): AttentionEvent {
  return {
    event_id: text(row.event_id),
    project_id: text(row.project_id),
    entry_id: text(row.entry_id),
    owner_plugin_uuid: ownerOf(row.owner_plugin_uuid),
    type: text(row.type) as AttentionEvent["type"],
    subject_type: text(row.subject_type) as AttentionSubjectType,
    subject_id: text(row.subject_id),
    at: text(row.at),
  };
}

function ownerOf(value: unknown): string {
  if (isAttentionId(value)) return value;
  throw attentionErrors.invalid_reference("Attention 对象必须有明确的主人");
}

function text(value: unknown): string {
  return value == null ? "" : String(value);
}

function optionalText(value: unknown): string | null {
  const valueText = text(value);
  return valueText || null;
}

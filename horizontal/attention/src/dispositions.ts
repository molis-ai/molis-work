import {
  ATTENTION_CONTENT_REPLICA_ID,
  attentionErrors,
  isAttentionId,
  type AttentionEntryRecord,
  type AttentionOwnedEntry,
  type AttentionStatus,
} from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { ATTENTION_ENTRIES_TABLE, ATTENTION_ENTRY_COLUMNS, type AttentionHandling, type PluginAttentionEntryRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginAttentionDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import type { ProjectReplicaDefinition, ProjectReplicaRows } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { checkAttentionEntry, isIsoTimestamp, isRecord, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { replicaMarkSql, replicaSchemaSql, seedReplicaStateSql } from "@molis-ai/molis-work-sync-journal";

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

/**
 * What the person did with each entry (batch 113 item 20): the platform's own table in the partition's main database, written only by
 * `services.attention.setStatus` with the call's actor and the platform clock. Every owner keeps its entries in its own partition library
 * (`ATTENTION_TABLE_SQL`); this table holds only the person's handling.
 */
export const ATTENTION_SCHEMA_SQL = `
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
    return row ? mapDisposition(row) : null;
  }

  list(projectId: string): Array<AttentionDisposition & { readonly owner_plugin_uuid: string; readonly entry_id: string }> {
    const rows = this.db.prepare(`SELECT owner_plugin_uuid, entry_id, status, seen_revision, seen_incarnation, content_digest, by_actor, at FROM attention_dispositions
      WHERE project_id = ? ORDER BY owner_plugin_uuid, entry_id`).all(projectId) as Row[];
    return rows.map(row => ({
      owner_plugin_uuid: text(row.owner_plugin_uuid),
      entry_id: text(row.entry_id),
      ...mapDisposition(row),
    }));
  }

  record(projectId: string, owner: string, entryId: string, disposition: AttentionDisposition): void {
    if (!Number.isSafeInteger(disposition.seen_revision) || disposition.seen_revision < 1) throw attentionErrors.revision_conflict("Invalid attention disposition revision", { key: "common.error.conflict" });
    if (!isAttentionId(disposition.seen_incarnation)) throw attentionErrors.revision_conflict("Invalid attention entry incarnation", { key: "common.error.conflict" });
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
  return sha256Json([entry.subject_type, entry.subject_id, entry.reason, entry.detail, entry.status]);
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

function mapDisposition(row: Row): AttentionDisposition {
  return {
    status: text(row.status) as AttentionStatus,
    seen_revision: Number(row.seen_revision),
    seen_incarnation: text(row.seen_incarnation),
    content_digest: text(row.content_digest),
    by: text(row.by_actor),
    at: text(row.at),
  };
}

function text(value: unknown): string {
  return value == null ? "" : String(value);
}

// ── Attention dispositions replication & entry shape check ──────────────────────────────────────────────────────────

const REPLICATED_STATUSES = ["open", "in_progress", "done", "dismissed"];

/**
 * The partition's Attention handling between devices (`attention_dispositions`, batch 113 item 20). Each owner plugin keeps and syncs its
 * own entries via `ATTENTION_SYNC_COLLECTION` (`molis_attention_entries`). Saved handling only; receiving never invokes subject or judgment services.
 */
export function attentionContentReplicationDefinition(
  portable?: (value: unknown, maximumBytes: number) => void,
): ProjectReplicaDefinition {
  return {
    id: ATTENTION_CONTENT_REPLICA_ID,
    assetKind: "project_attention",
    tables: [
      {
        name: "attention_dispositions",
        columns: "project_id owner_plugin_uuid entry_id status seen_revision seen_incarnation content_digest by_actor at".split(" "),
        keys: ["project_id", "owner_plugin_uuid", "entry_id"],
      },
    ],
    journalTypes: [],
    receiptOperations: [],
    sequenceFields: [],
    validate: (rows, projectId) => validateReplicatedDispositions(rows, projectId, portable),
  };
}

/**
 * The journal of the person's waiting list ("等你", `system.attention`, 44B): one key per project, `[project, 'project_attention', project]`,
 * marked by every change to the attention tables. It is the platform's, so it is here whichever plugin shows the list; until 44B it was
 * the Inbox plugin's sync section and went with Inbox.
 */
export const ATTENTION_SYNC_JOURNAL = "attention";
const attentionKey = (row: string) => `json_array(${row}.project_id,'project_attention',${row}.project_id)`;
const attentionTables = attentionContentReplicationDefinition().tables.map(table => table.name);
export const ATTENTION_SYNC_TRACKING_SQL = replicaSchemaSql(ATTENTION_SYNC_JOURNAL)
  + `\n${seedReplicaStateSql(ATTENTION_SYNC_JOURNAL)}\n`
  + attentionTables.flatMap(table => (["INSERT", "UPDATE", "DELETE"] as const).map(change =>
    `CREATE TRIGGER IF NOT EXISTS ${ATTENTION_SYNC_JOURNAL}_${table}_${change.toLowerCase()} AFTER ${change} ON ${table} BEGIN ${replicaMarkSql(attentionKey(change === "DELETE" ? "OLD" : "NEW"), undefined, ATTENTION_SYNC_JOURNAL)} END;`)).join("\n");

/** One record's size on the wire: ids, a digest, a status and times. How many there are is the section's own limit. */
const DISPOSITION_BYTES = 8 * 1024;
/** Checks another device's copy record by record: one limit for the whole project stopped all handling from syncing after about a thousand items. */
export function assertPortableDispositions(value: unknown, portable: (value: unknown, maximumBytes: number) => void): void {
  const facts = isRecord(value) && isRecord(value.facts) ? value.facts : undefined, part = facts?.[ATTENTION_CONTENT_REPLICA_ID];
  if (!isRecord(value) || !isRecord(part) || !Array.isArray(part.attention_dispositions)) return portable(value, 512 * 1024);
  portable({ ...value, facts: { ...facts, [ATTENTION_CONTENT_REPLICA_ID]: { ...part, attention_dispositions: [] } } }, 512 * 1024);
  for (const row of part.attention_dispositions) portable(row, DISPOSITION_BYTES);
}

const selfDeclared = (row: { readonly subject_type?: unknown; readonly reason?: unknown }): PluginAttentionDeclaration => ({
  subjects: [{ type: row.subject_type as string, object_kind: String(row.subject_type), reasons: [{ id: row.reason as string }] }],
});

function validateReplicatedDispositions(rows: ProjectReplicaRows, projectId: string, portable?: (value: unknown, maximumBytes: number) => void): void {
  for (const row of rows.attention_dispositions ?? []) {
    portable?.(row, DISPOSITION_BYTES);
    if (
      row.project_id !== projectId
      || !isAttentionId(row.owner_plugin_uuid)
      || !isAttentionId(row.entry_id)
      || !REPLICATED_STATUSES.includes(String(row.status))
      || !Number.isSafeInteger(row.seen_revision)
      || Number(row.seen_revision) < 1
      || !isAttentionId(row.seen_incarnation)
      || typeof row.content_digest !== "string" || !/^[0-9a-f]{64}$/u.test(row.content_digest)
      || !isAttentionId(row.by_actor)
      || !isIsoTimestamp(row.at)
    ) {
      invalidReplicatedDisposition();
    }
  }
}

function invalidReplicatedDisposition(): never {
  throw attentionErrors.invalid_reference("Invalid replicated attention disposition", { key: "common.error.invalid" });
}

/** An entry shape check: an owner, a reference and a reason, never a copy of the object. */
export function assertAttentionEntryShape(entry: AttentionEntryRecord): void {
  if (!isAttentionId(entry.owner_plugin_uuid)) throw attentionErrors.invalid_reference("Missing or invalid attention entry owner", { key: "common.error.invalid" });
  const checked = checkAttentionEntry(entry, selfDeclared(entry));
  if ("problem" in checked) throw attentionErrors.invalid_reference("Invalid attention entry", { key: "common.error.invalid" });
}

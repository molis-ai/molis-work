import { createHash } from "node:crypto";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PROJECT_GUIDANCE_KINDS } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import type { ProjectReplicaRow } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { canonicalJsonText, createSyncConflictState, isRecord, splitFields } from "@molis-ai/molis-work-plugin-sdk";
import { createSqliteReplica, namespacedReplicaDatabase, readReplicaExtras, replicaMarkSql, replicaSchemaSql, writeReplicaExtras, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";
import type { ProjectsSqliteDatabase } from './sqlite.js';

/*
 * A project's guidance between one person's devices (specs/plugin-equal-standing/contract-design.md §9): the platform's own collection,
 * one key per project. Revisions never change once written; an entry moves only to a higher revision, so two devices that changed the
 * same entry to the same revision with different words is a conflict, and the local copy stays.
 */

export const PROJECT_GUIDANCE_JOURNAL = "project_guidance";

const mark = (row: "NEW" | "OLD") => replicaMarkSql(`json_array(${row}.project_id,'project_guidance',${row}.project_id)`, undefined, PROJECT_GUIDANCE_JOURNAL);

/** The collection's transport tables and the marks that queue a project's key whenever its guidance changes. */
export const PROJECT_GUIDANCE_REPLICA_SQL = `
${replicaSchemaSql(PROJECT_GUIDANCE_JOURNAL)}
INSERT OR IGNORE INTO project_guidance_replica_state(id,device) VALUES(1,lower(hex(randomblob(16))));
CREATE TRIGGER project_guidance_entries_insert AFTER INSERT ON guidance_entries BEGIN ${mark("NEW")} END;
CREATE TRIGGER project_guidance_entries_update AFTER UPDATE ON guidance_entries BEGIN ${mark("NEW")} END;
CREATE TRIGGER project_guidance_revisions_insert AFTER INSERT ON guidance_revisions BEGIN ${mark("NEW")} END;
CREATE TABLE IF NOT EXISTS team_guidance_drafts (
  change_seq INTEGER PRIMARY KEY REFERENCES project_guidance_replica_changes(seq) ON DELETE CASCADE,
  revision_id TEXT NOT NULL UNIQUE REFERENCES guidance_revisions(revision_id) ON DELETE CASCADE
);
`;

/** Associate the local human's new immutable revision with the exact queued change in the same owner write transaction. */
export function recordTeamGuidanceRevision(db:Pick<ProjectsSqliteDatabase,'prepare'>,revisionId:string,projectId:string,actorId:string):void {
  if(actorId!==LOCAL_PERSON_ACTOR_ID)return;
  const key=JSON.stringify([projectId,PROJECT_GUIDANCE_JOURNAL,projectId]);
  const row=db.prepare('SELECT MAX(seq) AS seq FROM project_guidance_replica_changes WHERE key=?').get(key) as {seq:number|null};
  if (row.seq === null) throw new ActionError("sync.invalid_event", "Team guidance draft queue is missing", { kind: "internal", text_key: "common.error.internal" });
  db.prepare('INSERT INTO team_guidance_drafts(change_seq,revision_id) VALUES (?,?)').run(row.seq,revisionId);
}

/** A trusted retiring team Home reads only local guidance revisions still tied to its pending queue. */
export function pendingTeamGuidanceRevisions(db:Pick<ProjectsSqliteDatabase,'prepare'>):readonly {
  project_id:string;guidance_id:string;revision:number;content:string;previous:string|null;reason:string;
}[] {
  return db.prepare(`SELECT r.project_id,r.guidance_id,r.revision,r.content,base.content AS previous,r.reason
    FROM team_guidance_drafts d JOIN project_guidance_replica_changes c ON c.seq=d.change_seq
    JOIN guidance_revisions r ON r.revision_id=d.revision_id AND c.key=json_array(r.project_id,'project_guidance',r.project_id)
    LEFT JOIN guidance_revisions base ON base.guidance_id=r.guidance_id AND base.project_id=r.project_id AND base.revision=r.revision-1
    WHERE r.changed_by=? ORDER BY d.change_seq`).all(LOCAL_PERSON_ACTOR_ID) as ReturnType<typeof pendingTeamGuidanceRevisions>;
}

type GuidanceRow = ProjectReplicaRow & { project_id: string };
const ENTRY_COLUMNS = ["guidance_id", "project_id", "position", "revision", "active", "kind", "content", "content_hash", "source_refs_json",
  "created_by", "confirmation_summary", "reason", "created_at", "updated_by", "updated_at"] as const;
const REVISION_COLUMNS = ["revision_id", "guidance_id", "project_id", "revision", "kind", "content", "content_hash", "source_refs_json", "active",
  "changed_by", "change_kind", "confirmation_summary", "reason", "created_at"] as const;
/** What an entry keeps from its creation; the rest follows its revision. */
const ENTRY_FIXED = ["guidance_id", "project_id", "position", "created_by", "created_at"] as const;
const CHANGE_KINDS = ["created", "edited", "deactivated", "restored"];

const invalid = () => new ActionError("actions.input_invalid", "Invalid project guidance replica", { text_key: "common.error.invalid" });
const collision = () => new ActionError("actions.conflict", "Conflicting content for the same guidance revision", { text_key: "workbench.project-guidance.error.revision-conflict" });
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const positive = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 1;
const canonical = (value: unknown) => canonicalJsonText(value, "null");
interface GuidanceExtras {
  readonly envelope?: Record<string, unknown>;
  readonly entries?: Record<string, Record<string, unknown>>;
  readonly revisions?: Record<string, Record<string, unknown>>;
}
const nonEmpty = <T extends Record<string, unknown>>(value: T): T | undefined => Object.keys(value).length > 0 ? value : undefined;
function requiredFields<F extends string>(value: unknown, columns: readonly F[]): { fields: Record<F, unknown>; rest: Record<string, unknown> } {
  const { fields: known, rest } = splitFields(value, columns, () => { throw invalid(); });
  if (columns.some(column => !Object.hasOwn(known, column))) throw invalid();
  return { fields: known as Record<F, unknown>, rest };
}

function validContent(row: GuidanceRow): boolean {
  let refs: unknown;
  try { refs = JSON.parse(String(row.source_refs_json)); } catch { return false; }
  return (PROJECT_GUIDANCE_KINDS as readonly unknown[]).includes(row.kind) && text(row.content)
    && row.content_hash === createHash("sha256").update(row.content).digest("hex")
    && Array.isArray(refs) && refs.every(ref => typeof ref === "string") && [0, 1].includes(row.active as number)
    && typeof row.reason === "string" && typeof row.confirmation_summary === "string" && positive(row.revision);
}

function rows(
  input: unknown,
  projectId: string,
  columns: readonly string[],
  idOf: (row: GuidanceRow) => string,
  valid: (row: GuidanceRow) => boolean,
): { rows: GuidanceRow[]; extras: Record<string, Record<string, unknown>> } {
  if (!Array.isArray(input)) throw invalid();
  const extras: Record<string, Record<string, unknown>> = {};
  const parsed = input.map((value: unknown) => {
    const { fields: known, rest } = requiredFields(value, columns);
    if (known.project_id !== projectId
      || !Object.values(known).every(cell => cell === null || typeof cell === "string" || typeof cell === "number" && Number.isFinite(cell))) throw invalid();
    const row = known as GuidanceRow;
    if (!validContent(row) || !valid(row)) throw invalid();
    if (Object.keys(rest).length > 0) extras[idOf(row)] = rest;
    return row;
  });
  return { rows: parsed, extras };
}

/** Reads one project's guidance and merges another device's without rewriting a revision or stepping an entry back. */
export function projectGuidanceReplica(db: ReplicaDatabase, projectId: string, spaceId: string, authorize: () => void) {
  const key = JSON.stringify([projectId, PROJECT_GUIDANCE_JOURNAL, projectId]);
  const journalDb = namespacedReplicaDatabase(db, PROJECT_GUIDANCE_JOURNAL);
  const scoped = (input:string,value?:unknown) => {
    authorize();
    if(input!==key||value!=null&&(!isRecord(value)||value.space_id!==spaceId||value.project_id!==projectId))throw invalid();
  };
  const read = () => {
    const extras = readReplicaExtras(journalDb, key) as GuidanceExtras | undefined;
    const entries = (db.prepare("SELECT * FROM guidance_entries WHERE project_id=? ORDER BY position, guidance_id").all(projectId) as Record<string, unknown>[])
      .map(row => ({ ...extras?.entries?.[String(row.guidance_id)], ...row }));
    const revisions = (db.prepare("SELECT * FROM guidance_revisions WHERE project_id=? ORDER BY guidance_id, revision").all(projectId) as Record<string, unknown>[])
      .map(row => ({ ...extras?.revisions?.[String(row.revision_id)], ...row }));
    return {
      ...extras?.envelope,
      space_id: spaceId, project_id: projectId,
      entries,
      revisions,
    };
  };
  function mergeEntries(incoming: readonly GuidanceRow[]) {
    const current = db.prepare("SELECT * FROM guidance_entries WHERE guidance_id=?");
    const insert = db.prepare(`INSERT INTO guidance_entries (${ENTRY_COLUMNS.join(",")}) VALUES (${ENTRY_COLUMNS.map(() => "?").join(",")})`);
    const moving = ENTRY_COLUMNS.filter(column => !(ENTRY_FIXED as readonly string[]).includes(column));
    const update = db.prepare(`UPDATE guidance_entries SET ${moving.map(column => column + "=?").join(",")} WHERE project_id=? AND guidance_id=?`);
    for (const row of incoming) {
      const existing = current.get(row.guidance_id!);
      try {
        if (!existing) { insert.run(...ENTRY_COLUMNS.map(column => row[column]!)); continue; }
        if (ENTRY_FIXED.some(column => row[column] !== existing[column])) throw collision();
        if (row.revision === existing.revision && canonical(existing) !== canonical(row)) throw collision();
        if (Number(row.revision) > Number(existing.revision)) update.run(...moving.map(column => row[column]!), projectId, row.guidance_id!);
      } catch (error) { if (error instanceof ActionError) throw error; throw collision(); }
    }
  }
  function mergeRevisions(incoming: readonly GuidanceRow[]) {
    const current = db.prepare("SELECT * FROM guidance_revisions WHERE revision_id=?");
    const insert = db.prepare(`INSERT INTO guidance_revisions (${REVISION_COLUMNS.join(",")}) VALUES (${REVISION_COLUMNS.map(() => "?").join(",")})`);
    for (const row of incoming) {
      const existing = current.get(row.revision_id!);
      try {
        if (!existing) insert.run(...REVISION_COLUMNS.map(column => row[column]!));
        else if (canonical(existing) !== canonical(row)) throw collision();
      } catch (error) { if (error instanceof ActionError) throw error; throw collision(); }
    }
  }
  function apply(candidate: string, input: unknown, replace: boolean) {
    scoped(candidate);
    const { fields: envelope, rest: envelopeRest } = requiredFields(input, ["space_id", "project_id", "entries", "revisions"]);
    if (envelope.space_id !== spaceId || envelope.project_id !== projectId) throw invalid();
    const parsedEntries = rows(envelope.entries, projectId, ENTRY_COLUMNS, row => String(row.guidance_id), row => text(row.guidance_id) && Number.isSafeInteger(row.position)
      && text(row.created_by) && text(row.created_at) && text(row.updated_by) && text(row.updated_at));
    const parsedRevisions = rows(envelope.revisions, projectId, REVISION_COLUMNS, row => String(row.revision_id), row => text(row.revision_id) && text(row.guidance_id)
      && text(row.changed_by) && CHANGE_KINDS.includes(String(row.change_kind)) && text(row.created_at));
    const entries = parsedEntries.rows, revisions = parsedRevisions.rows;
    if (new Set(entries.map(row => row.guidance_id)).size !== entries.length
      || new Set(revisions.map(row => row.revision_id)).size !== revisions.length) throw invalid();
    if (replace) {
      // The journal has retained both compared branches in this transaction. Replacing the chosen copy
      // also replaces its revision history. The ordinary receive path still rejects revision collisions.
      db.prepare("DELETE FROM guidance_revisions WHERE project_id=?").run(projectId);
      db.prepare("DELETE FROM guidance_entries WHERE project_id=?").run(projectId);
    }
    mergeEntries(entries);
    mergeRevisions(revisions);
    const prior = replace ? undefined : readReplicaExtras(journalDb, key) as GuidanceExtras | undefined;
    const nextEnvelope = nonEmpty({ ...prior?.envelope, ...envelopeRest });
    const nextEntries = nonEmpty({ ...prior?.entries, ...parsedEntries.extras });
    const nextRevisions = nonEmpty({ ...prior?.revisions, ...parsedRevisions.extras });
    const nextExtras: GuidanceExtras | undefined = nextEnvelope || nextEntries || nextRevisions
      ? { ...(nextEnvelope ? { envelope: nextEnvelope } : {}), ...(nextEntries ? { entries: nextEntries } : {}), ...(nextRevisions ? { revisions: nextRevisions } : {}) }
      : undefined;
    writeReplicaExtras(journalDb, key, nextExtras as Record<string, unknown> | undefined);
    authorize();
  }
  return createSqliteReplica(journalDb, {
    authorize, authorizeKey: scoped, conflictState: createSyncConflictState, belongsToProject: (candidate, id) => candidate === key && id === projectId,
    read(candidate) {
      scoped(candidate);
      const facts = read();
      return facts.entries.length || facts.revisions.length ? facts : null;
    },
    apply: (candidate, input) => apply(candidate, input, false),
    replace: (candidate, input) => apply(candidate, input, true),
  });
}

import { createHash, randomUUID } from "node:crypto";
import {
  PROJECT_GUIDANCE_KINDS, projectGuidanceErrors as errors,
  type AddProjectGuidanceInput, type AddProjectGuidanceResult, type DecideProjectGuidanceProposalInput, type DecideProjectGuidanceProposalResult,
  type ProjectGuidanceEntryRecord, type ProjectGuidanceKind, type ProjectGuidanceProposalAction, type ProjectGuidanceProposalRecord,
  type ProjectGuidanceRevisionRecord, type ProjectGuidanceView, type ProposeProjectGuidanceInput, type ProposeProjectGuidanceResult,
  type UpdateProjectGuidanceInput, type UpdateProjectGuidanceResult, type WithdrawProjectGuidanceProposalInput,
} from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectReplicaRow } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { canonicalJsonText, createSyncConflictState, isRecord, sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import { createSqliteReplica, namespacedReplicaDatabase, readReplicaExtras, replicaMarkSql, replicaSchemaSql, seedReplicaStateSql, writeReplicaExtras, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";

import { nonEmpty, splitRequiredFields } from "./replication.js";
import { booleanInt, numeric, text, withTransaction, type ProjectsSqliteDatabase, type Row } from "./sqlite.js";

/*
 * A project's confirmed guidance (specs/plugin-equal-standing/contract-design.md §9) and its device-to-device replica collection.
 * Only the person writes an entry; AI proposals wait in `guidance_proposals` until accepted or dismissed (C-05).
 */

export const PROJECT_GUIDANCE_JOURNAL = "project_guidance";
export const PROJECT_GUIDANCE_TABLES = ["guidance_entries", "guidance_revisions", "guidance_proposals"] as const;
export const PROJECT_GUIDANCE_EVENT_PREFIX = "project.guidance_";
export const PROJECT_GUIDANCE_OBJECT_TYPE = "project_guidance";
export const PROJECT_GUIDANCE_RECEIPTS = { add: "add_project_guidance", update: "update_project_guidance", propose: "propose_project_guidance" } as const;

const replicaMark = (row: "NEW" | "OLD") => replicaMarkSql(`json_array(${row}.project_id,'project_guidance',${row}.project_id)`, undefined, PROJECT_GUIDANCE_JOURNAL);

export const PROJECT_GUIDANCE_SCHEMA_SQL = `
CREATE TABLE guidance_entries (
  guidance_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  kind TEXT NOT NULL CHECK (kind IN ('context', 'requirement', 'constraint', 'convention', 'workflow', 'quality_bar')),
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL,
  confirmation_summary TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX guidance_entries_project_idx ON guidance_entries(project_id, position, guidance_id);
CREATE TABLE guidance_revisions (
  revision_id TEXT PRIMARY KEY,
  guidance_id TEXT NOT NULL REFERENCES guidance_entries(guidance_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('context', 'requirement', 'constraint', 'convention', 'workflow', 'quality_bar')),
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  changed_by TEXT NOT NULL,
  change_kind TEXT NOT NULL CHECK (change_kind IN ('created', 'edited', 'deactivated', 'restored')),
  confirmation_summary TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(guidance_id, revision)
);
CREATE INDEX guidance_revisions_project_idx ON guidance_revisions(project_id, guidance_id, revision DESC);
CREATE TABLE guidance_proposals (
  proposal_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project_root(project_id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('add', 'edit', 'deactivate', 'restore')),
  guidance_id TEXT,
  kind TEXT CHECK (kind IS NULL OR kind IN ('context', 'requirement', 'constraint', 'convention', 'workflow', 'quality_bar')),
  content TEXT,
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  reason TEXT NOT NULL,
  proposed_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX guidance_proposals_project_idx ON guidance_proposals(project_id, created_at, proposal_id);
${replicaSchemaSql(PROJECT_GUIDANCE_JOURNAL)}
${seedReplicaStateSql(PROJECT_GUIDANCE_JOURNAL)}
CREATE TRIGGER project_guidance_entries_insert AFTER INSERT ON guidance_entries BEGIN ${replicaMark("NEW")} END;
CREATE TRIGGER project_guidance_entries_update AFTER UPDATE ON guidance_entries BEGIN ${replicaMark("NEW")} END;
CREATE TRIGGER project_guidance_revisions_insert AFTER INSERT ON guidance_revisions BEGIN ${replicaMark("NEW")} END;
CREATE TABLE IF NOT EXISTS team_guidance_drafts (
  change_seq INTEGER PRIMARY KEY REFERENCES project_guidance_replica_changes(seq) ON DELETE CASCADE,
  revision_id TEXT NOT NULL UNIQUE REFERENCES guidance_revisions(revision_id) ON DELETE CASCADE
);
`;

export interface ProjectGuidanceJournal {
  eventCursor(projectId: string): number;
  appendEvent(input: {
    eventId: string; projectId: string; actorId: string; type: string;
    objectType: string; objectId: string; reason: string; payload: unknown; at: string;
  }): number;
  getIdempotency(projectId: string, actorId: string, operation: string, key: string): { request_hash: string; outcome: unknown } | null;
  putIdempotency(input: { projectId: string; actorId: string; operation: string; key: string; requestHash: string; outcome: unknown; at: string }): void;
}

export interface ProjectGuidancePorts {
  readonly db: ProjectsSqliteDatabase;
  readonly journal: ProjectGuidanceJournal;
  requestHash(value: unknown): string;
  now?(): Date;
  trackTeamDrafts?: boolean;
}

interface GuidanceContext {
  readonly ports: ProjectGuidancePorts;
  readonly now: () => string;
}

const asWritten = (value: string) => value.trim();
const normalizeSourceRefs = (values: readonly string[] | undefined) => [...new Set((values ?? []).map(item => item.trim()).filter(Boolean))];
const isKind = (value: string): value is ProjectGuidanceKind => (PROJECT_GUIDANCE_KINDS as readonly string[]).includes(value);
export const projectGuidanceContentHash = (content: string) => createHash("sha256").update(content).digest("hex");
const writeNotes = (input: { reason?: string; confirmation_summary?: string }) => ({
  reason: input.reason?.trim() ?? "",
  confirmation_summary: input.confirmation_summary?.trim() ?? "",
});
const insertValuesSql = (table: string, columns: readonly string[]) =>
  `INSERT INTO ${table} (${columns.join(",")}) VALUES (${sqlPlaceholders(columns.length)})`;

function recordTeamGuidanceRevision(db: Pick<ProjectsSqliteDatabase, "prepare">, revisionId: string, projectId: string, actorId: string): void {
  if (actorId !== LOCAL_PERSON_ACTOR_ID) return;
  const key = JSON.stringify([projectId, PROJECT_GUIDANCE_JOURNAL, projectId]);
  const row = db.prepare("SELECT MAX(seq) AS seq FROM project_guidance_replica_changes WHERE key=?").get(key) as { seq: number | null };
  if (row.seq === null) throw new ActionError("sync.invalid_event", "Team guidance draft queue is missing", { kind: "internal", text_key: "common.error.internal" });
  db.prepare("INSERT INTO team_guidance_drafts(change_seq,revision_id) VALUES (?,?)").run(row.seq, revisionId);
}

/** A trusted retiring team Home reads only local guidance revisions still tied to its pending queue. */
export function pendingTeamGuidanceRevisions(db: Pick<ProjectsSqliteDatabase, "prepare">): readonly {
  project_id: string; guidance_id: string; revision: number; content: string; previous: string | null; reason: string;
}[] {
  return db.prepare(`SELECT r.project_id,r.guidance_id,r.revision,r.content,base.content AS previous,r.reason
    FROM team_guidance_drafts d JOIN project_guidance_replica_changes c ON c.seq=d.change_seq
    JOIN guidance_revisions r ON r.revision_id=d.revision_id AND c.key=json_array(r.project_id,'project_guidance',r.project_id)
    LEFT JOIN guidance_revisions base ON base.guidance_id=r.guidance_id AND base.project_id=r.project_id AND base.revision=r.revision-1
    WHERE r.changed_by=? ORDER BY d.change_seq`).all(LOCAL_PERSON_ACTOR_ID) as ReturnType<typeof pendingTeamGuidanceRevisions>;
}

/** One row's broken sources mark that row only: its text still reads, and the rest of the project's guidance with it. */
function sourcesOf(row: Row): Pick<ProjectGuidanceEntryRecord, "source_refs" | "sources_unreadable"> {
  try {
    const value: unknown = JSON.parse(text(row.source_refs_json));
    if (Array.isArray(value) && value.every(item => typeof item === "string")) return { source_refs: value };
  } catch { /* marked below */ }
  return { source_refs: [], sources_unreadable: true };
}

const entryOf = (row: Row): ProjectGuidanceEntryRecord => ({
  guidance_id: text(row.guidance_id), project_id: text(row.project_id), position: numeric(row.position), revision: numeric(row.revision),
  active: booleanInt(row.active), kind: text(row.kind) as ProjectGuidanceKind, content: text(row.content), content_hash: text(row.content_hash),
  ...sourcesOf(row), created_by: text(row.created_by), confirmation_summary: text(row.confirmation_summary),
  reason: text(row.reason), created_at: text(row.created_at), updated_by: text(row.updated_by), updated_at: text(row.updated_at),
});

const revisionOf = (row: Row): ProjectGuidanceRevisionRecord => ({
  revision_id: text(row.revision_id), guidance_id: text(row.guidance_id), project_id: text(row.project_id), revision: numeric(row.revision),
  kind: text(row.kind) as ProjectGuidanceKind, content: text(row.content), content_hash: text(row.content_hash),
  ...sourcesOf(row), active: booleanInt(row.active), changed_by: text(row.changed_by),
  change_kind: text(row.change_kind) as ProjectGuidanceRevisionRecord["change_kind"], confirmation_summary: text(row.confirmation_summary),
  reason: text(row.reason), created_at: text(row.created_at),
});

const proposalOf = (row: Row): ProjectGuidanceProposalRecord => ({
  proposal_id: text(row.proposal_id), project_id: text(row.project_id), action: text(row.action) as ProjectGuidanceProposalAction,
  guidance_id: row.guidance_id == null ? null : text(row.guidance_id), kind: row.kind == null ? null : text(row.kind) as ProjectGuidanceKind,
  content: row.content == null ? null : text(row.content), ...sourcesOf(row),
  reason: text(row.reason), proposed_by: text(row.proposed_by), created_at: text(row.created_at),
});

const selectProjectRows = <T>(db: ProjectsSqliteDatabase, table: string, orderBy: string, projectId: string, map: (row: Row) => T) =>
  (db.prepare(`SELECT * FROM ${table} WHERE project_id = ? ORDER BY ${orderBy}`).all(projectId) as Row[]).map(map);
const listEntries = (db: ProjectsSqliteDatabase, projectId: string) => selectProjectRows(db, "guidance_entries", "position, guidance_id", projectId, entryOf);
const listRevisions = (db: ProjectsSqliteDatabase, projectId: string) => selectProjectRows(db, "guidance_revisions", "created_at DESC, guidance_id, revision DESC", projectId, revisionOf);
const listProposals = (db: ProjectsSqliteDatabase, projectId: string) => selectProjectRows(db, "guidance_proposals", "created_at, proposal_id", projectId, proposalOf);

function guidanceEntry(entries: readonly ProjectGuidanceEntryRecord[], guidanceId: string): ProjectGuidanceEntryRecord {
  const entry = entries.find(item => item.guidance_id === guidanceId);
  if (!entry) throw errors.not_found("Project guidance entry not found", { key: "workbench.project-guidance.error.not-found" });
  return entry;
}

/** A proposal that would do nothing is refused when proposed, so it never waits for the person. The person's own write just succeeds. */
function assertProposalApplies(action: "edit" | "deactivate" | "restore", { active }: ProjectGuidanceEntryRecord): void {
  if (action === "deactivate" && !active) throw errors.already_inactive("Project guidance is already inactive", { key: "workbench.project-guidance.error.already-inactive" });
  if (action === "restore" && active) throw errors.already_active("Project guidance is already active", { key: "workbench.project-guidance.error.already-active" });
  if (action === "edit" && !active) throw errors.inactive("Cannot propose editing inactive project guidance", { key: "workbench.project-guidance.error.propose-restore" });
}

function runIdempotentWrite<T>(
  ctx: GuidanceContext,
  projectId: string,
  actorId: string,
  operation: string,
  key: string,
  requestPayload: unknown,
  execute: (at: string) => T,
): { outcome: T; replayed: boolean } {
  const { db, journal } = ctx.ports;
  const hash = ctx.ports.requestHash(requestPayload);
  return withTransaction(db, () => {
    const existing = journal.getIdempotency(projectId, actorId, operation, key);
    if (existing) {
      if (existing.request_hash !== hash) {
        throw errors.idempotency_key_reused("Project guidance idempotency key reused for a different request", { key: "common.error.invalid" });
      }
      return { outcome: existing.outcome as T, replayed: true };
    }
    if (!db.prepare("SELECT 1 FROM project_root WHERE project_id = ?").get(projectId)) {
      throw errors.not_found("Project not found", { key: "workbench.index.project-not-found" });
    }
    const at = ctx.now();
    const outcome = execute(at);
    journal.putIdempotency({ projectId, actorId, operation, key, requestHash: hash, outcome, at });
    return { outcome, replayed: false };
  });
}

function writeGuidanceRevision(
  ctx: GuidanceContext,
  projectId: string,
  actorId: string,
  entry: Omit<ProjectGuidanceRevisionRecord, "revision_id" | "project_id" | "changed_by" | "created_at" | "source_refs" | "sources_unreadable">,
  sourcesJson: string,
  at: string,
  eventType: string,
  payload: Record<string, unknown>,
) {
  const { db, journal, trackTeamDrafts } = ctx.ports;
  const revisionId = randomUUID();
  db.prepare(insertValuesSql("guidance_revisions", REVISION_COLUMNS))
    .run(revisionId, entry.guidance_id, projectId, entry.revision, entry.kind, entry.content, entry.content_hash, sourcesJson,
      entry.active ? 1 : 0, actorId, entry.change_kind, entry.confirmation_summary, entry.reason, at);
  if (trackTeamDrafts) recordTeamGuidanceRevision(db, revisionId, projectId, actorId);
  const cursor = journal.appendEvent({
    eventId: randomUUID(), projectId, actorId, type: eventType,
    objectType: PROJECT_GUIDANCE_OBJECT_TYPE, objectId: entry.guidance_id, reason: entry.reason, payload, at,
  });
  return { cursor, revisionId };
}

/** The entry as this write leaves it, or as it already was: `changed` says which. */
type WriteOutcome<Result> = Omit<Result, "replayed">;

/** Writes one entry's next state as a new revision; the same state again writes nothing. */
function changeGuidance(
  ctx: GuidanceContext, projectId: string, actorId: string, current: ProjectGuidanceEntryRecord, at: string,
  next: { kind: ProjectGuidanceKind; content: string; source_refs: string[] | null; active: boolean; reason: string; confirmation_summary: string },
): WriteOutcome<UpdateProjectGuidanceResult> {
  const { db, journal } = ctx.ports, { guidance_id } = current, { kind, content, active, reason, confirmation_summary } = next;
  const sourcesChanged = next.source_refs !== null && (current.sources_unreadable || JSON.stringify(next.source_refs) !== JSON.stringify(current.source_refs));
  const edited = kind !== current.kind || content !== current.content || sourcesChanged;
  const written = (cursor: number, changed: boolean) => ({
    entry: guidanceEntry(listEntries(db, projectId), guidance_id),
    revision: listRevisions(db, projectId).filter(row => row.guidance_id === guidance_id).reduce((latest, row) => row.revision > latest.revision ? row : latest),
    changed, observed_event_cursor: cursor,
  });
  if (!edited && active === current.active) return written(journal.eventCursor(projectId), false);
  const contentHash = projectGuidanceContentHash(content), revision = current.revision + 1;
  // Two devices may each have added the same rule before they met: stopping or restoring one of the two is still allowed.
  if ((kind !== current.kind || content !== current.content)
    && listEntries(db, projectId).some(entry => entry.guidance_id !== guidance_id && entry.kind === kind && entry.content_hash === contentHash)) {
    throw errors.duplicate("Duplicate project guidance in the same category", { key: "workbench.project-guidance.error.duplicate" });
  }
  // Sources this write does not replace stay exactly as stored, unreadable ones included: rewriting them as none would hide the damage.
  const sourcesJson = sourcesChanged ? JSON.stringify(next.source_refs)
    : text((db.prepare("SELECT source_refs_json FROM guidance_entries WHERE guidance_id = ? AND project_id = ?").get(guidance_id, projectId) as Row).source_refs_json);
  const change_kind = edited ? "edited" : active ? "restored" : "deactivated";
  db.prepare(`UPDATE guidance_entries SET revision = ?, active = ?, kind = ?, content = ?, content_hash = ?, source_refs_json = ?,
    confirmation_summary = ?, reason = ?, updated_by = ?, updated_at = ? WHERE guidance_id = ? AND project_id = ?`)
    .run(revision, active ? 1 : 0, kind, content, contentHash, sourcesJson, confirmation_summary, reason, actorId, at, guidance_id, projectId);
  const { cursor } = writeGuidanceRevision(ctx, projectId, actorId, { guidance_id, revision, kind, content, content_hash: contentHash, active, change_kind, confirmation_summary, reason },
    sourcesJson, at, `${PROJECT_GUIDANCE_EVENT_PREFIX}${change_kind}`,
    { revision, kind, content_hash: contentHash, active, source_refs: sourcesChanged ? next.source_refs : current.source_refs });
  return written(cursor, true);
}

function addGuidance(ctx: GuidanceContext, projectId: string, actorId: string, input: AddProjectGuidanceInput): AddProjectGuidanceResult {
  const { db, journal } = ctx.ports;
  const { reason, confirmation_summary } = writeNotes(input);
  const kind = String(input.kind).trim(), content = asWritten(input.content), sourceRefs = normalizeSourceRefs(input.source_refs);
  if (!isKind(kind)) throw errors.kind_invalid("Invalid project guidance kind", { key: "common.error.invalid" });
  if (!content) throw errors.invalid("Project guidance content is empty", { key: "workbench.project-guidance.error.content-required" });
  const contentHash = projectGuidanceContentHash(content);
  const { outcome, replayed } = runIdempotentWrite<WriteOutcome<AddProjectGuidanceResult>>(
    ctx, projectId, actorId, PROJECT_GUIDANCE_RECEIPTS.add, input.idempotency_key,
    { project_id: projectId, kind, content, source_refs: sourceRefs, reason, confirmation_summary },
    (at) => {
      const all = listEntries(db, projectId);
      // Two devices can add the same text independently. A disabled twin stays disabled while one is still active.
      const matches = all.filter(entry => entry.kind === kind && entry.content_hash === contentHash);
      const existing = matches.find(entry => entry.active) ?? matches[0];
      if (existing) {
        if (existing.active) return { entry: existing, created: false, changed: false, observed_event_cursor: journal.eventCursor(projectId) };
        const { entry, revision, changed, observed_event_cursor } = changeGuidance(ctx, projectId, actorId, existing, at,
          { kind, content, source_refs: null, active: true, reason, confirmation_summary });
        return { entry, revision_id: revision.revision_id, created: false, changed, observed_event_cursor };
      }
      const guidanceId = randomUUID(), position = all.reduce((max, entry) => Math.max(max, entry.position), 0) + 1, sourcesJson = JSON.stringify(sourceRefs);
      db.prepare(insertValuesSql("guidance_entries", ENTRY_COLUMNS))
        .run(guidanceId, projectId, position, 1, 1, kind, content, contentHash, sourcesJson, actorId, confirmation_summary, reason, at, actorId, at);
      const { cursor, revisionId } = writeGuidanceRevision(ctx, projectId, actorId, {
        guidance_id: guidanceId, revision: 1, kind, content, content_hash: contentHash,
        active: true, change_kind: "created", confirmation_summary, reason,
      }, sourcesJson, at, `${PROJECT_GUIDANCE_EVENT_PREFIX}added`, { kind, content_hash: contentHash, position, revision: 1, source_refs: sourceRefs });
      return { entry: guidanceEntry(listEntries(db, projectId), guidanceId), revision_id: revisionId, created: true, changed: true, observed_event_cursor: cursor };
    },
  );
  return { ...outcome, replayed };
}

/** Read both sides of the person's change under the same write lock that will append its undo. */
function beforeRevision(db: ProjectsSqliteDatabase, current: ProjectGuidanceEntryRecord, actorId: string, revisionId: string) {
  const [latest, previous] = db.prepare(`SELECT * FROM guidance_revisions WHERE project_id = ? AND guidance_id = ?
    AND revision BETWEEN ? AND ? ORDER BY revision DESC`).all(current.project_id, current.guidance_id, current.revision - 1, current.revision) as Row[];
  const unavailable = () => errors.undo_unavailable("Cannot read the previous guidance state", { key: "workbench.project-guidance.error.undo-unavailable" });
  if (!latest || latest.revision !== current.revision) throw unavailable();
  if (latest.revision_id !== revisionId || latest.changed_by !== actorId) {
    throw errors.undo_changed("This guidance revision is no longer the person's current change", { key: "workbench.project-guidance.error.undo-changed" });
  }
  if (current.revision === 1) return { kind: current.kind, content: current.content, source_refs: null, active: false };
  if (!previous) throw unavailable();
  const before = revisionOf(previous);
  // A write that left unreadable sources untouched can still be undone without replacing them with an empty list.
  const sameSources = previous.source_refs_json === latest.source_refs_json;
  if (!sameSources && before.sources_unreadable) throw unavailable();
  return { kind: before.kind, content: before.content, source_refs: sameSources ? null : before.source_refs, active: before.active };
}

function updateGuidance(ctx: GuidanceContext, projectId: string, actorId: string, input: UpdateProjectGuidanceInput): UpdateProjectGuidanceResult {
  const { db } = ctx.ports;
  const { reason, confirmation_summary } = writeNotes(input);
  const action = String(input.action).trim() as UpdateProjectGuidanceInput["action"];
  const kind = input.kind == null ? null : String(input.kind).trim();
  const content = input.content == null ? null : asWritten(input.content);
  const sourceRefs = input.source_refs == null ? null : normalizeSourceRefs(input.source_refs);
  if (!(["edit", "deactivate", "restore", "undo"] as const).includes(action)) throw errors.action_invalid("Invalid project guidance action", { key: "common.error.invalid" });
  if (action === "undo" && !input.undo_revision_id) throw errors.invalid("Missing guidance revision to undo", { key: "common.error.invalid" });
  const guidanceId = input.guidance_id.trim();
  if (!guidanceId) throw errors.invalid("Missing project guidance ID", { key: "common.error.invalid" });
  if (action === "edit") {
    if (kind == null || !isKind(kind)) throw errors.kind_invalid("Invalid project guidance kind", { key: "common.error.invalid" });
    if (!content) throw errors.invalid("Project guidance content is empty", { key: "workbench.project-guidance.error.content-required" });
  }
  const { outcome, replayed } = runIdempotentWrite<WriteOutcome<UpdateProjectGuidanceResult>>(
    ctx, projectId, actorId, PROJECT_GUIDANCE_RECEIPTS.update, input.idempotency_key,
    { project_id: projectId, guidance_id: guidanceId, action, kind, content, source_refs: sourceRefs, reason, confirmation_summary,
      ...(action === "undo" && { undo_revision_id: input.undo_revision_id }) },
    (at) => {
      const current = guidanceEntry(listEntries(db, projectId), guidanceId), notes = { reason, confirmation_summary };
      if (action === "undo") {
        const before = beforeRevision(db, current, actorId, input.undo_revision_id!);
        return changeGuidance(ctx, projectId, actorId, current, at, { ...notes, ...before });
      }
      return changeGuidance(ctx, projectId, actorId, current, at, action === "edit"
        ? { ...notes, kind: kind as ProjectGuidanceKind, content: content!, source_refs: sourceRefs, active: true }
        : { ...notes, kind: current.kind, content: current.content, source_refs: null, active: action === "restore" });
    },
  );
  return { ...outcome, replayed };
}

function proposeGuidance(ctx: GuidanceContext, projectId: string, actorId: string, input: ProposeProjectGuidanceInput): ProposeProjectGuidanceResult {
  const { db } = ctx.ports;
  const action = String(input.action).trim() as ProjectGuidanceProposalAction;
  if (!(["add", "edit", "deactivate", "restore"] as const).includes(action)) throw errors.action_invalid("Invalid project guidance action", { key: "common.error.invalid" });
  const writes = action === "add" || action === "edit";
  const kind = writes ? String(input.kind ?? "").trim() : null;
  const content = writes ? asWritten(String(input.content ?? "")) : null;
  const guidanceId = action === "add" ? null : String(input.guidance_id ?? "").trim();
  const sourceRefs = normalizeSourceRefs(input.source_refs), reason = input.reason?.trim() ?? "";
  if (kind !== null && !isKind(kind)) throw errors.kind_invalid("Invalid project guidance kind", { key: "common.error.invalid" });
  if (content !== null && !content) throw errors.invalid("Project guidance content is empty", { key: "workbench.project-guidance.error.content-required" });
  if (guidanceId === "") throw errors.invalid("Missing project guidance ID", { key: "common.error.invalid" });
  const { outcome, replayed } = runIdempotentWrite<ProjectGuidanceProposalRecord>(
    ctx, projectId, actorId, PROJECT_GUIDANCE_RECEIPTS.propose, input.idempotency_key,
    { project_id: projectId, action, guidance_id: guidanceId, kind, content, source_refs: sourceRefs, reason },
    (at) => {
      if (guidanceId !== null && action !== "add") {
        assertProposalApplies(action, guidanceEntry(listEntries(db, projectId), guidanceId));
      }
      const proposal: ProjectGuidanceProposalRecord = {
        proposal_id: randomUUID(), project_id: projectId, action, guidance_id: guidanceId,
        kind: kind as ProjectGuidanceKind | null, content, source_refs: sourceRefs, reason, proposed_by: actorId, created_at: at,
      };
      db.prepare(`INSERT INTO guidance_proposals (proposal_id, project_id, action, guidance_id, kind, content, source_refs_json, reason, proposed_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(proposal.proposal_id, projectId, action, guidanceId, kind, content, JSON.stringify(sourceRefs), reason, actorId, at);
      return proposal;
    },
  );
  return { proposal: outcome, replayed };
}

function decideGuidance(ctx: GuidanceContext, projectId: string, actorId: string, input: DecideProjectGuidanceProposalInput): DecideProjectGuidanceProposalResult {
  const { db } = ctx.ports, proposalId = String(input.proposal_id ?? "").trim();
  return withTransaction(db, (): DecideProjectGuidanceProposalResult => {
    const row = db.prepare("SELECT * FROM guidance_proposals WHERE proposal_id = ? AND project_id = ?").get(proposalId, projectId) as Row | undefined;
    if (!row) throw errors.proposal_not_found("Guidance proposal is missing or already resolved", { key: "workbench.project-guidance.error.proposal-not-found" });
    const proposal = proposalOf(row);
    const drop = () => db.prepare("DELETE FROM guidance_proposals WHERE proposal_id = ? AND project_id = ?").run(proposalId, projectId);
    if (input.decision === "dismiss") { drop(); return { decision: "dismiss", entry: null, applied: null }; }
    if (input.decision !== "accept") throw errors.action_invalid("Invalid project guidance proposal decision", { key: "common.error.invalid" });
    const key = `guidance-proposal:${proposalId}`, reason = proposal.reason;
    // Sources that cannot be read back are not passed on: an edit then keeps the entry's own.
    const sources = proposal.sources_unreadable ? {} : { source_refs: proposal.source_refs };
    const result = proposal.action === "add"
      ? addGuidance(ctx, projectId, actorId, { kind: proposal.kind!, content: proposal.content!, ...sources, reason, idempotency_key: key })
      : updateGuidance(ctx, projectId, actorId, {
        guidance_id: proposal.guidance_id!, action: proposal.action, reason, idempotency_key: key,
        ...(proposal.action === "edit" ? { kind: proposal.kind!, content: proposal.content!, ...sources } : {}),
      });
    drop();
    const { entry, changed } = result;
    const revisionId = "revision" in result ? result.revision.revision_id : result.revision_id;
    return { decision: "accept", entry, applied: changed ? proposal.action : null, ...(changed && { revision_id: revisionId }) };
  });
}

/** Reads and writes one project library's guidance. Every write is one immediate transaction with its receipt and journal event. */
export function createProjectGuidance(ports: ProjectGuidancePorts) {
  const ctx: GuidanceContext = { ports, now: () => (ports.now?.() ?? new Date()).toISOString() };
  return {
    read(projectId: string): ProjectGuidanceView {
      const all = listEntries(ports.db, projectId);
      return {
        entries: all.filter(entry => entry.active), inactive_entries: all.filter(entry => !entry.active),
        revisions: listRevisions(ports.db, projectId), proposals: listProposals(ports.db, projectId),
      };
    },
    add: (projectId: string, actorId: string, input: AddProjectGuidanceInput) => addGuidance(ctx, projectId, actorId, input),
    update: (projectId: string, actorId: string, input: UpdateProjectGuidanceInput) => updateGuidance(ctx, projectId, actorId, input),
    propose: (projectId: string, actorId: string, input: ProposeProjectGuidanceInput) => proposeGuidance(ctx, projectId, actorId, input),
    withdraw: (projectId: string, actorId: string, input: WithdrawProjectGuidanceProposalInput): { withdrawn: boolean } => ({
      withdrawn: Number(ports.db.prepare("DELETE FROM guidance_proposals WHERE proposal_id = ? AND project_id = ? AND proposed_by = ?")
        .run(String(input.proposal_id ?? "").trim(), projectId, actorId).changes) > 0,
    }),
    decide: (projectId: string, actorId: string, input: DecideProjectGuidanceProposalInput) => decideGuidance(ctx, projectId, actorId, input),
  };
}

export type ProjectGuidance = ReturnType<typeof createProjectGuidance>;

// --- Device-to-device guidance replica ---

type GuidanceRow = ProjectReplicaRow & { project_id: string };
const ENTRY_COLUMNS = ["guidance_id", "project_id", "position", "revision", "active", "kind", "content", "content_hash", "source_refs_json",
  "created_by", "confirmation_summary", "reason", "created_at", "updated_by", "updated_at"] as const;
const REVISION_COLUMNS = ["revision_id", "guidance_id", "project_id", "revision", "kind", "content", "content_hash", "source_refs_json", "active",
  "changed_by", "change_kind", "confirmation_summary", "reason", "created_at"] as const;
const ENTRY_FIXED = ["guidance_id", "project_id", "position", "created_by", "created_at"] as const;
const CHANGE_KINDS = ["created", "edited", "deactivated", "restored"];

const invalidReplica = () => new ActionError("actions.input_invalid", "Invalid project guidance replica", { text_key: "common.error.invalid" });
const revisionCollision = () => new ActionError("actions.conflict", "Conflicting content for the same guidance revision", { text_key: "workbench.project-guidance.error.revision-conflict" });
const nonEmptyText = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const positiveInt = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 1;
const canonical = (value: unknown) => canonicalJsonText(value, "null");

interface GuidanceExtras {
  readonly envelope?: Record<string, unknown>;
  readonly entries?: Record<string, Record<string, unknown>>;
  readonly revisions?: Record<string, Record<string, unknown>>;
}

function withCollisionGuard(run: () => void): void {
  try { run(); } catch (error) { throw error instanceof ActionError ? error : revisionCollision(); }
}

function validReplicaContent(row: GuidanceRow): boolean {
  let refs: unknown;
  try { refs = JSON.parse(String(row.source_refs_json)); } catch { return false; }
  return (PROJECT_GUIDANCE_KINDS as readonly unknown[]).includes(row.kind) && nonEmptyText(row.content)
    && row.content_hash === projectGuidanceContentHash(row.content) && Array.isArray(refs) && refs.every(ref => typeof ref === "string")
    && [0, 1].includes(row.active as number) && typeof row.reason === "string" && typeof row.confirmation_summary === "string" && positiveInt(row.revision);
}

function parseReplicaRows(
  input: unknown, projectId: string, columns: readonly string[], idOf: (row: GuidanceRow) => string, valid: (row: GuidanceRow) => boolean,
): { rows: GuidanceRow[]; extras: Record<string, Record<string, unknown>> } {
  if (!Array.isArray(input)) throw invalidReplica();
  const extras: Record<string, Record<string, unknown>> = {};
  const parsed = input.map((value: unknown) => {
    const { fields: known, rest } = splitRequiredFields(value, columns, invalidReplica);
    if (known.project_id !== projectId || !Object.values(known).every(cell => cell === null || typeof cell === "string" || (typeof cell === "number" && Number.isFinite(cell)))) throw invalidReplica();
    const row = known as GuidanceRow;
    if (!validReplicaContent(row) || !valid(row)) throw invalidReplica();
    if (Object.keys(rest).length > 0) extras[idOf(row)] = rest;
    return row;
  });
  return { rows: parsed, extras };
}

// A sync value carries the entire project's history. Check it before a merge or replacement:
// a missing revision cannot be reconstructed from a different device's local copy.
function requireCompleteHistory(entries: readonly GuidanceRow[], revisions: readonly GuidanceRow[]): void {
  const byId = new Map(entries.map(entry => [entry.guidance_id, { entry, seen: new Set<number>() }]));
  for (const revision of revisions) {
    const rule = byId.get(revision.guidance_id);
    const number = Number(revision.revision);
    if (!rule || rule.seen.has(number) || number > Number(rule.entry.revision)) throw invalidReplica();
    rule.seen.add(number);
    const { entry } = rule;
    if (number === 1 && (entry.created_by !== revision.changed_by || entry.created_at !== revision.created_at)) throw invalidReplica();
    if (number !== entry.revision) continue;
    if (entry.updated_by !== revision.changed_by || entry.updated_at !== revision.created_at
      || entry.content !== revision.content || entry.kind !== revision.kind || entry.active !== revision.active
      || entry.source_refs_json !== revision.source_refs_json || entry.reason !== revision.reason
      || entry.confirmation_summary !== revision.confirmation_summary) throw invalidReplica();
  }
  // Positive, distinct numbers bounded by the final revision cover 1..N exactly when there are N of them.
  for (const { entry, seen } of byId.values()) if (entry.revision !== seen.size) throw invalidReplica();
}

/**
 * Reads one project's guidance and merges another device's without rewriting a revision or stepping an entry back. Rules each device added
 * by itself all stay, even at one position or with the same words; only one rule changed on both devices is a conflict.
 */
export function projectGuidanceReplica(db: ReplicaDatabase, projectId: string, spaceId: string, authorize: () => void) {
  const key = JSON.stringify([projectId, PROJECT_GUIDANCE_JOURNAL, projectId]);
  const journalDb = namespacedReplicaDatabase(db, PROJECT_GUIDANCE_JOURNAL);
  const scoped = (input: string, value?: unknown) => {
    authorize();
    if (input !== key || (value != null && (!isRecord(value) || value.space_id !== spaceId || value.project_id !== projectId))) throw invalidReplica();
  };
  const read = () => {
    const extras = readReplicaExtras(journalDb, key) as GuidanceExtras | undefined;
    const entries = (db.prepare("SELECT * FROM guidance_entries WHERE project_id=? ORDER BY position, guidance_id").all(projectId) as Record<string, unknown>[])
      .map(row => ({ ...extras?.entries?.[String(row.guidance_id)], ...row }));
    const revisions = (db.prepare("SELECT * FROM guidance_revisions WHERE project_id=? ORDER BY guidance_id, revision").all(projectId) as Record<string, unknown>[])
      .map(row => ({ ...extras?.revisions?.[String(row.revision_id)], ...row }));
    return { ...extras?.envelope, space_id: spaceId, project_id: projectId, entries, revisions };
  };
  function mergeEntries(incoming: readonly GuidanceRow[]) {
    const current = db.prepare("SELECT * FROM guidance_entries WHERE guidance_id=?");
    const insert = db.prepare(insertValuesSql("guidance_entries", ENTRY_COLUMNS));
    const moving = ENTRY_COLUMNS.filter(column => !(ENTRY_FIXED as readonly string[]).includes(column));
    const update = db.prepare(`UPDATE guidance_entries SET ${moving.map(column => `${column}=?`).join(",")} WHERE project_id=? AND guidance_id=?`);
    for (const row of incoming) {
      const existing = current.get(row.guidance_id!);
      withCollisionGuard(() => {
        if (!existing) { insert.run(...ENTRY_COLUMNS.map(column => row[column]!)); return; }
        if (ENTRY_FIXED.some(column => row[column] !== existing[column])) throw revisionCollision();
        if (row.revision === existing.revision && canonical(existing) !== canonical(row)) throw revisionCollision();
        if (Number(row.revision) > Number(existing.revision)) update.run(...moving.map(column => row[column]!), projectId, row.guidance_id!);
      });
    }
  }
  function mergeRevisions(incoming: readonly GuidanceRow[]) {
    const current = db.prepare("SELECT * FROM guidance_revisions WHERE revision_id=?");
    const insert = db.prepare(insertValuesSql("guidance_revisions", REVISION_COLUMNS));
    for (const row of incoming) {
      const existing = current.get(row.revision_id!);
      withCollisionGuard(() => {
        if (!existing) insert.run(...REVISION_COLUMNS.map(column => row[column]!));
        else if (canonical(existing) !== canonical(row)) throw revisionCollision();
      });
    }
  }
  function apply(candidate: string, input: unknown, replace: boolean) {
    scoped(candidate);
    const { fields: envelope, rest: envelopeRest } = splitRequiredFields(input, ["space_id", "project_id", "entries", "revisions"] as const, invalidReplica);
    if (envelope.space_id !== spaceId || envelope.project_id !== projectId) throw invalidReplica();
    const parsedEntries = parseReplicaRows(envelope.entries, projectId, ENTRY_COLUMNS, row => String(row.guidance_id), row =>
      nonEmptyText(row.guidance_id) && Number.isSafeInteger(row.position) && nonEmptyText(row.created_by) && nonEmptyText(row.created_at) && nonEmptyText(row.updated_by) && nonEmptyText(row.updated_at));
    const parsedRevisions = parseReplicaRows(envelope.revisions, projectId, REVISION_COLUMNS, row => String(row.revision_id), row =>
      nonEmptyText(row.revision_id) && nonEmptyText(row.guidance_id) && nonEmptyText(row.changed_by) && CHANGE_KINDS.includes(String(row.change_kind)) && nonEmptyText(row.created_at));
    if (new Set(parsedEntries.rows.map(row => row.guidance_id)).size !== parsedEntries.rows.length
      || new Set(parsedRevisions.rows.map(row => row.revision_id)).size !== parsedRevisions.rows.length) throw invalidReplica();
    requireCompleteHistory(parsedEntries.rows, parsedRevisions.rows);
    if (replace) {
      db.prepare("DELETE FROM guidance_revisions WHERE project_id=?").run(projectId);
      db.prepare("DELETE FROM guidance_entries WHERE project_id=?").run(projectId);
    }
    mergeEntries(parsedEntries.rows);
    mergeRevisions(parsedRevisions.rows);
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
    authorize, authorizeKey: scoped, conflictState: createSyncConflictState, mergesConcurrent: true,
    belongsToProject: (candidate, id) => candidate === key && id === projectId,
    read(candidate) { scoped(candidate); const facts = read(); return facts.entries.length || facts.revisions.length ? facts : null; },
    apply: (candidate, input) => apply(candidate, input, false),
    replace: (candidate, input) => apply(candidate, input, true),
  });
}

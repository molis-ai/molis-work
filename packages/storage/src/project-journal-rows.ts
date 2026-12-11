import type { ReplicaDatabase } from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import type { ProjectReplicaRow } from '@molis-ai/molis-work-contracts/platform/sync-transport';

/**
 * The project journal's own read and replace port for sync (110-2 ⑥): storage creates `events` and `idempotency_records`, so the
 * sync engine copies a project's journal families through these functions instead of writing the tables itself. Callers pass the
 * exact event-type patterns (`LIKE`) and receipt operations the business owners declared; nothing else is read or replaced.
 */
export const PROJECT_JOURNAL_EVENT_COLUMNS = ['event_id', 'project_id', 'actor_id', 'type', 'object_type', 'object_id', 'reason', 'payload_json', 'at'] as const;
export const PROJECT_JOURNAL_RECEIPT_COLUMNS = ['project_id', 'actor_id', 'operation', 'idempotency_key', 'request_hash', 'outcome_json', 'created_at'] as const;

export interface ProjectJournalFamilies { readonly types: readonly string[]; readonly operations: readonly string[] }

const typeCondition = (types: readonly string[]) => types.length ? types.map(() => 'type LIKE ?').join(' OR ') : '0';
const operationCondition = (operations: readonly string[]) => `operation IN (${operations.map(() => '?').join(',')})`;

/** The project's journal events of the given families, with their local `seq`, in order. */
export function readProjectJournalEvents(db: ReplicaDatabase, projectId: string, types: readonly string[]): Record<string, unknown>[] {
  return db.prepare(`SELECT seq,${PROJECT_JOURNAL_EVENT_COLUMNS.join(',')} FROM events WHERE project_id=? AND (${typeCondition(types)}) ORDER BY seq`).all(projectId, ...types);
}

/** The project's idempotency receipts for the given operations. */
export function readProjectJournalReceipts(db: ReplicaDatabase, projectId: string, operations: readonly string[]): Record<string, unknown>[] {
  return db.prepare(`SELECT ${PROJECT_JOURNAL_RECEIPT_COLUMNS.join(',')} FROM idempotency_records WHERE project_id=? AND ${operationCondition(operations)} ORDER BY actor_id,operation,idempotency_key`).all(projectId, ...operations);
}

/** Which project and type an event id already belongs to on this device, if any. */
export function projectJournalEventOwner(db: ReplicaDatabase, eventId: string): { readonly project_id: unknown; readonly type: unknown } | undefined {
  const row = db.prepare('SELECT project_id,type FROM events WHERE event_id=?').get(eventId);
  return row && { project_id: row.project_id, type: row.type };
}

/** Removes the project's events and receipts of the given families before a copy is applied. */
export function clearProjectJournalFamilies(db: ReplicaDatabase, projectId: string, families: ProjectJournalFamilies): void {
  db.prepare(`DELETE FROM events WHERE project_id=? AND (${typeCondition(families.types)})`).run(projectId, ...families.types);
  db.prepare(`DELETE FROM idempotency_records WHERE project_id=? AND ${operationCondition(families.operations)}`).run(projectId, ...families.operations);
}

/** Appends one copied event and returns the fresh local `seq` it was given. */
export function insertProjectJournalEvent(db: ReplicaDatabase, row: ProjectReplicaRow): number {
  db.prepare(`INSERT INTO events (${PROJECT_JOURNAL_EVENT_COLUMNS.join(',')}) VALUES (${PROJECT_JOURNAL_EVENT_COLUMNS.map(() => '?').join(',')})`).run(...PROJECT_JOURNAL_EVENT_COLUMNS.map(c => row[c]));
  return Number(db.prepare('SELECT seq FROM events WHERE event_id=?').get(String(row.event_id))!.seq);
}

/** Rewrites a copied event's payload once its sequence references are mapped to this device. */
export function setProjectJournalEventPayload(db: ReplicaDatabase, eventId: string, payloadJson: string): void {
  db.prepare('UPDATE events SET payload_json=? WHERE event_id=?').run(payloadJson, eventId);
}

/** Inserts one copied idempotency receipt. */
export function insertProjectJournalReceipt(db: ReplicaDatabase, row: ProjectReplicaRow): void {
  db.prepare(`INSERT INTO idempotency_records (${PROJECT_JOURNAL_RECEIPT_COLUMNS.join(',')}) VALUES (${PROJECT_JOURNAL_RECEIPT_COLUMNS.map(() => '?').join(',')})`).run(...PROJECT_JOURNAL_RECEIPT_COLUMNS.map(c => row[c]));
}

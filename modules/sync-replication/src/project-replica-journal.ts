import { readFields } from '@molis-ai/molis-work-plugin-sdk';
import { installReplicaTrigger } from './replica-triggers.js';
import { replicaError } from './project-replica-errors.js';
import type { ProjectReplicaDefinition, ProjectReplicaRow } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import type { ReplicaDatabase } from '@molis-ai/molis-work-sync-journal';
import { mapReplicaSequences } from './replica-sequences.js';
import { PROJECT_JOURNAL_EVENT_COLUMNS as eventColumns, PROJECT_JOURNAL_RECEIPT_COLUMNS as receiptColumns, clearProjectJournalFamilies, insertProjectJournalEvent, insertProjectJournalReceipt, projectJournalEventOwner, readProjectJournalEvents, readProjectJournalReceipts, setProjectJournalEventPayload } from '@molis-ai/molis-work-storage';


/** Pure current-format check before a Host creates a missing project. Target identity checks still run on apply. */
export function validateProjectReplicaJournal(value: unknown, projectId: string, definitions: readonly ProjectReplicaDefinition[]): { events: ProjectReplicaRow[]; receipts: ProjectReplicaRow[] } {
  const wire = readFields(value, ['events', 'receipts'], invalid);
  const types = definitions.flatMap(d => d.journalTypes), operations = definitions.flatMap(d => d.receiptOperations);
  const events = parseList(wire.events, eventColumns, projectId), receipts = parseList(wire.receipts, receiptColumns, projectId);
  const seen = new Set<string>();
  for (const row of events) {
    if (!types.some(pattern => like(String(row.type), pattern))) invalid();
    const id = String(row.event_id);
    if (seen.has(id)) invalid(); seen.add(id);
  }
  const receiptsSeen = new Set<string>();
  for (const row of receipts) {
    if (!operations.includes(String(row.operation))) invalid();
    const key = JSON.stringify([row.actor_id, row.operation, row.idempotency_key]);
    if (receiptsSeen.has(key)) invalid(); receiptsSeen.add(key);
  }
  return { events, receipts };
}

/** Storage owns Journal and receipts. The business owners supply exact families and operations. */
export function createProjectReplicaJournal(db: ReplicaDatabase, projectId: string, definitions: readonly ProjectReplicaDefinition[]) {
  const types = definitions.flatMap(d => d.journalTypes), operations = definitions.flatMap(d => d.receiptOperations);
  const fields = [...new Set(definitions.flatMap(d => d.sequenceFields))];
  const source = (): ProjectReplicaRow[] => readProjectJournalEvents(db, projectId, types).map(portableJournalRow);
  const read = () => {
    const events = source();
    const encode = (value: unknown): string => {
      if (!Number.isSafeInteger(value) || Number(value) < 0) throw replicaError('replica_sequence_invalid');
      const anchor = [...events].reverse().find(row => Number(row.seq) <= Number(value));
      return anchor ? `@event:${anchor.event_id}` : '@start';
    };
    const rows = events.map(({ seq: _seq, ...row }) => row);
    const receipts = readProjectJournalReceipts(db, projectId, operations);
    return { value: mapReplicaSequences({ events: rows, receipts }, fields, encode), encode };
  };
  const validate = (value: unknown): { events: ProjectReplicaRow[]; receipts: ProjectReplicaRow[] } => {
    const { events, receipts } = validateProjectReplicaJournal(value, projectId, definitions);
    for (const row of events) {
      const id = String(row.event_id);
      const existing = projectJournalEventOwner(db, id);
      if (existing && (existing.project_id !== projectId || !types.some(pattern => like(String(existing.type), pattern)))) invalid();
    }
    return { events, receipts };
  };
  return {
    read, validate,
    installJournal(mark: (expression: string) => string) {
      const kind=definitions[0]?.assetKind;
      if(!kind||!/^[a-z][a-z0-9_]*$/.test(kind)||definitions.some(d=>d.assetKind!==kind))invalid();
      if(!types.length)return;
      const name = kind+'_journal_sync';

      for (const pattern of types) if (!VALID_JOURNAL_PATTERN.test(pattern)) invalid();
      const filter = types.map(pattern => `NEW.type LIKE '${pattern}'`).join(' OR ');
      installReplicaTrigger(db, name, `CREATE TRIGGER ${name} AFTER INSERT ON events WHEN NEW.type<>'board.created' AND (${filter}) BEGIN ${mark(`json_array(NEW.project_id,'${kind}',NEW.project_id)`)} END`);
    },
    apply(value: unknown) {
      const { events, receipts } = validate(value);
      clearProjectJournalFamilies(db, projectId, { types, operations });
      const ids = new Map<string, number>();
      // Fresh target sequences preserve source order even when old copies had interleaved local histories.
      for (const row of events) {
        ids.set(String(row.event_id), insertProjectJournalEvent(db, row));
      }
      const decode = (value: unknown): number => {
        if (value === '@start') return 0;
        if (typeof value !== 'string' || !value.startsWith('@event:') || !ids.has(value.slice(7))) throw replicaError('replica_sequence_missing');
        return ids.get(value.slice(7))!;
      };
      for (const row of events) {
        const decoded = mapReplicaSequences(row, fields, decode) as ProjectReplicaRow;
        setProjectJournalEventPayload(db, String(row.event_id), String(decoded.payload_json));
      }
      for (const row of receipts) {
        const decoded = mapReplicaSequences(row, fields, decode) as ProjectReplicaRow;
        insertProjectJournalReceipt(db, decoded);
      }
      return decode;
    },
  };
}

function parseList(value: unknown, columns: readonly string[], projectId: string): ProjectReplicaRow[] {
  if (!Array.isArray(value) || value.length > 10000) invalid();
  return value.map(input => {
    const row = readFields(input, columns, invalid);
    if (row.project_id !== projectId || Object.values(row).some(v => typeof v !== 'string') || columns.some(c => c !== 'reason' && !row[c])) invalid();
    for (const column of columns.filter(c => c.endsWith('_json'))) JSON.parse(String(row[column]));
    return row as ProjectReplicaRow;
  });
}
const VALID_JOURNAL_PATTERN = /^(?:[0-9a-f-]+:)?[a-z][a-z0-9_.]*%?$/u;
function like(value: string, pattern: string): boolean {
  if (!VALID_JOURNAL_PATTERN.test(pattern)) return false;
  return pattern.endsWith('%') ? value.startsWith(pattern.slice(0, -1)) : value === pattern;
}
function invalid(): never { throw replicaError('replica_journal_invalid'); }
function portableJournalRow(row:Record<string,unknown>):ProjectReplicaRow {
 if(Object.values(row).some(value=>value!==null&&typeof value!=='string'&&typeof value!=='number'))invalid();
 return row as ProjectReplicaRow;
}

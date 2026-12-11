import { randomUUID } from 'node:crypto';
import type { SyncEvent, SyncMutation } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { compareCodeUnits } from './json-value.js';
import { ACTION_ERROR_CODE } from '@molis-ai/molis-work-contracts/platform/actions';
import { syncError } from './sync-errors.js';

export interface DocumentConflict { event: SyncEvent; reason: string; waiting: boolean }
export interface DocumentRecovery { id: string; key: string; choice: string; local: unknown; remote: unknown }
export interface DocumentState<T> {
  version: 1; spaceId: string; device: string; seq: number; cursor: number; data: T;
  changes: { key: string; seq: number }[];
  heads: { key: string; revision: number }[];
  outbox: { through: number; operation: SyncMutation }[];
  conflicts: DocumentConflict[];
  history: DocumentRecovery[];
}
/**
 * Refuses what is not complete JSON while it sorts, reading each field once. Not `canonicalJsonText`: a document can hold
 * integer-shaped keys, and the conflict state digests this text, so its order stays what these bytes have always been.
 */
export function canonicalDocumentValue(value: unknown): string {
  const ancestors = new Set<object>(); let count = 0;
  const sort = (input: unknown, depth = 0): unknown => {
    if (++count > 1000000 || depth > 100) throw syncError('limit', 'sync.structure_limit');
    if (input === null || typeof input === 'string' || typeof input === 'boolean') return input;
    if (typeof input === 'number' && Number.isFinite(input)) return input;
    if (!input || typeof input !== 'object' || ancestors.has(input)
      || (!Array.isArray(input) && ![Object.prototype, null].includes(Object.getPrototypeOf(input)))) throw syncError('invalid', 'sync.json_value_invalid');
    ancestors.add(input);
    const result: unknown = Array.isArray(input) ? Array.from(input, item => sort(item, depth + 1))
      : Object.fromEntries(Object.entries(input).sort(([a], [b]) => compareCodeUnits(a, b)).map(([key, item]) => [key, sort(item, depth + 1)]));
    ancestors.delete(input); return result;
  };
  // No byte cap of the SDK's own: what an upload may carry is the account's quota, which the service answers. Only a value the runtime
  // cannot hold as one string refuses it here.
  let encoded: string | undefined;
  try { encoded = JSON.stringify(sort(value)); } catch (error) {
    if (error instanceof RangeError) throw syncError('limit', 'sync.asset_size_limit');
    throw error;
  }
  if (encoded === undefined) throw syncError('invalid', 'sync.json_value_invalid');
  return encoded;
}
export function documentKey(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !value || value.length > 500) throw syncError('invalid', 'sync.asset_key_invalid');
}
export function documentEvent(value: unknown): SyncEvent {
  const row = record(value);
  if (Object.keys(row).sort().join(',') !== 'base,key,operationId,revision,value') throw syncError('invalid', 'sync.invalid_event');
  mutation(row);
  if (!integer(row.revision, 1) || Number(row.revision) <= Number(row.base)) throw syncError('invalid', 'sync.event_revision_invalid');
  return { operationId: String(row.operationId), key: String(row.key), base: Number(row.base), revision: Number(row.revision), value: structuredClone(row.value) };
}
export function newDocumentState<T>(spaceId: string, data: T): DocumentState<T> {
  return { version: 1, spaceId, device: randomUUID(), seq: 0, cursor: 0, data,
    changes: [], heads: [], outbox: [], conflicts: [], history: [] };
}

/** Strict current local format. Malformed input is never rewritten as an empty document. */
export function parseDocumentState<T>(source: string, spaceId: string, validate: (value: unknown) => T): DocumentState<T> {
  let value: unknown;
  try { value = JSON.parse(source); } catch { throw syncError('invalid', 'sync.catalog_json_invalid'); }
  return parseSyncDocumentValue(value, spaceId, validate);
}

/** Validate the same replication envelope when an owner upgrades its physical file. */
export function parseSyncDocumentValue<T>(value: unknown, spaceId: string, validate: (value: unknown) => T): DocumentState<T> {
  const row = record(value);
  if (Object.keys(row).sort().join(',') !== 'changes,conflicts,cursor,data,device,heads,history,outbox,seq,spaceId,version'
    || row.version !== 1 || typeof row.device !== 'string' || !row.device || !integer(row.seq) || !integer(row.cursor)) throw syncError('invalid', 'sync.catalog_version_invalid');
  if (row.spaceId !== spaceId) throw syncError('scope', 'sync.catalog_space_mismatch');
  const changes = rows(row.changes), heads = rows(row.heads), outbox = rows(row.outbox), conflicts = rows(row.conflicts), history = rows(row.history);
  const seen = new Set<number>();
  for (const entry of changes) {
    exact(entry, ['key', 'seq']); documentKey(entry.key);
    if (!integer(entry.seq, 1) || Number(entry.seq) > Number(row.seq) || seen.has(Number(entry.seq))) throw syncError('invalid', 'sync.change_sequence_invalid');
    seen.add(Number(entry.seq));
  }
  unique(heads, entry => { exact(entry, ['key', 'revision']); documentKey(entry.key); if (!integer(entry.revision, 1)) throw syncError('invalid', 'sync.asset_revision_invalid'); return entry.key; });
  unique(outbox, entry => {
    exact(entry, ['operation', 'through']); const operation = record(entry.operation); exact(operation, ['operationId', 'key', 'base', 'value']); mutation(operation);
    if (!integer(entry.through, 1) || Number(entry.through) > Number(row.seq) || !changes.some(change => change.key === operation.key && Number(change.seq) <= Number(entry.through))) throw syncError('invalid', 'sync.frozen_range_invalid');
    return String(operation.key);
  });
  unique(conflicts, entry => {
    exact(entry, ['event', 'reason', 'waiting']); const event = documentEvent(entry.event);
    if (typeof entry.reason !== 'string' || entry.reason.length > 1000 || !ACTION_ERROR_CODE.test(entry.reason) || typeof entry.waiting !== 'boolean') throw syncError('invalid', 'sync.conflict_record_invalid');
    return event.key;
  });
  unique(history, entry => { exact(entry, ['id', 'key', 'choice', 'local', 'remote']); documentKey(entry.key);
    if (typeof entry.id !== 'string' || !entry.id || !['local', 'remote', 'restore_local', 'restore_remote', 'local_delete'].includes(String(entry.choice))) throw syncError('invalid', 'sync.recovery_record_invalid'); return entry.id; });
  const data = validate(structuredClone(row.data));
  return { ...row, data } as DocumentState<T>;
}
function mutation(row: Record<string, unknown>): void {
  documentKey(row.key);
  if (typeof row.operationId !== 'string' || !row.operationId || row.operationId.length > 200 || !integer(row.base)
    || !Object.hasOwn(row, 'value')) throw syncError('invalid', 'sync.operation_format_invalid');
  canonicalDocumentValue(row.value);
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw syncError('invalid', 'sync.catalog_format_invalid');
  return value as Record<string, unknown>;
}
function rows(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length > 100000) throw syncError('limit', 'sync.catalog_records_limit');
  return value.map(record);
}
function integer(value: unknown, minimum = 0): boolean { return Number.isSafeInteger(value) && Number(value) >= minimum; }
function exact(row: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(row).sort().join(',') !== [...keys].sort().join(',')) throw syncError('invalid', 'sync.catalog_unknown_field');
}
function unique(input: Record<string, unknown>[], key: (row: Record<string, unknown>) => string): void {
  const seen = new Set<string>();
  for (const row of input) { const id = key(row); if (seen.has(id)) throw syncError('invalid', 'sync.catalog_duplicate_record'); seen.add(id); }
}

export function documentHead<T>(state: DocumentState<T>, key: string): number {
  return state.heads.find(row => row.key === key)?.revision ?? 0;
}

export function documentSetHead<T>(state: DocumentState<T>, key: string, revision: number): void {
  const head = state.heads.find(row => row.key === key);
  if (head) head.revision = Math.max(head.revision, revision);
  else state.heads.push({ key, revision });
}

import { defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import { setOwnProperty } from '@molis-ai/molis-work-plugin-sdk';
import { syncError, type ReplicaDatabase, type ReplicaInputValue, type ReplicaOutputValue } from '@molis-ai/molis-work-sync-journal';

const codes = defineErrorCodes('storage', {
  replica_root_invalid: 'invalid',
  replica_identifier_invalid: 'invalid',
  replica_identity_scope_mismatch: 'forbidden',
  replica_rows_invalid: 'invalid',
  replica_tables_invalid: 'invalid',
  replica_columns_invalid: 'invalid',
  replica_value_invalid: 'invalid',
  replica_scope_mismatch: 'forbidden',
  replica_json_invalid: 'invalid',
  replica_identity_invalid: 'invalid',
  replica_sequence_invalid: 'invalid',
  replica_sequence_missing: 'invalid',
  replica_journal_invalid: 'invalid',
});

export function replicaError(reason: keyof typeof codes) {
  const key = reason === 'replica_scope_mismatch' || reason === 'replica_identity_scope_mismatch'
    ? 'common.error.forbidden' : 'common.error.invalid';
  return codes[reason]('Project replica validation failed: ' + reason, { key });
}

export const putProperty = setOwnProperty;

// Authority is process-local and comes only from owner-declared installers, never from database contents.
const definitions = new WeakMap<object, Map<string, string>>();

export function replicaTriggerDefinitions(db: object): ReadonlyMap<string, string> {
  let values = definitions.get(db);
  if (!values) { values = new Map(); definitions.set(db, values); }
  return values;
}

export function shareReplicaTriggerDefinitions(source: object, adapter: object): void {
  replicaTriggerDefinitions(source);
  definitions.set(adapter, definitions.get(source)!);
}

/** Reopening checks the exact owner SQL; a trigger with the right name but different effects is refused. */
export function installReplicaTrigger(db: ReplicaDatabase, name: string, sql: string): void {
  const existing = db.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name=?").get(name);
  if (existing && existing.sql !== sql) throw replicaError('replica_journal_invalid');
  if (!existing) db.exec(sql);
  replicaTriggerDefinitions(db);
  definitions.get(db)!.set(name, sql);
}

/** Technical sequence conversion. Owner JSON fields named `fields` contain user data, not journal metadata. */
export function mapReplicaSequences(value: unknown, fields: readonly string[], convert: (value: unknown) => string | number): unknown {
  const walk = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(walk);
    if (!item || typeof item !== 'object') return item;
    return Object.fromEntries(Object.entries(item).map(([key, entry]) => {
      if (fields.includes(key) && entry !== null) return [key, convert(entry)];
      if (key === 'fields' || key === 'body') return [key, entry];
      if (key.endsWith('_json') && typeof entry === 'string') return [key, JSON.stringify(walk(JSON.parse(entry)))];
      return [key, walk(entry)];
    }));
  };
  return walk(value);
}

interface BorrowedConnection {
  exec(sql: string): unknown;
  prepare(sql: string): { get(...args: ReplicaInputValue[]): unknown; all(...args: ReplicaInputValue[]): unknown[]; run(...args: ReplicaInputValue[]): unknown };
  readonly isTransaction?: boolean;
  readonly inTransaction?: boolean;
  readonly isOpen?: boolean;
  readonly open?: boolean | (() => void);
}

function checkedRow(value: unknown): Record<string, ReplicaOutputValue> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.values(value).some(v => v !== null && !['string', 'number', 'bigint'].includes(typeof v) && !(v instanceof Uint8Array))) {
    throw syncError('invalid', 'sync.journal_row_invalid');
  }
  return value as Record<string, ReplicaOutputValue>;
}

/** One checked bridge for borrowed SQLite drivers whose result type is unknown. No owner tables are inspected. */
export function borrowedReplicaDatabase(db: BorrowedConnection): ReplicaDatabase {
  const adapter: ReplicaDatabase = {
    get isTransaction() { return db.isTransaction; },
    get inTransaction() { return db.inTransaction; },
    get isOpen() { return db.isOpen; },
    get open() { return typeof db.open === 'boolean' ? db.open : undefined; },
    exec: sql => db.exec(sql),
    prepare(sql) {
      const s = db.prepare(sql);
      return {
        get(...args) { const value = s.get(...args); return value === undefined ? undefined : checkedRow(value); },
        all: (...args) => s.all(...args).map(checkedRow),
        run: (...args) => s.run(...args),
      };
    },
  };
  shareReplicaTriggerDefinitions(db, adapter);
  return adapter;
}

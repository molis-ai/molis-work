import { syncActionError } from './project-replica-sync-errors.js';
import { createSyncConflictState, isRecord, splitFields, SECRET_TOKEN_PATTERNS } from '@molis-ai/molis-work-plugin-sdk';
import { createSqliteReplica, namespacedReplicaDatabase, readReplicaExtras, replicaMarkSql, replicaSchemaSql, writeReplicaExtras, type ReplicaDatabase } from './replica.js';

const invalid = () => syncActionError('actions.input_invalid', 'sync.config_content_invalid');
const refuse = (): never => { throw invalid(); };
// C-02: reject likely credentials before exporting personal configuration.
const secretName = /(?:^|[_ .-])(?:password|passwd|secrets?|tokens?|credentials?|api[_ -]?keys?|private[_ -]?keys?|authorization|keychain)(?:$|[_ .-])/iu;
const secretValue = /-----BEGIN [^-\r\n]*PRIVATE KEY-----|\b(?:Bearer\s+[A-Za-z0-9._~+/=-]{12,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b|\b(?:password|passwd|secret|token|credentials?|api[_ -]?key|private[_ -]?key)["']?\s*[:=]\s*["']?[^\s"',;}]{4,}/iu;
const physicalPath = /(?:^|[\s="'`([,:])(?:file:\/\/|~[\\/]|[a-z]:[\\/]|\\\\|\/(?!\/)[^\s/]+(?:\/[^\s]*|(?=$|[\s"'`,)])))/iu;

/** The owner checks the DTO's meaning. This common guard also rejects unsafe text in otherwise valid fields. */
export function assertPortableConfig(value: unknown, maximumBytes?: number): void {
  let nodes = 0;
  const inspect = (item: unknown, depth: number): void => {
    if (++nodes > 20_000 || depth > 24) throw invalid();
    if (typeof item === 'string') {
      if ((maximumBytes !== undefined && Buffer.byteLength(item) > maximumBytes)
        || physicalPath.test(item)
        || secretValue.test(item)
        || SECRET_TOKEN_PATTERNS.some(({ pattern }) => pattern.test(item))) throw invalid();
      return;
    }
    if (item === null || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) return;
    if (Array.isArray(item)) {
      for (const element of item) inspect(element, depth + 1);
      return;
    }
    if (!isRecord(item)) throw invalid();
    for (const [key, nested] of Object.entries(item)) {
      const normalized = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z])([A-Z][a-z])/g, '$1_$2');
      if (secretName.test(normalized)) throw invalid();
      inspect(key, depth + 1);
      inspect(nested, depth + 1);
    }
  };
  inspect(value, 0);
  if (maximumBytes !== undefined && Buffer.byteLength(JSON.stringify(value)) > maximumBytes) throw syncActionError('actions.input_invalid', 'sync.config_too_large');
}

/** Static SQL supplied by the same owner that declares the business table. */
export function personalConfigJournal(namespace: string, table: string, key: (row: string) => string, eligible: (row: string) => string = () => '1=1') {
  const schema = replicaSchemaSql(namespace) + `\nINSERT OR IGNORE INTO ${namespace}_replica_state(id,device) VALUES(1,lower(hex(randomblob(16))));\n`
    + (['INSERT', 'UPDATE', 'DELETE'] as const).map(change => {
      const row = change === 'DELETE' ? 'OLD' : 'NEW';
      return `CREATE TRIGGER IF NOT EXISTS ${namespace}_${change.toLowerCase()} AFTER ${change} ON ${table} BEGIN ${replicaMarkSql(key(row), eligible(row), namespace)} END;`;
    }).join('\n');
  return { schema };
}

export function personalConfigReplica(db: ReplicaDatabase, namespace: string, context: { spaceId: string; authorize(): void }, owner: {
  maximumBytes?: number;
  key(key: string): void;
  read(key: string): unknown | null;
  apply(key: string, data: unknown | null): void;
  /** Another device's `data` as this version reads it: only the fields this version names. Kept in a held conflict instead of what arrived. */
  readReceived(key: string, data: unknown): unknown;
  canUpload?(key: string): boolean;
  belongsToProject?(key: string, project: string): boolean;
}) {
  // A value this device holds: its envelope and space are checked, not whether it may leave (`unseal` adds that).
  const envelopeOf = (value: unknown): { data: unknown; rest: Record<string, unknown> } | null => {
    if (value === null) return null;
    const { fields: row, rest } = splitFields(value, ['space_id', 'data'], refuse);
    if (!('space_id' in row) || !('data' in row)) refuse();
    if (row.space_id !== context.spaceId || row.data === null) throw syncActionError('actions.forbidden', 'sync.config_space_mismatch');
    return { data: row.data, rest };
  };
  // What is sent or received passes the export check first (C-02).
  const unseal = (value: unknown) => {
    if (value !== null) assertPortableConfig(value, owner.maximumBytes);
    return envelopeOf(value);
  };
  const replicaDb = namespacedReplicaDatabase(db, namespace);
  const envelopeKey = (key: string) => `${key}\0envelope`;
  const put = (key: string, parsed: ReturnType<typeof envelopeOf>) => {
    owner.apply(key, parsed === null ? null : parsed.data);
    writeReplicaExtras(replicaDb, envelopeKey(key), parsed && Object.keys(parsed.rest).length > 0 ? parsed.rest : undefined);
  };
  return createSqliteReplica(replicaDb, {
    authorize: context.authorize, conflictState: createSyncConflictState,
    authorizeKey(key, value) {
      owner.key(key);
      if (value !== undefined) unseal(value);
    },
    authorizeHeld(key, value) {
      owner.key(key);
      envelopeOf(value);
    },
    ...(owner.canUpload ? { canUpload: owner.canUpload } : {}),
    belongsToProject: owner.belongsToProject ?? (() => false),
    onDeleteSettled(key) {
      writeReplicaExtras(replicaDb, envelopeKey(key), undefined);
    },
    read(key) {
      const data = owner.read(key);
      if (data === null) return null;
      const envelope = readReplicaExtras(replicaDb, envelopeKey(key));
      const value = envelope ? { ...envelope, space_id: context.spaceId, data } : { space_id: context.spaceId, data };
      envelopeOf(value);
      return value;
    },
    readReceived(key, value) {
      owner.key(key);
      const parsed = unseal(value);
      if (parsed === null) return null;
      return { ...parsed.rest, space_id: context.spaceId, data: owner.readReceived(key, parsed.data) };
    },
    apply(key, value) {
      put(key, unseal(value));
    },
    restore(key, value) {
      put(key, envelopeOf(value));
    },
  });
}

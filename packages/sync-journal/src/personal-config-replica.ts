import { createSyncConflictState, isRecord, splitFields, SECRET_TOKEN_PATTERNS } from '@molis-ai/molis-work-plugin-sdk';
import { createSqliteReplica, namespacedReplicaDatabase, readReplicaExtras, replicaMarkSql, replicaSchemaSql, seedReplicaStateSql, syncActionError, writeReplicaExtras, type ReplicaDatabase } from './replica.js';

const invalid = () => syncActionError('actions.input_invalid', 'sync.config_content_invalid');
const refuse = (): never => { throw invalid(); };
// C-02: reject likely credentials before exporting personal configuration.
const secretName = /(?:^|[_ .-])(?:password|passwd|secrets?|tokens?|credentials?|api[_ -]?keys?|private[_ -]?keys?|authorization|keychain)(?:$|[_ .-])/iu;
const secretValue = /-----BEGIN [^-\r\n]*PRIVATE KEY-----|\b(?:Bearer\s+[A-Za-z0-9._~+/=-]{12,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b|\b(?:password|passwd|secret|token|credentials?|api[_ -]?key|private[_ -]?key)["']?\s*[:=]\s*["']?[^\s"',;}]{4,}/iu;
const physicalPath = /(?:^|[\s="'`([,:])(?:file:\/\/|~[\\/]|[a-z]:[\\/]|\\\\|\/(?!\/)[^\s/]+(?:\/[^\s]*|(?=$|[\s"'`,)])))/iu;

/** What keeps a value from leaving this device. `shape`: it is not plain JSON of a bounded size in nodes and depth. */
export type PortableConfigProblem = 'path' | 'secret' | 'too_large' | 'shape';

/** A path that says where on this computer, or whose: what a slash in a page's own code is not. */
const localPlace = /file:\/\/|(?:^|[\s="'`([,:])(?:~[\\/]|[a-z]:\\{1,2}(?:Users|Documents and Settings|ProgramData|Windows)\\|\/(?:Users|home|root|private|Volumes|var|tmp|etc|opt)\/)/iu;

/**
 * What the value is. `authored`: content a person made here — a page with its code, a drawing with its strokes. Its code is full of
 * slashes, so only a path into this computer counts as one, and a long run of numbers says nothing to inspect. Credentials are refused all the same (C-02).
 */
export type PortableConfigKind = 'settings' | 'authored';

/** The first thing in a value that may not be exported, walking it in order. */
function contentProblem(value: unknown, maximumBytes?: number, kind: PortableConfigKind = 'settings'): PortableConfigProblem | null {
  let nodes = 0;
  const inspect = (item: unknown, depth: number): PortableConfigProblem | null => {
    if (kind === 'authored' && typeof item === 'number' && Number.isFinite(item)) return null;
    if (++nodes > 20_000 || depth > 24) return 'shape';
    if (typeof item === 'string') {
      if (maximumBytes !== undefined && Buffer.byteLength(item) > maximumBytes) return 'too_large';
      if ((kind === 'authored' ? localPlace : physicalPath).test(item)) return 'path';
      return secretValue.test(item) || SECRET_TOKEN_PATTERNS.some(({ pattern }) => pattern.test(item)) ? 'secret' : null;
    }
    if (item === null || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) return null;
    if (Array.isArray(item)) {
      for (const element of item) {
        const found = inspect(element, depth + 1);
        if (found) return found;
      }
      return null;
    }
    if (!isRecord(item)) return 'shape';
    for (const [key, nested] of Object.entries(item)) {
      const normalized = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z])([A-Z][a-z])/g, '$1_$2');
      if (secretName.test(normalized)) return 'secret';
      const found = inspect(key, depth + 1) ?? inspect(nested, depth + 1);
      if (found) return found;
    }
    return null;
  };
  return inspect(value, 0);
}

const overBudget = (value: unknown, maximumBytes?: number) => maximumBytes !== undefined && Buffer.byteLength(JSON.stringify(value)) > maximumBytes;

/** Why `assertPortableConfig` would refuse this value, or null. For an owner that keeps such a value here and tells the person why. */
export function portableConfigProblem(value: unknown, maximumBytes?: number, kind?: PortableConfigKind): PortableConfigProblem | null {
  return contentProblem(value, maximumBytes, kind) ?? (overBudget(value, maximumBytes) ? 'too_large' : null);
}

/** The owner checks the DTO's meaning. This common guard also rejects unsafe text in otherwise valid fields. */
export function assertPortableConfig(value: unknown, maximumBytes?: number, kind?: PortableConfigKind): void {
  if (contentProblem(value, maximumBytes, kind)) throw invalid();
  if (overBudget(value, maximumBytes)) throw syncActionError('actions.input_invalid', 'sync.config_too_large');
}

/** Static SQL supplied by the same owner that declares the business table. A second table of one namespace names its own `triggers`. */
export function personalConfigJournal(namespace: string, table: string, key: (row: string) => string, eligible: (row: string) => string = () => '1=1', triggers = namespace) {
  const schema = replicaSchemaSql(namespace) + `\n${seedReplicaStateSql(namespace)}\n`
    + (['INSERT', 'UPDATE', 'DELETE'] as const).map(change => {
      const row = change === 'DELETE' ? 'OLD' : 'NEW';
      return `CREATE TRIGGER IF NOT EXISTS ${triggers}_${change.toLowerCase()} AFTER ${change} ON ${table} BEGIN ${replicaMarkSql(key(row), eligible(row), namespace)} END;`;
    }).join('\n');
  return { schema };
}

export function personalConfigReplica(db: ReplicaDatabase, namespace: string, context: { spaceId: string; authorize(): void }, owner: {
  maximumBytes?: number;
  kind?: PortableConfigKind;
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
    if (value !== null) assertPortableConfig(value, owner.maximumBytes, owner.kind);
    return envelopeOf(value);
  };
  const replicaDb = namespacedReplicaDatabase(db, namespace);
  const envelopeKey = (key: string) => `${key}\0envelope`;
  const put = (key: string, parsed: ReturnType<typeof envelopeOf>) => {
    owner.apply(key, parsed === null ? null : parsed.data);
    writeReplicaExtras(replicaDb, envelopeKey(key), parsed && Object.keys(parsed.rest).length > 0 ? parsed.rest : undefined);
  };
  const readEnvelope = (key: string) => {
    const data = owner.read(key);
    if (data === null) return null;
    const envelope = readReplicaExtras(replicaDb, envelopeKey(key));
    const value = envelope ? { ...envelope, space_id: context.spaceId, data } : { space_id: context.spaceId, data };
    envelopeOf(value);
    return value;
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
    // Skip values that may not leave this device (C-02) before the outbox tries them: a tried-and-refused upload lands in permanent
    // `sync_failures` and stays parked after the person removes the path/secret or shortens it. Deletions (`null`) carry nothing
    // non-portable and still upload; read/envelope failures are left to `read()` so `next()` reports them with `sync_key`.
    canUpload(key) {
      if (owner.canUpload && !owner.canUpload(key)) return false;
      let value: unknown;
      try {
        value = readEnvelope(key);
      } catch {
        return true;
      }
      return value === null || portableConfigProblem(value, owner.maximumBytes, owner.kind) === null;
    },
    belongsToProject: owner.belongsToProject ?? (() => false),
    onDeleteSettled(key) {
      writeReplicaExtras(replicaDb, envelopeKey(key), undefined);
    },
    read: readEnvelope,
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

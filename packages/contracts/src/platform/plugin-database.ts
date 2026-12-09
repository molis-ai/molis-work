import type { TextRef } from "./ui-text.js";
import type { ProjectApprovalRules, ProjectTrustedDecision } from "../services/project-approvals.js";

/**
 * SQL over a plugin's own tables, in the Home or in a partition (`services.database`). The Host owns the connections and checks
 * every call: reads only through a read-only connection, writes only inside `transaction`.
 */
export type PluginSqlValue = string | number | bigint | Uint8Array | null;
export type PluginSqlRow = Record<string, PluginSqlValue>;

export interface PluginDatabaseReader {
  get(sql: string, parameters?: readonly PluginSqlValue[]): PluginSqlRow | null;
  all(sql: string, parameters?: readonly PluginSqlValue[]): PluginSqlRow[];
}

/**
 * The handle through which the scheduler joins the plugin's current write transaction. The platform checks the exact library,
 * activation and live transaction; a retained or copied handle cannot start another write.
 */
export interface PluginDatabaseTransaction extends PluginDatabaseReader {
  readonly journal?: PluginJournalWriter;
  /** Proof joined to this transaction by the platform, available while applying the original reviewed command. */
  readonly decision?: ProjectTrustedDecision;
  run(sql: string, parameters?: readonly PluginSqlValue[]): { changes: number | bigint };
  /**
   * Runs `body` (synchronously) so that what it writes can be undone without ending the transaction: when `body` says `keep: false`,
   * or throws, its writes are rolled back to the point it began, and the rest of the transaction goes on. A nested call undoes only
   * its own writes. The platform makes and names the point; a plugin names none and sends no SQL for it. An async `body` is rolled
   * back and refused, a retained handle is refused once the transaction is over, and every step asks the grants and the original
   * caller again, as a statement does. What the writes registered to happen after the commit (a join of the scheduler, a notification)
   * is dropped with them.
   */
  savepoint<T>(body: () => { readonly keep: boolean; readonly value: T }): T;
}

export interface PluginDatabase extends PluginDatabaseReader {
  /** This plugin's own domain journal (`events` and `idempotency_records`), when it holds `journal:project` (S-63). */
  readonly journal?: PluginJournalReader;
  /** Project-wide and original-publisher rules relevant to this activation's objects. */
  readonly approvalRules?: { read(history?: boolean): ProjectApprovalRules };
  /** The original publisher's decisions in this partition's library. */
  readonly approvalHistory?: {
    read(id: string): ProjectTrustedDecision | null;
  };
  /** Wait for current action authority, then run one synchronous transaction. Async bodies are rejected and rolled back. */
  transaction<T>(beforeEffect: () => Promise<void>, write: (transaction: PluginDatabaseTransaction) => T): Promise<T>;
}

/**
 * The permission under which a plugin reaches its own domain journal (`services.database.journal`, S-63): its event log and
 * the idempotency records of its actions. The two tables belong to the storage package, not to a plugin's own declaration,
 * so the statement-checked client above refuses them; this is the port that does not.
 */
export const PROJECT_JOURNAL_PERMISSION = "journal:project";

export interface PluginJournalEvent {
  readonly seq: number;
  readonly event_id: string;
  readonly actor_id: string;
  readonly type: string;
  readonly object_type: string;
  readonly object_id: string;
  readonly reason: string;
  readonly payload: unknown;
  readonly at: string;
}

/**
 * An event to append. The project is the library's, never the plugin's to name; `actorId` must be the original caller's (see
 * `PluginJournalWriter`). `type` and `objectType` are the plugin's own bare names: the platform stores them under the plugin's id
 * and gives them back bare, and nothing the plugin passes can name another owner's part of the log.
 */
export interface PluginJournalAppend {
  readonly eventId: string;
  readonly actorId: string;
  readonly type: string;
  readonly objectType: string;
  readonly objectId: string;
  readonly reason: string;
  readonly payload: unknown;
  readonly at: string;
}

export interface PluginIdempotencyRecord {
  readonly request_hash: string;
  readonly outcome: unknown;
}

export interface PluginIdempotencyPut {
  readonly actorId: string;
  /** The plugin's own bare operation name: stored under the plugin's id, so two owners using the same name never meet in one record. */
  readonly operation: string;
  readonly key: string;
  readonly requestHash: string;
  readonly outcome: unknown;
  readonly at: string;
}

/**
 * What a read of the journal shows: this plugin's own events in the project, newest first, and where its log ends. The journal is
 * shared by every owner of the project, but an owner reads and counts only what it wrote; whoever needs another owner's events asks
 * that owner's action.
 */
export interface PluginJournalReader {
  eventCursor(objectType?: string): number;
  readEventsDescending(): PluginJournalEvent[];
  /**
   * The idempotency record this plugin stored under `operation` and `key` for `actorId`, or null. The actor is the call's (see
   * `PluginJournalWriter`): a record is readable by whoever it was kept for, in a query as well as in a write.
   */
  getIdempotency(actorId: string, operation: string, key: string): PluginIdempotencyRecord | null;
}

/**
 * The journal inside a write transaction, which is the only place it is written: an event or an idempotency record lands in
 * the same SQLite transaction as the plugin's own rows, or not at all. Every call asks the grants (`PROJECT_JOURNAL_PERMISSION`) and
 * the original caller again, like a statement does, so a call cancelled or revoked before it writes nothing here either (S-63).
 * The actor of an event or a record is the actor of the call the plugin runs in (its `actor_id` or `audit_actor_id`); outside every
 * call, the one the Host runs the project's plugins as. Any other actor is refused.
 */
export interface PluginJournalWriter extends PluginJournalReader {
  appendEvent(input: PluginJournalAppend): number;
  putIdempotency(input: PluginIdempotencyPut): void;
}

/**
 * A plugin's own tables: the version recorded for them and the statements that create them. The library holding them is named by the
 * plugin's UUID (`pluginLibraryPath`), never by the plugin. Never chosen by an action argument or an installed script. Declared in the
 * Manifest (`databases.partition` for a library in each partition).
 *
 * `schema` is the current idempotent baseline (`CREATE TABLE IF NOT EXISTS`, C-12). There is no platform upgrade engine or
 * same-UUID schema-change refusal (Decision 88 / Ruling 28 D11): plugins add any new columns/tables themselves when opened,
 * and breaking replacements may optionally ship as a new plugin with a new UUID (`supersedes`).
 */
export interface PluginDatabaseDeclaration {
  readonly version: number;
  readonly schema: string;
  readonly read_permission: string;
  readonly write_permission: string;
}

/** A plugin's own library in each partition (`databases.partition`). */
export interface PartitionPluginDatabaseDeclaration extends PluginDatabaseDeclaration {
  /**
   * What a project's deletion confirmation says goes with this library, and where its step runs among the others. The platform removes
   * the whole file; omitted, the confirmation names the plugin.
   */
  readonly deletion?: PluginPartitionDeletionDeclaration;
}

/** The line a project's deletion confirmation shows for a partition library, and where its step runs among the others. */
export interface PluginPartitionDeletionDeclaration {
  /** A fixed label in this plugin's default language file, or the author's original single line. */
  readonly label: string | TextRef;
  /** Where this owner's step runs among the others, ascending; omitted, it runs after every numbered one. */
  readonly order?: number;
}

/**
 * The plugin's own tables: a library of the plugin's own in every partition it is enabled in (`databases.partition`),
 * `<partition root>/libraries/<plugin_uuid>.db` (S-partition-isolation).
 */
export interface PluginManifestDatabases {
  /**
   * A library of the plugin's own in every partition it is enabled in, the personal space as well as each project
   * (specs/unified-partition-plugins §5, U2): `<partition root>/libraries/<plugin_uuid>.db`, given to the (plugin, partition) instance as
   * `services.database`. Each instance reaches only its own partition's file (S-partition-isolation), which the Host derives from the call's
   * trusted partition, never from an input; deleting a partition deletes the file.
   */
  readonly partition?: PartitionPluginDatabaseDeclaration;
}

/**
 * An entry of the Home that holds an owner's data (docs/system/HOME-DATA.md), declared beside the code that opens it and listed
 * by the Host in one registry, which `uninstall --purge-user-data` removes in full. A plugin's library is the one its Manifest
 * declares (`databases.home`): the registry reads it from there, so its baseline is written once.
 */
export interface HomeStoreDeclaration {
  /** Trusted owner replication factory; never supplied by a plugin Manifest or a network payload. */
  readonly replication?: (home: string, ownerId: string) => {close():void;replica(context:import('./plugin-sync-registration.js').AggregateReplicaContext):import('./sync-transport.js').SyncReplicaAdapter};
  /** Relative to the Home, `/` between segments: `notes`, `operation-details.json`, `config/onboarding.json`. */
  readonly path: string;
  /**
   * The SQLite library this store is, at its owner's one baseline: `file` in the store's directory (default `<path>.db`).
   */
  readonly library?: { readonly baseline: HomeStoreBaseline; readonly file?: string };
}

/**
 * A library's baseline: its informational `version` (kept in `PRAGMA user_version` for new files; pre-1.0.0 opens do not refuse
 * on `user_version` or run platform migrations, Decision 70 / Decision 88 D11 / REL-4) and its complete current statements
 * applied idempotently (`CREATE TABLE IF NOT EXISTS`, `packages/storage/src/sqlite-baseline.ts`).
 */
export interface HomeStoreBaseline {
  readonly version: number;
  readonly schema: string;
}

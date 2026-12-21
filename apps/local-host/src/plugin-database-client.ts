import { bindPluginTransaction } from "./plugin-transaction.js";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { readSqlStatementShape, runLibraryTransaction, type LibraryTransactionHooks } from "@molis-ai/molis-work-storage";
import type {
  PluginDatabase, PluginDatabaseDeclaration, PluginDatabaseReader, PluginDatabaseTransaction,
  PluginSqlRow, PluginSqlValue,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertPluginActionCurrent, assertPluginReadCurrent, type PluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import type { ProjectJournalBinding } from "./plugin-project-journal.js";
import { projectReviewCommitControl, projectReviewForWrite, type ProjectReviewCommit } from "./project-review-effect.js";
import type { ProjectTrustedDecision } from "@molis-ai/molis-work-contracts/services/project-approvals";


/**
 * The client's own keyword filters: one statement only, with the project connection's own scan (`readSqlStatementShape`) and its words. A
 * library in the Home is a bare `node:sqlite` connection, which compiles the first of two statements, runs it and drops the second without a word.
 */
export function assertReadStatement(sql: string): void {
  if (!/^\s*(SELECT|WITH)\b/iu.test(sql)) throw new ActionError("actions.forbidden", "Plugin reads require SELECT or WITH", {
    text_key: "common.error.forbidden", details: { reason: "read_statement_required" },
  });
  readSqlStatementShape(sql);
}
export function assertWriteStatement(sql: string): void {
  if (!/^\s*(INSERT|UPDATE|DELETE)\b/iu.test(sql)) throw new ActionError("actions.forbidden", "Plugin writes require INSERT, UPDATE or DELETE", {
    text_key: "common.error.forbidden", details: { reason: "write_statement_required" },
  });
  readSqlStatementShape(sql);
}

/** One SQLite connection: node:sqlite's `DatabaseSync` (a library in the Home), or the storage package's connection over it (the project's). */
export interface PluginDatabaseConnection {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...parameters: unknown[]): unknown;
    all(...parameters: unknown[]): unknown[];
    run(...parameters: unknown[]): unknown;
  };
}

export interface PluginDatabaseConnections<Connection extends PluginDatabaseConnection> {
  /** Opened read-only: SQLite itself refuses a write through it. */
  readonly reader: Connection;
  readonly writer: Connection;
  /** Whether the writer is inside a transaction (`isTransaction` on a `DatabaseSync`, `inTransaction` on the storage package's connection). */
  inTransaction(): boolean;
  /** What each statement passes after the keyword filters, on the connection that will run it; a library in the Home has nothing more. */
  perform?<T>(connection: Connection, sql: string, parameters: readonly PluginSqlValue[], mode: "read" | "write", execute: () => T): T;
  check?(connection: Connection, sql: string, parameters: readonly PluginSqlValue[], mode: "read" | "write"): void;
  readonly projectId?: string;
  readonly approvalRules?: NonNullable<PluginDatabase["approvalRules"]>;
  readonly approvalHistory?: NonNullable<PluginDatabase["approvalHistory"]>;
  joinProjectDecision?(decision: ProjectReviewCommit, assertCurrent: () => void): ProjectTrustedDecision;
  freezeProjectOutcome?(decision: ProjectTrustedDecision): ProjectTrustedDecision | void;
  /** Called immediately after the plugin's WAL transaction commits (before marking the decision submitted), to persist the platform review record. */
  commitProjectOutcome?(decision: ProjectTrustedDecision): void;
  /** Called whenever a write transaction finishes (commit or rollback), so per-transaction state never leaks. */
  transactionEnded?(): void;
  /** Told after a transaction that changed rows committed (the Host's change word to its pages, WLN-27); never fails the write. */
  committed?(): void;
  /**
   * Told of every statement that changed rows, inside the transaction, with the transaction's own hooks (the Host's: never on the plugin's
   * handle). The overview index joins here: its mark goes in before the `COMMIT`, its read after.
   */
  changed?(hooks: Pick<LibraryTransactionHooks, "beforeCommit" | "afterCommit">): void;
}

/**
 * A plugin database's write, for a caller whose wait between the checks and the write is not this client's own: the ExtensionHost's
 * database bridge (`extension-host/host-adapters.ts`), whose plugin awaits its `beforeEffect` in its worker. The same two halves
 * `transaction` runs, with nothing between them but that wait.
 */
export interface PluginDatabaseWrites {
  /** The checks before the plugin's own wait (`beforeEffect`). */
  prepare(): void;
  /** The checks after it, and the whole transaction around the synchronous `write`, in this one turn. */
  writeNow<T>(write: (transaction: PluginDatabaseTransaction) => T): T;
}

const databaseWrites = new WeakMap<object, PluginDatabaseWrites>();

/** The write halves of a client `pluginDatabaseClient` made; nothing for any other value. */
export function pluginDatabaseWrites(value: object): PluginDatabaseWrites | undefined { return databaseWrites.get(value); }

/** Register write halves for a wrapped database client (such as `withArtifactRootStore`) so the ExtensionHost bridge forwards them. */
export function registerDatabaseWrites(database: object, writes: PluginDatabaseWrites): void { databaseWrites.set(database, writes); }

/** How many compiled statements each connection of a client keeps (`prepared`). */
const KEPT_STATEMENTS = 64;

/**
 * The client a plugin is given over its own tables, in the Home or in the project's library; only the connections and the
 * per-statement check differ. Reads go through the read-only connection, and only `SELECT` or `WITH`; writes only inside
 * `transaction`, and only `INSERT`, `UPDATE` or `DELETE`. Every call asks the grants again (`authorize`); a read outside a transaction also
 * asks the original caller of `instance`'s action (`assertPluginReadCurrent`, BL-943), and a write asks the
 * original caller of `instance`'s action (`assertPluginActionCurrent`) before the plugin's wait, right after it in the same turn as
 * `BEGIN`, before every statement and before `COMMIT`: a call cancelled or revoked at any of these points writes nothing, whatever
 * `beforeEffect` the plugin handed in. A write body that is not synchronous is rolled back and refused, and the transaction's
 * handle is refused once the transaction is over. Once `closed()` says so, every call is refused.
 *
 * The project's library also gives the project's journal (`journal`, PG-094 S9-0): its reads ask what a read of the plugin's own
 * tables asks, and its writes exist only on the transaction handle and ask what a statement of it asks, so the same cancel, revoke
 * or provider change that stops a statement stops them (S-63).
 */
export function pluginDatabaseClient<Connection extends PluginDatabaseConnection>(connections: PluginDatabaseConnections<Connection>,
  declaration: PluginDatabaseDeclaration, authorize: (permission: string) => void, instance: PluginInstance, closed: () => boolean,
  journal?: ProjectJournalBinding): PluginDatabase {
  const { reader, writer } = connections;
  const perform = <T>(db: Connection, sql: string, parameters: readonly PluginSqlValue[], mode: "read" | "write", run: () => T): T => connections.perform ? connections.perform(db, sql, parameters, mode, run) : run();
  const permit = (permission: string) => {
    if (closed()) throw new ActionError("actions.plugin_unavailable", "Plugin database is closed", { text_key: "common.error.unavailable" });
    authorize("storage:private"); authorize(permission);
  };
  const permitWrite = (privateStorage = true) => { permit(declaration.write_permission); assertPluginActionCurrent(instance, privateStorage && connections.projectId ? "private-storage" : undefined); };
  const permitRead = () => { permit(declaration.read_permission); assertPluginReadCurrent(instance); };
  // A transaction reads its uncommitted rows on the writer. SQLite, not the leading keyword, rejects CTE writes.
  const readOnly = <T>(db: Connection, read: () => T): T => {
    if (db !== writer) return read();
    db.exec("PRAGMA query_only = ON");
    try { return read(); } finally { db.exec("PRAGMA query_only = OFF"); }
  };
  // A plugin runs the same few statements over and over (a Goals page reads thousands): each connection keeps the ones it compiled,
  // by text, the most recent `KEPT_STATEMENTS`. Every call still passes all the checks above first; SQLite re-prepares a kept
  // statement by itself when the schema changes.
  const kept = new Map<Connection, Map<string, ReturnType<Connection["prepare"]>>>();
  const prepared = (db: Connection, sql: string): ReturnType<Connection["prepare"]> => {
    if (connections.perform) return db.prepare(sql) as ReturnType<Connection["prepare"]>;
    const statements = kept.get(db) ?? new Map<string, ReturnType<Connection["prepare"]>>();
    kept.set(db, statements);
    const statement = statements.get(sql) ?? db.prepare(sql) as ReturnType<Connection["prepare"]>;
    statements.delete(sql);
    statements.set(sql, statement);
    if (statements.size > KEPT_STATEMENTS) statements.delete(statements.keys().next().value!);
    return statement;
  };
  const reads = (db: Connection, check: () => void): PluginDatabaseReader => ({
    get(sql, parameters = []) { check(); assertReadStatement(sql); connections.check?.(db, sql, parameters, "read"); return readOnly(db, () => perform(db, sql, parameters, "read", () => (prepared(db, sql).get(...parameters) as PluginSqlRow | undefined) ?? null)); },
    all(sql, parameters = []) { check(); assertReadStatement(sql); connections.check?.(db, sql, parameters, "read"); return readOnly(db, () => perform(db, sql, parameters, "read", () => prepared(db, sql).all(...parameters) as PluginSqlRow[])); },
  });
  const client: PluginDatabase = Object.freeze({
    ...reads(reader, permitRead),
    ...(journal ? { journal: journal.reader(permitRead) } : {}),
    ...(connections.approvalRules ? { approvalRules: connections.approvalRules } : {}),
    ...(connections.approvalHistory ? { approvalHistory: connections.approvalHistory } : {}),
    async transaction<T>(beforeEffect: () => Promise<void>, write: (transaction: PluginDatabaseTransaction) => T): Promise<T> {
      permitWrite();
      await beforeEffect();
      return writeNow(write);
    },
  });
  function writeNow<T>(write: (transaction: PluginDatabaseTransaction) => T): T {
    permitWrite();
    const decision = projectReviewForWrite(connections.projectId, instance);
    if (decision && !connections.joinProjectDecision) throw new ActionError("actions.forbidden", "Personal decision requires a project transaction", { text_key: "common.error.forbidden" });
    const decisionControl = decision && projectReviewCommitControl(instance);
    let active = true;
    const check = (privateStorage = true) => {
      if (!active) throw new ActionError("actions.forbidden", "Plugin transaction has ended", { text_key: "common.error.forbidden" });
      // SQLite rolls the whole transaction back by itself on some errors (SQLITE_FULL, IOERR, NOMEM); a statement after that would
      // land in autocommit, half of the plugin's write.
      if (!connections.inTransaction()) throw new ActionError("actions.forbidden", "Plugin transaction was rolled back", { text_key: "common.error.forbidden" });
      permitWrite(privateStorage);
    };
    // A transaction that touched no row is no change to tell the pages about (Schedule reconciles every few seconds).
    let wrote = false;
    let record: ProjectTrustedDecision | undefined;
    let binding: ReturnType<typeof bindPluginTransaction> | undefined;
    return runLibraryTransaction({ exec: sql => writer.exec(sql), inTransaction: () => connections.inTransaction() }, hooks => {
      const handle: PluginDatabaseTransaction = Object.freeze({ ...reads(writer, check),
        ...(journal ? { journal: journal.writer(() => check(false)) } : {}),
        get decision() { check(); return record === undefined ? undefined : structuredClone(record); },
        run(sql: string, parameters: readonly PluginSqlValue[] = []) {
          check();
          assertWriteStatement(sql);
          connections.check?.(writer, sql, parameters, "write");
          const result = perform(writer, sql, parameters, "write", () => prepared(writer, sql).run(...parameters) as { changes: number | bigint });
          if (Number(result.changes) > 0) {
            wrote = true;
            connections.changed?.(hooks);
          }
          return result;
        },
        savepoint<V>(body: () => { readonly keep: boolean; readonly value: V }): V {
          check();
          return hooks.savepoint(body);
        },
      });
      binding = bindPluginTransaction(handle, client, check, hooks);
      if (decision) record = connections.joinProjectDecision!(decision, check);
      const value = requireSynchronous(write(handle), "Plugin database transactions must be synchronous");
      if (record && connections.freezeProjectOutcome) record = connections.freezeProjectOutcome(record) ?? record;
      return value;
    }, {
      check,
      rollbackFailed: error => hostLog.error("plugin_database", "rollback_failed", error),
      ended: () => { active = false; binding?.close(); connections.transactionEnded?.(); },
      committed: () => {
        if (record) connections.commitProjectOutcome?.(record);
        if (wrote || record) try { connections.committed?.(); } catch { /* the write is done */ }
        decisionControl?.submit();
      },
    }) as T;
  }
  databaseWrites.set(client, { prepare: permitWrite, writeNow });
  return client;
}

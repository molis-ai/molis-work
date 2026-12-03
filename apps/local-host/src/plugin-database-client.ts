import { bindPluginTransaction } from "./plugin-transaction.js";
import { hostLog } from "./host-log.js";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { readSqlStatementShape } from "@molis-ai/molis-work-storage";
import type {
  PluginDatabase, PluginDatabaseDeclaration, PluginDatabaseReader, PluginDatabaseTransaction, PluginProjectDatabase, PluginProjectDatabaseTransaction,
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
  if (!/^\s*(SELECT|WITH)\b/iu.test(sql)) throw new Error("读取仅接受 SELECT 或 WITH 查询，不提供连接管理或跨库指令");
  readSqlStatementShape(sql);
}
export function assertWriteStatement(sql: string): void {
  if (!/^\s*(INSERT|UPDATE|DELETE)\b/iu.test(sql)) throw new Error("事务写入仅接受 INSERT、UPDATE 或 DELETE");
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
  readonly approvalRules?: NonNullable<PluginProjectDatabase["approvalRules"]>;
  readonly approvalHistory?: NonNullable<PluginProjectDatabase["approvalHistory"]>;
  joinProjectDecision?(decision: ProjectReviewCommit, assertCurrent: () => void): ProjectTrustedDecision;
  freezeProjectOutcome?(decision: ProjectTrustedDecision): void;
  /** Told after a transaction that changed rows committed (the Host's change word to its pages, WLN-27); never fails the write. */
  committed?(): void;
}

/** One open transaction of `PluginDatabaseSteps.begin`: every member is refused once it committed or rolled back. */
export interface PluginDatabaseSession {
  /** What the plugin's write body is given. */
  readonly handle: PluginDatabaseTransaction | PluginProjectDatabaseTransaction;
  /** Opens a savepoint and returns its name (the Host's). */
  savepointOpen(): string;
  /** The innermost savepoint's body returned: keep its writes or undo them, then release it. */
  savepointClose(name: string, keep: boolean): void;
  /** The innermost savepoint's body threw: undo its writes and release it. */
  savepointAbandon(name: string): void;
  /** Check once more and commit; a refusal rolls back. */
  commit(): void;
  /** Roll back; nothing once the transaction is over. */
  rollback(): void;
}

/** A plugin database's transaction as steps, for a write body that does not run in the Host's own synchronous turn. */
export interface PluginDatabaseSteps {
  /** The checks before the plugin's own wait (`beforeEffect`). */
  prepare(): void;
  /** The checks after it, and `BEGIN`. */
  begin(): PluginDatabaseSession;
}

const databaseSteps = new WeakMap<object, PluginDatabaseSteps>();

/** The steps of a client `pluginDatabaseClient` made; nothing for any other value. */
export function pluginDatabaseSteps(value: object): PluginDatabaseSteps | undefined { return databaseSteps.get(value); }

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
  declaration: PluginDatabaseDeclaration, authorize: (permission: string) => void, instance: PluginInstance, closed: () => boolean): PluginDatabase;
export function pluginDatabaseClient<Connection extends PluginDatabaseConnection>(connections: PluginDatabaseConnections<Connection>,
  declaration: PluginDatabaseDeclaration, authorize: (permission: string) => void, instance: PluginInstance, closed: () => boolean,
  journal: ProjectJournalBinding): PluginProjectDatabase;
export function pluginDatabaseClient<Connection extends PluginDatabaseConnection>(connections: PluginDatabaseConnections<Connection>,
  declaration: PluginDatabaseDeclaration, authorize: (permission: string) => void, instance: PluginInstance, closed: () => boolean,
  journal?: ProjectJournalBinding): PluginDatabase | PluginProjectDatabase {
  const { reader, writer } = connections;
  const perform = <T>(db: Connection, sql: string, parameters: readonly PluginSqlValue[], mode: "read" | "write", run: () => T): T => connections.perform ? connections.perform(db, sql, parameters, mode, run) : run();
  const permit = (permission: string) => {
    if (closed()) throw new ActionError("actions.plugin_unavailable", "插件数据库已关闭");
    authorize("storage:private"); authorize(permission);
  };
  const permitWrite = () => { permit(declaration.write_permission); assertPluginActionCurrent(instance); };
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
  const client: PluginProjectDatabase | PluginDatabase = Object.freeze({
    ...reads(reader, permitRead),
    ...(journal ? { journal: journal.reader(permitRead) } : {}),
    ...(connections.approvalRules ? { approvalRules: connections.approvalRules } : {}),
    ...(connections.approvalHistory ? { approvalHistory: connections.approvalHistory } : {}),
    async transaction<T>(beforeEffect: () => Promise<void>, write: (transaction: PluginProjectDatabaseTransaction) => T): Promise<T> {
      steps.prepare();
      await beforeEffect();
      const session = steps.begin();
      let result: T;
      try {
        result = write(session.handle as PluginProjectDatabaseTransaction);
        requireSynchronous(result, "插件数据库事务必须同步完成，不能包含异步等待");
        session.commit();
      } catch (error) {
        session.rollback();
        throw error;
      }
      return result;
    },
  });
  /**
   * The transaction, step by step: the same steps `transaction` above runs in one synchronous turn, and the ExtensionHost's database
   * bridge runs one blocking call each (`extension-host/host-adapters.ts`), its body living in the plugin's worker.
   */
  const steps: PluginDatabaseSteps = {
    prepare: permitWrite,
    begin() {
      permitWrite();
      const decision = projectReviewForWrite(connections.projectId, instance);
      if (decision && !connections.joinProjectDecision) throw new ActionError("actions.forbidden", "本人决定需要项目库事务");
      const decisionControl = decision && projectReviewCommitControl(instance);
      // Before the session exists: a writer already in someone else's transaction refuses this one and is not rolled back for it.
      writer.exec("BEGIN IMMEDIATE");
      let active = true;
      const check = () => {
        if (!active) throw new ActionError("actions.forbidden", "事务已结束，不能继续访问");
        // SQLite rolls the whole transaction back by itself on some errors (SQLITE_FULL, IOERR, NOMEM); a statement after that would
        // land in autocommit, half of the plugin's write.
        if (!connections.inTransaction()) throw new ActionError("actions.forbidden", "事务已被数据库回滚，不能继续访问");
        permitWrite();
      };
      // A transaction that touched no row is no change to tell the pages about (Schedule reconciles every few seconds).
      let savepoints = 0, wrote = false;
      let record: ProjectTrustedDecision | undefined;
      /** The open savepoints, innermost last, and where the after-commit effects stood when each opened. */
      const points: Array<{ readonly name: string; readonly effects: number }> = [];
      const innermost = (name: string) => {
        if (points.at(-1)?.name !== name) throw new ActionError("actions.forbidden", "只能结束最内层的保存点");
        return points.at(-1)!;
      };
      const undo = (point: { readonly name: string; readonly effects: number }) => {
        binding.rewind(point.effects);
        writer.exec(`ROLLBACK TO ${point.name}`);
      };
      const savepointOpen = () => {
        check();
        // The point's name is the platform's: nothing the plugin passes reaches the SQL text.
        const point = { name: `plugin_savepoint_${++savepoints}`, effects: binding.mark() };
        writer.exec(`SAVEPOINT ${point.name}`);
        points.push(point);
        return point.name;
      };
      const savepointAbandon = (name: string) => {
        const point = innermost(name);
        points.pop();
        try {
          if (connections.inTransaction()) { undo(point); writer.exec(`RELEASE ${point.name}`); }
        } catch (rollbackError) { hostLog.error("plugin_database", "savepoint_rollback_failed", rollbackError); }
      };
      const savepointClose = (name: string, keep: boolean) => {
        const point = innermost(name);
        try {
          check();
          if (!keep) undo(point);
          writer.exec(`RELEASE ${point.name}`);
          points.pop();
        } catch (error) {
          savepointAbandon(name);
          throw error;
        }
      };
      const handle: PluginDatabaseTransaction | PluginProjectDatabaseTransaction = Object.freeze({ ...reads(writer, check),
        ...(journal ? { journal: journal.writer(check) } : {}),
        get decision() { check(); return record === undefined ? undefined : structuredClone(record); },
        run(sql: string, parameters: readonly PluginSqlValue[] = []) {
          check();
          assertWriteStatement(sql);
          connections.check?.(writer, sql, parameters, "write");
          const result = perform(writer, sql, parameters, "write", () => prepared(writer, sql).run(...parameters) as { changes: number | bigint });
          if (Number(result.changes) > 0) wrote = true;
          return result;
        },
        savepoint<T>(body: () => { readonly keep: boolean; readonly value: T }): T {
          const point = savepointOpen();
          let result: { readonly keep: boolean; readonly value: T };
          try {
            result = body();
            requireSynchronous(result, "插件数据库保存点必须同步完成，不能包含异步等待");
          } catch (error) {
            savepointAbandon(point);
            throw error;
          }
          savepointClose(point, result.keep);
          return result.value;
        },
      });
      const binding = bindPluginTransaction(handle, client, check);
      const finish = () => {
        active = false;
        binding.close();
      };
      const rollback = () => {
        if (!active) return;
        try { if (connections.inTransaction()) writer.exec("ROLLBACK"); }
        catch (rollbackError) { hostLog.error("plugin_database", "rollback_failed", rollbackError); }
        finish();
      };
      try {
        if (decision) record = connections.joinProjectDecision!(decision, check);
      } catch (error) {
        rollback();
        throw error;
      }
      return {
        handle, savepointOpen, savepointClose, savepointAbandon, rollback,
        commit() {
          try {
            if (points.length > 0) throw new ActionError("actions.forbidden", "保存点未结束，不能提交事务");
            if (record) connections.freezeProjectOutcome?.(record);
            check();
            writer.exec("COMMIT");
            if (wrote || record) try { connections.committed?.(); } catch { /* the write is done */ }
          } catch (error) {
            rollback();
            throw error;
          }
          finish();
          decisionControl?.submit();
          binding.committed();
        },
      };
    },
  };
  databaseSteps.set(client, steps);
  return client;
}

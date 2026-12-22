import { hostLog } from "@molis-ai/molis-work-host-base";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { type PluginDatabase, type PluginDatabaseDeclaration, type PluginDatabaseReader, type PluginDatabaseTransaction, type PluginJournalReader, type PluginJournalWriter, type PluginSqlRow, type PluginSqlValue, type PluginWriteOptions, type PluginStartContext, PROJECT_JOURNAL_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ProjectTrustedDecision } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { assertPluginActionCurrent, assertPluginReadCurrent, awaitPluginEffect, currentPluginInvocation, inertAfterStop, inPluginInstance, type PluginInstance, pluginSceneEffectPassed, type StoppedServiceCalls } from "@molis-ai/molis-work-plugin-runtime";
import { type AfterCommit, type JournalSqliteDatabase, type LibraryTransactionHooks, type LocalSqliteJournal, readSqlStatementShape, runLibraryTransaction } from "@molis-ai/molis-work-storage";
import { type ProjectReviewCommit, projectReviewCommitControl, projectReviewForWrite } from "./project-review-commands.js";

/**
 * What the project's journal is made of for one installation (PG-094 S9-0): the project and the actor the Host runs its plugins as
 * are the Host's to say, and the two journals are the storage package's own, one on each connection the plugin's tables use.
 * `events` and `idempotency_records` stay the storage package's tables (`tooling/gates/table-owners.json` is unchanged): a plugin
 * reaches them only through these methods, never by a statement.
 *
 * The journal is shared by every owner of the project, so each plugin has its own part of it: the names it writes (an event's type
 * and object type, an idempotency operation) are stored under its `plugin_uuid` and a colon, and it reads, counts and looks up only
 * those. The separator is a colon because no owner id (a plugin UUID, or a platform owner such as `system.shelf`) contains one: with
 * a dot, an owner `a` would own the names of an owner `a.b` (its namespace would contain the other's), and bare names would collide.
 * The plugin passes and gets back bare names; it never sees, and cannot pass, the namespace.
 */
export interface ProjectJournalPorts {
  readonly project_id: string;
  /** The one actor a write may name outside every action (a route, a timer, `start`): there is no caller to ask. */
  readonly actor_id: string;
  /** Over the connection a write transaction runs on, so a journal row joins the plugin's own rows in one transaction. */
  readonly writer: LocalSqliteJournal<JournalSqliteDatabase>;
  /** Over the read-only connection of the same library. */
  readonly reader: LocalSqliteJournal<JournalSqliteDatabase>;
}

/** The journal the client adds to a database and to each of its write transactions; `check` is what that handle asks first. */
export interface ProjectJournalBinding {
  reader(check: () => void): PluginJournalReader;
  writer(check: () => void): PluginJournalWriter;
}

/**
 * Inside an action the actor of a row is the action's caller, or the author the Host records for it (`audit_actor_id`); outside
 * every action, the actor the project's plugins run as. A plugin cannot write a row in someone else's name, and cannot read or
 * claim another actor's idempotency record: the key is (project, actor, operation, key), and the actor is not the plugin's to choose.
 */
function assertActor(instance: PluginInstance, host_actor: string, actorId: string): void {
  const scope = currentPluginInvocation();
  const allowed = inPluginInstance(scope, instance) ? [scope!.caller.actor_id, scope!.caller.audit_actor_id] : [host_actor];
  if (!allowed.includes(actorId)) throw new ActionError("actions.forbidden", "Journal actor does not match the caller", { text_key: "common.error.forbidden" });
}

/**
 * `owner` is the `plugin_id` of the installation this binding was made for. Inside an action the handle is only usable by the call of
 * the same installation (`check` refuses any other, and `assertActor` runs under the same instance), so the owner of a call is the plugin
 * it runs in; outside every action it is the installation's own. It is never an argument of a journal call.
 */
export function projectJournalBinding(ports: ProjectJournalPorts, authorize: (permission: string) => void, instance: PluginInstance, owner: string): ProjectJournalBinding {
  const { project_id: projectId } = ports;
  if (owner.includes(":")) throw new Error("Plugin journal namespace owner contains a colon");
  const namespace = `${owner}:`;
  const named = (name: string) => namespace + name;
  const bare = (name: string) => name.slice(namespace.length);
  const permit = (check: () => void) => () => { check(); authorize(PROJECT_JOURNAL_PERMISSION); };
  const actor = (actorId: string) => assertActor(instance, ports.actor_id, actorId);
  const reads = (journal: LocalSqliteJournal<JournalSqliteDatabase>, ask: () => void): PluginJournalReader => ({
    eventCursor(objectType) { ask(); return journal.ownedEventCursor(projectId, namespace, objectType === undefined ? undefined : named(objectType)); },
    readEventsDescending() {
      ask();
      return journal.readOwnedEventsDescending(projectId, namespace).map(event => ({ ...event, type: bare(event.type), object_type: bare(event.object_type) }));
    },
    getIdempotency(actorId, operation, key) { ask(); actor(actorId); return journal.getIdempotency(projectId, actorId, named(operation), key); },
  });
  return {
    reader: check => reads(ports.reader, permit(check)),
    writer(check) {
      const ask = permit(check);
      const writer: PluginJournalWriter = {
        ...reads(ports.writer, ask),
        appendEvent(input) {
          ask(); actor(input.actorId);
          return ports.writer.appendEvent({ ...input, projectId, type: named(input.type), objectType: named(input.objectType) });
        },
        putIdempotency(input) { ask(); actor(input.actorId); ports.writer.putIdempotency({ ...input, projectId, operation: named(input.operation) }); },
      };
      return Object.freeze(writer);
    },
  };
}

interface Transaction {
  readonly owner: PluginDatabase;
  readonly check: () => void;
  readonly hooks: Pick<LibraryTransactionHooks, "beforeCommit" | "afterCommit">;
}
const active = new WeakMap<PluginDatabaseTransaction, Transaction>();
const ownerAliases = new WeakMap<PluginDatabase, PluginDatabase>();

/** Link a wrapped `PluginDatabase` facade (e.g. `withArtifactRootStore`) to the original database owner that opens its transactions. */
export function aliasPluginDatabaseOwner(alias: PluginDatabase, original: PluginDatabase): void {
  ownerAliases.set(alias, ownerAliases.get(original) ?? original);
}

/**
 * Only the database owner opens this binding, for the lifetime of its synchronous write body. The before- and after-commit effects are the
 * library transaction's own (`runLibraryTransaction`): a rollback or a rolled-back savepoint drops them there.
 */
export function bindPluginTransaction(handle: PluginDatabaseTransaction, owner: PluginDatabase, check: () => void,
  hooks: Pick<LibraryTransactionHooks, "beforeCommit" | "afterCommit">) {
  active.set(handle, { owner, check, hooks });
  return { close() { active.delete(handle); } };
}

/**
 * Platform services join the exact live transaction, without handing out its connection. `beforeCommit` is for the Host's own bookkeeping
 * that must be on disk with the write (a derived index's mark); like the rest, it never reaches the plugin.
 */
export function joinPluginTransaction<T>(owner: PluginDatabase, handle: PluginDatabaseTransaction,
  write: (afterCommit: AfterCommit, check: () => void, beforeCommit: AfterCommit) => T): T {
  const transaction = active.get(handle);
  const resolvedOwner = ownerAliases.get(owner) ?? owner;
  const check = () => {
    if (!transaction || transaction.owner !== resolvedOwner || active.get(handle) !== transaction) {
      throw new ActionError("actions.forbidden", "Expected a live transaction from this plugin's project database", { text_key: "common.error.forbidden" });
    }
    transaction.check();
  };
  check();
  const result = write((effect, once) => {
    check();
    transaction!.hooks.afterCommit(effect, once);
  }, check, (effect, once) => {
    check();
    transaction!.hooks.beforeCommit(effect, once);
  });
  requireSynchronous(result, "Scheduled writes must complete synchronously in the active transaction");
  check();
  return result;
}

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
 * A plugin database's write in its two halves, for the ExtensionHost's database bridge (`extension-host/host-adapters.ts`), whose
 * plugin may wait for a check of its own in its worker (`PluginWriteOptions.before`). The same halves `transaction` runs, with nothing
 * between them but that wait.
 */
export interface PluginDatabaseWrites {
  /** The checks before it, with the running call's own `beforeEffect` (`awaitPluginEffect`). */
  prepare(): Promise<void>;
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
    async transaction<T>(write: (transaction: PluginDatabaseTransaction) => T, options?: PluginWriteOptions): Promise<T> {
      await prepare();
      await options?.before?.();
      return writeNow(write);
    },
  });
  async function prepare(): Promise<void> {
    permitWrite();
    await awaitPluginEffect();
  }
  function writeNow<T>(write: (transaction: PluginDatabaseTransaction) => T): T {
    permitWrite();
    const scope = currentPluginInvocation();
    if (scope && "scene" in scope && !pluginSceneEffectPassed(scope)) throw new ActionError("actions.forbidden", "A scene callback writes only after its beforeEffect returned", { text_key: "common.error.forbidden" });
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
  databaseWrites.set(client, { prepare, writeNow });
  return client;
}

/**
 * BL-411: the context one activation's plugin is given, whose services do nothing for code the plugin left running once the
 * activation stopped (`stopped()`: its `stop` hook returned, or it never started), instead of throwing a refusal nothing catches
 * into the Home's process. Each such call is counted in `calls`; the first of each method by this instance writes one log line,
 * which names the plugin, the service and the method, never what the call was given.
 */
export function servicesUntilStopped(context: PluginStartContext, stopped: () => boolean, calls: StoppedServiceCalls): PluginStartContext {
  const source = context.services;
  if (!source) return context;
  const instance = { install_id: context.install_id, installation_generation: context.installation_generation };
  // Wrap the service tree once, when the activation first asks for it.
  let services: PluginStartContext["services"];
  return Object.freeze({ ...context, get services() {
    if (services) return services;
    const guarded = inertAfterStop(source, stopped, call => {
      if (calls.note(instance, call)) {
        hostLog.warn("plugins", "stopped_service_call", undefined, { plugin_id: context.plugin_id, install_id: context.install_id, service: call.service, method: call.method });
      }
    });
    // The database copy needs the same ExtensionHost write-halves and transaction owner.
    if (source.database && guarded.database) {
      aliasPluginDatabaseOwner(guarded.database, source.database);
      const writes = pluginDatabaseWrites(source.database);
      if (writes) registerDatabaseWrites(guarded.database, writes);
    }
    return services = guarded;
  } });
}

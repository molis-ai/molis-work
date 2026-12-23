import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabaseReader, PluginDatabaseTransaction, PluginJournalReader, PluginJournalWriter, PluginSqlValue } from "@molis-ai/molis-work-contracts/platform/plugin";

const storageErrors = defineErrorCodes("goals.storage", {
  no_window: "internal",
  window_conflict: "internal",
  read_only: "conflict",
  parameter_invalid: "internal",
  async_body: "internal",
});

/** What the two modules' repositories call a statement: the platform handle's `get`/`all`/`run`, in the shape of the project connection's statements. */
interface PluginSqliteStatement {
  all(...parameters: unknown[]): unknown[];
  get(...parameters: unknown[]): unknown;
  run(...parameters: unknown[]): { changes: number | bigint };
}

/** Structurally the `GoalsSqliteDatabase` of the Goals module and the `GovernanceSqliteDatabase` of Governance (checked where they meet). */
export interface PluginSqliteDatabase {
  prepare(sql: string): PluginSqliteStatement;
  transaction<T>(operation: () => T): (() => T) & { immediate(): T };
  savepoint<T>(body: () => { readonly keep: boolean; readonly value: T }): T;
}

interface SqliteWindow {
  readonly reader: PluginDatabaseReader;
  /** Absent in a read window: nothing written there commits, so a write is refused. */
  readonly transaction: PluginDatabaseTransaction | null;
  /** The project's journal as this window sees it: the transaction's own (it writes) in a write window, the read-only one in a read window. */
  readonly journal: PluginJournalReader | PluginJournalWriter | null;
}

/**
 * The platform's statement handle, as the Goals and Governance repositories take their database (PG-094 S11). Both were written
 * over a synchronous connection they held for as long as the Host did; a plugin's connection is one it is lent for a single call,
 * and a transaction is a handle the scheduler gives to the write that began it. So the repositories are built once, when the plugin
 * starts, over this object, and each call lends it its handle for the length of one synchronous body (`read`, `write`).
 *
 * The window is the whole of the borrowing, and it is closed the moment the body returns or throws:
 * - a statement, a transaction or a savepoint asked for outside a window is refused (`goals.storage.no_window`), which is what an
 *   `await` inside a repository call would meet, or a statement kept from a call that has ended;
 * - a window opened inside another is refused (`goals.storage.window_conflict`), so two calls never share a handle;
 * - an async body is refused (`goals.storage.async_body`) and, in a write window, the platform rolls the transaction back.
 *
 * `transaction(op).immediate()` is the platform's savepoint, with `keep: true`: the plugin's own writes already belong to the one
 * transaction the call runs in, so what the old connection's nested transaction gave (undo what this operation wrote when it
 * throws) is what the savepoint gives, and nothing commits earlier than the call does.
 */
export class PluginSqlite implements PluginSqliteDatabase {
  private window: SqliteWindow | null = null;

  /** Runs `body` with the read-only connection. Writes in it are refused (`goals.storage.read_only`). */
  read<T>(reader: PluginDatabaseReader, body: () => T, journal: PluginJournalReader | null = null): T {
    return this.open({ reader, transaction: null, journal }, body);
  }

  /** Runs `body` inside the write transaction the platform has begun for this call. */
  write<T>(transaction: PluginDatabaseTransaction, body: () => T): T {
    return this.open({ reader: transaction, transaction, journal: (transaction as { journal?: PluginJournalWriter }).journal ?? null }, body);
  }

  /** The transaction of this window, for the platform services that join it (Attention, Context Ledger). A read window has none. */
  joined(what: string): PluginDatabaseTransaction {
    return this.writer(what);
  }

  currentDecision() {
    return this.writer("read the current decision").decision;
  }

  /** The project's journal for a read; the window must have been given one. */
  journalReader(): PluginJournalReader {
    const { journal } = this.current();
    if (!journal) throw storageErrors.no_window("No project journal in the current database window", { key: "common.error.internal" });
    return journal;
  }

  /** The project's journal for a write: only a write window has it, in the same transaction as the rows. */
  journalWriter(what: string): PluginJournalWriter {
    this.writer(what);
    const { journal } = this.current();
    if (!journal || !("appendEvent" in journal)) throw storageErrors.no_window("No writable journal in the current database window", { key: "common.error.internal" });
    return journal;
  }

  prepare(sql: string): PluginSqliteStatement {
    return {
      get: (...parameters) => this.current().reader.get(sql, bind(parameters)) ?? undefined,
      all: (...parameters) => this.current().reader.all(sql, bind(parameters)),
      run: (...parameters) => ({ changes: this.writer("write").run(sql, bind(parameters)).changes }),
    };
  }

  transaction<T>(operation: () => T): (() => T) & { immediate(): T } {
    const run = (): T => {
      const { transaction } = this.current();
      return transaction ? transaction.savepoint(() => ({ keep: true, value: operation() })) : operation();
    };
    return Object.assign(run, { immediate: run });
  }

  savepoint<T>(body: () => { readonly keep: boolean; readonly value: T }): T {
    return this.writer("create a savepoint").savepoint(body);
  }

  private open<T>(next: SqliteWindow, body: () => T): T {
    if (this.window) throw storageErrors.window_conflict("Nested Goals database window", { key: "common.error.internal" });
    this.window = next;
    try {
      const result = body();
      if (isThenable(result)) {
        result.then(undefined, () => undefined);
        throw storageErrors.async_body("Goals database callback returned a promise", { key: "common.error.internal" });
      }
      return result;
    } finally {
      this.window = null;
    }
  }

  private current(): SqliteWindow {
    if (!this.window) throw storageErrors.no_window("No active Goals database window", { key: "common.error.internal" });
    return this.window;
  }

  private writer(what: string): PluginDatabaseTransaction {
    const { transaction } = this.current();
    if (!transaction) throw storageErrors.read_only(`Cannot ${what} in a read-only database window`, { key: "common.error.conflict" });
    return transaction;
  }
}

function bind(parameters: readonly unknown[]): PluginSqlValue[] {
  return parameters.map((value, index) => {
    if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "bigint" || value instanceof Uint8Array) return value;
    throw storageErrors.parameter_invalid(`Invalid SQL parameter ${index + 1} of type ${typeof value}`, { key: "common.error.internal" });
  });
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";
}

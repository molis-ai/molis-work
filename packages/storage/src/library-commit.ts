import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";

/** What runs once a library's transaction has committed; `once` keeps a single copy of the same function. */
export type AfterCommit = (effect: () => void, once?: boolean) => void;

/**
 * What a transaction body is handed: before-commit and after-commit effects, and savepoints that drop the effects they registered when
 * rolled back.
 */
export interface LibraryTransactionHooks {
  /**
   * Runs after `check` and right before `COMMIT`, in the order registered, still inside the transaction: one that throws rolls the
   * transaction back. For the host's own bookkeeping that must be on disk before the library's write is (a derived index's dirty mark);
   * the host never hands it to a plugin.
   */
  readonly beforeCommit: AfterCommit;
  readonly afterCommit: AfterCommit;
  /** A savepoint around a synchronous `body`: rolled back (with its effects) when `keep` is false or when it throws. */
  savepoint<T>(body: () => { readonly keep: boolean; readonly value: T }): T;
}

/** The one connection a library's transaction runs on. */
export interface LibraryCommitConnection {
  exec(sql: string): unknown;
  /** Whether the connection is still inside the transaction; SQLite rolls some failures back by itself (SQLITE_FULL, IOERR, NOMEM). */
  inTransaction(): boolean;
}

export interface LibraryTransactionOptions {
  /** Asked after a savepoint's body and before `COMMIT`: whatever made the transaction allowed must still hold. */
  readonly check?: () => void;
  /** Told when a `ROLLBACK` itself fails; the original error is still the one thrown. */
  readonly rollbackFailed?: (error: unknown) => void;
  /** Runs once the transaction is over, committed or not, before anything after the commit. */
  readonly ended?: () => void;
  /** Runs right after `COMMIT`, before the after-commit effects; if it throws, the effects do not run. */
  readonly committed?: () => void;
}

/** What a library transaction's body may hand back: anything but a promise. */
export type LibraryTransactionResult<T> = T extends PromiseLike<unknown> ? never : T;

/**
 * The one place a library's write transaction begins, commits and rolls back: `BEGIN IMMEDIATE`, the synchronous `body`, `COMMIT`; on a throw or
 * a body that returns a promise, `ROLLBACK`. Effects registered with `beforeCommit` run after `check` and before `COMMIT` (a throw rolls back);
 * those registered with `afterCommit` run only after `COMMIT` succeeded, in the order registered; a rollback drops them all and a rolled-back
 * savepoint drops those registered inside it. Hooks used once the transaction is over are refused.
 * The type refuses a body that returns a promise; one that gets through anyway is refused when it returns. An effect that throws stops
 * the ones after it and reaches the caller as is, with the library already committed.
 */
export function runLibraryTransaction<T>(connection: LibraryCommitConnection, body: (hooks: LibraryTransactionHooks) => LibraryTransactionResult<T>,
  options: LibraryTransactionOptions = {}): T {
  const before: Array<() => void> = [], effects: Array<() => void> = [];
  let open = true, savepoints = 0;
  const register = (list: Array<() => void>) => (effect: () => void, once?: boolean) => {
    live();
    if (!once || !list.includes(effect)) list.push(effect);
  };
  const live = () => {
    if (!open) throw new ActionError("actions.forbidden", "Transaction has ended", { text_key: "common.error.forbidden" });
  };
  const rollBack = (sql: string) => {
    try { if (connection.inTransaction()) connection.exec(sql); }
    catch (error) { options.rollbackFailed?.(error); }
  };
  const hooks: LibraryTransactionHooks = Object.freeze({
    beforeCommit: register(before),
    afterCommit: register(effects),
    savepoint<V>(savepointBody: () => { readonly keep: boolean; readonly value: V }): V {
      live();
      // The point's name is the primitive's: nothing a caller passes reaches the SQL text.
      const name = `library_savepoint_${++savepoints}`, beforeMark = before.length, mark = effects.length;
      connection.exec(`SAVEPOINT ${name}`);
      const undo = () => {
        before.length = beforeMark;
        effects.length = mark;
        connection.exec(`ROLLBACK TO ${name}`);
      };
      try {
        const result = savepointBody();
        requireSynchronous(result, "Savepoint callback must be synchronous");
        options.check?.();
        if (!result.keep) undo();
        connection.exec(`RELEASE ${name}`);
        return result.value;
      } catch (error) {
        try {
          if (connection.inTransaction()) {
            undo();
            connection.exec(`RELEASE ${name}`);
          }
        } catch (rollbackError) { options.rollbackFailed?.(rollbackError); }
        throw error;
      }
    },
  });
  // Outside the `try`: a connection already in someone else's transaction refuses this one and is not rolled back for it.
  connection.exec("BEGIN IMMEDIATE");
  let result: T;
  try {
    result = body(hooks) as T;
    requireSynchronous(result, "Transaction callback must be synchronous");
    options.check?.();
    for (const effect of before) effect();
    connection.exec("COMMIT");
  } catch (error) {
    rollBack("ROLLBACK");
    throw error;
  } finally {
    open = false;
    options.ended?.();
  }
  options.committed?.();
  for (const effect of effects) effect();
  return result;
}

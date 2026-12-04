import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";

/** What runs once a library's transaction has committed; `once` keeps a single copy of the same function. */
export type AfterCommit = (effect: () => void, once?: boolean) => void;

/** What a transaction body is handed: after-commit effects, and savepoints that drop the effects they registered when rolled back. */
export interface LibraryTransactionHooks {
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
 * One open library transaction, as steps: the same transaction `runLibraryTransaction` runs in one synchronous turn, for a body that does not
 * run in the caller's own turn (the ExtensionHost's database bridge runs one blocking call each, the body living in the plugin's worker).
 * Every member is refused once the transaction committed or rolled back, except `rollback`, which then does nothing.
 */
export interface LibraryTransactionSteps {
  readonly hooks: LibraryTransactionHooks;
  /** Opens a savepoint and returns its name (the primitive's own). */
  savepointOpen(): string;
  /** The innermost savepoint's body returned: `check`, keep its writes or undo them (with its effects), then release it. */
  savepointClose(name: string, keep: boolean): void;
  /** The innermost savepoint's body threw: undo its writes and effects and release it. */
  savepointAbandon(name: string): void;
  /** `check` once more and `COMMIT`, then `committed` and the after-commit effects; a refusal rolls back and is thrown. */
  commit(): void;
  /** `ROLLBACK`, dropping every effect. */
  rollback(): void;
}

/**
 * The one place a library's write transaction begins, commits and rolls back. `BEGIN IMMEDIATE` runs here, before anything else: a connection
 * already in someone else's transaction refuses this one and is not rolled back for it. Effects registered with `afterCommit` run only after
 * `COMMIT` succeeded, in the order registered; a rollback drops them all and a rolled-back savepoint drops those registered inside it. An
 * effect that throws stops the ones after it and reaches the caller as is, with the library already committed.
 */
export function openLibraryTransaction(connection: LibraryCommitConnection, options: LibraryTransactionOptions = {}): LibraryTransactionSteps {
  connection.exec("BEGIN IMMEDIATE");
  const effects: Array<() => void> = [];
  /** The open savepoints, innermost last, and where the effects stood when each opened. */
  const points: Array<{ readonly name: string; readonly effects: number }> = [];
  let open = true, savepoints = 0;
  const live = () => {
    if (!open) throw new ActionError("actions.forbidden", "事务已结束，不能继续访问");
  };
  const innermost = (name: string) => {
    live();
    if (points.at(-1)?.name !== name) throw new ActionError("actions.forbidden", "只能结束最内层的保存点");
    return points.at(-1)!;
  };
  const undo = (point: { readonly name: string; readonly effects: number }) => {
    effects.length = point.effects;
    connection.exec(`ROLLBACK TO ${point.name}`);
  };
  const end = () => {
    open = false;
    options.ended?.();
  };
  const steps: LibraryTransactionSteps = {
    hooks: Object.freeze({
      afterCommit(effect: () => void, once?: boolean) {
        live();
        if (!once || !effects.includes(effect)) effects.push(effect);
      },
      savepoint<V>(body: () => { readonly keep: boolean; readonly value: V }): V {
        const name = steps.savepointOpen();
        let result: { readonly keep: boolean; readonly value: V };
        try {
          result = body();
          requireSynchronous(result, "保存点必须同步完成，不能包含异步等待");
        } catch (error) {
          steps.savepointAbandon(name);
          throw error;
        }
        steps.savepointClose(name, result.keep);
        return result.value;
      },
    }),
    savepointOpen() {
      live();
      // The point's name is the primitive's: nothing a caller passes reaches the SQL text.
      const point = { name: `library_savepoint_${++savepoints}`, effects: effects.length };
      connection.exec(`SAVEPOINT ${point.name}`);
      points.push(point);
      return point.name;
    },
    savepointAbandon(name: string) {
      const point = innermost(name);
      points.pop();
      try {
        if (connection.inTransaction()) {
          undo(point);
          connection.exec(`RELEASE ${point.name}`);
        }
      } catch (rollbackError) { options.rollbackFailed?.(rollbackError); }
    },
    savepointClose(name: string, keep: boolean) {
      const point = innermost(name);
      try {
        options.check?.();
        if (!keep) undo(point);
        connection.exec(`RELEASE ${point.name}`);
        points.pop();
      } catch (error) {
        steps.savepointAbandon(name);
        throw error;
      }
    },
    commit() {
      live();
      try {
        if (points.length > 0) throw new ActionError("actions.forbidden", "保存点未结束，不能提交事务");
        options.check?.();
        connection.exec("COMMIT");
      } catch (error) {
        steps.rollback();
        throw error;
      }
      end();
      options.committed?.();
      for (const effect of effects) effect();
    },
    rollback() {
      if (!open) return;
      try { if (connection.inTransaction()) connection.exec("ROLLBACK"); }
      catch (error) { options.rollbackFailed?.(error); }
      finally { end(); }
    },
  };
  return steps;
}

/**
 * `openLibraryTransaction` in one synchronous turn: `BEGIN IMMEDIATE`, the synchronous `body`, `COMMIT`; on a throw or a body that returns a
 * promise, `ROLLBACK`. The type refuses a body that returns a promise; one that gets through anyway is refused when it returns.
 */
export function runLibraryTransaction<T>(connection: LibraryCommitConnection, body: (hooks: LibraryTransactionHooks) => LibraryTransactionResult<T>,
  options: LibraryTransactionOptions = {}): T {
  const steps = openLibraryTransaction(connection, options);
  let result: T;
  try {
    result = body(steps.hooks) as T;
    requireSynchronous(result, "事务必须同步完成，不能包含异步等待");
  } catch (error) {
    steps.rollback();
    throw error;
  }
  steps.commit();
  return result;
}

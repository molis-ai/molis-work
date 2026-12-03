/**
 * The worker side of the services that do not cross as plain functions (their Host side is `host-adapters.ts`). Today that is the
 * plugin's database: `transaction(beforeEffect, write)` takes a synchronous body, and the Host cannot run a body that lives in another
 * thread inside its own synchronous call. So the transaction runs here, step by step, each step one blocking call into the Host on the
 * plugin's own connection (`ExtensionHostDatabaseSession`): the Host checks the call before the plugin's wait, then opens the
 * transaction, runs each statement and savepoint the body makes, and commits or rolls back. The rules are the Host's, unchanged.
 *
 * Bundled into the worker: nothing but this directory.
 */
import type { ExtensionHostDatabaseBridge, ExtensionHostDatabaseSession } from "./database-bridge-types.js";

const thenable = (value: unknown): value is PromiseLike<unknown> => !!value && (typeof value === "object" || typeof value === "function")
  && typeof (value as { then?: unknown }).then === "function";

/** The Host's `actions.async_required`, raised here: the Host rebuilds it as its own error from the code. */
function asyncRequired(value: PromiseLike<unknown>, message: string): Error {
  void Promise.resolve(value).catch(() => undefined);
  return Object.assign(new Error(message), { name: "ActionError", code: "actions.async_required" });
}

export function adaptFromHost(tag: string, bridged: Record<string, unknown>): unknown {
  if (tag === "database") return database(bridged as unknown as ExtensionHostDatabaseBridge);
  throw new Error(`The ExtensionHost does not know the bridged service ${tag}`);
}

function database(bridge: ExtensionHostDatabaseBridge) {
  const { prepare, begin, ...reads } = bridge;
  return Object.freeze({
    ...reads,
    async transaction<T>(beforeEffect: () => Promise<void>, write: (transaction: unknown) => T): Promise<T> {
      prepare();
      await beforeEffect();
      const session = begin();
      let result: T;
      try {
        result = write(transactionHandle(session));
        if (thenable(result)) throw asyncRequired(result, "插件数据库事务必须同步完成，不能包含异步等待");
        session.commit();
      } catch (error) {
        session.rollback();
        throw error;
      }
      return result;
    },
  });
}

function transactionHandle(session: ExtensionHostDatabaseSession) {
  return Object.freeze({
    get: session.get, all: session.all, run: session.run,
    ...(session.journal ? { journal: session.journal } : {}),
    get decision() { return session.decision(); },
    savepoint<T>(body: () => { readonly keep: boolean; readonly value: T }): T {
      const point = session.savepoint_open();
      let result: { readonly keep: boolean; readonly value: T };
      try {
        result = body();
        if (thenable(result)) throw asyncRequired(result, "插件数据库保存点必须同步完成，不能包含异步等待");
      } catch (error) {
        session.savepoint_abandon(point);
        throw error;
      }
      session.savepoint_close(point, result.keep);
      return result.value;
    },
  });
}

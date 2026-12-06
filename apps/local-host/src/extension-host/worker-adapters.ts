/**
 * The worker side of the services that do not cross as plain functions (their Host side is `host-adapters.ts`). Today that is the
 * plugin's database: `transaction(beforeEffect, write)` awaits `beforeEffect` here, then hands the Host its synchronous body (`write`):
 * the Host opens the transaction and calls the body back, every statement and savepoint the body makes is a call from inside that call,
 * and the Host commits when the body returns or rolls back when it throws. The rules are the Host's, unchanged; the result stays here.
 *
 * Bundled into the worker: nothing but this directory.
 */
import type { ExtensionHostDatabaseBridge, ExtensionHostTransaction } from "./database-bridge-types.js";
import { sameHandle } from "./marshal.js";

const thenable = (value: unknown): value is PromiseLike<unknown> => !!value && (typeof value === "object" || typeof value === "function")
  && typeof (value as { then?: unknown }).then === "function";

/** The Host's `actions.async_required`, raised here: the Host rebuilds it as its own error from the code. */
function asyncRequired(value: PromiseLike<unknown>, message: string): Error {
  void Promise.resolve(value).catch(() => undefined);
  return Object.assign(new Error(message), { name: "ActionError", code: "actions.async_required" });
}

export function adaptFromHost(tag: string, bridged: Record<string, unknown>): unknown {
  if (tag === "database") return database(bridged as ExtensionHostDatabaseBridge);
  throw new Error(`The ExtensionHost does not know the bridged service ${tag}`);
}

function database(bridge: ExtensionHostDatabaseBridge) {
  const { prepare, write, ...reads } = bridge;
  return Object.freeze({
    ...reads,
    async transaction<T>(beforeEffect: () => Promise<void>, body: (transaction: unknown) => T): Promise<T> {
      prepare();
      await beforeEffect();
      let result!: T;
      ownErrors(call => write(transaction => call(() => {
        result = body(transactionHandle(transaction));
        if (thenable(result)) throw asyncRequired(result, "插件数据库事务必须同步完成，不能包含异步等待");
      })));
      return result;
    },
  });
}

/**
 * Run a call into the Host that calls the plugin's code back (`call` wraps that code). When the plugin's code threw, the Host rolled back
 * and passed the error on: the plugin gets back its own error, as in process, not the Host's copy of it. An error of the Host's own (the
 * transaction held the Host too long, and the plugin's code then threw on the ended transaction) stays the Host's.
 */
function ownErrors(host: (call: <R>(code: () => R) => R) => void): void {
  let thrown: { readonly error: unknown } | undefined;
  try {
    host(code => {
      try { return code(); } catch (error) { thrown = { error }; throw error; }
    });
  } catch (error) {
    const copy = thrown && (error as { message?: unknown })?.message === (thrown.error as { message?: unknown })?.message;
    throw copy ? thrown!.error : error;
  }
}

/** The plugin's transaction handle; handed back to a Host service, it is the Host's transaction. */
function transactionHandle(transaction: ExtensionHostTransaction) {
  return sameHandle(Object.freeze({
    get: transaction.get, all: transaction.all, run: transaction.run,
    ...(transaction.journal ? { journal: transaction.journal } : {}),
    get decision() { return transaction.decision(); },
    savepoint<T>(body: () => { readonly keep: boolean; readonly value: T }): T {
      let value!: T;
      ownErrors(call => transaction.savepoint(() => call(() => {
        const result = body();
        if (thenable(result)) throw asyncRequired(result, "插件数据库保存点必须同步完成，不能包含异步等待");
        value = result.value;
        return result.keep === true;
      })));
      return value;
    },
  }), transaction);
}

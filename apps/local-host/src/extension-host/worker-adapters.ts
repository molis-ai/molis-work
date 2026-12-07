/**
 * The worker side of the services that do not cross as plain functions (their Host side is `host-adapters.ts`). Today that is the
 * plugin's database: `transaction(beforeEffect, write)` awaits `beforeEffect` here, then hands the Host its synchronous body (`write`):
 * the Host opens the transaction and calls the body back, every statement and savepoint the body makes is a call from inside that call,
 * and the Host commits when the body returns or rolls back when it throws. The rules are the Host's, unchanged; the result stays here.
 *
 * Bundled into the worker: nothing but this directory.
 */
import type { ExtensionHostDatabaseBridge, ExtensionHostProjectRowTransaction, ExtensionHostTransaction } from "./database-bridge-types.js";
import { sendHandlesAs } from "./marshal.js";

/** Maps frozen worker-side transaction / row handle objects back to their opaque Host-issued tokens without adding enumerable keys. */
const handleTokens = new WeakMap<object, string>();
sendHandlesAs(value => handleTokens.get(value));

const thenable = (value: unknown): value is PromiseLike<unknown> => !!value && (typeof value === "object" || typeof value === "function")
  && typeof (value as { then?: unknown }).then === "function";

/** The Host's `actions.async_required`, raised here: the Host rebuilds it as its own error from the code. */
function asyncRequired(value: PromiseLike<unknown>, message: string): Error {
  void Promise.resolve(value).catch(() => undefined);
  return Object.assign(new Error(message), { name: "ActionError", code: "actions.async_required" });
}

export function adaptFromHost(tag: string, bridged: Record<string, unknown>): unknown {
  if (tag === "database") return database(bridged as ExtensionHostDatabaseBridge);
  if (tag === "route_control") return routeControlHandle(bridged);
  throw new Error(`The ExtensionHost does not know the bridged service ${tag}`);
}

function routeControlHandle(bridged: Record<string, unknown>) {
  const { token, ...members } = bridged;
  const control = Object.freeze(members);
  if (typeof token === "string") handleTokens.set(control, token);
  return control;
}

function database(bridge: ExtensionHostDatabaseBridge) {
  const { prepare, write, writeProjectRow, ...reads } = bridge;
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
    ...(writeProjectRow ? {
      async transactionProjectRow<T>(id: string, body: (row: unknown) => T): Promise<T> {
        let result!: T;
        await ownErrorsAsync(call => writeProjectRow(id, row => call(() => {
          result = body(projectRowHandle(row));
          if (thenable(result)) throw asyncRequired(result, "固定成果事务必须同步完成");
        })));
        return result;
      },
    } : {}),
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

async function ownErrorsAsync(host: (call: <R>(code: () => R) => R) => Promise<void>): Promise<void> {
  let thrown: { readonly error: unknown } | undefined;
  try {
    await host(code => {
      try { return code(); } catch (error) { thrown = { error }; throw error; }
    });
  } catch (error) {
    const copy = thrown && (error as { message?: unknown })?.message === (thrown.error as { message?: unknown })?.message;
    throw copy ? thrown!.error : error;
  }
}

function transactionHandle(transaction: ExtensionHostTransaction) {
  const handle = Object.freeze({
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
  });
  handleTokens.set(handle, transaction.token);
  return handle;
}

function projectRowHandle(row: ExtensionHostProjectRowTransaction) {
  const handle = Object.freeze({
    read: row.read,
    compareAndSet: row.compareAndSet,
  });
  handleTokens.set(handle, row.token);
  return handle;
}

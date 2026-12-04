/**
 * The Host side of the services that do not cross as plain functions (their worker side is `worker-adapters.ts`). Today that is the
 * plugin's database: its `transaction(beforeEffect, write)` takes a synchronous body, which here lives in the plugin's worker. So the
 * database crosses as its steps (`pluginDatabaseSteps`): the checks before the plugin's wait, then `begin`, which opens the transaction
 * and gives the session its body's statements and savepoints run on, then `commit` or `rollback`. Every step is the in-process
 * transaction's own code, rules included; nothing here decides anything.
 *
 * A session opened in a call is the call's: once the call is over, or the plugin stopped, whatever it left open is rolled back
 * (`onServedCallEnd`), so a plugin that crashes or never commits leaves no transaction behind. Between two steps of an open session the
 * plugin is running its synchronous body: a silence there as long as `EXTENSION_HOST_SILENCE_MS` stops the plugin, so a body that never
 * returns does not hold its write connection forever (`watchServedSilence`). A body that keeps issuing statements runs as long as it runs. The session's functions are dropped with
 * the call too, and after `commit` or `rollback` every one of them is refused.
 *
 * The connection a bridged database writes on is the plugin's alone (the caller gives a client made over it): the body's statements
 * reach the Host one call at a time, and nothing else may run on that connection in between.
 */
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabase } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginDatabaseSteps, type PluginDatabaseSteps } from "../plugin-database-client.js";
import type { ExtensionHostDatabaseBridge, ExtensionHostDatabaseSession } from "./database-bridge-types.js";
import { onServedCallEnd, watchServedSilence } from "./served-call.js";
import { sendBridgesAs } from "./marshal.js";

/** From now on, a plugin database the Host hands a plugin in the ExtensionHost crosses as its steps. */
export function sendDatabaseBridges(): void {
  sendBridgesAs(value => {
    const steps = pluginDatabaseSteps(value);
    return steps ? { tag: "database", form: databaseBridge(value as PluginDatabase, steps) } : undefined;
  });
}

function databaseBridge(database: PluginDatabase, steps: PluginDatabaseSteps): ExtensionHostDatabaseBridge {
  // The database's other members (reads, the journal's reads, approval rules and history) cross as they are.
  const { transaction: _transaction, transactionProjectRow: _row, get, all, ...members } = database;
  return {
    ...members,
    get: (sql, parameters) => get(sql, parameters as never),
    all: (sql, parameters) => all(sql, parameters as never),
    prepare: () => steps.prepare(),
    begin(): ExtensionHostDatabaseSession {
      const session = steps.begin();
      const silence = watchServedSilence();
      onServedCallEnd(() => {
        silence.done();
        session.rollback();
      });
      let open = true;
      const live = <A extends unknown[], R>(step: (...args: A) => R) => (...args: A): R => {
        if (!open) throw new ActionError("actions.forbidden", "事务已结束，不能继续访问");
        try { return step(...args); } finally { silence.step(); }
      };
      const handle = session.handle as typeof session.handle & { journal?: Record<string, unknown> };
      // The journal writes in the same transaction: its calls are words from the plugin like a statement, and refused once it is over.
      const journal = handle.journal && Object.fromEntries(Object.entries(handle.journal).map(([name, member]) =>
        [name, typeof member === "function" ? live((...args: unknown[]) => (member as (...a: unknown[]) => unknown).apply(handle.journal, args)) : member]));
      return {
        get: live((sql, parameters) => handle.get(sql, parameters as never)),
        all: live((sql, parameters) => handle.all(sql, parameters as never)),
        run: live((sql, parameters) => handle.run(sql, parameters as never)),
        ...(journal ? { journal } : {}),
        decision: live(() => (handle as { decision?: unknown }).decision),
        savepoint_open: live(() => session.savepointOpen()),
        savepoint_close: live((point: string, keep: boolean) => session.savepointClose(String(point), keep === true)),
        savepoint_abandon: live((point: string) => session.savepointAbandon(String(point))),
        commit: live(() => {
          open = false;
          silence.done();
          session.commit();
        }),
        rollback: () => {
          open = false;
          silence.done();
          session.rollback();
        },
      };
    },
  };
}

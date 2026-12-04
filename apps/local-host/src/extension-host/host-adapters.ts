/**
 * The Host side of the services that do not cross as plain functions (their worker side is `worker-adapters.ts`). Today that is the
 * plugin's database: its `transaction(beforeEffect, write)` awaits the plugin's `beforeEffect`, which lives in the plugin's worker. So
 * the database crosses as its two write halves (`pluginDatabaseWrites`): the checks before the plugin's wait, then `write(body)`, which
 * runs the whole transaction in one Host turn exactly as in process: the checks after the wait, `BEGIN IMMEDIATE`, the plugin's
 * synchronous body called back in its worker (every statement and savepoint it makes is a call from inside that call), the checks
 * again, `COMMIT`; a throw rolls back. Every step is the in-process transaction's own code, rules included; nothing here decides anything.
 *
 * While the body runs the Host's turn is the plugin's: nothing else runs on the Host (its own writes, another plugin, a timer), so nothing
 * else lands in the plugin's open transaction or is refused by it. That turn is bounded twice by the ExtensionHost: a silence as long as
 * `EXTENSION_HOST_SILENCE_MS` stops the plugin, as for any synchronous call into it; and the whole transaction may hold the Host no
 * longer than the ExtensionHost's `holdMs` (`holdingHost`): past it the transaction is rolled back and refused with
 * `extension_host.transaction_too_long`, and the plugin goes on running (stopped only if it then stays silent to its silence bound).
 */
import type { PluginDatabase, PluginProjectDatabaseTransaction } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginDatabaseWrites, type PluginDatabaseWrites } from "../plugin-database-client.js";
import type { ExtensionHostDatabaseBridge, ExtensionHostTransaction } from "./database-bridge-types.js";
import { sendBridgesAs } from "./marshal.js";

/** When each transaction the Host is running for a plugin began, outermost first. */
const holds: number[] = [];

/** Run `body` as a plugin holding the Host's turn: the ExtensionHost bounds its waits on the plugin by the hold's start (`heldSince`). */
function holdingHost<T>(body: () => T): T {
  holds.push(Date.now());
  try { return body(); } finally { holds.pop(); }
}

/** When the hold the Host is in began, if it is in one: its waits on the plugin end with the hold's limit. */
export function heldSince(): number | undefined { return holds[0]; }

/** From now on, a plugin database the Host hands a plugin in the ExtensionHost crosses as its write halves. */
export function sendDatabaseBridges(): void {
  sendBridgesAs(value => {
    const writes = pluginDatabaseWrites(value);
    return writes ? { tag: "database", form: databaseBridge(value as PluginDatabase, writes) } : undefined;
  });
}

function databaseBridge(database: PluginDatabase, writes: PluginDatabaseWrites): ExtensionHostDatabaseBridge {
  // The database's other members (reads, the journal's reads, approval rules and history) cross as they are.
  const { transaction: _transaction, transactionProjectRow: _row, get, all, ...members } = database;
  return {
    ...members,
    get: (sql, parameters) => get(sql, parameters as never),
    all: (sql, parameters) => all(sql, parameters as never),
    prepare: () => writes.prepare(),
    write: body => holdingHost(() => writes.writeNow(handle => { body(transactionForm(handle)); })),
  };
}

/**
 * What the plugin's body is handed: the transaction handle's members as plain functions (a getter would be read once, as it crosses). A
 * savepoint calls the plugin's own body back the same way. Nothing else of the handle crosses: no after-commit or before-commit effects.
 */
function transactionForm(handle: PluginProjectDatabaseTransaction): ExtensionHostTransaction {
  // A Home library's transaction has no journal.
  const journal: unknown = (handle as Partial<PluginProjectDatabaseTransaction>).journal;
  return {
    get: (sql, parameters) => handle.get(sql, parameters as never),
    all: (sql, parameters) => handle.all(sql, parameters as never),
    run: (sql, parameters) => handle.run(sql, parameters as never),
    ...(journal ? { journal } : {}),
    decision: () => handle.decision,
    savepoint: body => handle.savepoint(() => ({ keep: body() === true, value: undefined })),
  };
}

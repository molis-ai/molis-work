/**
 * The Host side of the services that do not cross as plain functions (their worker side is `worker-adapters.ts`). Today that is the
 * plugin's database: its `transaction(beforeEffect, write)` awaits the plugin's `beforeEffect`, which lives in the plugin's worker. So
 * the database crosses as its two write halves (`pluginDatabaseWrites`): the checks before the plugin's wait, then `write(body)`, which
 * runs the whole transaction in one Host turn exactly as in process: the checks after the wait, `BEGIN IMMEDIATE`, the plugin's
 * synchronous body called back in its worker (every statement and savepoint it makes is a call from inside that call), the checks
 * again, `COMMIT`; a throw rolls back. Every step is the in-process transaction's own code, rules included; nothing here decides anything.
 *
 * While the body runs the Host's turn is the plugin's: nothing else runs on the Host (its own writes, another plugin, a timer), so nothing
 * else lands in the plugin's open transaction or is refused by it. That turn is bounded only by the ExtensionHost's silence: a plugin
 * that says nothing for `EXTENSION_HOST_SILENCE_MS` is stopped and its transaction rolled back, as for any synchronous call into it,
 * and each word from it starts that wait over. A whole transaction has no total limit (the person's decisions 72 and 99): a body that
 * goes on making statements holds the Host as an in-process plugin's would, until the person quits the app.
 */
import { randomBytes } from "node:crypto";
import type { PluginDatabase, PluginDatabaseTransaction, PluginExecutionControl, PluginProjectRowTransaction } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isRoutedControl } from "../plugin-actions-client.js";
import { pluginDatabaseWrites, type PluginDatabaseWrites } from "../plugin-database-client.js";
import type { ExtensionHostDatabaseBridge, ExtensionHostProjectRowTransaction, ExtensionHostTransaction } from "./database-bridge-types.js";
import { sendBridgesAs } from "./marshal.js";

/** Live synchronous transaction handles on the Host stack, scoped to the channel that owns each handle and removed on exit. */
const liveHandles = new Map<string, { readonly channel: string; readonly handle: object }>();
/** Host-issued route execution controls per plugin channel so `routedControls` WeakMap identity survives ExtensionHost IPC round-trips. */
const liveRouteControls = new Map<string, Map<string, PluginExecutionControl>>();
const MAX_ROUTE_CONTROLS_PER_CHANNEL = 512;

function withLiveHandle<T>(channel: string, handle: object, run: (token: string) => T): T {
  const token = randomBytes(16).toString("base64url");
  liveHandles.set(token, { channel, handle });
  try { return run(token); } finally { liveHandles.delete(token); }
}

function registerRouteControl(channel: string, control: PluginExecutionControl): string {
  const token = randomBytes(16).toString("base64url");
  let map = liveRouteControls.get(channel);
  if (!map) liveRouteControls.set(channel, map = new Map());
  map.set(token, control);
  while (map.size > MAX_ROUTE_CONTROLS_PER_CHANNEL) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  return token;
}

/** Drop all Host-issued route control handles owned by `channel` when its worker ends. */
export function releaseChannelHandles(channel: string): void {
  liveRouteControls.delete(channel);
}

/** Resolve an opaque handle token from `channel` back to the exact live Host handle, or undefined when expired/foreign. */
export function resolveLiveHandle(channel: string, token: string): object | undefined {
  const entry = liveHandles.get(token);
  if (entry) return entry.channel === channel ? entry.handle : undefined;
  return liveRouteControls.get(channel)?.get(token);
}

/** From now on, a plugin database or routed execution control crosses the ExtensionHost as its bridged form. */
export function sendDatabaseBridges(): void {
  sendBridgesAs((value, binding) => {
    const channel = (binding as { readonly channel?: string } | undefined)?.channel ?? "";
    const writes = pluginDatabaseWrites(value);
    if (writes) return { tag: "database", form: databaseBridge(value as PluginDatabase, writes, channel) };
    if (channel && isRoutedControl(value)) {
      const token = registerRouteControl(channel, value);
      return { tag: "route_control", form: { token, ...value } };
    }
    return undefined;
  });
}

function databaseBridge(database: PluginDatabase, writes: PluginDatabaseWrites, channel: string): ExtensionHostDatabaseBridge {
  // The database's other members (reads, the journal's reads, approval rules and history) cross as they are.
  const { transaction: _transaction, transactionProjectRow: _row, get, all, ...members } = database;
  return {
    ...members,
    get: (sql, parameters) => get(sql, parameters as never),
    all: (sql, parameters) => all(sql, parameters as never),
    prepare: () => writes.prepare(),
    write: body => writes.writeNow(handle => withLiveHandle(channel, handle, token => { body(transactionForm(handle, token)); })),
    ...(writes.writeProjectRow ? {
      writeProjectRow: async (id, body) => {
        await writes.writeProjectRow!(id, row => withLiveHandle(channel, row, token => { body(projectRowForm(row, token)); }));
      },
    } : {}),
  };
}

/**
 * What the plugin's body is handed: the transaction handle's members as plain functions (a getter would be read once, as it crosses). A
 * savepoint calls the plugin's own body back the same way. Nothing else of the handle crosses: no after-commit or before-commit effects.
 */
function transactionForm(handle: PluginDatabaseTransaction, token: string): ExtensionHostTransaction {
  // A Home library's transaction has no journal.
  const journal: unknown = handle.journal;
  return {
    token,
    get: (sql, parameters) => handle.get(sql, parameters as never),
    all: (sql, parameters) => handle.all(sql, parameters as never),
    run: (sql, parameters) => handle.run(sql, parameters as never),
    ...(journal ? { journal } : {}),
    decision: () => handle.decision,
    savepoint: body => handle.savepoint(() => ({ keep: body() === true, value: undefined })),
  };
}

function projectRowForm(row: PluginProjectRowTransaction, token: string): ExtensionHostProjectRowTransaction {
  return {
    token,
    read: () => row.read(),
    compareAndSet: (expectedVersion, changes) => row.compareAndSet(expectedVersion, changes as never),
  };
}

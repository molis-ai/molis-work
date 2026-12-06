import { realpathSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { ConnectorBindingKey } from "@molis-ai/molis-work-service-connector-host";

/**
 * One name per Home, however it was spelled: a change noticed through `/var/...` must reach the work running under `/private/var/...`.
 * A Home that does not exist yet keeps its resolved path.
 */
export function connectorHomeKey(home: string): string {
  const path = resolve(home);
  try { return realpathSync.native(path); } catch { return path; }
}

const listeners = new Map<string, Set<(id: string) => void>>();
export function subscribeConnectorChanges(home: string, listener: (id: string) => void): () => void {
  const name = connectorHomeKey(home); const rows = listeners.get(name) ?? new Set(); rows.add(listener); listeners.set(name, rows);
  return () => { rows.delete(listener); if (!rows.size) listeners.delete(name); };
}

// How many times each connection was invalidated since this Host first asked about its Home. A rename invalidates nothing, so it moves no
// mark; a disable, a removal, a new token or a new account does, and a mark that moved stays moved when the connection comes back.
const changeMarks = new Map<string, Map<string, number>>();
/** This connection's revocation count: work that read it before a model was sent reads it again before keeping the answer (C-09). */
export function connectorChangeMark(home: string, id: string): number {
  const name = connectorHomeKey(home);
  let marks = changeMarks.get(name);
  if (!marks) {
    const counted = new Map<string, number>();
    subscribeConnectorChanges(name, changed => { counted.set(changed, (counted.get(changed) ?? 0) + 1); });
    changeMarks.set(name, marks = counted);
  }
  return marks.get(id) ?? 0;
}

const requests = new Map<string, Map<AbortController, { done: Promise<void>; binding?: string }>>();
const key = (home: string, id: string) => JSON.stringify([connectorHomeKey(home), id]);
const bindingKey = (binding: ConnectorBindingKey) => JSON.stringify([binding.scope_id, binding.plugin_id, binding.slot_id]);

// A receipt can outlive its network request. Keep one marker per observed, bound slot until its connector or binding is invalidated.
const boundUses = new Map<string, Map<string, { connectionId: string; id: string }>>();
export function connectorBindingUseId(home: string, connectionId: string, binding: ConnectorBindingKey): string {
  const name = connectorHomeKey(home), slot = bindingKey(binding);
  const slots = boundUses.get(name) ?? new Map<string, { connectionId: string; id: string }>();
  const use = slots.get(slot);
  if (use?.connectionId === connectionId) return use.id;
  const id = randomUUID();
  slots.set(slot, { connectionId, id });
  boundUses.set(name, slots);
  return id;
}

/** Reauthorization and disconnect invalidate work already using that connection. */
export function invalidateConnectorRequests(home: string, id: string): void {
  const name = connectorHomeKey(home), slots = boundUses.get(name);
  if (slots) for (const [slot, use] of slots) if (use.connectionId === id) slots.delete(slot);
  for (const listener of listeners.get(name) ?? []) listener(id);
  for (const controller of requests.get(key(home, id))?.keys() ?? []) controller.abort(new Error("连接已改变，请重新执行"));
}

/** A binding change permanently cancels only requests using that exact slot, including A→B→A. */
export function invalidateConnectorBindingRequests(home: string, binding: ConnectorBindingKey): void {
  const name = connectorHomeKey(home), changed = bindingKey(binding);
  boundUses.get(name)?.delete(changed);
  for (const [connectionKey, pending] of requests) {
    if ((JSON.parse(connectionKey) as string[])[0] !== name) continue;
    for (const [controller, request] of pending) if (request.binding === changed) controller.abort(new Error("账号连接槽已改变，请重新执行"));
  }
}

export async function withConnectorRequest<T>(home: string, id: string, signal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>, binding?: ConnectorBindingKey): Promise<T> {
  const controller = new AbortController();
  const connectionKey = key(home, id);
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  const pending = requests.get(connectionKey) ?? new Map<AbortController, { done: Promise<void>; binding?: string }>();
  pending.set(controller, { done, ...(binding ? { binding: bindingKey(binding) } : {}) });
  requests.set(connectionKey, pending);
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try { combined.throwIfAborted(); const result = await run(combined); combined.throwIfAborted(); return result; }
  finally { controller.abort(new Error("这次连接调用已结束")); finish(); pending.delete(controller); if (!pending.size) requests.delete(connectionKey); }
}

const closers = new Set<(home: string) => Promise<void>>();
/** Something that keeps live resources for a Home (pooled MCP connections) and closes them when that Home's Host closes. */
export function onConnectorResourcesClose(closer: (home: string) => Promise<void>): void {
  closers.add(closer);
}

/** Stop only this Home's active operations and await their owned children before the Host releases its directory. */
export async function closeConnectorResources(home: string | undefined, directory: { close(): void } | undefined): Promise<void> {
  const name = home === undefined ? undefined : connectorHomeKey(home);
  if (name !== undefined) boundUses.delete(name);
  const closing = [...requests.entries()].filter(([connection]) => name !== undefined && (JSON.parse(connection) as string[])[0] === name).flatMap(([, pending]) => [...pending.entries()]);
  for (const [controller] of closing) controller.abort(new Error("Host 已关闭，请重新打开接入请求"));
  await Promise.all(closing.map(([, request]) => request.done));
  if (name !== undefined) await Promise.all([...closers].map(close => close(name)));
  directory?.close();
}

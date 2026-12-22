import { AsyncLocalStorage } from "node:async_hooks";
import { realpathSync } from "node:fs";
import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { acquireStorageOwner, assertStorageOwner, readStorageSpace, releaseHeldHomeSqlite, type StorageOwner, type StorageSpace } from "@molis-ai/molis-work-storage";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { endLeftoverMcpProcessGroups } from "./connectors/mcp-process-groups.js";
import { hostErrors, hostLog } from "@molis-ai/molis-work-host-base";
import { releaseHomeTables } from "./home-tables.js";

/**
 * The Home's one operation line, as a project has its own in LocalHost. A serial call waits for the calls ahead of it. A concurrent
 * call (one that waits for a model or the network) runs beside the line and holds nothing, so whatever serial call it makes
 * waits its turn like any other. A call made inside one that does hold the line runs on it, because waiting behind its own
 * parent would deadlock; a `step` (a scene run) takes the place of the call that triggered it either way.
 */
export class HomeLine {
  private readonly scope = new AsyncLocalStorage<{ active: boolean; holdsQueue: boolean }>();
  private tail: Promise<void> = Promise.resolve();
  private readonly concurrent = new Set<Promise<unknown>>();

  run<Result>(operation: () => Promise<Result>, mode: "serial" | "concurrent" | "step" = "serial"): Promise<Result> {
    const run = (holdsQueue: boolean) => this.scope.run({ active: true, holdsQueue }, async () => {
      const scope = this.scope.getStore()!;
      try { return await operation(); } finally { scope.active = false; }
    });
    const parent = this.scope.getStore();
    if (parent?.active && (parent.holdsQueue || mode === "step")) return run(parent.holdsQueue);
    if (mode === "concurrent") {
      const pending = run(false);
      this.concurrent.add(pending);
      void pending.then(() => this.concurrent.delete(pending), () => this.concurrent.delete(pending));
      return pending;
    }
    const pending = this.tail.then(() => run(true));
    this.tail = pending.then(() => undefined, () => undefined);
    return pending;
  }

  /** Settles once the calls started so far have, however they ended. */
  settled(): Promise<unknown> {
    return Promise.all([this.tail, ...[...this.concurrent].map(call => call.then(() => undefined, () => undefined))]);
  }
}

/** A synchronous failed initializer still hands its caller the actual resource cleanup attempt. */
export interface HomeInitializationFailure extends Error { close(): Promise<void> }

interface CleanupAttempt { attempt?: Promise<void>; work?: Promise<void> }
const CLOSE_WAIT_MS = 10_000;

/** A caller stops waiting at its deadline; the actual close remains owned, observed and shared until it settles. */
function closeHomeAttempt(state: CleanupAttempt, dispose: () => Promise<void>): Promise<void> {
  if (state.attempt) return state.attempt;
  const work = state.work ??= (async () => { await dispose(); })().catch(error => {
    state.work = undefined; hostLog.warn("host", "home_close_failed", error); throw error;
  });
  let timer: ReturnType<typeof setTimeout>;
  const waiting = new Promise<void>((resolve, reject) => {
    timer = setTimeout(() => {
      const error = hostErrors.close_timeout("Home close timed out with storage ownership retained", { key: "workbench.home.error.close-timeout" });
      hostLog.warn("host", "home_close_timeout", error, { timeout_ms: CLOSE_WAIT_MS, pending: true }); reject(error);
    }, CLOSE_WAIT_MS);
    void work.then(resolve, reject);
  });
  return state.attempt = waiting.finally(() => { clearTimeout(timer); }).catch(error => { state.attempt = undefined; throw error; });
}

export function retainInitializationCleanup(reason: unknown, dispose: () => Promise<void>,
  event: "initialization_cleanup_failed" | "web_initialization_cleanup_failed"): HomeInitializationFailure {
  const state: CleanupAttempt = {}, close = () => closeHomeAttempt(state, dispose);
  let failure: Error;
  if (reason instanceof Error && Object.isExtensible(reason) && !("close" in reason)) failure = reason;
  else {
    failure = reason instanceof ActionError
      ? new ActionError(reason.code, "Home initialization failed", {
        kind: reason.kind, details: reason.details, cause: reason,
        text_key: reason.text_key ?? "common.error.internal", text_args: reason.text_args, recovery: reason.recovery,
      })
      : new AggregateError([reason], "Home initialization failed", { cause: reason });
    const code = reason instanceof Error ? Object.getOwnPropertyDescriptor(reason, "code") : undefined;
    if (!(failure instanceof ActionError) && typeof code?.value === "string") Object.defineProperty(failure, "code", { value: code.value });
  }
  Object.defineProperty(failure, "close", { value: close });
  void close().catch(error => { hostLog.warn("host", event, error); });
  return failure as HomeInitializationFailure;
}

const owners = new WeakMap<object, { home: string; owner: StorageOwner; released: boolean; resources: Set<() => Promise<void>> }>();

/** A live effect may use only the lease that this Host already holds. */
export function assertCurrentHomeStorageOwner(host: object, directory: string): StorageOwner {
  const held = owners.get(host);
  if (!held || held.released) throw hostErrors.closed("Host does not own Home storage", { key: "common.error.invalid" });
  if (realpathSync(directory) !== held.home) throw new ActionError("actions.home_mismatch", "Host cannot bind to another Home", { text_key: "common.error.forbidden" });
  const lockDirectory = agentRuntimeDirectory(held.home);
  assertStorageOwner(lockDirectory, held.owner);
  return held.owner;
}

/**
 * The one way to take a Home's lock in order to open its stores (`C-12`). `expected` is compared first, so another account's
 * directory under this name is refused. Holding the lock, it ends the local MCP programs a crashed Host of this Home left
 * running (C-09); a Host that did not get the lock ends nothing. Whatever fails here gives the lock back.
 */
export function acquireHomeOwner(home: string, beforeAcquire?: (home: string) => void, expected?: StorageSpace): StorageOwner {
  const lockDirectory = agentRuntimeDirectory(home);
  beforeAcquire?.(home);
  const owner = acquireStorageOwner(lockDirectory);
  try {
    const stored = expected ? readStorageSpace(home) : null;
    if (stored && JSON.stringify(stored) !== JSON.stringify(expected)) throw new Error("SPACE_OWNERSHIP_MISMATCH");
    void endLeftoverMcpProcessGroups(home);
    return owner;
  } catch (error) { owner.release(); throw error; }
}

/** A Host acquires strictly once. Later transports and its one Agent can only use that same physical Home. */
export function ensureHomeStorageOwner(host: object, homeDirectory: string, beforeAcquire?: (home: string) => void): StorageOwner {
  const requested = path.resolve(homeDirectory), held = owners.get(host);
  if (held) {
    if (held.released) throw hostErrors.closed("Home storage ownership released", { key: "common.error.invalid" });
    let canonical: string;
    try { canonical = realpathSync(requested); }
    catch { throw new ActionError("actions.home_mismatch", "Original Home no longer available", { text_key: "common.error.forbidden" }); }
    if (canonical !== held.home) throw new ActionError("actions.home_mismatch", "Host cannot bind to another Home", { text_key: "common.error.forbidden" });
    assertStorageOwner(agentRuntimeDirectory(held.home), held.owner);
    return held.owner;
  }
  // Product admission precedes only the first acquisition; an existing owner's checks retain their order.
  const owner = acquireHomeOwner(requested, beforeAcquire);
  try {
    const home = realpathSync(requested);
    owners.set(host, { home, owner, released: false, resources: new Set() });
    return owner;
  } catch (error) { owner.release(); throw error; }
}

/**
 * Every catalog a Host's own lease opens retains that lease until the catalog closes (`retainStorageOwner`), so these calls end before the
 * Home is given back: `close` refuses new calls and settles once those under way have finished, however long they take.
 */
export function catalogCallGate() {
  let active = 0, closed = false;
  const idle = new Set<() => void>();
  return {
    async run<T>(call: () => Promise<T>): Promise<T> {
      if (closed) throw hostErrors.closed("Local Host closed", { key: "common.error.invalid" });
      active++;
      try { return await call(); }
      finally { if (--active === 0) { for (const resolve of idle) resolve(); idle.clear(); } }
    },
    async close(): Promise<void> {
      closed = true;
      if (active) await new Promise<void>(resolve => idle.add(resolve));
    },
  };
}

/** A transport's storage resources belong to the same Host lifetime, including when the Web entry borrows that Host. */
export function retainHomeStorageResources(host: object, close: () => Promise<void>): () => void {
  const held = owners.get(host);
  if (!held || held.released) throw hostErrors.closed("Host does not own Home storage", { key: "common.error.invalid" });
  held.resources.add(close);
  return () => { held.resources.delete(close); };
}

export async function closeHomeStorageResources(host: object): Promise<void> {
  const resources = owners.get(host)?.resources;
  if (!resources) return;
  const failures: unknown[] = [];
  for (const close of resources) {
    try { await close(); resources.delete(close); } catch (error) { failures.push(error); }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Web storage close incomplete, Home ownership retained");
}

/** The Home's release boundary: an explicit attempt shares pending work and never turns a failed close into success. */
export function closeHomeStorageLifetime(host: object, state: CleanupAttempt & { started?: boolean; completed: Set<string> },
  steps: ReadonlyArray<readonly [string, () => unknown]>, closeCatalog: () => unknown,
  earlySteps: ReadonlyArray<readonly [string, () => unknown]> = []): Promise<void> {
  state.started = true;
  return closeHomeAttempt(state, async () => {
    const results = await Promise.allSettled([
      ...earlySteps.map(step => closeHostResourceSteps(state.completed, [step])),
      (async () => { await closeHomeStorageResources(host); await closeHostResourceSteps(state.completed, steps); })(),
    ]);
    const failures = results.filter(result => result.status === "rejected").map(result => result.reason);
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Home close incomplete, storage ownership retained");
    await closeCatalog();
    releaseHomeStorageOwner(host);
  });
}

/**
 * Called only after every actual business resource has closed. Failed or still-borrowed releases remain retryable. The store connections
 * this process held for the Home (`heldHomeSqlite`) go with the ownership: nothing may write the Home's files once the lock is given back.
 * What the process kept in memory for the Host's Home goes with it too (`releaseHomeTables`), after the lock is given back, so a Home
 * opened again starts with none of it.
 */
export function releaseHomeStorageOwner(host: object): void {
  const held = owners.get(host);
  if (!held || held.released) return;
  releaseHeldHomeSqlite(held.home);
  held.owner.release();
  held.released = true;
  releaseHomeTables(held.home);
}

/** Try every independent close step and propagate failures; an outer entry may own the final diagnostic. */
export async function closeHostResourceSteps(completed: Set<string>, steps: ReadonlyArray<readonly [string, () => unknown]>, failureReportedByCaller = false): Promise<void> {
  const failures: unknown[] = [];
  for (const [name, close] of steps) {
    if (completed.has(name)) continue;
    try { await close(); completed.add(name); } catch (error) { if (!failureReportedByCaller) hostLog.warn("host", "resource_close_failed", error, { resource: name }); failures.push(error); }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Home resources still open, storage ownership retained");
}

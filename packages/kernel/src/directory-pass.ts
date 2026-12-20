import { AsyncLocalStorage } from "node:async_hooks";

/**
 * One directory pass: every action's availability is asked within it, so what those checks read (a provider's own state,
 * the configured model) is read once and shared. Nothing is kept outside a pass, so a call, or the next directory, reads afresh.
 *
 * Backed by `AsyncLocalStorage` so concurrent async discovery passes stay isolated from one another and `ExtensionHost` worker
 * callbacks (`HostCall` snapshot) inherit the exact pass that dispatched them.
 */
type Sync<T> = () => T & (Extract<T, PromiseLike<unknown>> extends never ? unknown : never);
type Pass = WeakMap<object, Map<unknown, unknown>>;
const DIRECTORY_PASS_SLOT = Symbol.for("molis.work.directory-pass.v1");
function directoryPassStorage(): AsyncLocalStorage<Pass | undefined> {
  const existing = Reflect.get(globalThis, DIRECTORY_PASS_SLOT) as AsyncLocalStorage<Pass | undefined> | undefined;
  if (existing) return existing;
  const created = new AsyncLocalStorage<Pass | undefined>();
  Object.defineProperty(globalThis, DIRECTORY_PASS_SLOT, { value: created, enumerable: false, writable: false, configurable: false });
  return created;
}
const passStorage = directoryPassStorage();

/** A nested directory shares the reads of its enclosing pass. */
export function inDirectoryPass<T>(run: Sync<T>): T {
  return passStorage.getStore() ? run() : inCheckPass(run);
}

export function inDirectoryPassAsync<T>(run: () => Promise<T>): Promise<T> {
  return passStorage.getStore() ? run() : inCheckPassAsync(run);
}

/** Each invocation gate starts a fresh pass even when called from a listing. */
export function inCheckPass<T>(run: Sync<T>): T {
  return passStorage.run(new WeakMap(), run);
}

export function inCheckPassAsync<T>(run: () => Promise<T>): Promise<T> {
  return passStorage.run(new WeakMap(), run);
}

/**
 * A check made right before a side effect (C-09) reads what is current, never an answer a directory pass kept: it runs outside any pass,
 * and its parts do not share reads either, since a caller's check between them may stop a provider or revoke a grant synchronously. A
 * directory pass only saves reads while listing.
 */
export function outsideDirectoryPass<T>(run: Sync<T>): T {
  if (passStorage.getStore() === undefined) return run();
  return passStorage.run(undefined, run);
}

/** `read()` once per pass for `scope` and `key`; outside a pass, every time. A read that throws is not kept. */
export function rememberInDirectoryPass<T>(scope: object, key: unknown, read: () => T): T {
  const current = passStorage.getStore();
  if (!current) return read();
  const answers = current.get(scope) ?? current.set(scope, new Map()).get(scope)!;
  if (answers.has(key)) return answers.get(key) as T;
  const value = read();
  answers.set(key, value);
  return value;
}

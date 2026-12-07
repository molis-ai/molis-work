// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyFn = (...args: any[]) => any;

export interface NonBlockingCallOptions {
  /** Reject when the remote function returns a Promise/thenable, preserving sync-only contracts (e.g. `availability`). */
  readonly requireSynchronous?: boolean;
}

type NonBlockingCaller = (args: readonly unknown[], options?: NonBlockingCallOptions) => Promise<unknown>;

const NON_BLOCKING_SLOT = Symbol.for("molis.work.non-blocking-calls.v1");

function registry(): WeakMap<AnyFn, NonBlockingCaller> {
  const existing = Reflect.get(globalThis, NON_BLOCKING_SLOT) as WeakMap<AnyFn, NonBlockingCaller> | undefined;
  if (existing) return existing;
  const created = new WeakMap<AnyFn, NonBlockingCaller>();
  Object.defineProperty(globalThis, NON_BLOCKING_SLOT, { value: created, enumerable: false, writable: false, configurable: false });
  return created;
}

/**
 * Attach a non-blocking async counterpart to a function that would otherwise block Node's event loop synchronously
 * (such as an ExtensionHost IPC stub). Calling `fn` directly preserves its exact synchronous behavior; async host paths
 * can call `tryNonBlockingCall` to dispatch across IPC without `Atomics.wait`.
 */
export function attachNonBlockingCall<T extends AnyFn>(
  fn: T,
  callAsync: (args: Parameters<T>, options?: NonBlockingCallOptions) => Promise<Awaited<ReturnType<T>>>,
): T {
  registry().set(fn, callAsync as NonBlockingCaller);
  return fn;
}

/** Invoke `fn` via its non-blocking counterpart when present; otherwise returns `undefined` so the caller runs `fn` directly. */
export function tryNonBlockingCall<T extends AnyFn>(
  fn: T,
  args: Parameters<T>,
  options?: NonBlockingCallOptions,
): Promise<Awaited<ReturnType<T>>> | undefined {
  const callAsync = registry().get(fn);
  return callAsync ? callAsync(args, options) as Promise<Awaited<ReturnType<T>>> : undefined;
}

/** True when `fn` has an attached non-blocking counterpart. */
export function hasNonBlockingCall(fn: unknown): boolean {
  return typeof fn === "function" && registry().has(fn as AnyFn);
}

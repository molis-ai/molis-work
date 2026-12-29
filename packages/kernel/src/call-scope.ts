import { isThenable } from "@molis-ai/molis-work-contracts/platform/action-errors-and-client";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

/**
 * One operation's number (a page request, a tool call, an Assistant round, a command, a timer firing). Every call the
 * operation causes shares it, so a report can be followed hop by hop. The host alone assigns it: it names no one, grants
 * nothing, and is never read from a request, an argument or a plugin.
 */
interface CallScope {
  readonly id: string;
  /** Closed when the operation ends; a callback that fires later is not part of it and gets a number of its own. */
  open: boolean;
  /** A row about this operation was written to the call log, so a person who is shown the number can look it up. */
  recorded: boolean;
}

const scopes = new AsyncLocalStorage<CallScope>();
/** The refusal codes the running code is looking for as its answer, for as long as the call that is looking is pending. */
interface Expectation {
  readonly codes: readonly string[];
  /** Closed when the call that is looking has settled; a timer, a stream or a detached promise it left behind is no longer part of it. */
  open: boolean;
}
const expected = new AsyncLocalStorage<Expectation | undefined>();
const callEndedListeners = new Set<(callId: string) => void>();

export const newCallId = (): string => randomUUID();

/** Subscribe to call-scope completion (succeeded, failed or cancelled), used by `UnifiedPermissionService` to drop unspent `once` grants. */
export function onCallEnded(listener: (callId: string) => void): () => void {
  callEndedListeners.add(listener);
  return () => {
    callEndedListeners.delete(listener);
  };
}

/** Notify subscribers that a call scope has ended; listener errors never propagate or block later listeners. */
export function notifyCallEnded(callId: string): void {
  for (const listener of [...callEndedListeners]) {
    try { listener(callId); } catch { /* Best-effort cleanup hook; revocation/disposal of other listeners still runs. */ }
  }
}

const openScope = (): CallScope | undefined => {
  const scope = scopes.getStore();
  return scope?.open ? scope : undefined;
};

/** The number of the operation this code is running in; nothing once that operation has ended. */
export const currentCallId = (): string | undefined => openScope()?.id;

/** Say that the operation running here now has a row in the call log. */
export function markCallRecorded(): void {
  const scope = openScope();
  if (scope) scope.recorded = true;
}

/** The running operation's number, but only when it has a row in the call log; what is shown to a person is always findable. */
export const recordedCallId = (): string | undefined => {
  const scope = openScope();
  return scope?.recorded ? scope.id : undefined;
};

/**
 * Run calls whose refusal with one of these codes is the answer the caller is looking for, not a failure: a page that looks for an
 * optional area its project does not have is told "not enabled" and leaves the area out. Nobody asked for that call and nobody will
 * look for it, so the Host keeps no row about such a refusal. Any other refusal, and any refusal of a call made outside this scope,
 * is recorded as usual.
 * The answer is only wanted while the call that looks is pending: the scope closes when `run` settles (returns, throws or rejects), so
 * whatever the call started and left behind (a timer, a stream, a child process, a plugin start) is refused and recorded as any other.
 */
export const expectingRefusal = <R>(codes: readonly string[], run: () => R): R => {
  const expectation: Expectation = { codes, open: true };
  const close = (): void => { expectation.open = false; };
  let result: R;
  try { result = expected.run(expectation, run); }
  catch (error) { close(); throw error; }
  if (isThenable(result)) void result.then(close, close);
  else close();
  return result;
};

/**
 * Run a handler. What a caller expected (`expectingRefusal`) was the answer to its own call, a refusal before the handler began; it does not
 * reach what the handler calls, or what the handler starts and leaves running, whose refusals are recorded as any other.
 */
export const insideHandler = <R>(run: () => R): R => expected.run(undefined, run);

/** Whether the running code is looking for a refusal with this code (`expectingRefusal`), and the call that looks is still pending. */
export const refusalExpected = (code: string | undefined): boolean => {
  const expectation = expected.getStore();
  return code !== undefined && expectation?.open === true && expectation.codes.includes(code);
};

/** Run as part of the operation `id`: the open scope of the same number is shared, any other number opens a scope that closes with `run`. */
export async function withCallId<T>(id: string, run: () => Promise<T> | T): Promise<T> {
  if (openScope()?.id === id) return run();
  const scope: CallScope = { id, open: true, recorded: false };
  try { return await scopes.run(scope, run); }
  finally {
    scope.open = false;
    notifyCallEnded(id);
  }
}

export function withCallIdSync<T>(id: string, run: () => T): T {
  if (openScope()?.id === id) return run();
  const scope: CallScope = { id, open: true, recorded: false };
  try { return scopes.run(scope, run); }
  finally {
    scope.open = false;
    notifyCallEnded(id);
  }
}

/**
 * One action call, so that a call made by a running handler can name the call it was made in (specs/observation-collection/contract-design.md
 * §3, §7). Set by the dispatcher alone; closed when the call settles, so a timer or stream the call left behind is no longer inside it.
 */
interface InvocationScope { readonly id: string; open: boolean }
const invocations = new AsyncLocalStorage<InvocationScope>();

/** The action call whose handler is running here, while it is still pending. */
export function currentInvocationId(): string | undefined {
  const scope = invocations.getStore();
  return scope?.open ? scope.id : undefined;
}

/** Number a call and run it as the running invocation; the scope closes when `run` settles. */
export async function withInvocation<T>(run: (id: string) => Promise<T> | T): Promise<T> {
  const scope: InvocationScope = { id: randomUUID(), open: true };
  try { return await invocations.run(scope, () => run(scope.id)); }
  finally { scope.open = false; }
}

export function withInvocationSync<T>(run: (id: string) => T): T {
  const scope: InvocationScope = { id: randomUUID(), open: true };
  try { return invocations.run(scope, () => run(scope.id)); }
  finally { scope.open = false; }
}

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

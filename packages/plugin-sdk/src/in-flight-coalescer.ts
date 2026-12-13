/** Per-caller guards for joining an in-flight coalesced operation (C-09 / C-11). */
export interface InFlightCaller {
  /** Synchronous authorization / authority check run before joining or starting work and again before returning. */
  assertCurrent?(): void;
  /** Optional asynchronous authority check run right before returning the resolved value (e.g. `caller.beforeEffect`). */
  beforeReturn?(): void | Promise<void>;
  /** This caller's cancellation signal; aborting it exits only this caller unless it is the last active waiter. */
  signal?: AbortSignal;
  /** Maps this caller's abort reason to the error rejected to this caller (defaults to `signal.reason` or an AbortError). */
  onAbort?: (reason: unknown) => unknown;
}

/**
 * Deduplicates concurrent async work by key while keeping per-caller cancellation and authorization strictly isolated:
 * - Every caller passes its synchronous `assertCurrent()` and `signal` check BEFORE joining or starting work.
 * - Waiter cancellation is reference-counted: aborting one caller exits that caller immediately without killing peer waiters;
 *   only when the last active waiter leaves is the shared `AbortSignal` passed to `work` aborted and the entry evicted.
 * - Before returning (or rethrowing) to each surviving caller, that caller's `assertCurrent()`, `signal`, and optional
 *   `beforeReturn()` are verified again so a revoked or cancelled waiter never receives a result.
 */
export interface InFlightCoalescer<Result, Key extends string = string> {
  run(key: Key, work: (signal: AbortSignal) => Promise<Result>, caller?: InFlightCaller): Promise<Result>;
  has(key: Key): boolean;
  readonly size: number;
}

interface InFlightEntry<Result> {
  readonly controller: AbortController;
  waiters: number;
  settled: boolean;
  readonly promise: Promise<Result>;
}

function abortError(signal: AbortSignal, caller?: InFlightCaller): unknown {
  if (caller?.onAbort) return caller.onAbort(signal.reason);
  if (signal.reason !== undefined) return signal.reason;
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}

function waitFor<Result>(
  promise: Promise<Result>,
  caller: InFlightCaller | undefined,
  onLeave: (reason: unknown) => void,
): Promise<Result> {
  const signal = caller?.signal;
  if (!signal) return promise;
  if (signal.aborted) {
    onLeave(signal.reason);
    return Promise.reject(abortError(signal, caller));
  }
  return new Promise<Result>((resolve, reject) => {
    const onAbort = () => {
      onLeave(signal.reason);
      reject(abortError(signal, caller));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** Create a per-key in-flight coalescer with synchronous per-caller auth, reference-counted abort, and post-await revalidation. */
export function createInFlightCoalescer<Result, Key extends string = string>(): InFlightCoalescer<Result, Key> {
  const entries = new Map<Key, InFlightEntry<Result>>();

  return {
    async run(key, work, caller) {
      caller?.assertCurrent?.();
      if (caller?.signal?.aborted) throw abortError(caller.signal, caller);

      let active = entries.get(key);
      if (!active) {
        const controller = new AbortController();
        const promise = Promise.resolve(work(controller.signal));
        const created: InFlightEntry<Result> = { controller, waiters: 0, settled: false, promise };
        entries.set(key, created);
        // Always attach a rejection handler so evicting the last aborted waiter never leaves an unhandled rejection.
        void promise.then(
          () => {
            created.settled = true;
            if (entries.get(key) === created) entries.delete(key);
          },
          () => {
            created.settled = true;
            if (entries.get(key) === created) entries.delete(key);
          },
        );
        active = created;
      }

      active.waiters += 1;
      let left = false;
      const leave = (reason: unknown) => {
        if (left) return;
        left = true;
        active.waiters -= 1;
        if (active.waiters === 0 && !active.settled) {
          if (entries.get(key) === active) entries.delete(key);
          active.controller.abort(reason);
        }
      };

      let result: Result | undefined;
      let failed: { error: unknown } | undefined;
      try {
        result = await waitFor(active.promise, caller, leave);
      } catch (error) {
        if (left) throw error;
        failed = { error };
      } finally {
        if (!left) {
          left = true;
          active.waiters -= 1;
        }
      }

      caller?.assertCurrent?.();
      if (caller?.signal?.aborted) throw abortError(caller.signal, caller);
      if (failed) throw failed.error;
      if (caller?.beforeReturn) {
        await caller.beforeReturn();
        caller?.assertCurrent?.();
        if (caller?.signal?.aborted) throw abortError(caller.signal, caller);
      }
      return result as Result;
    },

    has(key) {
      return entries.has(key);
    },

    get size() {
      return entries.size;
    },
  };
}

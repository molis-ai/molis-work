import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";

/**
 * In-process cancellation, time limit and ownership monitoring for one execution. It lives in
 * the public Plugin SDK, the one package an author installs besides the contracts, so the SDK hands it to authors
 * without depending on a private package, and the Kernel, the Host and every other package that needs a time limit or
 * a cancellable wait import this one implementation from the SDK.
 */
export interface ExecutionLifetimeOptions {
  signal?: AbortSignal;
  timeout?: { milliseconds: number; reason: Error };
  /** Synchronous ownership/lease check on a fixed interval, for a caller with no change event to follow. Throw to stop the current execution. */
  monitor?: { intervalMs: number; check(): void };
  /**
   * Synchronous ownership/authority check run whenever `subscribe` reports a change (a revocation, a stop, a disable): event-driven,
   * no timer. Throw to stop the current execution. `subscribe` returns its own unsubscribe, called when the lifetime ends.
   */
  watch?: { check(): void; subscribe(changed: () => void): () => void };
}

export interface ExecutionLifetime {
  readonly signal: AbortSignal;
  assertActive(): void;
  /** Stops this wait on cancellation; the supplied operation must cooperate with signal for its own cleanup. */
  wait<T>(work: PromiseLike<T>): Promise<T>;
  dispose(): void;
}

/**
 * The longest delay a JavaScript timer keeps (2^31 - 1 ms, about 24.8 days); past it, or for a delay that is not a number, Node fires
 * after 1 ms. A physical bound of the timer, not a policy: a longer limit waits this long, which no execution outlives.
 */
const timerDelay = (milliseconds: number) => Number.isFinite(milliseconds) ? Math.min(Math.max(0, milliseconds), MAX_TIMER_MS) : MAX_TIMER_MS;

/** In-process cancellation and monitoring only. Persistence, authorization and recovery stay with the caller. */
export function createExecutionLifetime(options: ExecutionLifetimeOptions = {}): ExecutionLifetime {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let monitor: ReturnType<typeof setInterval> | undefined;
  let unwatch: (() => void) | undefined;
  const forwardAbort = () => controller.abort(options.signal!.reason);
  const cleanup = () => {
    clearTimeout(timeout);
    clearInterval(monitor);
    const stop = unwatch; unwatch = undefined; stop?.();
    options.signal?.removeEventListener("abort", forwardAbort);
  };
  controller.signal.addEventListener("abort", cleanup, { once: true });
  if (options.signal?.aborted) forwardAbort();
  else {
    options.signal?.addEventListener("abort", forwardAbort, { once: true });
    if (options.timeout) {
      timeout = setTimeout(() => controller.abort(options.timeout!.reason), timerDelay(options.timeout.milliseconds));
      // Browsers and other hosts give timers without `unref`; only Node's keep a process alive.
      timeout?.unref?.();
    }
    if (options.monitor) {
      monitor = setInterval(() => {
        try { options.monitor!.check(); }
        catch (error) { controller.abort(error); }
      }, timerDelay(options.monitor.intervalMs));
      monitor?.unref?.();
    }
    if (options.watch) {
      const watch = options.watch;
      const changed = () => {
        if (controller.signal.aborted) return;
        try { watch.check(); }
        catch (error) { controller.abort(error); }
      };
      const stop = watch.subscribe(changed);
      // A change reported while subscribing may already have ended the lifetime.
      if (controller.signal.aborted) stop(); else unwatch = stop;
    }
  }
  return {
    signal: controller.signal,
    /** Call after an asynchronous wait, before the caller's transactional write fence. */
    assertActive(): void { controller.signal.throwIfAborted(); },
    wait<T>(work: PromiseLike<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const abort = () => { controller.signal.removeEventListener("abort", abort); reject(controller.signal.reason); };
        controller.signal.addEventListener("abort", abort, { once: true });
        // Attach both continuations even when already aborted: a late rejection stays observed.
        Promise.resolve(work).then(resolve, reject).finally(() => controller.signal.removeEventListener("abort", abort));
        if (controller.signal.aborted) abort();
      });
    },
    dispose(): void { controller.abort(new DOMException("Execution finished", "AbortError")); },
  };
}

/**
 * Races `pending` against `signal`: rejects immediately if `signal` is already aborted or aborts before `pending` settles,
 * attaches a no-op rejection handler to `pending` so late rejections after abort never trigger `unhandledRejection`, and removes
 * the abort listener on settlement.
 *
 * Pass a function as `reason` for a fallback used only when `signal.reason` is nullish, or `{ mapReason }` to transform any
 * `signal.reason` when aborted.
 */
export function untilAborted<T>(
  pending: Promise<T>,
  signal: AbortSignal,
  reason?: (() => unknown) | { readonly mapReason: (reason: unknown) => unknown },
): Promise<T> {
  pending.catch(() => undefined);
  const abortRejection = () => {
    try {
      if (typeof reason === "function") return signal.reason ?? reason();
      if (reason) return reason.mapReason(signal.reason);
      return signal.reason;
    } catch (error) {
      return error;
    }
  };
  if (signal.aborted) return Promise.reject(abortRejection());
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(abortRejection());
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([pending, aborted]).finally(() => signal.removeEventListener("abort", onAbort));
}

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

/** Work under one key runs one after another, in the order it was asked for; different keys do not wait for each other. */
export interface KeyedQueue {
  busy(key: string): boolean;
  /** Runs `work` once everything asked for earlier under `key` has ended, whether that succeeded or failed, and answers with its result. By then
   * the key is free again, unless more was asked for meanwhile. */
  run<T>(key: string, work: () => T | PromiseLike<T>): Promise<T>;
  /** Resolves when the work now queued under `key`, or under every key, has ended. Never rejects. */
  settled(key?: string): Promise<void>;
}

export function createKeyedQueue(): KeyedQueue {
  const tails = new Map<string, Promise<void>>();
  return {
    busy: key => tails.has(key),
    run<T>(key: string, work: () => T | PromiseLike<T>): Promise<T> {
      const result = (tails.get(key) ?? Promise.resolve()).then(work);
      const tail = result.then(() => undefined, () => undefined);
      tails.set(key, tail);
      return result.finally(() => { if (tails.get(key) === tail) tails.delete(key); });
    },
    async settled(key) { await (key === undefined ? Promise.all(tails.values()) : tails.get(key)); },
  };
}

/** An answer's body read whole. Past `maxBytes` the rest is not asked for any more and `tooLarge` is thrown; a failed read throws as it is. */
export async function readBoundedBody(response: Pick<Response, "body">, maxBytes: number, tooLarge: () => Error): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let size = 0;
  let done = false;
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      size += part.value.byteLength;
      if (size > maxBytes) throw tooLarge();
      parts.push(part.value);
    }
    done = true;
  } finally {
    try {
      if (!done) await reader.cancel().catch(() => undefined);
    } finally {
      reader.releaseLock();
    }
  }
  return Buffer.concat(parts, size);
}

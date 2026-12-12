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

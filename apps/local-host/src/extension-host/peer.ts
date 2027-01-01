/**
 * One end of the call channel between the Host and one plugin's worker; the same code runs on both ends (`worker-main.ts`,
 * `extension-host.ts`), each with its own `PeerSide`.
 *
 * A call blocks its caller until the callee's function returns. While it waits, the caller still serves the calls the callee makes
 * from inside that call (`within`): the callee is running the caller's function synchronously and needs the answer to go on, exactly as
 * a callback runs in process. Any other call that arrives meanwhile is the side's to judge (`servesWhileWaiting`); one it does not serve
 * waits until the caller's stack has unwound. A function that returns a promise is answered `pending` at once and settled later, so a
 * caller blocks only for the synchronous part of a call; a side that sets `waitsOnAsync: false` does not block at all on the other
 * side's `async` functions, whose caller gets a promise anyway. A promise inside a value crosses as a number: the side that sent it sends
 * a `resolve` for that number once it settles, and the other side settles its own promise from it.
 *
 * Bundled into the worker: nothing but this directory.
 */
import { isThenable, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/action-errors-and-client";
import { askedAt, callSite, decode, encode, FunctionTable, sendError, type Answer, type CallMessage } from "./marshal.js";

type Call = CallMessage & { readonly t: "call" };
type Fn = (...args: unknown[]) => unknown;

export interface NonBlockingStubOptions {
  /** Reject if the callee returns a Promise/thenable (`pending` answer), preserving sync-only contracts. */
  readonly requireSynchronous?: boolean;
}

const nonBlockingStubs = new WeakMap<Fn, (args: readonly unknown[], options?: NonBlockingStubOptions) => Promise<unknown>>();

/** Return the non-blocking async caller for a Host-side `Peer.stub` function, if any. */
export function nonBlockingStub(fn: unknown): ((args: readonly unknown[], options?: NonBlockingStubOptions) => Promise<unknown>) | undefined {
  return typeof fn === "function" ? nonBlockingStubs.get(fn as Fn) : undefined;
}

/** The call an outgoing call is made as: its token, the binding of the functions handed out in it, and what to do when it is over. */
export interface CallScope<Binding> { readonly token: string; readonly binding: Binding; readonly end?: () => void }

/** An incoming call the side accepted: the function, and how to run it (in the call's context). */
export interface Accepted<Binding> { readonly fn: Fn; readonly self: unknown; readonly binding: Binding; run<T>(body: () => T): T }

export interface PeerSide<Binding> {
  send(message: CallMessage): void;
  /** The next message for this peer, blocking. Throws when the other side is gone or the wait is over. */
  next(): CallMessage;
  /** The call outgoing calls are made as, unless a stub was given its own. */
  scope(): CallScope<Binding>;
  /** Check an incoming call; throws to refuse it (the refusal is the call's answer). */
  accept(call: Call, entry: ReturnType<FunctionTable<Binding>["get"]>): Accepted<Binding>;
  /** Whether to serve `call` while blocked on the calls in `waiting` (innermost last). */
  servesWhileWaiting(call: Call, waiting: readonly number[]): boolean;
  /** Whether a call to the other side's `async` function blocks until its synchronous part is done (the default) or returns at once. */
  readonly waitsOnAsync?: boolean;
  /** Says what this side's checks ask of the other side, so it can ask that itself (`checkAll`). */
  readonly saysWhatChecksAsk?: boolean;
  /** Optional silence timer for a non-blocking call that requires a synchronous answer; returns a disposer to cancel once answered. */
  startSyncWatch?(): () => void;
  /** Error raised when a non-blocking call with `requireSynchronous` receives a `pending` (thenable) answer. */
  syncRequired?(): unknown;
  /** Rebuild a tagged service (`marshal.ts` `BRIDGE`); throws for a tag this side does not take. */
  adapt(tag: string, bridged: Record<string, unknown>): unknown;
  /** Resolve an opaque transaction handle token sent by the worker back to the live Host handle, if any. */
  resolveHandle?(token: string): unknown;
  /** Fallback error scope when a message is received outside an accepted call (e.g. load failure). */
  defaultScope?(): Binding;
  /** Optional hook run on a decoded call return value before the call's scope ends (e.g. consuming a route `platform_ref`). */
  receiveResult?(value: unknown, binding: Binding | undefined): unknown;
}


export class Peer<Binding> {
  /** This side's functions the other side holds. */
  readonly table = new FunctionTable<Binding>();
  #ids = 0;
  /** Incoming calls running synchronously now, innermost last: the `within` of a call this side makes from inside one. */
  readonly #running: number[] = [];
  /** Outgoing calls this side is blocked on, innermost last. */
  readonly #waiting: number[] = [];
  readonly #deferred: CallMessage[] = [];
  /**
   * Answers to outgoing calls this side still waits on, that came while it served a call from inside one of them: the other side may answer
   * a call before the code it called back returns (it gave up waiting on it). Taken once that code returns and the wait goes on.
   */
  readonly #early = new Map<number, Answer>();
  /** Calls answered `pending`, or (`answering`) made without waiting and not answered yet. */
  readonly #pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: unknown) => void; binding: Binding; end?: () => void; answering?: boolean; requireSynchronous?: boolean; site?: Error }>();
  #promises = 0;
  /** The other side's promises this side received and that have not settled, by the other side's number. */
  readonly #awaited = new Map<number, { resolve: (value: unknown) => void; reject: (error: unknown) => void; binding?: Binding }>();
  #signalIds = 0;
  /** The other side's AbortSignals this side received and that have not aborted, by the other side's number. */
  readonly #signals = new Map<number, { controller: AbortController; binding?: WeakRef<Binding & object> }>();
  /** First failure recorded by `fail()`; `#checkStub` throws it even when `asks` is empty (P2-3⑤). */
  #failed?: { readonly error: unknown };
  /** The other side's reference each stub calls. */
  readonly #refs = new WeakMap<object, number>();
  /** How many live stubs name each function of the other side: it is released when the last one is collected. */
  readonly #holders = new Map<number, number>();
  readonly #released = new FinalizationRegistry<number>(ref => {
    const left = (this.#holders.get(ref) ?? 1) - 1;
    if (left > 0) {
      this.#holders.set(ref, left);
      return;
    }
    this.#holders.delete(ref);
    try { this.side.send({ t: "release", ref }); } catch { /* the other side is gone */ }
  });

  constructor(private readonly side: PeerSide<Binding>) {
    if (side.saysWhatChecksAsk) this.table.ownRef = fn => typeof fn === "function" ? this.#refs.get(fn) : undefined;
    this.table.sendPromise = (promise, binding) => {
      const id = ++this.#promises;
      // After the message that carries the number: this runs on a later turn, and that message is sent as soon as the value is encoded.
      Promise.resolve(promise).then(
        value => this.#resolve(id, () => ({ value: encode(value, this.table, binding) }), binding),
        error => this.#resolve(id, () => ({ error: sendError(error, binding) }), binding));
      return id;
    };
    this.table.sendSignal = (signal, binding) => {
      const id = ++this.#signalIds;
      const onAbort = () => {
        signal.removeEventListener("abort", onAbort);
        try { this.side.send({ t: "abort", signal: id, reason: encode(signal.reason, this.table, binding) }); }
        catch { /* the other side is gone */ }
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.table.onDrop(binding, () => { signal.removeEventListener("abort", onAbort); });
      return id;
    };
  }

  /** The definition and its contribution stay held for the whole activation. Later stubs belong to callers
   * (e.g. the driver returned by a source binding), and remain usable until their last holder lets go. */
  trackCallResults(): () => boolean {
    const activation = new Set(this.#holders.keys());
    return () => {
      if (this.#pending.size || this.#awaited.size) return true;
      for (const ref of this.#holders.keys()) if (!activation.has(ref)) return true;
      return false;
    };
  }

  /** Read a value the other side sent: references become stubs, sent promises promises of this side, tagged services their form on this side. */
  receive(value: unknown, binding: Binding | undefined = this.side.defaultScope?.()): unknown {
    return decode(value, (ref, async, asks) => asks && !this.side.saysWhatChecksAsk ? this.#checkStub(ref, asks) : this.stub(ref, undefined, async), (tag, bridged) => this.side.adapt(tag, bridged), id => {
      const promise = new Promise((resolve, reject) => this.#awaited.set(id, { resolve, reject, binding }));
      // Held before anyone takes it: a promise the other side rejects is never an unhandled rejection of this side's.
      void promise.catch(() => undefined);
      return promise;
    }, id => {
      const controller = new AbortController();
      // A signal may outlast the call it came in and never abort; it must not keep that call's context for as long. What a call was
      // refused with is forgotten with the call, so an abort after it needs nothing of it.
      this.#signals.set(id, { controller, ...(typeof binding === "object" && binding !== null ? { binding: new WeakRef(binding) } : {}) });
      return controller.signal;
    }, token => this.side.resolveHandle?.(token) ?? {}, binding);
  }

  #receiveResult(value: unknown, binding: Binding | undefined): unknown {
    const received = this.receive(value, binding);
    return this.side.receiveResult ? this.side.receiveResult(received, binding) : received;
  }

  /** A callable for the other side's function `ref` (`async`: an `async` function there). */
  stub(ref: number, scope: () => CallScope<Binding> = () => this.side.scope(), async = false): Fn {
    const call = (...args: unknown[]): unknown => {
      if (async && this.side.waitsOnAsync === false) return this.#callWithoutWaiting(ref, args, scope());
      const { token, binding, end } = scope();
      let answer: Answer;
      try {
        const id = ++this.#ids;
        const within = this.#running.at(-1);
        this.side.send({ t: "call", id, token, ref, args: encode(args, this.table, binding), ...(within === undefined ? {} : { within }) });
        answer = this.#wait(id);
        if ("pending" in answer) {
          const site = callSite();
          return new Promise((resolve, reject) => this.#pending.set(id, { resolve, reject, binding, ...(end ? { end } : {}), ...(site ? { site } : {}) }));
        }
      } catch (error) {
        end?.();
        throw error;
      }
      try {
        if ("error" in answer) throw this.receive(answer.error, binding);
        return this.#receiveResult(answer.value, binding);
      } finally {
        end?.();
      }
    };
    if (this.side.waitsOnAsync === false) {
      nonBlockingStubs.set(call, (args, options) => this.#callWithoutWaiting(ref, [...args], scope(), options));
    }
    return this.#hold(call, ref);
  }

  #hold(call: Fn, ref: number): Fn {
    this.#refs.set(call, ref);
    this.#holders.set(ref, (this.#holders.get(ref) ?? 0) + 1);
    this.#released.register(call, ref);
    return call;
  }

  /**
   * The other side's check that only asks this side's own functions: asked here, in its order, each accepted exactly as the call the other
   * side would have made from inside the check (a call of its own, the same table, the same refusals), without waiting for it.
   */
  #checkStub(ref: number, asks: readonly (AbortSignal | { readonly ref: number; readonly word?: string })[]): Fn {
    return this.#hold(() => {
      if (this.#failed) throw this.#failed.error;
      const { token, end } = this.side.scope();
      try {
        for (const ask of asks) {
          if (ask instanceof AbortSignal) { ask.throwIfAborted(); continue; }
          const args = ask.word === undefined ? [] : [ask.word];
          const accepted = this.side.accept({ t: "call", id: 0, token, ref: ask.ref, args }, this.table.get(ask.ref));
          requireSynchronous(accepted.run(() => accepted.fn.apply(accepted.self, args)), "Final authority check must be synchronous");
        }
      } finally { end?.(); }
    }, ref);
  }

  #callWithoutWaiting(ref: number, args: unknown[], { token, binding, end }: CallScope<Binding>, options?: NonBlockingStubOptions): Promise<unknown> {
    const id = ++this.#ids;
    const within = this.#running.at(-1);
    const stopWatch = options?.requireSynchronous ? this.side.startSyncWatch?.() : undefined;
    const finish = stopWatch ? () => { stopWatch(); end?.(); } : end;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, {
        resolve, reject, binding, ...(finish ? { end: finish } : {}), answering: true,
        ...(options?.requireSynchronous ? { requireSynchronous: true } : {}),
      });
      try {
        this.side.send({ t: "call", id, token, ref, args: encode(args, this.table, binding), ...(within === undefined ? {} : { within }) });
      } catch (error) {
        this.#pending.delete(id);
        finish?.();
        reject(error);
      }
    });
  }

  /** A message that arrived while this side was not blocked. */
  dispatch(message: CallMessage): void {
    switch (message.t) {
      case "call":
        this.#serve(message);
        return;
      case "settle": {
        const waiting = this.#pending.get(message.id);
        if (!waiting) return;
        this.#pending.delete(message.id);
        try {
          if ("error" in message.outcome) waiting.reject(askedAt(this.receive(message.outcome.error, waiting.binding), waiting.site));
          else waiting.resolve(this.#receiveResult(message.outcome.value, waiting.binding));
        } finally { waiting.end?.(); }
        return;
      }
      case "release":
        this.table.delete(message.ref);
        return;
      case "resolve": {
        const awaited = this.#awaited.get(message.promise);
        if (!awaited) return;
        this.#awaited.delete(message.promise);
        if ("error" in message.outcome) awaited.reject(this.receive(message.outcome.error, awaited.binding));
        else awaited.resolve(this.#receiveResult(message.outcome.value, awaited.binding));
        return;
      }
      case "abort": {
        const entry = this.#signals.get(message.signal);
        if (!entry) return;
        this.#signals.delete(message.signal);
        entry.controller.abort(this.receive(message.reason, entry.binding?.deref()));
        return;
      }
      case "answer": {
        if (this.#waiting.includes(message.id)) {
          this.#early.set(message.id, message.answer);
          return;
        }
        // The answer to a call made without waiting; any other is taken inside `#wait`, and a stray one names a call nobody waits for.
        const waiting = this.#pending.get(message.id);
        if (!waiting?.answering) return;
        if ("pending" in message.answer) {
          if (waiting.requireSynchronous) {
            this.#pending.delete(message.id);
            try { waiting.reject(this.side.syncRequired?.() ?? new Error("A synchronous return value is required")); }
            finally { waiting.end?.(); }
            return;
          }
          waiting.answering = false;
          return;
        }
        this.#pending.delete(message.id);
        try {
          if ("error" in message.answer) waiting.reject(this.receive(message.answer.error, waiting.binding));
          else waiting.resolve(this.#receiveResult(message.answer.value, waiting.binding));
        } finally { waiting.end?.(); }
        return;
      }
    }
  }

  /** The other side is gone: every call still waiting fails with `error` and every registered listener/cleanup is released. */
  fail(error: unknown): void {
    this.#failed ??= { error };
    for (const [id, waiting] of this.#pending) {
      this.#pending.delete(id);
      waiting.reject(error);
      waiting.end?.();
    }
    for (const [id, awaited] of this.#awaited) {
      this.#awaited.delete(id);
      awaited.reject(error);
    }
    for (const [id, entry] of this.#signals) {
      this.#signals.delete(id);
      entry.controller.abort(error);
    }
    this.table.dropAll();
    this.#deferred.length = 0;
    this.#early.clear();
  }

  #wait(id: number): Answer {
    this.#waiting.push(id);
    try {
      for (;;) {
        const early = this.#early.get(id);
        if (early) {
          this.#early.delete(id);
          return early;
        }
        const message = this.side.next();
        if (message.t === "answer" && message.id === id) return message.answer;
        // A promise's outcome or signal abort waits behind a call held back, which may be the call that carries it.
        if ((message.t === "call" && !this.side.servesWhileWaiting(message, this.#waiting))
          || ((message.t === "resolve" || message.t === "abort") && this.#deferred.length > 0)) {
          this.#deferred.push(message);
          continue;
        }
        this.dispatch(message);
      }
    } finally {
      this.#waiting.pop();
      if (this.#waiting.length === 0 && this.#deferred.length > 0) queueMicrotask(() => this.#flush());
    }
  }

  #flush(): void { while (this.#waiting.length === 0 && this.#deferred.length > 0) this.dispatch(this.#deferred.shift()!); }

  #serve(call: Call): void {
    let accepted: Accepted<Binding> | undefined;
    let result: unknown;
    try {
      const current = this.side.accept(call, this.table.get(call.ref));
      accepted = current;
      const args = this.receive(call.args, current.binding) as unknown[];
      this.#running.push(call.id);
      try { result = current.run(() => current.fn.apply(current.self, args)); } finally { this.#running.pop(); }
    } catch (error) {
      // A refused incoming call (`!accepted`) has no live call scope and must never mint a lingering `platform_ref` on `defaultScope`.
      this.side.send({ t: "answer", id: call.id, answer: { error: sendError(error, accepted ? accepted.binding : null) } });
      return;
    }
    if (!isThenable(result)) {
      this.#answer(call.id, () => ({ value: encode(result, this.table, accepted!.binding) }), accepted.binding);
      return;
    }
    this.side.send({ t: "answer", id: call.id, answer: { pending: true } });
    void Promise.resolve(result).then(
      value => this.#settle(call.id, () => ({ value: encode(value, this.table, accepted!.binding) }), accepted!.binding),
      error => this.#settle(call.id, () => ({ error: sendError(error, accepted!.binding) }), accepted!.binding));
  }

  #answer(id: number, outcome: () => Answer, binding?: Binding): void {
    let answer: Answer;
    try { answer = outcome(); } catch (error) { answer = { error: sendError(error, binding) }; }
    this.side.send({ t: "answer", id, answer });
  }

  #resolve(id: number, outcome: () => { value: unknown } | { error: unknown }, binding?: Binding): void {
    let settled: { value: unknown } | { error: unknown };
    try { settled = outcome(); } catch (error) { settled = { error: sendError(error, binding) }; }
    try { this.side.send({ t: "resolve", promise: id, outcome: settled }); } catch { /* the other side is gone */ }
  }

  #settle(id: number, outcome: () => { value: unknown } | { error: unknown }, binding?: Binding): void {
    let settled: { value: unknown } | { error: unknown };
    try { settled = outcome(); } catch (error) { settled = { error: sendError(error, binding) }; }
    try { this.side.send({ t: "settle", id, outcome: settled }); } catch { /* the other side is gone */ }
  }
}

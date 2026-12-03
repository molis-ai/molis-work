/**
 * One end of the call channel between the Host and one plugin's worker; the same code runs on both ends (`worker-main.ts`,
 * `extension-host.ts`), each with its own `PeerSide`.
 *
 * A call blocks its caller until the callee's function returns. While it waits, the caller still serves the calls the callee makes
 * from inside that call (`within`): the callee is running the caller's function synchronously and needs the answer to go on, exactly as
 * a callback runs in process. Any other call that arrives meanwhile is the side's to judge (`servesWhileWaiting`); one it does not serve
 * waits until the caller's stack has unwound. A function that returns a promise is answered `pending` at once and settled later, so a
 * caller blocks only for the synchronous part of a call; a side that sets `waitsOnAsync: false` does not block at all on the other
 * side's `async` functions, whose caller gets a promise anyway.
 *
 * Bundled into the worker: nothing but this directory.
 */
import { decode, encode, FunctionTable, sendError } from "./marshal.js";
import type { Answer, CallMessage } from "./protocol.js";

type Call = CallMessage & { readonly t: "call" };
type Fn = (...args: unknown[]) => unknown;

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
  /** Rebuild a tagged service (`marshal.ts` `BRIDGE`); throws for a tag this side does not take. */
  adapt(tag: string, bridged: Record<string, unknown>): unknown;
}

const thenable = (value: unknown): value is PromiseLike<unknown> => !!value && (typeof value === "object" || typeof value === "function")
  && typeof (value as { then?: unknown }).then === "function";

export class Peer<Binding> {
  /** This side's functions the other side holds. */
  readonly table = new FunctionTable<Binding>();
  #ids = 0;
  /** Incoming calls running synchronously now, innermost last: the `within` of a call this side makes from inside one. */
  readonly #running: number[] = [];
  /** Outgoing calls this side is blocked on, innermost last. */
  readonly #waiting: number[] = [];
  readonly #deferred: CallMessage[] = [];
  /** Calls answered `pending`, or (`answering`) made without waiting and not answered yet. */
  readonly #pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: unknown) => void; end?: () => void; answering?: boolean }>();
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

  constructor(private readonly side: PeerSide<Binding>) {}

  /** Read a value the other side sent: references become stubs, tagged services their form on this side. */
  receive(value: unknown): unknown { return decode(value, (ref, async) => this.stub(ref, undefined, async), (tag, bridged) => this.side.adapt(tag, bridged)); }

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
        if ("pending" in answer) return new Promise((resolve, reject) => this.#pending.set(id, { resolve, reject, ...(end ? { end } : {}) }));
      } catch (error) {
        end?.();
        throw error;
      }
      end?.();
      if ("error" in answer) throw this.receive(answer.error);
      return this.receive(answer.value);
    };
    this.#holders.set(ref, (this.#holders.get(ref) ?? 0) + 1);
    this.#released.register(call, ref);
    return call;
  }

  #callWithoutWaiting(ref: number, args: unknown[], { token, binding, end }: CallScope<Binding>): Promise<unknown> {
    const id = ++this.#ids;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, ...(end ? { end } : {}), answering: true });
      try {
        this.side.send({ t: "call", id, token, ref, args: encode(args, this.table, binding) });
      } catch (error) {
        this.#pending.delete(id);
        end?.();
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
          if ("error" in message.outcome) waiting.reject(this.receive(message.outcome.error));
          else waiting.resolve(this.receive(message.outcome.value));
        } finally { waiting.end?.(); }
        return;
      }
      case "release":
        this.table.delete(message.ref);
        return;
      case "answer": {
        // The answer to a call made without waiting; any other is taken inside `#wait`, and a stray one names a call nobody waits for.
        const waiting = this.#pending.get(message.id);
        if (!waiting?.answering) return;
        if ("pending" in message.answer) {
          waiting.answering = false;
          return;
        }
        this.#pending.delete(message.id);
        try {
          if ("error" in message.answer) waiting.reject(this.receive(message.answer.error));
          else waiting.resolve(this.receive(message.answer.value));
        } finally { waiting.end?.(); }
        return;
      }
    }
  }

  /** The other side is gone: every call still waiting fails with `error`. */
  fail(error: unknown): void {
    for (const [id, waiting] of this.#pending) {
      this.#pending.delete(id);
      waiting.reject(error);
      waiting.end?.();
    }
    this.#deferred.length = 0;
  }

  #wait(id: number): Answer {
    this.#waiting.push(id);
    try {
      for (;;) {
        const message = this.side.next();
        if (message.t === "answer" && message.id === id) return message.answer;
        if (message.t === "call" && !this.side.servesWhileWaiting(message, this.#waiting)) {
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
    let accepted: Accepted<Binding>;
    let result: unknown;
    try {
      accepted = this.side.accept(call, this.table.get(call.ref));
      const args = this.receive(call.args) as unknown[];
      this.#running.push(call.id);
      try { result = accepted.run(() => accepted.fn.apply(accepted.self, args)); } finally { this.#running.pop(); }
    } catch (error) {
      this.side.send({ t: "answer", id: call.id, answer: { error: sendError(error) } });
      return;
    }
    if (!thenable(result)) {
      this.#answer(call.id, () => ({ value: encode(result, this.table, accepted.binding) }));
      return;
    }
    this.side.send({ t: "answer", id: call.id, answer: { pending: true } });
    void Promise.resolve(result).then(
      value => this.#settle(call.id, () => ({ value: encode(value, this.table, accepted.binding) })),
      error => this.#settle(call.id, () => ({ error: sendError(error) })));
  }

  #answer(id: number, outcome: () => Answer): void {
    let answer: Answer;
    try { answer = outcome(); } catch (error) { answer = { error: sendError(error) }; }
    this.side.send({ t: "answer", id, answer });
  }

  #settle(id: number, outcome: () => { value: unknown } | { error: unknown }): void {
    let settled: { value: unknown } | { error: unknown };
    try { settled = outcome(); } catch (error) { settled = { error: sendError(error) }; }
    try { this.side.send({ t: "settle", id, outcome: settled }); } catch { /* the other side is gone */ }
  }
}

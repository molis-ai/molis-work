/**
 * How values cross between the Host and a plugin's worker in the ExtensionHost. The channel clones data (Node's `advanced`
 * serialization: plain objects, arrays, Map, Set, Date, typed arrays, bigint, errors); a function cannot cross, so each side keeps the
 * functions it hands out in a table (`FunctionTable`) and sends a reference instead. The other side turns the reference into a stub
 * that calls back over the channel. A reference only ever names a function of the side that made it, in the table of that one plugin,
 * so a forged reference reaches nothing but that plugin's own functions or the Host functions already handed to that plugin.
 *
 * This file is bundled into the ExtensionHost entry and the worker: it imports nothing but Node's built-ins.
 */

/** The key a reference object carries; never a key of the values a plugin or a service sends. */
const REF = "molis.extension_host.function";
/**
 * Marks a reference to an `async` function: its caller gets a promise whatever happens, so a side that need not keep the function's
 * synchronous part synchronous (the Host, `extension-host.ts`) calls it without waiting.
 */
const ASYNC = "molis.extension_host.async";
/** Enumerable own properties on a callable function (e.g. `RetainedActionAuthority.assertCurrent`). */
const PROPS = "molis.extension_host.props";
/** A thrown value, sent as data and rebuilt on the other side with the same code, kind, details and text. */
const ERROR = "molis.extension_host.error";
/**
 * A promise, sent as a number of the side that sent it: the other side gets a promise of its own, settled when that side's `resolve`
 * message for the number arrives (`peer.ts`). A value inside it crosses when it settles, as any other value does.
 */
const PROMISE = "molis.extension_host.promise";
/**
 * A Host service that is not a plain set of functions crosses in a form of its own (`host-adapters.ts`), tagged with this key and the
 * service's name; the worker rebuilds the plugin-facing object from it (`worker-adapters.ts`).
 */
export const BRIDGE = "molis.extension_host.bridge";
/** An AbortSignal, sent as either a live signal id or an already-aborted marker (`peer.ts`). */
const SIGNAL = "molis.extension_host.signal";
/** An opaque Host-issued token naming a live synchronous transaction handle (`host-adapters.ts` / `worker-adapters.ts`). */
const HANDLE = "molis.extension_host.handle";
/** A factory for a remote async iterator, or the next method of an iterator that is itself iterable. */
const ITERATE = "molis.extension_host.iterate";

/**
 * How this side sends the services that cross as a form of their own: given a value, the plain object to send in its place (functions
 * and data, encoded as any other), or nothing. Only the Host sets it (`host-adapters.ts`); the worker sends no service.
 */
let bridgeOf: (value: object, binding: unknown, onDrop?: (cleanup: () => void) => void) => { readonly tag: string; readonly form: object } | undefined = () => undefined;
export function sendBridgesAs(find: typeof bridgeOf): void { bridgeOf = find; }

/** How this side maps a bridged transaction handle object back to its opaque Host-issued token (`worker-adapters.ts`). */
let handleOf: (value: object) => string | undefined = () => undefined;
export function sendHandlesAs(find: typeof handleOf): void { handleOf = find; }

/**
 * How this side tells a handle whose functions outlive the call it is sent in: the promise its life ends with, or nothing. Only the
 * Host sets it (`handle-lifetimes.ts`); the table then binds the handle's functions to what `FunctionTable.outlive` gives.
 */
let lifetimeOf: (value: object) => PromiseLike<unknown> | undefined = () => undefined;
export function sendLifetimesAs(find: typeof lifetimeOf): void { lifetimeOf = find; }

export interface FunctionRef { readonly [REF]: number; readonly [ASYNC]?: true; readonly [PROPS]?: Record<string, unknown> }
/** A callback error may make a round trip through the Host while a transaction rolls back. */
const callbackIds = new WeakMap<Error, number>();
let nextCallbackId = 0;
export function markCallbackError(error: Error): number {
  const id = ++nextCallbackId;
  callbackIds.set(error, id);
  return id;
}
export function callbackErrorId(error: unknown): number | undefined {
  return error instanceof Error ? callbackIds.get(error) : undefined;
}

export interface SentError {
  readonly callback_id?: number;
  readonly [ERROR]: true;
  readonly name: string;
  readonly message: string;
  readonly code?: string;
  readonly kind?: string;
  readonly details?: unknown;
  readonly text_key?: string;
  readonly text_args?: unknown;
  readonly recovery?: string;
  /** A Host error the plugin's side was given and hands back unchanged (`platformErrorsAs`); never one the plugin made. */
  readonly platform_ref?: string;
  readonly execution?: unknown;
}

/**
 * A Host error that reaches a plugin (a platform service or another owner's action refused) and that the plugin throws on as it is comes
 * back as that same Host error, with its owner's words: the Host issues a ref with what it sends and gives back its own object for the ref.
 * The plugin's side only carries the ref; a ref it made up, or one sent back with other fields, finds nothing.
 */
const platformRefs = new WeakMap<Error, string>();
/** Shared with contracts' `PLATFORM_REFUSAL_REF` by the symbol registry: this module imports nothing. */
const PLATFORM_REFUSAL_REF = Symbol.for("molis.work.platformRefusalRef");
let issueRef: ((error: Error, scope?: unknown) => string | undefined) | undefined;
let resolveRef: ((ref: string, sent: SentError, scope?: unknown) => Error | undefined) | undefined;
export function platformErrorsAs(
  issue: (error: Error, scope?: unknown) => string | undefined,
  resolve: (ref: string, sent: SentError, scope?: unknown) => Error | undefined,
): void {
  issueRef = issue; resolveRef = resolve;
}

const isRef = (value: unknown): value is FunctionRef => {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (typeof record[REF] !== "number") return false;
  let expected = 1;
  if (record[ASYNC] === true) expected++;
  if (Object.hasOwn(record, PROPS)) {
    if (typeof record[PROPS] !== "object" || record[PROPS] === null || Array.isArray(record[PROPS])) return false;
    expected++;
  }
  return Object.keys(value).length === expected;
};
const isPromise = (value: unknown): value is { readonly [PROMISE]: number } => typeof value === "object" && value !== null
  && typeof (value as Record<string, unknown>)[PROMISE] === "number" && Object.keys(value).length === 1;
const isSignal = (value: unknown): value is { readonly [SIGNAL]: number | { readonly aborted: true; readonly reason: unknown } } =>
  typeof value === "object" && value !== null && Object.hasOwn(value, SIGNAL) && Object.keys(value).length === 1;
const isHandle = (value: unknown): value is { readonly [HANDLE]: string } => typeof value === "object" && value !== null
  && typeof (value as Record<string, unknown>)[HANDLE] === "string" && Object.keys(value).length === 1;
const isAsyncFunction = (fn: unknown) => Object.prototype.toString.call(fn) === "[object AsyncFunction]";

/** The reference number `value` is, if it is a reference. */
export const refOf = (value: unknown): number | undefined => isRef(value) ? value[REF] : undefined;
/** Whether `value` is a reference to an `async` function. */
export const isAsyncRef = (value: unknown): boolean => isRef(value) && value[ASYNC] === true;

/** The functions one side handed to one plugin, under the binding (an activation or a call) they were handed out for. */
export class FunctionTable<Binding> {
  #next = 0;
  /** How this side sends a promise found in a value, and the number it names it by (set by the peer that owns the table). */
  sendPromise?: (promise: PromiseLike<unknown>, binding: Binding) => number;
  /** How this side sends a live AbortSignal found in a value, and the number it names it by (set by the peer that owns the table). */
  sendSignal?: (signal: AbortSignal, binding: Binding) => number;
  /** The binding for a handle sent under `binding` that lives until `until` settles (set by the side that keeps such handles). */
  outlive?: (binding: Binding, until: PromiseLike<unknown>) => Binding;
  /** The cancellation signal of the call that owns a reader. */
  signalOf?: (binding: Binding) => AbortSignal | undefined;
  readonly #entries = new Map<number, { fn: (...args: unknown[]) => unknown; self: unknown; binding: Binding }>();
  readonly #cleanups = new Map<Binding, Set<() => void>>();

  add(fn: (...args: unknown[]) => unknown, self: unknown, binding: Binding): FunctionRef {
    const ref = ++this.#next;
    this.#entries.set(ref, { fn, self, binding });
    return isAsyncFunction(fn) ? { [REF]: ref, [ASYNC]: true } : { [REF]: ref };
  }

  onDrop(binding: Binding, cleanup: () => void): () => void {
    let list = this.#cleanups.get(binding);
    if (!list) this.#cleanups.set(binding, list = new Set());
    list.add(cleanup);
    return () => { list.delete(cleanup); };
  }

  get(ref: number): { fn: (...args: unknown[]) => unknown; self: unknown; binding: Binding } | undefined { return this.#entries.get(ref); }
  delete(ref: number): void { this.#entries.delete(ref); }
  /** Forget every function handed out under `binding` (its call ended, or the activation stopped). */
  drop(binding: Binding): void {
    for (const [ref, entry] of this.#entries) if (entry.binding === binding) this.#entries.delete(ref);
    const list = this.#cleanups.get(binding);
    if (!list) return;
    this.#cleanups.delete(binding);
    for (const cleanup of list) cleanup();
  }
  /** Forget every remaining function and run every registered cleanup (when the channel fails or closes). */
  dropAll(): void {
    this.#entries.clear();
    const lists = [...this.#cleanups.values()];
    this.#cleanups.clear();
    for (const list of lists) for (const cleanup of list) cleanup();
  }
  get size(): number { return this.#entries.size; }
}

const plainPrototypes = new Set<unknown>([Object.prototype, null]);
const cloneable = (value: object) => value instanceof Date || value instanceof RegExp || ArrayBuffer.isView(value) || value instanceof ArrayBuffer
  || (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer);

/** Pull only on next(). A reader left suspended at yield still owns its file until return(). */
function iteratorMethods<Binding>(iterator: AsyncIterator<unknown>, table: FunctionTable<Binding>, binding: Binding) {
  const signal = table.signalOf?.(binding);
  let closed = false;
  const finish = () => {
    closed = true;
    detach();
    signal?.removeEventListener("abort", stop);
  };
  const stop = () => {
    if (closed) return;
    finish();
    // No consumer remains to receive a cleanup failure.
    void Promise.resolve().then(() => iterator.return?.()).catch(() => {});
  };
  const detach = table.onDrop(binding, stop);
  if (signal?.aborted) stop();
  else signal?.addEventListener("abort", stop, { once: true });
  const done = { done: true, value: undefined };
  return {
    async next(...args: [] | [unknown]) {
      signal?.throwIfAborted();
      if (closed) return done;
      try {
        const result = await iterator.next(...args);
        signal?.throwIfAborted();
        if (closed) return done;
        if (result.done) finish();
        return result;
      } catch (error) { stop(); throw error; }
    },
    async return(value?: unknown) {
      if (closed) return done;
      finish();
      return iterator.return ? iterator.return(value) : { done: true, value };
    },
  };
}

/**
 * Replace every function in `value` by a reference in `table`. An object's methods on its class count as its own (a service is often a
 * class instance); getters are read once, now, as a value. Data that clones as it is (dates, bytes, bigint) is left alone; a Map or Set
 * is walked like an array. Cycles are kept as cycles.
 */
export function encode<Binding>(value: unknown, table: FunctionTable<Binding>, binding: Binding, seen = new Map<object, unknown>()): unknown {
  if (typeof value === "function") {
    if (seen.has(value)) return seen.get(value);
    const until = table.outlive && lifetimeOf(value);
    if (until) binding = table.outlive!(binding, until);
    const ref = table.add(value as (...args: unknown[]) => unknown, undefined, binding);
    const keys = Object.keys(value);
    if (keys.length === 0) return ref;
    const props: Record<string, unknown> = {};
    const out: FunctionRef = { ...ref, [PROPS]: props };
    seen.set(value, out);
    for (const key of keys) props[key] = encode((value as unknown as Record<string, unknown>)[key], table, binding, seen);
    return out;
  }
  if (typeof value !== "object" || value === null) return value;
  if (value instanceof Error) return sendError(value, binding);
  if (cloneable(value)) return value;
  if (seen.has(value)) return seen.get(value);
  const handle = handleOf(value);
  if (handle !== undefined) return { [HANDLE]: handle };
  if (typeof AbortSignal !== "undefined" && value instanceof AbortSignal) {
    if (value.aborted) {
      const out = { [SIGNAL]: { aborted: true as const, reason: encode(value.reason, table, binding, seen) } };
      seen.set(value, out);
      return out;
    }
    if (!table.sendSignal) throw new TypeError("An AbortSignal cannot be sent as a value");
    const out = { [SIGNAL]: table.sendSignal(value, binding) };
    seen.set(value, out);
    return out;
  }
  const until = table.outlive && lifetimeOf(value);
  if (until) binding = table.outlive!(binding, until);
  const bridge = bridgeOf(value, binding, cleanup => table.onDrop(binding, cleanup));
  if (bridge) {
    const out: Record<string, unknown> = { [BRIDGE]: bridge.tag };
    seen.set(value, out);
    for (const [key, member] of Object.entries(bridge.form)) out[key] = encode(member, table, binding, seen);
    return out;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const item of value) out.push(encode(item, table, binding, seen));
    return out;
  }
  if (value instanceof Map) {
    const out = new Map<unknown, unknown>();
    seen.set(value, out);
    for (const [key, item] of value) out.set(encode(key, table, binding, seen), encode(item, table, binding, seen));
    return out;
  }
  if (value instanceof Set) {
    const out = new Set<unknown>();
    seen.set(value, out);
    for (const item of value) out.add(encode(item, table, binding, seen));
    return out;
  }
  if (typeof (value as { then?: unknown }).then === "function") {
    if (!table.sendPromise) throw new TypeError("A promise cannot be sent as a value");
    const out = { [PROMISE]: table.sendPromise(value as PromiseLike<unknown>, binding) };
    seen.set(value, out);
    return out;
  }
  if (Symbol.asyncIterator in value && typeof value[Symbol.asyncIterator] === "function") {
    const source = value as AsyncIterable<unknown>;
    const start = () => iteratorMethods(source[Symbol.asyncIterator](), table, binding);
    const out: Record<string, unknown> = {};
    seen.set(value, out);
    if ("next" in value && typeof value.next === "function") {
      const iterator = start();
      out[ITERATE] = encode(iterator.next, table, binding, seen);
      out.return = encode(iterator.return, table, binding, seen);
    } else out[ITERATE] = encode(start, table, binding, seen);
    return out;
  }
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const key of Object.keys(value)) out[key] = encode((value as Record<string, unknown>)[key], table, binding, seen);
  // Methods of a class instance: a service object is often one. Walk the prototype chain up to a plain prototype.
  for (let proto = Object.getPrototypeOf(value); !plainPrototypes.has(proto); proto = Object.getPrototypeOf(proto)) {
    for (const key of Object.getOwnPropertyNames(proto)) {
      if (key === "constructor" || key in out) continue;
      const descriptor = Object.getOwnPropertyDescriptor(proto, key)!;
      if (typeof descriptor.value === "function") out[key] = table.add(descriptor.value as (...args: unknown[]) => unknown, value, binding);
      else if (descriptor.get) out[key] = encode(descriptor.get.call(value), table, binding, seen);
    }
  }
  return out;
}

/**
 * Turn every reference in `value` back into a stub made by `stub`, and every sent promise into the one `awaiting` gives for its number;
 * everything else is already data. An object tagged `BRIDGE` is handed, decoded, to `adapt`.
 */
export function decode(value: unknown, stub: (ref: number, async: boolean) => (...args: unknown[]) => unknown,
  adapt: (tag: string, bridged: Record<string, unknown>) => unknown = (_tag, bridged) => bridged,
  awaiting: (promise: number) => Promise<unknown> = () => { throw new TypeError("A promise cannot be received here"); },
  aborting: (signal: number) => AbortSignal = () => { throw new TypeError("An AbortSignal cannot be received here"); },
  resolveHandle: (token: string) => unknown = () => ({}),
  errorScope?: unknown,
  seen = new Map<object, unknown>()): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (isRef(value)) {
    if (seen.has(value)) return seen.get(value);
    const fn = stub(value[REF], value[ASYNC] === true);
    if (value[PROPS]) {
      seen.set(value, fn);
      for (const [key, prop] of Object.entries(value[PROPS])) {
        if (key === "__proto__" || key === "prototype" || key === "constructor") continue;
        Object.defineProperty(fn, key, { value: decode(prop, stub, adapt, awaiting, aborting, resolveHandle, errorScope, seen), enumerable: true, writable: true, configurable: true });
      }
    }
    return fn;
  }
  if (isPromise(value)) return awaiting(value[PROMISE]);
  if (isHandle(value)) return resolveHandle(value[HANDLE]);
  if (isSignal(value)) {
    const marker = value[SIGNAL];
    if (typeof marker === "number") return aborting(marker);
    return AbortSignal.abort(decode(marker.reason, stub, adapt, awaiting, aborting, resolveHandle, errorScope, seen));
  }
  if (isSentError(value)) return receiveError(value, errorScope);
  if (cloneable(value)) return value;
  if (seen.has(value)) return seen.get(value);
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const item of value) out.push(decode(item, stub, adapt, awaiting, aborting, resolveHandle, errorScope, seen));
    return out;
  }
  if (value instanceof Map) {
    const out = new Map<unknown, unknown>();
    seen.set(value, out);
    for (const [key, item] of value) out.set(decode(key, stub, adapt, awaiting, aborting, resolveHandle, errorScope, seen), decode(item, stub, adapt, awaiting, aborting, resolveHandle, errorScope, seen));
    return out;
  }
  if (value instanceof Set) {
    const out = new Set<unknown>();
    seen.set(value, out);
    for (const item of value) out.add(decode(item, stub, adapt, awaiting, aborting, resolveHandle, errorScope, seen));
    return out;
  }
  const iterate = (value as Record<string, unknown>)[ITERATE];
  if (isRef(iterate)) {
    const remote = stub(iterate[REF], iterate[ASYNC] === true);
    const close = (value as Record<string, unknown>).return;
    const out = isRef(close)
      ? { next: remote, return: stub(close[REF], close[ASYNC] === true), [Symbol.asyncIterator]() { return this; } }
      : { [Symbol.asyncIterator]: remote };
    seen.set(value, out);
    return out;
  }
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const key of Object.keys(value)) out[key] = decode((value as Record<string, unknown>)[key], stub, adapt, awaiting, aborting, resolveHandle, errorScope, seen);
  const tag = out[BRIDGE];
  if (typeof tag !== "string") return out;
  delete out[BRIDGE];
  return adapt(tag, out);
}

const isSentError = (value: unknown): value is SentError => typeof value === "object" && value !== null && (value as Record<string, unknown>)[ERROR] === true;

/** An error as data: its name, message and the structured fields an `ActionError` carries. No stack: it names files of the other side. */
export function sendError(error: unknown, scope?: unknown): SentError {
  const source = error instanceof Error ? error : new Error(String(error));
  const fields = source as Error & { code?: unknown; kind?: unknown; details?: unknown; text_key?: unknown; text_args?: unknown; recovery?: unknown; execution?: unknown };
  const ref = platformRefs.get(source) ?? issueRef?.(source, scope);
  return {
    [ERROR]: true, name: source.name, message: source.message,
    ...(callbackIds.has(source) ? { callback_id: callbackIds.get(source) } : {}),
    ...(typeof fields.code === "string" ? { code: fields.code } : {}),
    ...(typeof fields.kind === "string" ? { kind: fields.kind } : {}),
    ...(fields.details !== undefined ? { details: safeData(fields.details) } : {}),
    ...(typeof fields.text_key === "string" ? { text_key: fields.text_key } : {}),
    ...(fields.text_args !== undefined ? { text_args: safeData(fields.text_args) } : {}),
    ...(typeof fields.recovery === "string" ? { recovery: fields.recovery } : {}),
    ...(fields.code === "plugin.model_failed" && fields.execution !== undefined ? { execution: safeData(fields.execution) } : {}),
    ...(ref ? { platform_ref: ref } : {}),
  };
}

const ACTION_ERROR_BRAND = Symbol.for("molis.work.ActionError");

/** Rebuild a sent error. Each side passes its own constructor for errors that carry a code (the Host: `ActionError`). */
let coded: (sent: SentError) => Error = sent => {
  const error = Object.assign(new Error(sent.message), { name: sent.name, code: sent.code, ...(sent.kind ? { kind: sent.kind } : {}),
    ...(sent.details !== undefined ? { details: sent.details } : {}), ...(sent.text_key ? { text_key: sent.text_key } : {}), ...(sent.text_args !== undefined ? { text_args: sent.text_args } : {}),
    ...(sent.recovery ? { recovery: sent.recovery } : {}) });
  if (sent.name === "ActionError") Object.defineProperty(error, ACTION_ERROR_BRAND, { value: true });
  // Worker side only. The Host rebuilds incoming errors separately and never accepts a plugin's execution as its own.
  if (sent.code === "plugin.model_failed" && sent.execution !== undefined) Object.defineProperty(error, "execution", { value: sent.execution });
  return error;
};
export function receiveErrorsAs(build: (sent: SentError) => Error): void { coded = build; }
export function receiveError(sent: SentError, scope?: unknown): Error {
  const original = typeof sent.platform_ref === "string" ? resolveRef?.(sent.platform_ref, sent, scope) : undefined;
  if (original) return original;
  const error = sent.code !== undefined ? coded(sent) : Object.assign(new Error(sent.message), { name: sent.name });
  if (sent.callback_id !== undefined) callbackIds.set(error, sent.callback_id);
  // Only the side that carries refs keeps one; the Host resolves its own or finds nothing.
  if (typeof sent.platform_ref === "string" && !resolveRef) {
    platformRefs.set(error, sent.platform_ref);
    Object.defineProperty(error, PLATFORM_REFUSAL_REF, { value: sent.platform_ref });
  }
  return error;
}

/** Details are data by contract; anything that would not clone becomes its string form rather than failing the whole answer. */
function safeData(value: unknown): unknown {
  try { return structuredClone(value); } catch { return String(value); }
}

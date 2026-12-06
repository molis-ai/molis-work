/**
 * How values cross between the Host and a plugin's worker in the ExtensionHost. The channel clones data (Node's `advanced`
 * serialization: plain objects, arrays, Map, Set, Date, typed arrays, bigint, errors); a function cannot cross, so each side keeps the
 * functions it hands out in a table (`FunctionTable`) and sends a reference instead. The other side turns the reference into a stub
 * that calls back over the channel; the function's own properties (a `beforeEffect` that carries `assert_current` and `signal`) cross
 * with it and are set on the stub. A reference only ever names a function of the side that made it, in the table of that one plugin
 * instance, so a forged reference reaches nothing but that instance's own functions or the Host functions already handed to it.
 *
 * An `AbortSignal` crosses as a signal of the receiving side's own, aborted when the sender's is: already aborted when it was sent, or
 * later by a message the sending side posts once its signal aborts (`peer.ts`), with the same reason.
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
/** A thrown value, sent as data and rebuilt on the other side with the same code, kind, details and text. */
const ERROR = "molis.extension_host.error";
/**
 * A promise, sent as a number of the side that sent it: the other side gets a promise of its own, settled when that side's `resolve`
 * message for the number arrives (`peer.ts`). A value inside it crosses when it settles, as any other value does.
 */
const PROMISE = "molis.extension_host.promise";
/** A function's own properties, sent beside its reference. */
const PROPS = "molis.extension_host.props";
/** An `AbortSignal`, sent as a number of the side that sent it, with its reason when it had already aborted. */
const SIGNAL = "molis.extension_host.signal";
/**
 * A Host service that is not a plain set of functions crosses in a form of its own (`host-adapters.ts`), tagged with this key and the
 * service's name; the worker rebuilds the plugin-facing object from it (`worker-adapters.ts`).
 */
export const BRIDGE = "molis.extension_host.bridge";

/**
 * How this side sends the services that cross as a form of their own: given a value, the plain object to send in its place (functions
 * and data, encoded as any other), or nothing. Only the Host sets it (`host-adapters.ts`); the worker sends no service.
 */
let bridgeOf: (value: object) => { readonly tag: string; readonly form: object } | undefined = () => undefined;
export function sendBridgesAs(find: typeof bridgeOf): void { bridgeOf = find; }

/**
 * How this side tells a handle whose functions outlive the call it is sent in: the promise its life ends with, or nothing. Only the
 * Host sets it (`handle-lifetimes.ts`); the table then binds the handle's functions to what `FunctionTable.outlive` gives.
 */
let lifetimeOf: (value: object) => PromiseLike<unknown> | undefined = () => undefined;
export function sendLifetimesAs(find: typeof lifetimeOf): void { lifetimeOf = find; }

export interface FunctionRef { readonly [REF]: number; readonly [ASYNC]?: true; readonly [PROPS]?: Record<string, unknown> }
export interface SentError {
  readonly [ERROR]: true;
  readonly name: string;
  readonly message: string;
  readonly code?: string;
  readonly kind?: string;
  readonly details?: unknown;
  readonly text_key?: string;
  readonly text_args?: unknown;
}

const REF_KEYS = new Set([REF, ASYNC, PROPS]);
const isRef = (value: unknown): value is FunctionRef => typeof value === "object" && value !== null && typeof (value as Record<string, unknown>)[REF] === "number"
  && Object.keys(value).every(key => REF_KEYS.has(key));
interface SentSignal { readonly [SIGNAL]: number; readonly aborted: boolean; readonly reason?: unknown }
const isSignal = (value: unknown): value is SentSignal => typeof value === "object" && value !== null && typeof (value as Record<string, unknown>)[SIGNAL] === "number"
  && Object.keys(value).every(key => key === SIGNAL || key === "aborted" || key === "reason");
const isPromise = (value: unknown): value is { readonly [PROMISE]: number } => typeof value === "object" && value !== null
  && typeof (value as Record<string, unknown>)[PROMISE] === "number" && Object.keys(value).length === 1;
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
  /** How this side sends an `AbortSignal` that has not aborted yet, and the number it names it by (set by the peer that owns the table). */
  sendSignal?: (signal: AbortSignal) => number;
  /** The binding for a handle sent under `binding` that lives until `until` settles (set by the side that keeps such handles). */
  outlive?: (binding: Binding, until: PromiseLike<unknown>) => Binding;
  readonly #entries = new Map<number, { fn: (...args: unknown[]) => unknown; self: unknown; binding: Binding }>();

  add(fn: (...args: unknown[]) => unknown, self: unknown, binding: Binding): FunctionRef {
    const ref = ++this.#next;
    this.#entries.set(ref, { fn, self, binding });
    return isAsyncFunction(fn) ? { [REF]: ref, [ASYNC]: true } : { [REF]: ref };
  }

  get(ref: number): { fn: (...args: unknown[]) => unknown; self: unknown; binding: Binding } | undefined { return this.#entries.get(ref); }
  delete(ref: number): void { this.#entries.delete(ref); }
  /** Forget every function handed out under `binding` (its call ended, or the activation stopped). */
  drop(binding: Binding): void { for (const [ref, entry] of this.#entries) if (entry.binding === binding) this.#entries.delete(ref); }
  get size(): number { return this.#entries.size; }
}

const plainPrototypes = new Set<unknown>([Object.prototype, null]);
const cloneable = (value: object) => value instanceof Date || value instanceof RegExp || ArrayBuffer.isView(value) || value instanceof ArrayBuffer
  || (typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer);

/**
 * Replace every function in `value` by a reference in `table`. An object's methods on its class count as its own (a service is often a
 * class instance); getters are read once, now, as a value. Data that clones as it is (dates, bytes, bigint) is left alone; a Map or Set
 * is walked like an array. Cycles are kept as cycles.
 */
export function encode<Binding>(value: unknown, table: FunctionTable<Binding>, binding: Binding, seen = new Map<object, unknown>()): unknown {
  if (typeof value === "function") {
    const ref = table.add(value as (...args: unknown[]) => unknown, undefined, binding);
    const own = Object.keys(value);
    if (own.length === 0) return ref;
    const props: Record<string, unknown> = {};
    for (const key of own) props[key] = encode((value as unknown as Record<string, unknown>)[key], table, binding, seen);
    return { ...ref, [PROPS]: props };
  }
  if (typeof value !== "object" || value === null) return value;
  if (value instanceof Error) return sendError(value);
  if (value instanceof AbortSignal) {
    if (value.aborted) return { [SIGNAL]: 0, aborted: true, reason: encodeReason(value.reason) };
    if (!table.sendSignal) throw new TypeError("A signal cannot be sent as a value");
    return { [SIGNAL]: table.sendSignal(value), aborted: false };
  }
  if (cloneable(value)) return value;
  if (seen.has(value)) return seen.get(value);
  const until = table.outlive && lifetimeOf(value);
  if (until) binding = table.outlive!(binding, until);
  const bridge = bridgeOf(value);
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
  signals: (signal: number) => AbortSignal = () => { throw new TypeError("A signal cannot be received here"); }, seen = new Map<object, unknown>()): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (isRef(value)) {
    const fn = stub(value[REF], value[ASYNC] === true);
    if (value[PROPS]) Object.assign(fn, decode(value[PROPS], stub, adapt, awaiting, signals, seen));
    return fn;
  }
  if (isSignal(value)) return value.aborted ? AbortSignal.abort(receiveReason(value.reason)) : signals(value[SIGNAL]);
  if (isPromise(value)) return awaiting(value[PROMISE]);
  if (isSentError(value)) return receiveError(value);
  if (cloneable(value)) return value;
  if (seen.has(value)) return seen.get(value);
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const item of value) out.push(decode(item, stub, adapt, awaiting, signals, seen));
    return out;
  }
  if (value instanceof Map) {
    const out = new Map<unknown, unknown>();
    seen.set(value, out);
    for (const [key, item] of value) out.set(decode(key, stub, adapt, awaiting, signals, seen), decode(item, stub, adapt, awaiting, signals, seen));
    return out;
  }
  if (value instanceof Set) {
    const out = new Set<unknown>();
    seen.set(value, out);
    for (const item of value) out.add(decode(item, stub, adapt, awaiting, signals, seen));
    return out;
  }
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const key of Object.keys(value)) out[key] = decode((value as Record<string, unknown>)[key], stub, adapt, awaiting, signals, seen);
  const tag = out[BRIDGE];
  if (typeof tag !== "string") return out;
  delete out[BRIDGE];
  return adapt(tag, out);
}

/** A signal's reason as data: an error as an error, anything else as it clones. */
export function encodeReason(reason: unknown): unknown { return reason instanceof Error ? sendError(reason) : safeData(reason); }
/** A reason sent by `encodeReason`, rebuilt. */
export function receiveReason(reason: unknown): unknown { return isSentError(reason) ? receiveError(reason) : reason; }

const isSentError = (value: unknown): value is SentError => typeof value === "object" && value !== null && (value as Record<string, unknown>)[ERROR] === true;

/** An error as data: its name, message and the structured fields an `ActionError` carries. No stack: it names files of the other side. */
export function sendError(error: unknown): SentError {
  const source = error instanceof Error ? error : new Error(String(error));
  const fields = source as Error & { code?: unknown; kind?: unknown; details?: unknown; text_key?: unknown; text_args?: unknown };
  return {
    [ERROR]: true, name: source.name, message: source.message,
    ...(typeof fields.code === "string" ? { code: fields.code } : {}),
    ...(typeof fields.kind === "string" ? { kind: fields.kind } : {}),
    ...(fields.details !== undefined ? { details: safeData(fields.details) } : {}),
    ...(typeof fields.text_key === "string" ? { text_key: fields.text_key } : {}),
    ...(fields.text_args !== undefined ? { text_args: safeData(fields.text_args) } : {}),
  };
}

/** Rebuild a sent error. Each side passes its own constructor for errors that carry a code (the Host: `ActionError`). */
let coded: (sent: SentError) => Error = sent => Object.assign(new Error(sent.message), { name: sent.name, code: sent.code, ...(sent.kind ? { kind: sent.kind } : {}),
  ...(sent.details !== undefined ? { details: sent.details } : {}), ...(sent.text_key ? { text_key: sent.text_key } : {}), ...(sent.text_args !== undefined ? { text_args: sent.text_args } : {}) });
export function receiveErrorsAs(build: (sent: SentError) => Error): void { coded = build; }
export function receiveError(sent: SentError): Error {
  if (sent.code !== undefined) return coded(sent);
  const error = new Error(sent.message);
  error.name = sent.name;
  return error;
}

/** Details are data by contract; anything that would not clone becomes its string form rather than failing the whole answer. */
function safeData(value: unknown): unknown {
  try { return structuredClone(value); } catch { return String(value); }
}

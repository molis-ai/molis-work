/**
 * The start of one plugin's worker in the ExtensionHost. It loads the plugin's code (the default export of its `index.mjs`, a
 * `PluginDefinition`), sends the definition to the Host with every function as a reference, and from then on is the plugin's end of
 * the call channel (`peer.ts`).
 *
 * The worker never says which plugin it is: the ExtensionHost's main thread knows from which worker a message came. Every call into the
 * Host carries the token of the Host call the plugin is running in (kept in `AsyncLocalStorage`, so it follows the plugin's own awaits
 * and timers); the Host refuses a token that is not one of this plugin's live calls. While blocked on the Host, the worker serves only
 * the Host's calls made from inside that very call (a callback); any other waits until the plugin's stack has unwound, as it would in
 * process.
 *
 * Every plugin's worker shares the one ExtensionHost process. Before the plugin's code loads, the worker takes away what would let it
 * reach past its own thread: signals (`process.kill`, which would stop the whole process and every other plugin with it), starting
 * threads of its own (`Worker`, a thread no silence bound watches), and the process-wide ways to reach another thread: named broadcast
 * channels (`BroadcastChannel`), posting to a thread by id (`postMessageToThread`) and the process's Web Locks (`navigator.locks`,
 * `worker_threads.locks`). Ending its own thread (`process.exit`) stays: that ends only this plugin, and the Host fails its calls.
 * What else was checked is listed in `docs/system/security-invariants/S-extension-host-isolation.md`; plugins in one process are still
 * not fully separated (its known gap ④).
 *
 * Bundled alone into `dist/extension-host-process/worker.js`: nothing but Node's built-ins and the files of this directory.
 */
import { isThenable } from "@molis-ai/molis-work-contracts/platform/action-errors-and-client";
import { AsyncLocalStorage } from "node:async_hooks";
import { syncBuiltinESMExports } from "node:module";
import { pathToFileURL } from "node:url";
import threads, { parentPort, workerData } from "node:worker_threads";
import type { PluginWriteOptions } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  callbackErrorId, encode, Mailslot, markCallbackError, sendError, sendHandlesAs, traceErrorsIn,
  type ExtensionHostDatabaseBridge, type ExtensionHostTransaction, type FromWorker, type ToWorker, type WorkerStart,
} from "./marshal.js";
import { Peer } from "./peer.js";

/** Maps frozen worker-side transaction, route control and file handle objects back to their opaque Host-issued tokens without adding enumerable keys. */
const handleTokens = new WeakMap<object, string>();
sendHandlesAs(value => handleTokens.get(value));


/** The Host's `actions.async_required`, raised here: the Host rebuilds it as its own error from the code. */
function asyncRequired(value: PromiseLike<unknown>, message: string): Error {
  void Promise.resolve(value).catch(() => undefined);
  return Object.assign(new Error(message), { name: "ActionError", code: "actions.async_required", text_key: "common.error.internal" });
}

/**
 * Run a call into the Host that calls the plugin's code back (`call` wraps that code). When the plugin's code threw, the Host rolled back
 * and passed the error on: the plugin gets back its own error, as in process, not the Host's copy of it. An error of the Host's own (the
 * transaction held the Host too long, and the plugin's code then threw on the ended transaction) stays the Host's.
 */
function ownErrors(host: (call: <R>(code: () => R) => R) => void): void {
  let thrown: { readonly error: unknown; readonly id: number } | undefined;
  try {
    host(code => {
      try { return code(); } catch (error) {
        const sent = error instanceof Error ? error : new Error("Plugin callback failed");
        thrown = { error, id: markCallbackError(sent) };
        throw sent;
      }
    });
  } catch (error) {
    throw thrown && callbackErrorId(error) === thrown.id ? thrown.error : error;
  }
}

function transactionHandle(transaction: ExtensionHostTransaction) {
  const handle = Object.freeze({
    get: transaction.get, all: transaction.all, run: transaction.run,
    ...(transaction.journal ? { journal: transaction.journal } : {}),
    get decision() { return transaction.decision(); },
    requests: Object.freeze({
      done: transaction.requests.done, doneOf: transaction.requests.doneOf, onceEach: transaction.requests.onceEach,
      once<T>(request: unknown, make: () => T) {
        let answer!: { value: T; again: boolean };
        ownErrors(call => {
          answer = transaction.requests.once(request, () => call(() => {
            const value = make();
            if (isThenable(value)) throw asyncRequired(value, "A request is done in the synchronous transaction it was asked in");
            return value;
          })) as typeof answer;
        });
        return answer;
      },
    }),
    savepoint<T>(body: () => { readonly keep: boolean; readonly value: T }): T {
      let value!: T;
      ownErrors(call => transaction.savepoint(() => call(() => {
        const result = body();
        if (isThenable(result)) throw asyncRequired(result, "Plugin savepoint must be synchronous");
        value = result.value;
        return result.keep === true;
      })));
      return value;
    },
  });
  handleTokens.set(handle, transaction.token);
  return handle;
}

function adaptDatabase(bridge: ExtensionHostDatabaseBridge) {
  const { prepare, write, ...reads } = bridge;
  return Object.freeze({
    ...reads,
    async transaction<T>(body: (transaction: unknown) => T, options?: PluginWriteOptions): Promise<T> {
      await prepare();
      await options?.before?.();
      let result!: T;
      ownErrors(call => write(transaction => call(() => {
        result = body(transactionHandle(transaction));
        if (isThenable(result)) throw asyncRequired(result, "Plugin transaction must be synchronous");
      })));
      return result;
    },
  });
}

/** An object the plugin uses by its members and hands back to the Host as itself (a route's control, a file's handle). */
function adaptHandle(bridged: Record<string, unknown>) {
  const { token, ...members } = bridged;
  const handle = Object.freeze(members);
  if (typeof token === "string") handleTokens.set(handle, token);
  return handle;
}

/** The services of a plugin that is tried on a copy. What it looks for among them and does not find, it goes on without; that it looked is said to the Host, which cannot see it. */
function adaptServices({ members, missed }: { readonly members: object; readonly missed: (name: string) => void }): object {
  const look = (name: string | symbol, there: boolean) => {
    // Whatever is waited for is asked whether it is a promise.
    if (there || typeof name !== "string" || name === "then") return;
    try { missed(name); } catch { /* the call it looked in is over, and nobody asks about it any more */ }
  };
  return new Proxy(members, {
    get(target, name) { look(name, name in target); return Reflect.get(target, name); },
    has(target, name) { look(name, name in target); return name in target; },
    getOwnPropertyDescriptor(target, name) { look(name, Object.hasOwn(target, name)); return Reflect.getOwnPropertyDescriptor(target, name); },
    ownKeys(target) { look("", false); return Reflect.ownKeys(target); },
  });
}

function adaptFromHost(tag: string, bridged: Record<string, unknown>): unknown {
  if (tag === "database") return adaptDatabase(bridged as ExtensionHostDatabaseBridge);
  if (tag === "route_control" || tag === "blob") return adaptHandle(bridged);
  if (tag === "services") return adaptServices(bridged as unknown as Parameters<typeof adaptServices>[0]);
  throw new Error(`The ExtensionHost does not know the bridged service ${tag}`);
}

const start = workerData as WorkerStart;
const mailslot = new Mailslot<ToWorker>(start.signal, start.mailslot);
const post = (message: FromWorker) => parentPort!.postMessage(message);
interface ActiveScope {
  readonly token: string;
  readonly callId: number;
  readonly parent?: ActiveScope;
  ended: boolean;
}
const current = new AsyncLocalStorage<ActiveScope>();
const activeScope = (): ActiveScope | undefined => {
  const leaf = current.getStore();
  for (let node = leaf; node !== undefined; node = node.parent) {
    if (!node.ended) return node;
  }
  return leaf;
};

/** One binding: the worker lives as long as the plugin's activation, and so do the functions it hands out. */
const peer: Peer<"plugin"> = new Peer<"plugin">({
  saysWhatChecksAsk: true,
  send: post,
  next: () => mailslot.take()!,
  scope: () => ({ token: activeScope()?.token ?? "", binding: "plugin" }),
  accept(call, entry) {
    if (!entry) throw new Error("The plugin function is no longer held");
    return {
      fn: entry.fn,
      self: entry.self,
      binding: "plugin",
      run: <T>(body: () => T): T => {
        const scope: ActiveScope = { token: call.token, callId: call.id, parent: current.getStore(), ended: false };
        let result: T;
        try {
          result = current.run(scope, body);
        } catch (error) {
          scope.ended = true;
          throw error;
        }
        if (isThenable(result)) {
          void Promise.resolve(result).then(() => { scope.ended = true; }, () => { scope.ended = true; });
        } else {
          scope.ended = true;
        }
        return result;
      },
    };
  },
  servesWhileWaiting: (call, waiting) => call.within !== undefined && waiting.includes(call.within),
  adapt: adaptFromHost,
});
mailslot.port.on("message", (message: ToWorker) => peer.dispatch(message));

if (start.textProvider !== undefined) {
  type ContextSnapshot = { readonly id: number; readonly locale: string | null; readonly intl: string | undefined; readonly noContext: "throw" | "default"; readonly assistant: string | undefined };
  const remote = peer.receive(start.textProvider) as {
    context(): ContextSnapshot | null;
    intlLocale(tag: string): string | undefined;
    ownerOfPrefix(prefix: string): string | null;
    message(owner: string, key: string, locale: string): string | null;
    defaultLocale(owner: string): string | null;
    problem(problem: unknown): void;
  };
  let cachedProviderId = 0;
  const prefixCache = new Map<string, string>();
  const messageCache = new Map<string, string>();
  const defaultLocaleCache = new Map<string, string>();
  const intlCache = new Map<string, string | undefined>();
  const callContexts = new Map<number, ContextSnapshot | null>();
  const syncProvider = (id: number) => {
    if (id === cachedProviderId) return;
    cachedProviderId = id;
    prefixCache.clear();
    messageCache.clear();
    defaultLocaleCache.clear();
    intlCache.clear();
  };
  const currentContext = (): ContextSnapshot | null => {
    const scope = activeScope();
    if (scope === undefined) return null;
    if (callContexts.has(scope.callId)) return callContexts.get(scope.callId) ?? null;
    const snapshot = remote.context();
    if (snapshot) syncProvider(snapshot.id);
    if (callContexts.size >= 64) {
      const oldest = callContexts.keys().next().value;
      if (oldest !== undefined) callContexts.delete(oldest);
    }
    callContexts.set(scope.callId, snapshot);
    return snapshot;
  };
  const bridged = Object.freeze({
    locale: () => currentContext()?.locale ?? null,
    intlLocale: (tag: string) => {
      const ctx = currentContext();
      if (!ctx) return undefined;
      if (tag === ctx.locale) return ctx.intl;
      if (intlCache.has(tag)) return intlCache.get(tag);
      const value = remote.intlLocale(tag);
      intlCache.set(tag, value);
      return value;
    },
    noContext: () => currentContext()?.noContext ?? "throw",
    ownerOfPrefix: (prefix: string) => {
      if (!currentContext()) return null;
      const hit = prefixCache.get(prefix);
      if (hit !== undefined) return hit;
      const value = remote.ownerOfPrefix(prefix);
      if (value !== null) prefixCache.set(prefix, value);
      return value;
    },
    message: (owner: string, key: string, locale: string) => {
      if (!currentContext()) return null;
      const cacheKey = `${owner}\u0000${locale}\u0000${key}`;
      const hit = messageCache.get(cacheKey);
      if (hit !== undefined) return hit;
      const value = remote.message(owner, key, locale);
      if (value !== null) messageCache.set(cacheKey, value);
      return value;
    },
    // Asked anew for each call: the person may have named it since the last one.
    assistantName: () => currentContext()?.assistant ?? "",
    defaultLocale: (owner: string) => {
      if (!currentContext()) return null;
      const hit = defaultLocaleCache.get(owner);
      if (hit !== undefined) return hit;
      const value = remote.defaultLocale(owner);
      if (value !== null) defaultLocaleCache.set(owner, value);
      return value;
    },
    problem: (problem: unknown) => { remote.problem(problem); },
  });
  let localOverride: unknown;
  Object.defineProperty(globalThis, Symbol.for("molis.work.ui-text.v1"), {
    configurable: true,
    enumerable: false,
    get() {
      if (localOverride !== undefined) return localOverride;
      if (activeScope() === undefined) return undefined;
      return currentContext() !== null ? bridged : undefined;
    },
    set(value: unknown) { localOverride = value; },
  });
}

withholdFromPlugins();
// The platform's own calls stand between the plugin's lines and an error it was handed, so the usual ten lines may hold none of its.
if (start.traced) { Error.stackTraceLimit = 40; traceErrorsIn(pathToFileURL(start.entry).href); }
try {
  const loaded = await import(pathToFileURL(start.entry).href) as { default?: unknown };
  if (!loaded.default || typeof loaded.default !== "object") throw new Error("The plugin's index.mjs has no default export");
  post({ t: "loaded", definition: encode(loaded.default, peer.table, "plugin") });
} catch (error) {
  post({ t: "load_failed", error: sendError(error) });
}

/** Refuse signals, new threads and every way to reach another thread to everything that runs in this worker from now on, however it reaches them. */
function withholdFromPlugins(): void {
  // A plain function, not an arrow: `new Worker(...)` and `new BroadcastChannel(...)` must reach the refusal too.
  const refuse = (what: string) => function refused(): never {
    throw Object.assign(new Error(`${what} is not available to plugins`), { code: "ERR_ACCESS_DENIED" });
  };
  const withhold = (owner: object, name: string, value: unknown) => Object.defineProperty(owner, name, { value, writable: false, configurable: false });
  for (const name of ["kill", "_kill"]) withhold(process, name, refuse("Sending signals"));
  withhold(threads, "Worker", refuse("Starting a thread"));
  const broadcast = refuse("Broadcasting to other threads");
  withhold(threads, "BroadcastChannel", broadcast);
  withhold(globalThis, "BroadcastChannel", broadcast);
  withhold(threads, "postMessageToThread", refuse("Posting to another thread"));
  // The process's lock manager is one for every thread: its stand-in refuses every call. A value, not a getter, so that copying the
  // built-in's exports below does not trip it; replaced on `Navigator.prototype` too, where the real one's getter lives.
  const refusedLocks = refuse("The process's locks");
  const locks = Object.freeze({ request: refusedLocks, query: refusedLocks });
  withhold(threads, "locks", locks);
  withhold(Object.getPrototypeOf(globalThis.navigator) as object, "locks", locks);
  withhold(globalThis.navigator, "locks", locks);
  // `import { Worker } from "node:worker_threads"` reads the built-in's named exports, which are copied once: copy them again.
  syncBuiltinESMExports();
}

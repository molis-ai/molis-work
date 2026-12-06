/**
 * The start of one plugin's worker in the ExtensionHost. It loads the plugin's code once (the default export of its `index.mjs`, a
 * `PluginDefinition`) and runs every instance the Host opens of it, one per partition: each instance is a channel of its own (`peer.ts`)
 * with its own function table, so a function handed out for one instance is never reached through another, and closing an instance
 * drops everything either side handed out for it while the other instances go on (C-09).
 *
 * The worker never says which plugin it is: the ExtensionHost's main thread knows from which worker a message came, and the Host reads
 * what it says about an instance only from the worker it opened that instance in. Every call into the Host carries the token of the Host
 * call the plugin is running in (kept in `AsyncLocalStorage`, so it follows the plugin's own awaits and timers); the Host refuses a token
 * that is not one of this instance's live calls. While blocked on the Host, the worker serves only the Host's calls made from inside that
 * very call (a callback) on the same instance; anything else waits until the plugin's stack has unwound, as it would in process.
 *
 * Every plugin's worker shares the one ExtensionHost process. Before the plugin's code loads, the worker takes away what would let it
 * reach past its own thread: signals (`process.kill`, which would stop the whole process and every other plugin with it), starting
 * threads of its own (`Worker`, a thread no silence bound watches), and the process-wide ways to reach another thread: named broadcast
 * channels (`BroadcastChannel`), posting to a thread by id (`postMessageToThread`) and the process's Web Locks (`navigator.locks`,
 * `worker_threads.locks`). Ending its own thread (`process.exit`) stays: that ends only this plugin, and the Host fails its calls.
 * What else a thread could share is per thread already, or refused by the process's permission model (the list and its basis are in
 * `docs/system/security-invariants/S-extension-host-isolation.md`).
 *
 * Bundled alone into `dist/extension-host-process/worker.js`: nothing but Node's built-ins and the files of this directory.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { syncBuiltinESMExports } from "node:module";
import { pathToFileURL } from "node:url";
import threads, { parentPort, workerData } from "node:worker_threads";
import { Mailslot } from "./mailslot.js";
import { encode, sendError } from "./marshal.js";
import { Peer } from "./peer.js";
import type { CallMessage, FromWorker, ToWorker, WorkerStart } from "./protocol.js";
import { adaptFromHost } from "./worker-adapters.js";

const start = workerData as WorkerStart;
const mailslot = new Mailslot<ToWorker>(start.signal, start.mailslot);
const post = (message: FromWorker) => parentPort!.postMessage(message);
const current = new AsyncLocalStorage<string>();

/** An instance the Host closed: its calls still waiting fail with this, and nothing of it reaches the Host again. */
const closedError = () => Object.assign(new Error("The plugin instance stopped"), { code: "extension_host.plugin_stopped", kind: "unavailable" });

interface Instance { readonly peer: Peer<string>; closed: boolean }
/** The open instances, by the Host's name for each. */
const instances = new Map<string, Instance>();
/** Messages that arrived while the worker was blocked on another instance's call: handled once the plugin's stack has unwound. */
const deferred: ToWorker[] = [];
/** How many calls into the Host the worker is blocked on, over every instance. */
let blocked = 0;

function open(name: string): Instance {
  const instance: Instance = {
    closed: false,
    peer: new Peer<string>({
      send: message => {
        if (instance.closed) throw closedError();
        post({ t: "from_instance", instance: name, message });
      },
      next: () => next(name),
      scope: () => ({ token: current.getStore() ?? "", binding: name }),
      accept(call, entry) {
        if (!entry) throw new Error("The plugin function is no longer held");
        return { fn: entry.fn, self: entry.self, binding: name, run: body => current.run(call.token, body) };
      },
      servesWhileWaiting: (call, waiting) => call.within !== undefined && waiting.includes(call.within),
      adapt: adaptFromHost,
    }),
  };
  instances.set(name, instance);
  return instance;
}

/**
 * The next message for `name` while it is blocked on the Host. A message for another instance, or an instance to open, waits its turn;
 * the instance being closed fails the wait, so the plugin's code unwinds and the other instances go on.
 */
function next(name: string): CallMessage {
  blocked++;
  try {
    for (;;) {
      const message = mailslot.take()!;
      if (message.t === "to_instance" && message.instance === name) return message.message;
      if (message.t === "close" && message.instance === name) {
        handle(message);
        throw closedError();
      }
      defer(message);
    }
  } finally { blocked--; }
}

function defer(message: ToWorker): void {
  deferred.push(message);
  if (deferred.length === 1) queueMicrotask(flush);
}

function flush(): void {
  // Still inside a blocked call: what waits goes on waiting until that call returns.
  if (blocked > 0) { queueMicrotask(flush); return; }
  while (deferred.length > 0) handle(deferred.shift()!);
}

function handle(message: ToWorker): void {
  switch (message.t) {
    case "open":
      void opened(message.instance);
      return;
    case "close": {
      const instance = instances.get(message.instance);
      if (!instance) return;
      instances.delete(message.instance);
      instance.closed = true;
      instance.peer.fail(closedError());
      instance.peer.table.drop(message.instance);
      return;
    }
    case "to_instance":
      instances.get(message.instance)?.peer.dispatch(message.message);
      return;
  }
}

/** The plugin's code, loaded once for every instance. */
let code: Promise<unknown> | undefined;
const loadCode = () => code ??= (async () => {
  const loaded = await import(pathToFileURL(start.entry).href) as { default?: unknown };
  if (!loaded.default || (typeof loaded.default !== "object" && typeof loaded.default !== "function")) throw new Error("The plugin's index.mjs has no default export");
  return loaded.default;
})();

/**
 * The definition of one instance: the default export when it is a definition (every instance shares that object), or what it returns
 * when it is a function, called once per instance (each instance has a definition, and the state it closes over, of its own).
 */
async function definitionOf(): Promise<unknown> {
  const exported = await loadCode();
  const value = typeof exported === "function" ? await (exported as () => unknown)() : exported;
  if (!value || typeof value !== "object") throw new Error("The plugin's index.mjs gave no definition");
  return value;
}

async function opened(name: string): Promise<void> {
  if (instances.has(name)) return;
  const instance = open(name);
  try {
    const value = await definitionOf();
    // Closed while the code was loading.
    if (instance.closed) return;
    post({ t: "opened", instance: name, definition: encode(value, instance.peer.table, name) });
  } catch (error) {
    instances.delete(name);
    instance.closed = true;
    post({ t: "open_failed", instance: name, error: sendError(error) });
  }
}

mailslot.port.on("message", (message: ToWorker) => {
  if (blocked > 0 || deferred.length > 0) defer(message);
  else handle(message);
});

withholdFromPlugins();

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

/**
 * The Host's side of the ExtensionHost: one process for every plugin, one worker in it per plugin's code, and in that worker one channel
 * per running instance (one per partition the plugin runs in). The Host loads an instance here and gets back its `PluginDefinition`:
 * every function in it is a stub that calls into the plugin's worker, and every function the Host hands the instance (its services, a
 * call's context) is called back from there. Calls block on both sides until the function returns (`peer.ts`), so what is synchronous
 * in process stays so.
 *
 * Who is calling is never the plugin's word. Each instance has its own channel: a message is the instance's because it came from the
 * worker the Host opened that instance in, under the name the Host gave it, and a function reference names a function in that
 * instance's table only. Each Host call into an instance carries a fresh token, bound to the instance and to the Host context of the
 * call; the plugin's calls back carry it, and the Host runs them in that context, or refuses them when the token is not a live call of
 * this instance. The token of a call ends with it, and so do the Host functions handed out in it; the activation's (`start`, `stop`,
 * `health`, …) lasts until the instance is unloaded, which drops every function either side handed out for it (C-09) while the
 * plugin's other instances go on.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { MessageChannel, Worker, type MessagePort } from "node:worker_threads";
import { ACTION_ERROR_KIND_NAMES, ActionError, type ActionErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { platformRefusal } from "@molis-ai/molis-work-plugin-runtime";
import type { FromRelay, RelayStart } from "./host-relay.js";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "../ui-error-words.js";
import { sendDatabaseBridges } from "./host-adapters.js";
import { Mailslot } from "./mailslot.js";
import type { ExtensionHostLaunch } from "./launch.js";
import { handleLifetime } from "./handle-lifetimes.js";
import { isAsyncRef, receiveErrorsAs, refOf, sendLifetimesAs } from "./marshal.js";
import { Peer, type CallScope } from "./peer.js";
import type { CallMessage, FromWorker, ToExtensionHost } from "./protocol.js";

/**
 * How long a plugin may leave the Host's main thread blocked on it without a word (no answer, no call back): the one wait this bounds is
 * the Host waiting, synchronously, for the plugin's synchronous code to return (a synchronous function of the plugin, or the part of a
 * function before it returns a promise). Nothing else interrupts synchronous code that never returns, and the Host's main thread serves
 * every project and every plugin, so past this the plugin's worker is ended (its open calls fail, its open transaction rolls back) and
 * the Home goes on. A physical floor, not a limit on how long a call may take: once the plugin's function has returned a promise, or
 * is an `async` function, the Host does not wait on it at all, and the call may run as long as it runs.
 */
export const EXTENSION_HOST_SILENCE_MS = 30_000;

/** The members of a definition the Host calls as the plugin's activation rather than as one call. */
const ACTIVATION_MEMBERS = ["start", "stop", "health", "validateUpgrade", "partitionSync"] as const;

const kinds = new Set<string>(ACTION_ERROR_KIND_NAMES);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
// A plugin's error with a code is an `ActionError` here, as it would be in process; its kind is the plugin's, as it would be too.
receiveErrorsAs(sent => new ActionError(sent.code!, sent.message, {
  ...(sent.kind && kinds.has(sent.kind) ? { kind: sent.kind as ActionErrorKind } : {}),
  ...(isRecord(sent.details) ? { details: sent.details } : {}),
  ...(sent.text_key ? { text_key: sent.text_key } : {}),
  ...(isRecord(sent.text_args) ? { text_args: sent.text_args as Record<string, string | number> } : {}),
}));

sendDatabaseBridges();
sendLifetimesAs(handleLifetime);

const refused = (message: string) => new ActionError("extension_host.call_refused", message, { kind: "forbidden" });
/** A call into a plugin instance that is not running, or that stopped while the call ran. */
export const pluginStopped = (plugin_uuid: string) => new ActionError("extension_host.plugin_stopped", "The plugin stopped", { kind: "unavailable", details: { plugin_uuid } });

/** Which plugin an instance runs, for what the person and the logs are told about it. */
export interface ExtensionHostPlugin {
  readonly plugin_uuid: string;
  /** The plugin's name as its Manifest gives it. */
  readonly name: string;
}

/** A Host call a plugin is running in: the token the plugin carries back, and the Host context its calls run in. */
class HostCall {
  readonly token = randomBytes(16).toString("base64url");
  #context = AsyncLocalStorage.snapshot();
  /** The activation's context is the one of its latest lifecycle call. */
  renew(): void { this.#context = AsyncLocalStorage.snapshot(); }
  /** Run a call the plugin made back, in this call's Host context. */
  run<T>(body: () => T): T { return this.#context(body); }
}

interface PluginChannelHost {
  send(message: CallMessage): void;
  next(): CallMessage;
}

class PluginChannel {
  readonly calls = new Map<string, HostCall>();
  readonly activation: HostCall;
  readonly peer: Peer<HostCall>;
  loading?: { resolve(definition: PluginDefinition): void; reject(error: unknown): void };

  constructor(readonly plugin: string, readonly about: ExtensionHostPlugin, private readonly host: PluginChannelHost) {
    this.activation = this.#hostCall();
    this.calls.set(this.activation.token, this.activation);
    this.peer = new Peer<HostCall>({
      send: message => this.host.send(message),
      next: () => this.host.next(),
      scope: () => this.#call(),
      accept: (call, entry) => {
        const current = this.calls.get(call.token);
        if (!current) throw refused("The call this plugin made is not one of its live calls");
        if (!entry) throw refused("The Host function this plugin called is no longer held");
        return { fn: entry.fn, self: entry.self, binding: current, run: body => current.run(body) };
      },
      // The plugin is blocked on whatever it sent: serving it is the only way its answer to the Host comes.
      servesWhileWaiting: () => true,
      // The Host blocks only on what must stay synchronous: an `async` function's caller gets a promise anyway.
      waitsOnAsync: false,
      adapt: () => { throw refused("A plugin cannot send a Host service"); },
    });
    // A handle that outlives its call (a background run, a kept job): its functions are dropped when its life ends, or with the plugin.
    // What the Host hands out comes back as itself: a transaction the plugin joins a service to is the Host's own transaction.
    this.peer.table.keepsHandles = true;
    this.peer.table.outlive = (_binding, until) => {
      const kept = this.#hostCall();
      // Dropped a turn later: the promise the handle sent settles in the same turn, and what its settled value carries is bound to `kept`
      // as it is encoded; dropped first, a function in that value would be held until the plugin stops.
      const end = () => setImmediate(() => { this.peer.table.drop(kept); });
      Promise.resolve(until).then(end, end);
      return kept;
    };
  }

  /** A fresh call: its functions are dropped, and its token refused, once it is over. */
  #hostCall(): HostCall { return new HostCall(); }

  #call(): CallScope<HostCall> {
    const call = this.#hostCall();
    this.calls.set(call.token, call);
    const end = () => {
      this.calls.delete(call.token);
      this.peer.table.drop(call);
    };
    return { token: call.token, binding: call, end };
  }

  activationScope = (): CallScope<HostCall> => {
    this.activation.renew();
    return { token: this.activation.token, binding: this.activation };
  };

  definition(sent: unknown): PluginDefinition {
    const definition = this.peer.receive(sent) as PluginDefinition;
    if (isRecord(sent)) for (const member of ACTIVATION_MEMBERS) {
      const ref = refOf(sent[member]);
      if (ref !== undefined) Object.assign(definition, { [member]: this.peer.stub(ref, this.activationScope, isAsyncRef(sent[member])) });
    }
    return definition;
  }
}

export interface ExtensionHostOptions {
  /** The ExtensionHost process: the confined command and its arguments (`launch.ts`). */
  readonly launch: ExtensionHostLaunch;
  /** An instance ended without the Host unloading it: its plugin's worker crashed, did not answer in time, or the process ended. */
  readonly onExit?: (instance: string, error: Error) => void;
  readonly silenceMs?: number;
}

/** The running ExtensionHost process, as the Host sees it: its relay thread, the port to it, and the Host's mailslot. */
interface RunningProcess {
  readonly relay: Worker;
  readonly port: MessagePort;
  readonly mailslot: Mailslot<FromRelay>;
  readonly ready: Promise<void>;
  readonly started: { ready(): void; failed(error: unknown): void };
}

/** One plugin's worker: its name on the wire, the code it runs, and the instances open in it (their names on the wire). */
interface PluginWorker { readonly name: string; readonly entry: string; readonly instances: Set<string> }

/**
 * The name of one instance on the wire: the Host's key for it and a number no earlier instance had. An instance unloaded and loaded again
 * gets a new name before the old one has finished closing, and nothing the old one still sends reaches the new.
 */
const wireOf = (instance: string, serial: number) => `${instance}#${serial}`;
const instanceOf = (wire: string) => wire.slice(0, wire.lastIndexOf("#"));

export class ExtensionHost {
  /** Each open instance's channel, by its name on the wire. */
  readonly #plugins = new Map<string, PluginChannel>();
  /** Each open instance's worker, by the instance's name on the wire. */
  readonly #workerOf = new Map<string, PluginWorker>();
  /** Each instance's current name on the wire. */
  readonly #instances = new Map<string, string>();
  /** Each running worker, by the code it runs. */
  readonly #workers = new Map<string, PluginWorker>();
  #serial = 0;
  /** Messages that arrived while the Host was blocked on another instance: handled once the Host's stack has unwound. */
  readonly #deferred: FromRelay[] = [];
  #process?: RunningProcess;

  constructor(private readonly options: ExtensionHostOptions) {}

  /**
   * Open one running instance of a plugin (`instance`, the Host's own key: one per partition the plugin runs in) in the worker that runs
   * its code (`entry`), starting that worker when it is the first; the definition's functions call into the instance. Unloading the
   * instance drops every Host function handed to it and every plugin function handed out for it, so an instance stopped in one partition
   * holds nothing of the Host's. An instance stopped or ended may be loaded again.
   */
  async load(instance: string, entry: string, about: ExtensionHostPlugin): Promise<PluginDefinition> {
    if (this.running(instance)) throw new Error(`The plugin instance ${instance} is already loaded`);
    const wire = wireOf(instance, ++this.#serial);
    this.#instances.set(instance, wire);
    try { await this.#ensure().ready; } catch (error) { this.#forget(wire); throw error; }
    // Unloaded, or loaded again, while the process was starting.
    if (this.#instances.get(instance) !== wire) throw pluginStopped(about.plugin_uuid);
    let worker = this.#workers.get(entry);
    if (!worker) {
      worker = { name: `worker#${++this.#serial}`, entry, instances: new Set() };
      this.#workers.set(entry, worker);
      this.#send({ t: "load", worker: worker.name, entry });
    }
    const running = worker;
    running.instances.add(wire);
    this.#workerOf.set(wire, running);
    const channel = new PluginChannel(wire, about, {
      send: message => this.#send({ t: "to_worker", worker: running.name, message: { t: "to_instance", instance: wire, message } }),
      next: () => this.#next(wire, about),
    });
    this.#plugins.set(wire, channel);
    const loaded = new Promise<PluginDefinition>((resolve, reject) => { channel.loading = { resolve, reject }; });
    this.#send({ t: "to_worker", worker: running.name, message: { t: "open", instance: wire } });
    return loaded;
  }

  /** Close the instance. Its calls still running fail; nothing it sends afterwards reaches the Host. Its plugin's other instances go on. */
  unload(instance: string): void {
    const wire = this.#instances.get(instance);
    if (wire === undefined) return;
    this.#close(wire, this.#stopped(wire));
  }

  /** Whether the instance is running (loaded, or loading). */
  running(instance: string): boolean { return this.#instances.has(instance); }

  /** Drop an instance that ended: its channel, its place in its worker, and its key's name for it when it is still the current one. */
  #forget(wire: string): PluginWorker | undefined {
    this.#plugins.delete(wire);
    const worker = this.#workerOf.get(wire);
    this.#workerOf.delete(wire);
    worker?.instances.delete(wire);
    const instance = instanceOf(wire);
    if (this.#instances.get(instance) === wire) this.#instances.delete(instance);
    return worker;
  }

  #stopped(wire: string): ActionError { return pluginStopped(this.#plugins.get(wire)?.about.plugin_uuid ?? instanceOf(wire)); }

  get #silenceMs(): number { return this.options.silenceMs ?? EXTENSION_HOST_SILENCE_MS; }

  /**
   * The plugin kept the Host waiting on its synchronous code too long: its worker is ended with every instance in it, their calls fail
   * with `not_answering`, and the Host's owner hears of each (`onExit`). Nothing retries their calls; the next use starts them again. The
   * failed call says so to the person, in their language, with the plugin's name.
   */
  #notAnswering(wire: string): Error {
    const about = this.#plugins.get(wire)?.about, text_key = "workbench.extension-host.plugin-not-answering", text_args = { plugin: about?.name ?? instanceOf(wire) };
    // The Host's own words, raised around the plugin's call: they pass the plugin's door (`platformRefusal`), which drops foreign keys.
    const error = platformRefusal(new ActionError("extension_host.not_answering", readWorkbenchText(text_key, null, textArgs(text_args)), {
      kind: "timeout", details: { plugin_uuid: about?.plugin_uuid ?? instanceOf(wire) }, text_key, text_args,
    }));
    const worker = this.#workerOf.get(wire);
    if (worker) this.#endWorker(worker, () => error);
    return error;
  }

  /** Close one instance in its worker; the worker ends with its last instance. */
  #close(wire: string, error: Error): boolean {
    const channel = this.#plugins.get(wire);
    if (!channel) return false;
    const worker = this.#forget(wire);
    if (worker) {
      this.#send({ t: "to_worker", worker: worker.name, message: { t: "close", instance: wire } });
      if (worker.instances.size === 0) this.#unloadWorker(worker);
    }
    this.#fail(channel, error);
    return true;
  }

  #unloadWorker(worker: PluginWorker): void {
    if (this.#workers.get(worker.entry) === worker) this.#workers.delete(worker.entry);
    this.#send({ t: "unload", worker: worker.name });
  }

  /** End a worker and every instance in it: each fails with `error`, and the Host's owner hears of each. */
  #endWorker(worker: PluginWorker, error: (wire: string) => Error): void {
    this.#unloadWorker(worker);
    for (const wire of [...worker.instances]) {
      const channel = this.#plugins.get(wire);
      this.#forget(wire);
      if (!channel) continue;
      const failure = error(wire);
      this.#fail(channel, failure);
      this.options.onExit?.(instanceOf(wire), failure);
    }
  }

  /** End the ExtensionHost process and every plugin in it. */
  async stop(): Promise<void> {
    const running = this.#process;
    this.#process = undefined;
    for (const instance of [...this.#instances.keys()]) this.unload(instance);
    if (!running) return;
    running.port.postMessage({ t: "stop" });
    await running.relay.terminate();
  }

  #ensure(): RunningProcess {
    if (this.#process) return this.#process;
    const signal = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
    const { port1, port2 } = new MessageChannel();
    const start: RelayStart = { ...this.options.launch, signal, mailslot: port1 };
    // The relay is the Host's own code and takes none of the flags the Host was started with (`--input-type`, a loader, an inspector):
    // inherited, a Host started from `node -e` could start no plugin at all.
    const relay = new Worker(new URL("./host-relay.js", import.meta.url), { workerData: start, transferList: [port1], execArgv: [] });
    let started!: RunningProcess["started"];
    const ready = new Promise<void>((resolve, reject) => { started = { ready: resolve, failed: reject }; });
    // Nobody may be waiting yet when the process fails to start; `load` sees the failure through `ready`.
    ready.catch(() => {});
    const running: RunningProcess = { relay, port: port2, mailslot: new Mailslot<FromRelay>(signal, port2), ready, started };
    port2.on("message", (message: FromRelay) => this.#route(message, running));
    relay.on("error", error => this.#route({ t: "process_exited", code: null, signal: null, error: String(error) }, running));
    this.#process = running;
    return running;
  }

  #send(message: ToExtensionHost): void { this.#process?.port.postMessage(message); }

  /** Whether `message` is a call message of the instance `wire`, from the worker it was opened in. */
  #fromInstance(message: FromRelay, wire: string): CallMessage | undefined {
    if (message.t !== "from_worker" || message.message.t !== "from_instance" || message.message.instance !== wire) return undefined;
    if (this.#workerOf.get(wire)?.name !== message.worker || !isCallMessage(message.message.message)) return undefined;
    return message.message.message;
  }

  /**
   * The next call message from the instance `wire`, blocking the Host until it comes. A call from another instance in the same worker is
   * served at once: that worker's one thread is running it from inside this instance's code, and waits on it. Everything else that arrives
   * meanwhile waits its turn.
   */
  #next(wire: string, about: ExtensionHostPlugin): CallMessage {
    // Unloaded, or ended: nothing will answer.
    if (!this.#plugins.has(wire)) throw pluginStopped(about.plugin_uuid);
    const waiting = this.#deferred.findIndex(message => this.#fromInstance(message, wire) !== undefined);
    if (waiting >= 0) return this.#fromInstance(this.#deferred.splice(waiting, 1)[0]!, wire)!;
    const running = this.#process;
    if (!running) throw this.#stopped(wire);
    // Only a word from this instance starts the wait over: another plugin's or instance's messages, set aside meanwhile, do not keep it
    // going. There is no other bound, a transaction's included (decisions 72 and 99).
    const worker = this.#workerOf.get(wire);
    const silenceEnds = Date.now() + this.#silenceMs;
    for (;;) {
      const message = running.mailslot.take(silenceEnds);
      if (!message) throw this.#notAnswering(wire);
      const call = this.#fromInstance(message, wire);
      if (call) return call;
      if (message.t === "from_worker" && message.worker === worker?.name && message.message.t === "from_instance" && message.message.message.t === "call") {
        this.#route(message, running);
        continue;
      }
      if ((message.t === "exited" && message.worker === worker?.name) || message.t === "process_exited") {
        const error = this.#stopped(wire);
        this.#route(message, running);
        throw error;
      }
      this.#defer(message);
    }
  }

  #defer(message: FromRelay): void {
    this.#deferred.push(message);
    // A microtask runs only once the Host's stack is empty, so after every blocked call has returned.
    if (this.#deferred.length === 1) queueMicrotask(() => { while (this.#deferred.length > 0) this.#route(this.#deferred.shift()!, this.#process); });
  }

  #route(message: FromRelay, running: RunningProcess | undefined): void {
    switch (message.t) {
      case "ready":
        running?.started.ready();
        return;
      case "from_worker": {
        const sent = message.message as FromWorker;
        const channel = this.#plugins.get(sent.instance);
        // Only the worker the instance was opened in speaks for it.
        if (!channel || this.#workerOf.get(sent.instance)?.name !== message.worker) return;
        if (sent.t === "opened") {
          channel.loading?.resolve(channel.definition(sent.definition));
          channel.loading = undefined;
          return;
        }
        if (sent.t === "open_failed") {
          channel.loading?.reject(channel.peer.receive(sent.error));
          channel.loading = undefined;
          this.#close(sent.instance, this.#stopped(sent.instance));
          return;
        }
        channel.peer.dispatch(sent.message);
        return;
      }
      case "exited": {
        const worker = [...this.#workers.values()].find(item => item.name === message.worker)
          ?? [...new Set(this.#workerOf.values())].find(item => item.name === message.worker);
        if (!worker) return;
        if (this.#workers.get(worker.entry) === worker) this.#workers.delete(worker.entry);
        for (const wire of [...worker.instances]) {
          const channel = this.#plugins.get(wire);
          this.#forget(wire);
          if (!channel) continue;
          const error = pluginStopped(channel.about.plugin_uuid);
          this.#fail(channel, error);
          this.options.onExit?.(instanceOf(wire), error);
        }
        return;
      }
      case "process_exited": {
        if (running && this.#process === running) this.#process = undefined;
        running?.started.failed(new Error(`The ExtensionHost process ended (${message.error ?? message.signal ?? message.code})`));
        this.#workers.clear();
        for (const [wire, channel] of [...this.#plugins]) {
          this.#forget(wire);
          const error = pluginStopped(channel.about.plugin_uuid);
          this.#fail(channel, error);
          this.options.onExit?.(instanceOf(wire), error);
        }
        return;
      }
    }
  }

  #fail(channel: PluginChannel, error: Error): void {
    channel.loading?.reject(error);
    channel.loading = undefined;
    channel.peer.fail(error);
    channel.calls.clear();
  }
}

const isCallMessage = (message: { readonly t: string }): message is CallMessage => message.t === "call" || message.t === "answer" || message.t === "settle" || message.t === "release" || message.t === "resolve" || message.t === "abort";

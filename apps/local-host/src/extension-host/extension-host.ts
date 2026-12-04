/**
 * The Host's side of the ExtensionHost: one process for every plugin that does not run in the Host, one worker in it per plugin. The
 * Host loads a plugin here and gets back its `PluginDefinition`, the same shape an in-process plugin exports: every function in it is a
 * stub that calls into the plugin's worker, and every function the Host hands the plugin (its services, a call's context) is called
 * back from there. Calls block on both sides until the function returns (`peer.ts`), so what is synchronous in process stays so.
 *
 * Who is calling is never the plugin's word. Each plugin has its own channel: a message is the plugin's because it came from the worker
 * the ExtensionHost started for that plugin, and a function reference names a function in that plugin's table only. Each Host call into
 * a plugin carries a fresh token, bound to the plugin and to the Host context of the call; the plugin's calls back carry it, and the
 * Host runs them in that context, or refuses them when the token is not a live call of this plugin. The token of a call ends with it,
 * and so do the Host functions handed out in it; the activation's (`start`, `stop`, `health`, …) lasts until the plugin is unloaded.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { MessageChannel, Worker, type MessagePort } from "node:worker_threads";
import { ACTION_ERROR_KIND_NAMES, ActionError, type ActionErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { FromRelay, RelayStart } from "./host-relay.js";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "../ui-error-words.js";
import { heldSince, sendDatabaseBridges } from "./host-adapters.js";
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
  send(message: ToExtensionHost): void;
  next(plugin: string): CallMessage;
}

class PluginChannel {
  readonly calls = new Map<string, HostCall>();
  readonly activation: HostCall;
  readonly peer: Peer<HostCall>;
  loading?: { resolve(definition: PluginDefinition): void; reject(error: unknown): void };
  /** Set when the Host gave up a transaction of this plugin's at its hold limit: the plugin must still say something within its silence. */
  owesWord?: ReturnType<typeof setTimeout>;

  constructor(readonly plugin: string, readonly about: ExtensionHostPlugin, private readonly host: PluginChannelHost) {
    this.activation = this.#hostCall();
    this.calls.set(this.activation.token, this.activation);
    this.peer = new Peer<HostCall>({
      send: message => this.host.send({ t: "to_worker", plugin, message }),
      next: () => this.host.next(plugin),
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
  /** A plugin's worker ended without the Host unloading it: it crashed, did not answer in time, or the process ended. */
  readonly onExit?: (plugin: string, error: Error) => void;
  readonly silenceMs?: number;
  /**
   * How long one database transaction of a plugin may hold the Host's turn (`host-adapters.ts`), its body's statements included; past it
   * the transaction rolls back, refused with `extension_host.transaction_too_long`, and the plugin goes on, unless it then says nothing for
   * the rest of its silence bound. `EXTENSION_HOST_SILENCE_MS` by default.
   */
  readonly holdMs?: number;
}

/** The running ExtensionHost process, as the Host sees it: its relay thread, the port to it, and the Host's mailslot. */
interface RunningProcess {
  readonly relay: Worker;
  readonly port: MessagePort;
  readonly mailslot: Mailslot<FromRelay>;
  readonly ready: Promise<void>;
  readonly started: { ready(): void; failed(error: unknown): void };
}

/**
 * The name of one worker on the wire: the instance and a number no earlier worker had. An instance unloaded and loaded again gets a new
 * worker before the old one has finished ending, and nothing the old one still sends (its exit included) reaches the new.
 */
const workerOf = (instance: string, serial: number) => `${instance}#${serial}`;
const instanceOf = (worker: string) => worker.slice(0, worker.lastIndexOf("#"));

export class ExtensionHost {
  /** Each running worker's channel, by its name on the wire. */
  readonly #plugins = new Map<string, PluginChannel>();
  /** Each instance's current worker. */
  readonly #instances = new Map<string, string>();
  #serial = 0;
  /** Messages that arrived while the Host was blocked on another plugin: handled once the Host's stack has unwound. */
  readonly #deferred: FromRelay[] = [];
  #process?: RunningProcess;

  constructor(private readonly options: ExtensionHostOptions) {}

  /**
   * Start a worker for one running instance of a plugin (`instance`, the Host's own key: one per partition the plugin runs in) and load
   * the plugin's code in it; the definition's functions call into it. Unloading the instance ends its worker and drops every Host function
   * handed to it, so an instance stopped in one partition holds nothing of the Host's. An instance stopped or ended may be loaded again.
   */
  async load(instance: string, entry: string, about: ExtensionHostPlugin): Promise<PluginDefinition> {
    if (this.running(instance)) throw new Error(`The plugin instance ${instance} is already loaded`);
    const worker = workerOf(instance, ++this.#serial);
    this.#instances.set(instance, worker);
    try { await this.#ensure().ready; } catch (error) { this.#forget(worker); throw error; }
    // Unloaded, or loaded again, while the process was starting.
    if (this.#instances.get(instance) !== worker) throw pluginStopped(about.plugin_uuid);
    const channel = new PluginChannel(worker, about, {
      send: message => this.#send(message), next: id => this.#next(id),
    });
    this.#plugins.set(worker, channel);
    const loaded = new Promise<PluginDefinition>((resolve, reject) => { channel.loading = { resolve, reject }; });
    this.#send({ t: "load", plugin: worker, entry });
    return loaded;
  }

  /** End the instance's worker. Its calls still running fail; nothing it sends afterwards reaches the Host. */
  unload(instance: string): void {
    const worker = this.#instances.get(instance);
    if (worker === undefined) return;
    this.#instances.delete(instance);
    this.#end(worker, this.#stopped(worker));
  }

  /** Whether the instance's worker is running (loaded, or loading). */
  running(instance: string): boolean { return this.#instances.has(instance); }

  /** Drop a worker that ended: its channel, and its instance's name for it when it is still the current one. */
  #forget(worker: string): void {
    this.#plugins.delete(worker);
    const instance = instanceOf(worker);
    if (this.#instances.get(instance) === worker) this.#instances.delete(instance);
  }

  #stopped(plugin: string): ActionError { return pluginStopped(this.#plugins.get(plugin)?.about.plugin_uuid ?? plugin); }

  get #silenceMs(): number { return this.options.silenceMs ?? EXTENSION_HOST_SILENCE_MS; }

  /**
   * The plugin kept the Host waiting on its synchronous code too long: its worker is ended, its calls fail with `not_answering`, and
   * the Host's owner hears of it (`onExit`). Nothing retries its calls; the next use starts it again. The failed call says so to the
   * person, in their language, with the plugin's name.
   */
  #notAnswering(plugin: string): Error {
    const about = this.#plugins.get(plugin)?.about, text_key = "workbench.extension-host.plugin-not-answering", text_args = { plugin: about?.name ?? plugin };
    const error = new ActionError("extension_host.not_answering", readWorkbenchText(text_key, null, textArgs(text_args)), {
      kind: "timeout", details: { plugin_uuid: about?.plugin_uuid ?? plugin }, text_key, text_args,
    });
    if (this.#end(plugin, error)) this.options.onExit?.(instanceOf(plugin), error);
    return error;
  }

  /**
   * The Host stopped waiting on a plugin at a transaction's hold limit, before its silence bound: a plugin that goes on saying nothing
   * until that bound is stopped as one that does not answer; any word from it first (`#heard`) keeps it running.
   */
  #owesWord(plugin: string, silenceEnds: number): void {
    const channel = this.#plugins.get(plugin);
    if (!channel) return;
    clearTimeout(channel.owesWord);
    const timer = setTimeout(() => { if (channel.owesWord === timer) this.#notAnswering(plugin); }, Math.max(0, silenceEnds - Date.now()));
    timer.unref();
    channel.owesWord = timer;
  }

  #heard(plugin: string): void {
    const channel = this.#plugins.get(plugin);
    if (channel?.owesWord === undefined) return;
    clearTimeout(channel.owesWord);
    channel.owesWord = undefined;
  }

  /** A transaction of the plugin held the Host's turn past `holdMs`: it is rolled back (the error unwinds it) and the plugin goes on. */
  #heldTooLong(plugin: string): Error {
    const about = this.#plugins.get(plugin)?.about, text_key = "workbench.extension-host.transaction-too-long", text_args = { plugin: about?.name ?? plugin };
    return new ActionError("extension_host.transaction_too_long", readWorkbenchText(text_key, null, textArgs(text_args)), {
      kind: "timeout", details: { plugin_uuid: about?.plugin_uuid ?? plugin }, text_key, text_args,
    });
  }

  #end(plugin: string, error: Error): boolean {
    const channel = this.#plugins.get(plugin);
    if (!channel) return false;
    this.#forget(plugin);
    this.#send({ t: "unload", plugin });
    this.#fail(channel, error);
    return true;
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

  /** The next call message from `plugin`, blocking the Host until it comes. Everything else that arrives meanwhile waits its turn. */
  #next(plugin: string): CallMessage {
    const waiting = this.#deferred.findIndex(message => message.t === "from_worker" && message.plugin === plugin && isCallMessage(message.message));
    if (waiting >= 0) return (this.#deferred.splice(waiting, 1)[0] as Extract<FromRelay, { t: "from_worker" }>).message as CallMessage;
    const running = this.#process;
    if (!running) throw this.#stopped(plugin);
    // Only a word from this plugin starts the wait over: another plugin's messages, set aside meanwhile, do not keep it going. A
    // transaction holding the Host's turn ends at its own limit however many words came (`heldSince`).
    const held = heldSince();
    const holdEnds = held === undefined ? Infinity : held + (this.options.holdMs ?? EXTENSION_HOST_SILENCE_MS);
    const silenceEnds = Date.now() + this.#silenceMs;
    for (;;) {
      const message = running.mailslot.take(Math.min(silenceEnds, holdEnds));
      if (!message) {
        if (silenceEnds <= holdEnds) throw this.#notAnswering(plugin);
        this.#owesWord(plugin, silenceEnds);
        throw this.#heldTooLong(plugin);
      }
      if (message.t === "from_worker" && message.plugin === plugin) this.#heard(plugin);
      if (message.t === "from_worker" && message.plugin === plugin && isCallMessage(message.message)) return message.message;
      if ((message.t === "exited" && message.plugin === plugin) || message.t === "process_exited") {
        const error = this.#stopped(plugin);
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
        const channel = this.#plugins.get(message.plugin);
        if (!channel) return;
        this.#heard(message.plugin);
        const sent = message.message as FromWorker;
        if (sent.t === "loaded") {
          channel.loading?.resolve(channel.definition(sent.definition));
          channel.loading = undefined;
          return;
        }
        if (sent.t === "load_failed") {
          channel.loading?.reject(channel.peer.receive(sent.error));
          channel.loading = undefined;
          this.#end(message.plugin, this.#stopped(message.plugin));
          return;
        }
        channel.peer.dispatch(sent);
        return;
      }
      case "exited": {
        const channel = this.#plugins.get(message.plugin);
        if (!channel) return;
        const error = pluginStopped(channel.about.plugin_uuid);
        this.#forget(message.plugin);
        this.#fail(channel, error);
        this.options.onExit?.(instanceOf(message.plugin), error);
        return;
      }
      case "process_exited": {
        if (running && this.#process === running) this.#process = undefined;
        running?.started.failed(new Error(`The ExtensionHost process ended (${message.error ?? message.signal ?? message.code})`));
        for (const [plugin, channel] of [...this.#plugins]) {
          this.#forget(plugin);
          const error = pluginStopped(channel.about.plugin_uuid);
          this.#fail(channel, error);
          this.options.onExit?.(instanceOf(plugin), error);
        }
        return;
      }
    }
  }

  #fail(channel: PluginChannel, error: Error): void {
    clearTimeout(channel.owesWord);
    channel.owesWord = undefined;
    channel.loading?.reject(error);
    channel.loading = undefined;
    channel.peer.fail(error);
    channel.calls.clear();
  }
}

const isCallMessage = (message: FromWorker): message is CallMessage => message.t === "call" || message.t === "answer" || message.t === "settle" || message.t === "release" || message.t === "resolve";

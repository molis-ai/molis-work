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
 * and so do the Host functions handed out in it; the activation's (`start`, `stop`, …) lasts until the plugin is unloaded.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { MessageChannel, Worker, type MessagePort } from "node:worker_threads";
import { ACTION_ERROR_TEXT_KEYS, ActionError, isActionErrorKind, isActionRecovery, isPlatformTextKey, isSharedRefusalTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { currentPluginInvocation, isPluginRaised, platformRefusal, pluginRaised } from "@molis-ai/molis-work-plugin-runtime";
import type { FromRelay, RelayStart } from "./host-relay.js";
import { releaseChannelHandles, resolveLiveHandle, sendDatabaseBridges } from "./host-adapters.js";
import { Mailslot } from "./mailslot.js";
import type { ExtensionHostLaunch } from "./launch.js";
import type { NetworkForwarder } from "./network-forwarder.js";
import { handleLifetime } from "./handle-lifetimes.js";
import { encode, isAsyncRef, platformErrorsAs, receiveErrorsAs, refOf, sendLifetimesAs } from "./marshal.js";
import { Peer, type CallScope } from "./peer.js";
import type { CallMessage, FromWorker, ToExtensionHost } from "./protocol.js";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { readTextArgs } from "@molis-ai/molis-work-contracts/platform/ui";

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
const ACTIVATION_MEMBERS = ["start", "stop", "syncProjection"] as const;

// A Host refusal a plugin was handed and throws on unchanged is the Host's own again. Each running worker holds its own
// bounded refusal table (so one noisy plugin cannot evict another plugin's refs), refs are scoped to the call they were
// issued in and cleared when that call or worker ends, and every restore consumes the ref once. A refusal that originated
// in any plugin's code — even when another plugin's door attributed it — never receives a `platform_ref`.
const SENT_REFUSALS_PER_PLUGIN = 512;
const ANSWERED_FAILURE = Symbol.for("molis.work.answeredFailure");
/** Direct `sendError`/`receiveError` calls outside a plugin channel (unit tests); isolated from every plugin channel. */
const standaloneRefusals = new Map<string, ActionError>();

function matchesRefusal(original: ActionError, sent: { readonly code?: unknown; readonly text_key?: unknown }): boolean {
  return original.code === sent.code
    && (original.text_key ?? undefined) === (typeof sent.text_key === "string" && sent.text_key || undefined);
}

platformErrorsAs((error, scope) => {
  // What arrived from a plugin's own code — even when another plugin's door attributed it — is never the Host's to vouch for.
  // An explicitly unscoped refusal (`scope === null`, e.g. a refused incoming worker call) never mints a `platform_ref`.
  if (!(error instanceof ActionError) || isPluginRaised(error) || scope === null) return undefined;
  if (scope instanceof HostCall) return scope.owner.issueRefusal(error, scope);
  const ref = randomBytes(16).toString("base64url");
  standaloneRefusals.set(ref, error);
  if (standaloneRefusals.size > SENT_REFUSALS_PER_PLUGIN) standaloneRefusals.delete(standaloneRefusals.keys().next().value!);
  return ref;
}, (ref, sent, scope) => {
  if (scope instanceof HostCall) return scope.owner.consumeRefusal(ref, sent, scope);
  if (scope === null) return undefined;
  const original = standaloneRefusals.get(ref);
  if (!original || !matchesRefusal(original, sent)) return undefined;
  standaloneRefusals.delete(ref);
  return platformRefusal(original);
});

/**
 * Restore and consume a standalone `platform_ref` (outside a worker channel). Worker route answers are restored and
 * consumed directly on the plugin's channel in `PluginChannel` before the call's scope ends (`ANSWERED_FAILURE`).
 */
export function restoredPlatformRefusal(body: unknown): ActionError | undefined {
  if (!isRecord(body) || typeof body.platform_ref !== "string") return undefined;
  const original = standaloneRefusals.get(body.platform_ref);
  if (!original || !matchesRefusal(original, body)) return undefined;
  standaloneRefusals.delete(body.platform_ref);
  return platformRefusal(original);
}

// A plugin's error with a code is an `ActionError` here, as it would be in process; its kind is the plugin's, as it would be too. No door
// has seen it yet, so the platform's own words are not its to name: such a key gives way to its kind's sentence here, and the error stays
// the plugin's (`pluginRaised`) wherever the Host passes it on.
receiveErrorsAs(sent => {
  const kept = typeof sent.text_key === "string" && sent.text_key && (!isPlatformTextKey(sent.text_key) || isSharedRefusalTextKey(sent.text_key))
    ? sent.text_key : undefined;
  const textArgs = kept ? readTextArgs(sent.text_args) : undefined;
  return pluginRaised(new ActionError(sent.code!, sent.message, {
    ...(isActionErrorKind(sent.kind) ? { kind: sent.kind } : {}),
    ...(isRecord(sent.details) ? { details: sent.details } : {}),
    text_key: kept || ACTION_ERROR_TEXT_KEYS[actionErrorKind(sent)],
    ...(textArgs ? { text_args: textArgs } : {}),
    ...(isActionRecovery(sent.recovery) ? { recovery: sent.recovery } : {}),
  }));
});

sendDatabaseBridges();
sendLifetimesAs(handleLifetime);

const refused = (message: string) => new ActionError("extension_host.call_refused", message, { kind: "forbidden", text_key: "common.error.forbidden" });
/** A call into a plugin instance that is not running, or that stopped while the call ran. */
export const pluginStopped = (plugin_uuid: string) => platformRefusal(new ActionError("extension_host.plugin_stopped", "The plugin stopped", { text_key: "common.error.plugin-unavailable", kind: "unavailable", details: { plugin_uuid } }));

/** Which plugin an instance runs, for what the person and the logs are told about it. */
export interface ExtensionHostPlugin {
  readonly plugin_uuid: string;
  /** The plugin's name as its Manifest gives it. */
  readonly name: string;
}

const UI_TEXT_SYMBOL = Symbol.for("molis.work.ui-text.v1");
interface HostUiText {
  locale(): string | null;
  intlLocale?(tag: string): string | undefined;
  noContext(): "throw" | "default";
  ownerOfPrefix(prefix: string): string | null;
  message(owner: string, key: string, locale: string): string | null;
  defaultLocale(owner: string): string | null;
  problem?(problem: unknown): void;
}
const hostUiText = (): HostUiText | undefined => Reflect.get(globalThis, UI_TEXT_SYMBOL) as HostUiText | undefined;
const providerIds = new WeakMap<HostUiText, number>();
let nextProviderId = 0;
const providerIdOf = (provider: HostUiText): number => {
  let id = providerIds.get(provider);
  if (id === undefined) providerIds.set(provider, id = ++nextProviderId);
  return id;
};
/** Live Host UI text provider bridged into workers; every call runs inside the calling Host call's AsyncLocalStorage snapshot. */
const hostUiTextBridge = {
  context: () => {
    const provider = hostUiText();
    if (!provider) return null;
    const locale = provider.locale();
    return {
      id: providerIdOf(provider),
      locale,
      intl: locale !== null ? provider.intlLocale?.(locale) : undefined,
      noContext: provider.noContext(),
    };
  },
  intlLocale: (tag: string) => hostUiText()?.intlLocale?.(tag),
  ownerOfPrefix: (prefix: string) => hostUiText()?.ownerOfPrefix(prefix) ?? null,
  message: (owner: string, key: string, locale: string) => hostUiText()?.message(owner, key, locale) ?? null,
  defaultLocale: (owner: string) => hostUiText()?.defaultLocale(owner) ?? null,
  problem: (problem: unknown) => { hostUiText()?.problem?.(problem); },
};

const calling = new AsyncLocalStorage<HostCall>();

/** A Host call a plugin is running in: the token the plugin carries back, and the Host context its calls run in. */
class HostCall {
  readonly token = randomBytes(16).toString("base64url");
  readonly invocation = currentPluginInvocation();
  readonly channel: string;
  readonly #parent = calling.getStore();
  #context = AsyncLocalStorage.snapshot();
  constructor(readonly owner: PluginChannel) { this.channel = owner.plugin; }
  /** The activation's context is the one of its latest lifecycle call. */
  renew(): void { this.#context = AsyncLocalStorage.snapshot(); }
  /** Run a call the plugin made back, in this call's Host context. */
  run<T>(body: () => T): T { return this.#context(() => calling.run(this, body)); }

  /** Whether this call runs inside `owner`'s: a callback in it (a savepoint), or an action it called that called back into the plugin. */
  belongsTo(owner: HostCall): boolean {
    for (let call: HostCall | undefined = this; call; call = call.#parent) {
      if (call === owner) return true;
    }
    return false;
  }
}

interface PluginChannelHost {
  send(message: ToExtensionHost): void;
  next(plugin: string): CallMessage;
  silenceMs(): number;
  onSyncTimeout(plugin: string): void;
}

class PluginChannel {
  readonly calls = new Map<string, HostCall>();
  readonly kept = new Set<HostCall>();
  readonly refusals = new Map<string, { readonly error: ActionError; readonly call: HostCall }>();
  readonly activation: HostCall;
  readonly peer: Peer<HostCall>;
  loading?: { resolve(definition: PluginDefinition): void; reject(error: unknown): void };
  idle?: { lastUsed: number; hasResults(): boolean; unload(): Promise<void> };
  #activationCalls = 0;
  #syncWatches = 0;
  #syncTimer?: ReturnType<typeof setTimeout>;

  constructor(readonly plugin: string, readonly about: ExtensionHostPlugin, private readonly host: PluginChannelHost, readonly onEnd?: () => void) {
    this.activation = this.#hostCall();
    this.calls.set(this.activation.token, this.activation);
    this.peer = new Peer<HostCall>({
      send: message => this.host.send({ t: "to_worker", plugin, message }),
      next: () => this.host.next(plugin),
      scope: () => this.#call(),
      defaultScope: () => this.activation,
      receiveResult: (value, binding) => {
        if (isRecord(value) && typeof value.status === "number" && value.status >= 400 && isRecord(value.body) && typeof value.body.platform_ref === "string") {
          const original = binding ? this.consumeRefusal(value.body.platform_ref, value.body, binding) : undefined;
          const { platform_ref: _ref, ...clean } = value.body;
          value.body = clean;
          if (original) Object.defineProperty(value, ANSWERED_FAILURE, { value: original });
        }
        return value;
      },
      accept: (call, entry) => {
        const current = this.calls.get(call.token);
        if (!current) throw refused("The call this plugin made is not one of its live calls");
        if (!entry) throw refused("The Host function this plugin called is no longer held");
        if (entry.binding !== this.activation && !this.kept.has(entry.binding) && !current.belongsTo(entry.binding)) {
          throw refused("The Host function belongs to another call");
        }
        return { fn: entry.fn, self: entry.self, binding: current, run: body => current.run(body) };
      },
      // The plugin is blocked on whatever it sent: serving it is the only way its answer to the Host comes.
      servesWhileWaiting: () => true,
      // The Host blocks only on what must stay synchronous: an `async` function's caller gets a promise anyway.
      waitsOnAsync: false,
      startSyncWatch: () => this.#startSyncWatch(),
      syncRequired: () => platformRefusal(new ActionError("actions.async_required", "Availability checks must be synchronous", { text_key: "common.error.internal" })),
      adapt: () => { throw refused("A plugin cannot send a Host service"); },
      resolveHandle: token => resolveLiveHandle(this.plugin, token),
    });
    this.peer.table.signalOf = call => call.invocation?.signal;
    // A handle that outlives its call (a background run, a kept job): its functions are dropped when its life ends, or with the plugin.
    this.peer.table.outlive = (_binding, until) => {
      const kept = this.#hostCall();
      this.kept.add(kept);
      // Dropped a turn later: the promise the handle sent settles in the same turn, and what its settled value carries is bound to `kept`
      // as it is encoded; dropped first, a function in that value would be held until the plugin stops.
      const end = () => setImmediate(() => {
        this.kept.delete(kept);
        this.dropCallRefusals(kept);
        this.peer.table.drop(kept);
        if (this.idle) this.idle.lastUsed = Date.now();
      });
      Promise.resolve(until).then(end, end);
      return kept;
    };
  }

  issueRefusal(error: ActionError, call: HostCall): string | undefined {
    // Do not mint a lingering `platform_ref` on `this.activation` when no activation call is in flight to clear it.
    if (call === this.activation && this.#activationCalls === 0) return undefined;
    const ref = randomBytes(16).toString("base64url");
    this.refusals.set(ref, { error, call });
    if (this.refusals.size > SENT_REFUSALS_PER_PLUGIN) this.refusals.delete(this.refusals.keys().next().value!);
    return ref;
  }

  consumeRefusal(ref: string, sent: { readonly code?: unknown; readonly text_key?: unknown }, scope: HostCall): ActionError | undefined {
    const entry = this.refusals.get(ref);
    if (!entry) return undefined;
    if (entry.call !== scope && !this.kept.has(entry.call)) return undefined;
    if (!matchesRefusal(entry.error, sent)) return undefined;
    this.refusals.delete(ref);
    return platformRefusal(entry.error);
  }

  dropCallRefusals(call: HostCall): void {
    for (const [ref, entry] of this.refusals) if (entry.call === call) this.refusals.delete(ref);
  }

  /** Reset the non-blocking silence timer when the worker sends a message while a `requireSynchronous` call is in flight. */
  touchSyncWatch(): void {
    if (this.#syncWatches > 0) this.#armSyncTimer();
  }

  /** Stop any active silence timer (on unload, crash, or timeout). */
  clearSyncWatch(): void {
    this.#syncWatches = 0;
    if (this.#syncTimer !== undefined) {
      clearTimeout(this.#syncTimer);
      this.#syncTimer = undefined;
    }
  }

  #startSyncWatch(): () => void {
    this.#syncWatches += 1;
    if (this.#syncWatches === 1) this.#armSyncTimer();
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.#syncWatches = Math.max(0, this.#syncWatches - 1);
      if (this.#syncWatches === 0 && this.#syncTimer !== undefined) {
        clearTimeout(this.#syncTimer);
        this.#syncTimer = undefined;
      }
    };
  }

  #armSyncTimer(): void {
    if (this.#syncTimer !== undefined) clearTimeout(this.#syncTimer);
    this.#syncTimer = setTimeout(() => {
      this.#syncTimer = undefined;
      if (this.#syncWatches > 0) this.host.onSyncTimeout(this.plugin);
    }, this.host.silenceMs());
    this.#syncTimer.unref();
  }

  /** A fresh call: its functions are dropped, and its token refused, once it is over. */
  #hostCall(): HostCall { return new HostCall(this); }

  #call(): CallScope<HostCall> {
    const call = this.#hostCall();
    this.calls.set(call.token, call);
    const end = () => {
      this.calls.delete(call.token);
      this.dropCallRefusals(call);
      this.peer.table.drop(call);
      if (this.idle) this.idle.lastUsed = Date.now();
    };
    return { token: call.token, binding: call, end };
  }

  activationScope = (): CallScope<HostCall> => {
    this.activation.renew();
    this.#activationCalls += 1;
    let ended = false;
    return { token: this.activation.token, binding: this.activation, end: () => {
      if (ended) return;
      ended = true;
      this.#activationCalls = Math.max(0, this.#activationCalls - 1);
      if (this.#activationCalls === 0) this.dropCallRefusals(this.activation);
      if (this.idle) this.idle.lastUsed = Date.now();
    } };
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
  /** The Home owns the listener. Only its network tiers can issue and revoke worker credentials. */
  readonly forwarder?: Pick<NetworkForwarder, "port" | "socketPath" | "issue" | "revoke">;
  /** A plugin's worker ended without the Host unloading it: it crashed, did not answer in time, or the process ended. */
  readonly onExit?: (plugin: string, error: Error) => void;
  readonly silenceMs?: number;
}

/** The running ExtensionHost process, as the Host sees it: its relay thread, the port to it, and the Host's mailslot. */
interface RunningProcess {
  readonly relay: Worker;
  readonly port: MessagePort;
  readonly mailslot: Mailslot<FromRelay>;
  readonly ready: Promise<void>;
  readonly started: { ready(): void; failed(error: unknown): void };
  readonly unloading: Map<string, { readonly promise: Promise<void>; resolve(): void }>;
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
  /** Passive helper instances (such as partition-sync workers) that do not keep the Host process alive on their own. */
  readonly #passive = new Set<string>();
  #serial = 0;
  /** Messages that arrived while the Host was blocked on another plugin: handled once the Host's stack has unwound. */
  readonly #deferred: FromRelay[] = [];
  #process?: RunningProcess;
  #closed = false;

  constructor(private readonly options: ExtensionHostOptions) {}

  get forwarder(): ExtensionHostOptions["forwarder"] { return this.options.forwarder; }

  /**
   * Start a worker for one running instance of a plugin (`instance`, the Host's own key: one per partition the plugin runs in) and load
   * the plugin's code in it; the definition's functions call into it. Unloading the instance ends its worker and drops every Host function
   * handed to it, so an instance stopped in one partition holds nothing of the Host's. An instance stopped or ended may be loaded again.
   */
  async load(instance: string, entry: string, about: ExtensionHostPlugin, options: {
    readonly passive?: boolean;
    readonly proxy?: string;
    /** Host-side cleanup when the channel ends, including a worker or process crash. */
    readonly onEnd?: () => void;
  } = {}): Promise<PluginDefinition> {
    if (this.#closed) throw pluginStopped(about.plugin_uuid);
    if (this.running(instance)) throw new Error(`The plugin instance ${instance} is already loaded`);
    const worker = workerOf(instance, ++this.#serial);
    this.#instances.set(instance, worker);
    if (options.passive) this.#passive.add(instance);
    else this.#passive.delete(instance);
    try {
      const running = this.#ensure();
      this.#updateKeepAlive();
      await running.ready;
    } catch (error) { this.#forget(worker); throw error; }
    // Unloaded, or loaded again, while the process was starting.
    if (this.#instances.get(instance) !== worker) throw pluginStopped(about.plugin_uuid);
    const channel = new PluginChannel(worker, about, {
      send: message => this.#send(message),
      next: id => this.#next(id),
      silenceMs: () => this.#silenceMs,
      onSyncTimeout: id => { this.#notAnswering(id); },
    }, options.onEnd);
    this.#plugins.set(worker, channel);
    this.#updateKeepAlive();
    const loaded = new Promise<PluginDefinition>((resolve, reject) => { channel.loading = { resolve, reject }; });
    const textProvider = encode(hostUiTextBridge, channel.peer.table, channel.activation);
    this.#send({ t: "load", plugin: worker, entry, textProvider, proxy: options.proxy });
    return loaded;
  }

  /** Cut the worker's channel and send unload immediately. The promise completes when the worker has exited. */
  unload(instance: string): Promise<void> {
    const worker = this.#instances.get(instance);
    const running = this.#process;
    this.#instances.delete(instance);
    this.#passive.delete(instance);
    if (worker !== undefined && !this.#end(worker, this.#stopped(worker))) this.#updateKeepAlive();
    if (!running?.unloading.size) return Promise.resolve();
    // A crash, failed load or concurrent stop may already have sent unload for this same instance.
    return Promise.all([...running.unloading].filter(([id]) => instanceOf(id) === instance).map(([, exit]) => exit.promise)).then(() => {});
  }

  /** Whether the instance's worker is running (loaded, or loading). */
  running(instance: string): boolean { return this.#instances.has(instance); }

  /** Only a fully started worker can be idle. Its definition owns unloading and releasing local access. */
  unloadWhenIdle(instance: string, unload: () => Promise<void>): void {
    const worker = this.#instances.get(instance);
    const channel = worker === undefined ? undefined : this.#plugins.get(worker);
    if (!channel) return;
    channel.idle = { lastUsed: Date.now(), hasResults: channel.peer.trackCallResults(), unload };
  }

  async sweepIdle(cutoff: number): Promise<void> {
    const ending: Promise<void>[] = [];
    for (const channel of this.#plugins.values()) {
      const { idle } = channel;
      if (idle && idle.lastUsed <= cutoff && channel.calls.size === 1 && !channel.kept.size && !idle.hasResults()) {
        ending.push(idle.unload());
      }
    }
    await Promise.all(ending);
  }

  /** Drop a worker that ended: its channel, and its instance's name for it when it is still the current one. */
  #forget(worker: string): void {
    this.#plugins.delete(worker);
    const instance = instanceOf(worker);
    if (this.#instances.get(instance) === worker) {
      this.#instances.delete(instance);
      this.#passive.delete(instance);
    }
    this.#updateKeepAlive();
  }

  /** Keep the relay thread and IPC port ref'd only while at least one active (non-passive) plugin instance is loaded. */
  #updateKeepAlive(): void {
    const running = this.#process;
    if (!running) return;
    let active = running.unloading.size > 0;
    for (const instance of this.#instances.keys()) {
      if (!this.#passive.has(instance)) { active = true; break; }
    }
    if (active) {
      running.relay.ref();
      running.port.ref();
    } else {
      running.port.unref();
      running.relay.unref();
    }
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
    // The Host's own words, raised around the plugin's call: they pass the plugin's door (`platformRefusal`), which drops foreign keys.
    const error = platformRefusal(new ActionError("extension_host.not_answering", "Plugin stopped responding", {
      kind: "timeout", details: { plugin_uuid: about?.plugin_uuid ?? plugin }, text_key, text_args,
    }));
    if (this.#end(plugin, error)) this.options.onExit?.(instanceOf(plugin), error);
    return error;
  }

  #end(plugin: string, error: Error): boolean {
    const channel = this.#plugins.get(plugin);
    if (!channel) return false;
    if (this.#process) {
      let resolve!: () => void;
      const promise = new Promise<void>(done => { resolve = done; });
      this.#process.unloading.set(plugin, { promise, resolve });
    }
    this.#forget(plugin);
    this.#send({ t: "unload", plugin });
    this.#fail(channel, error);
    return true;
  }

  /** End the ExtensionHost process and every plugin in it. */
  async stop(): Promise<void> {
    this.#closed = true;
    const running = this.#process;
    this.#process = undefined;
    const stopError = new Error("The ExtensionHost stopped");
    running?.started.failed(stopError);
    for (const instance of [...this.#instances.keys()]) this.unload(instance);
    if (!running) return;
    running.relay.ref();
    const exited = new Promise<void>(resolve => running.relay.once("exit", () => resolve()));
    try { running.port.postMessage({ t: "stop" }); } catch { /* port already closed */ }
    // The relay sends SIGKILL and reports child exit. Terminating the relay here could acknowledge a still-live process.
    await exited;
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
    const running: RunningProcess = { relay, port: port2, mailslot: new Mailslot<FromRelay>(signal, port2), ready, started, unloading: new Map() };
    port2.on("message", (message: FromRelay) => this.#route(message, running));
    relay.on("error", error => this.#route({ t: "process_exited", code: null, signal: null, error: String(error) }, running));
    relay.on("exit", code => this.#route({ t: "process_exited", code, signal: null }, running));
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
    // Only a word from this plugin starts the wait over: another plugin's messages, set aside meanwhile, do not keep it going. There is
    // no other bound, a transaction's included (decisions 72 and 99).
    const silenceEnds = Date.now() + this.#silenceMs;
    for (;;) {
      const message = running.mailslot.take(silenceEnds);
      if (!message) throw this.#notAnswering(plugin);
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
        channel.touchSyncWatch();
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
        const unloaded = running?.unloading.get(message.plugin);
        if (running && unloaded) {
          running.unloading.delete(message.plugin);
          unloaded.resolve();
          this.#updateKeepAlive();
          return;
        }
        const channel = this.#plugins.get(message.plugin);
        if (!channel) return;
        const error = pluginStopped(channel.about.plugin_uuid);
        this.#forget(message.plugin);
        this.#fail(channel, error);
        this.options.onExit?.(instanceOf(message.plugin), error);
        return;
      }
      case "process_exited": {
        if (!running) return;
        running.started.failed(new Error(`The ExtensionHost process ended (${message.error ?? message.signal ?? message.code})`));
        running.port.close();
        for (const exited of running.unloading.values()) exited.resolve();
        running.unloading.clear();
        if (this.#process !== running) return;
        this.#process = undefined;
        // A synchronous call can see the exit while another load awaits ready without a channel yet.
        this.#instances.clear();
        this.#passive.clear();
        for (const [plugin, channel] of [...this.#plugins]) {
          this.#plugins.delete(plugin);
          const error = pluginStopped(channel.about.plugin_uuid);
          this.#fail(channel, error);
          this.options.onExit?.(instanceOf(plugin), error);
        }
        return;
      }
    }
  }

  #fail(channel: PluginChannel, error: Error): void {
    channel.onEnd?.();
    channel.clearSyncWatch();
    channel.loading?.reject(error);
    channel.loading = undefined;
    for (const kept of channel.kept) channel.peer.table.drop(kept);
    channel.kept.clear();
    channel.peer.fail(error);
    for (const call of channel.calls.values()) channel.peer.table.drop(call);
    channel.calls.clear();
    channel.refusals.clear();
    releaseChannelHandles(channel.plugin);
  }
}

const isCallMessage = (message: FromWorker): message is CallMessage => message.t === "call" || message.t === "answer" || message.t === "settle" || message.t === "release" || message.t === "resolve" || message.t === "abort";

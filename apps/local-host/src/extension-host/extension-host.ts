/**
 * The Host's side of the ExtensionHost and its Home/standalone tier pools: one process per `local_access` tier, one worker in it per
 * plugin. The Host loads a plugin here and gets back its `PluginDefinition`, the same shape an in-process plugin exports: every function
 * in it is a stub that calls into the plugin's worker, and every function the Host hands the plugin is called back from there.
 *
 * Ordinary plugins run in the strictly confined default tier (`none`); plugins whose `local_access` (`local:files` / `local:network`)
 * was explicitly granted by the person run in a separate tier process carrying only the approved capability while enforcing C-03/C-04.
 */
import { resolve } from "node:path";
import { MessageChannel, Worker, type MessagePort } from "node:worker_threads";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginInUseBy } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { dropHomeTable, existingHomeTable, homeSlot, homeTable, hostLog } from "@molis-ai/molis-work-host-base";
import { platformRefusal } from "@molis-ai/molis-work-plugin-runtime";
import { resolveHomeDirectory } from "@molis-ai/molis-work-storage";
import { catalogWorkspaceRoots } from "../catalog-lookup.js";
import { copyHomes } from "../copy-homes.js";
import { hostTimeZone } from "../host-endpoint.js";
import type { PluginInUse } from "../plugin-in-use.js";
import {
  EXTENSION_HOST_SILENCE_MS, hostUiTextBridge, PluginChannel, pluginStopped, quietUiTextBridge, restoredPlatformRefusal,
  type ExtensionHostPlugin,
} from "./host-adapters.js";
import type { FromRelay, RelayStart } from "./host-relay.js";
import {
  EXTENSION_HOST_DIRECTORY, PREINSTALLED_PLUGINS_DIRECTORY, extensionHostCodeRoots, extensionHostLaunch,
  type ExtensionHostLaunch, type LocalAccessPolicy,
} from "./launch.js";
import { encode, Mailslot, type CallMessage, type FromWorker, type ToExtensionHost } from "./marshal.js";
import { startNetworkForwarder, type NetworkForwarder } from "./network-forwarder.js";

export { EXTENSION_HOST_SILENCE_MS, pluginStopped, restoredPlatformRefusal, type ExtensionHostPlugin };

export interface ExtensionHostOptions {
  /** The ExtensionHost process: the confined command and its arguments (`launch.ts`). */
  readonly launch: ExtensionHostLaunch;
  /** The Home owns the listener. Only its network tiers can issue and revoke worker credentials. */
  readonly forwarder?: Pick<NetworkForwarder, "port" | "socketPath" | "issue" | "revoke">;
  /** A plugin's worker ended without the Host unloading it: it crashed, did not answer in time, or the process ended. */
  readonly onExit?: (plugin: string, error: Error) => void;
  readonly silenceMs?: number;
  /**
   * Its plugins run on a copy of the person's data (S-studio-sandbox-contained): what they print, by whatever way, and the names of the words they
   * look for go nowhere.
   */
  readonly quiet?: true;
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
const isCallMessage = (message: FromWorker): message is CallMessage => message.t === "call" || message.t === "answer" || message.t === "settle" || message.t === "release" || message.t === "resolve" || message.t === "abort";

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
    /** Its errors say where in the entry file they were thrown: a plugin that is being written. */
    readonly traced?: boolean;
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
    channel.zone = hostTimeZone();
    this.#plugins.set(worker, channel);
    this.#updateKeepAlive();
    const loaded = new Promise<PluginDefinition>((resolve, reject) => { channel.loading = { resolve, reject }; });
    const textProvider = encode(this.options.quiet ? quietUiTextBridge : hostUiTextBridge, channel.peer.table, channel.activation);
    this.#send({ t: "load", plugin: worker, entry, zone: channel.zone, textProvider, proxy: options.proxy, ...(options.traced ? { traced: true } : {}) });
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

  /**
   * What a fully started worker's definition does with it once it is idle; the definition owns stopping it and releasing local access. `unload`
   * lets it go until its next use. One that must stay up has none, and is only ever started afresh (`renew`).
   */
  whenIdle(instance: string, does: { unload?(): Promise<void>; renew(): Promise<void> }): void {
    const worker = this.#instances.get(instance);
    const channel = worker === undefined ? undefined : this.#plugins.get(worker);
    if (!channel) return;
    channel.idle = { lastUsed: Date.now(), hasResults: channel.peer.trackCallResults(), ...does };
  }

  /**
   * Unload the workers not used since `cutoff`. A worker tells local time in the zone it started in, so one from before the computer changed
   * zones goes too, or is started afresh where it must stay up; one in use waits for a later sweep. Answers how many the change of zone took.
   */
  async sweepIdle(cutoff: number): Promise<number> {
    const zone = hostTimeZone(), ending: Promise<void>[] = [], behind: PluginChannel[] = [];
    let moved = 0;
    for (const channel of this.#plugins.values()) {
      const old = channel.zone !== zone;
      if (!channel.quiet()) continue;
      if (channel.idle!.unload && (old || channel.idle!.lastUsed <= cutoff)) {
        ending.push(channel.idle!.unload());
        if (old) moved += 1;
      } else if (old) behind.push(channel);
    }
    await Promise.all(ending);
    // One after another: a change of zone takes every plugin of every open project at once.
    for (const channel of behind) {
      if (this.#plugins.get(channel.plugin) !== channel || !channel.quiet()) continue;
      await channel.idle!.renew();
      moved += 1;
    }
    return moved;
  }

  /** The calls under way in this plugin's workers, whichever space they are of, by who waits for each. `ended` is told once, as one of them is over. */
  callingIn(pluginUuid: string): { readonly by: readonly PluginInUseBy[]; ended(tell: () => void): void } | undefined {
    const busy = [...this.#plugins.values()].filter(one => one.about.plugin_uuid === pluginUuid).map(channel => ({ channel, by: channel.calling() })).filter(({ by }) => by.length);
    return busy.length ? { by: busy.flatMap(({ by }) => by), ended: tell => { for (const { channel } of busy) channel.callEnded.add(tell); } } : undefined;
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
   * the Host's owner hears of it (`onExit`). Nothing retries its calls; the next use starts it again.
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
    channel.fail(error);
    channel.tellCallEnded();
    return true;
  }

  /** End the ExtensionHost process and every plugin in it. */
  async stop(): Promise<void> {
    this.#closed = true;
    const running = this.#process;
    this.#process = undefined;
    running?.started.failed(new Error("The ExtensionHost stopped"));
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
    const start: RelayStart = { ...this.options.launch, signal, mailslot: port1, ...(this.options.quiet ? { quiet: true } : {}) };
    // The relay is the Host's own code and takes none of the flags the Host was started with (`--input-type`, a loader, an inspector).
    const relay = new Worker(new URL("./host-relay.js", import.meta.url), { workerData: start, transferList: [port1], execArgv: [] });
    let started!: RunningProcess["started"];
    const ready = new Promise<void>((resolve, reject) => { started = { ready: resolve, failed: reject }; });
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
    // Only a word from this plugin starts the wait over: another plugin's messages, set aside meanwhile, do not keep it going.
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
        channel.fail(error);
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
          channel.fail(error);
          this.options.onExit?.(instanceOf(plugin), error);
        }
        return;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Home & standalone ExtensionHost tier pools
// ---------------------------------------------------------------------------

interface HomeHosts {
  readonly tiers: Map<string, Promise<ExtensionHost>>;
  forwarder?: Promise<NetworkForwarder>;
  retiring?: Promise<void>;
  closing?: Promise<void>;
}

// Its Host ends them first (`closeHomeExtensionHost`); a pool still there when the Home is let go is ended here, never left running.
const hosts = homeSlot<HomeHosts>("extension-hosts", () => ({ tiers: new Map() }), {
  release: pool => { void stopPool(pool).catch(error => hostLog.warn("extension_host", "close_failed", error)); },
});
const standaloneHosts = new Map<string, { started: Promise<ExtensionHost>; closing?: Promise<void> }>();
const networkTiers = ["network", "files+network"];
/** The process the copies of the person's data run in (`copiesExtensionHost`): confined as the default one is, and apart from it. */
const COPIES = "copies";
const poolStopped = () => new ActionError("extension_host.runtime_unavailable", "The ExtensionHost stopped", { text_key: "common.error.unavailable", kind: "unavailable" });

function accessTierKey(localAccess?: LocalAccessPolicy): string {
  const files = localAccess?.files === true;
  const network = localAccess?.network === true;
  if (!files && !network) return "none";
  return `${files ? "files" : ""}${files && network ? "+" : ""}${network ? "network" : ""}`;
}

// Both network tiers are pinned to this listener. Keep their exits visible to a concurrent Home close.
async function retireNetwork(home: string, pool: HomeHosts): Promise<void> {
  const forwarder = pool.forwarder;
  pool.forwarder = undefined;
  const stopping = [pool.retiring];
  for (const key of networkTiers) {
    const tier = pool.tiers.get(key);
    if (!tier) continue;
    pool.tiers.delete(key);
    stopping.push(tier.then(host => host.stop()));
  }
  const retiring = Promise.allSettled(stopping).then(async () => (await forwarder)?.close());
  pool.retiring = retiring;
  try { await retiring; }
  finally {
    if (pool.retiring === retiring) pool.retiring = undefined;
    if (!pool.closing && !pool.retiring && !pool.tiers.size) dropHomeTable(home, hosts, pool);
  }
}

export const homeExtensionHost = (homeDirectory: string, localAccess?: LocalAccessPolicy): Promise<ExtensionHost> => tierHost(homeDirectory, accessTierKey(localAccess), localAccess);

/**
 * Where a version is tried on a copy of what the person keeps (S-studio-sandbox-contained). Plugins of one process are not fully
 * separated (S-extension-host-isolation, known gap ④), so this one is for copies alone: no plugin that is not on a copy is ever in it.
 */
export const copiesExtensionHost = (homeDirectory: string): Promise<ExtensionHost> => tierHost(homeDirectory, COPIES);

/** No copy stands any more: their process ends, and the next copy has a new one. */
export async function endCopiesExtensionHost(homeDirectory: string): Promise<void> {
  const tiers = existingHomeTable(resolveHomeDirectory(homeDirectory), hosts)?.tiers, host = tiers?.get(COPIES);
  tiers?.delete(COPIES);
  await (await host?.catch(() => undefined))?.stop();
}

function tierHost(homeDirectory: string, tier: string, localAccess?: LocalAccessPolicy): Promise<ExtensionHost> {
  // One Home, one pool, however its path is spelled: a link to it (macOS `/var` → `/private/var`) must not start a second set of processes.
  const home = resolveHomeDirectory(homeDirectory);
  const pool = homeTable(home, hosts);
  if (pool.closing) return Promise.reject(poolStopped());
  const { tiers } = pool;
  const existing = tiers.get(tier);
  if (existing) return existing;
  const effective = !localAccess?.files && !localAccess?.network ? undefined : { ...(localAccess?.files ? { files: true } : {}), ...(localAccess?.network ? { network: true } : {}) };
  const started: Promise<ExtensionHost> = (async () => {
    const roots = extensionHostCodeRoots(home);
    const workspaceRoots = process.platform === "linux" && effective?.files ? catalogWorkspaceRoots(home)() : undefined;
    let listener: Promise<NetworkForwarder> | undefined;
    if (effective?.network && (process.platform === "darwin" || process.platform === "linux")) {
      listener = pool.forwarder ??= startNetworkForwarder({
        unixSocket: process.platform === "linux",
        onExit: () => {
          if (!pool.closing && pool.forwarder === listener) void retireNetwork(home, pool);
        },
      }).catch(() => {
        if (pool.forwarder === listener) pool.forwarder = undefined;
        throw new ActionError("extension_host.runtime_unavailable", "The Home's network forwarder could not start", { text_key: "common.error.unavailable", kind: "unavailable" });
      });
    }
    const forwarder = listener && await listener;
    const launch = await extensionHostLaunch(roots, EXTENSION_HOST_DIRECTORY, {
      home, localAccess: effective, workspaceRoots, forwarderPort: forwarder?.port, forwarderSocket: forwarder?.socketPath,
    });
    if (listener && pool.forwarder !== listener) throw poolStopped();
    return new ExtensionHost({ launch, forwarder, ...(tier === COPIES || copyHomes.get(home) ? { quiet: true } : {}) });
  })().catch(async error => {
    if (tiers.get(tier) === started) {
      tiers.delete(tier);
      if (!pool.closing && effective?.network && pool.forwarder && !networkTiers.some(key => tiers.has(key))) {
        await retireNetwork(home, pool);
      } else if (!pool.closing && !pool.retiring && !tiers.size) dropHomeTable(home, hosts, pool);
    }
    throw error;
  });
  tiers.set(tier, started);
  return started;
}

/**
 * A confined ExtensionHost for a Home-free standalone project (PG094-CLI-02/03): reads only the ExtensionHost and shipped
 * preinstalled packages, with zero Home directories or installed package roots, and stops when its standalone project closes.
 */
export function standaloneExtensionHost(scopeKey: string): Promise<ExtensionHost> {
  const key = resolve(scopeKey);
  const existing = standaloneHosts.get(key);
  if (existing?.closing) return Promise.reject(poolStopped());
  if (existing) return existing.started;
  const started = (async () => {
    const roots = [EXTENSION_HOST_DIRECTORY, PREINSTALLED_PLUGINS_DIRECTORY];
    return new ExtensionHost({ launch: await extensionHostLaunch(roots) });
  })();
  standaloneHosts.set(key, { started });
  started.catch(() => { if (!standaloneHosts.get(key)?.closing) standaloneHosts.delete(key); });
  return started;
}

/** Sweep only this Home's existing tiers, without starting a process for a dormant plugin. Answers how many workers a change of time zone took. */
export async function sweepHomeExtensionHosts(homeDirectory: string, cutoff: number): Promise<number> {
  const pool = existingHomeTable(homeDirectory, hosts);
  if (!pool || pool.closing) return 0;
  const moved = await Promise.all([...pool.tiers.values()].map(async host => (await host).sweepIdle(cutoff)));
  return moved.reduce((sum, count) => sum + count, 0);
}

/** The calls under way in this plugin's workers, or none; a copy it is tried on is not the plugin. Asking starts no process and holds nothing back. */
export async function pluginCallUnderWay(homeDirectory: string, pluginUuid: string): Promise<PluginInUse | undefined> {
  const pool = existingHomeTable(homeDirectory, hosts);
  if (!pool || pool.closing) return undefined;
  const running = await Promise.all([...pool.tiers].flatMap(([tier, host]) => tier === COPIES ? [] : [host.catch(() => undefined)]));
  const calling = running.flatMap(host => host?.callingIn(pluginUuid) ?? []);
  // A call that the Host answers inside another one is the same person's.
  return calling.length ? { by: [...new Map(calling.flatMap(({ by }) => by).map(one => [JSON.stringify(one), one])).values()], ended: new Promise<void>(resolve => { for (const one of calling) one.ended(resolve); }) } : undefined;
}

/** End the Home's ExtensionHost processes (confined and any approved `local_access` tiers): all plugin workers end with them. */
export async function closeHomeExtensionHost(homeDirectory: string): Promise<void> {
  const pool = existingHomeTable(homeDirectory, hosts);
  if (!pool) return;
  return stopPool(pool).finally(() => { dropHomeTable(homeDirectory, hosts, pool); });
}

function stopPool(pool: HomeHosts): Promise<void> {
  return pool.closing ??= (async () => {
    // A pending issue cannot start a worker after stop(). Keep the forwarder listening until every tier has exited.
    const forwarder = await pool.forwarder?.catch(() => undefined);
    forwarder?.stopIssuing();
    await Promise.allSettled([pool.retiring, ...Array.from(pool.tiers.values(), started => started.then(host => host.stop()))]);
    await forwarder?.close();
  })();
}

/** End a standalone Home-free project's ExtensionHost, when one was started. */
export async function closeStandaloneExtensionHost(scopeKey: string): Promise<void> {
  const key = resolve(scopeKey), entry = standaloneHosts.get(key);
  if (!entry) return;
  return entry.closing ??= entry.started.then(host => host.stop(), () => undefined).finally(() => { standaloneHosts.delete(key); });
}

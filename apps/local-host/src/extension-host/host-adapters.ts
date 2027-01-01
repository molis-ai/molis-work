/**
 * The Host side of the services that do not cross as plain functions (their worker side is `worker-main.ts`), together with the
 * per-plugin call channel (`HostCall`, `PluginChannel`), Host refusal vouching and UI text bridge.
 *
 * The plugin's database crosses as its two write halves (`pluginDatabaseWrites`): the checks and the call's own wait (`beforeEffect`),
 * then `write(body)`, which runs the whole transaction in one Host turn exactly as in process. While the body runs the Host's turn is
 * the plugin's; it is bounded only by the ExtensionHost's silence (`EXTENSION_HOST_SILENCE_MS`), never a total transaction limit
 * (decisions 72 and 99).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { ACTION_ERROR_TEXT_KEYS, type ActionCallContext, ActionError, isActionErrorKind, isActionRecovery, isPlatformTextKey, isSharedRefusalTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlobSource } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import type { PluginDatabase, PluginDatabaseTransaction, PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginInUseBy } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { readTextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { currentPluginInvocation, insideOpenPluginCall, isActivePluginRouteControl, isPluginRaised, platformRefusal, pluginRaised } from "@molis-ai/molis-work-plugin-runtime";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { isRoutedControl } from "../plugin-actions-client.js";
import { pluginDatabaseWrites, type PluginDatabaseWrites } from "../plugin-database-client.js";
import {
  handleLifetime, isAsyncRef, platformErrorsAs, receiveErrorsAs, refOf, sendBridgesAs, sendLifetimesAs,
  type CallMessage, type ExtensionHostDatabaseBridge, type ExtensionHostTransaction, type ToExtensionHost,
} from "./marshal.js";
import { Peer, type CallScope } from "./peer.js";

/**
 * How long a plugin may leave the Host's main thread blocked on it without a word (no answer, no call back): the one wait this bounds is
 * the Host waiting, synchronously, for the plugin's synchronous code to return (a synchronous function of the plugin, or the part of a
 * function before it returns a promise). A physical floor, not a limit on how long a call may take.
 */
export const EXTENSION_HOST_SILENCE_MS = 30_000;

/** The members of a definition the Host calls as the plugin's activation rather than as one call. */
const ACTIVATION_MEMBERS = ["start", "stop", "syncProjection"] as const;

// ---------------------------------------------------------------------------
// Live Host handles bridged across ExtensionHost IPC
// ---------------------------------------------------------------------------

/** Live synchronous transaction handles on the Host stack, scoped to the channel that owns each handle and removed on exit. */
const liveHandles = new Map<string, { readonly channel: string; readonly handle: object }>();
/**
 * Host objects a plugin was given for one call and may hand back as themselves, per plugin channel: a route's execution control (its
 * `routedControls` identity survives the round trip) and a file's handle (`BlobSource`: the Host reads its own, not a copy through the plugin).
 */
const liveCallHandles = new Map<string, Map<string, object>>();

function withLiveHandle<T>(channel: string, handle: object, run: (token: string) => T): T {
  const token = randomBytes(16).toString("base64url");
  liveHandles.set(token, { channel, handle });
  try { return run(token); } finally { liveHandles.delete(token); }
}

function registerCallHandle(channel: string, handle: object, onDrop?: (cleanup: () => void) => void): string {
  const token = randomBytes(16).toString("base64url");
  let map = liveCallHandles.get(channel);
  if (!map) liveCallHandles.set(channel, map = new Map());
  map.set(token, handle);
  // Release each token deterministically when its call binding completes so live long-running routes are never evicted by short ones.
  onDrop?.(() => {
    const entries = liveCallHandles.get(channel);
    entries?.delete(token);
    if (entries?.size === 0) liveCallHandles.delete(channel);
  });
  return token;
}

/** Drop every call handle issued to `channel` when its worker ends. */
export function releaseChannelHandles(channel: string): void {
  liveCallHandles.delete(channel);
}

/** Resolve an opaque handle token from `channel` back to the exact live Host handle, or undefined when expired/foreign. */
export function resolveLiveHandle(channel: string, token: string): object | undefined {
  const entry = liveHandles.get(token);
  if (entry) return entry.channel === channel ? entry.handle : undefined;
  return liveCallHandles.get(channel)?.get(token);
}

const isBlobSource = (value: object): value is BlobSource => "stream" in value && typeof value.stream === "function"
  && "info" in value && isRecord(value.info) && typeof value.info.size === "number";

/**
 * What a file's handle stands for once the plugin hands it back: the Host's own object, usable only inside the call it was given in. Another
 * call of the plugin, or another plugin the Host passes it on to, is refused as if it had called the handle's functions itself.
 */
function blobWithin(call: HostCall, blob: BlobSource): BlobSource {
  return Object.freeze(Object.fromEntries(Object.entries(blob).map(([name, member]) => [name, typeof member !== "function" ? member
    : (...args: unknown[]): unknown => {
      const running = calling.getStore();
      // Another plugin called from inside this very call runs within it too, and still is not the one the handle was given to.
      if (!call.live || running?.owner !== call.owner || !running.belongsTo(call)) throw refused("The file handle belongs to another call");
      return Reflect.apply(member, blob, args);
    }]))) as unknown as BlobSource;
}

const watched = new WeakMap<object, (name: string) => void>();
/** `missed` hears of each service the plugin looks for in these and does not find, by its name, and of a look at which there are (`""`). */
export function watchServices(services: object, missed: (name: string) => void): void { watched.set(services, missed); }

/** From now on, a plugin database, a routed execution control, a file's handle or services that are watched cross the ExtensionHost as their bridged form. */
export function sendDatabaseBridges(): void {
  sendBridgesAs((value, binding, onDrop) => {
    const channel = (binding as { readonly channel?: string } | undefined)?.channel ?? "";
    const missed = watched.get(value);
    if (missed) return { tag: "services", form: { members: { ...value }, missed } };
    const writes = pluginDatabaseWrites(value);
    if (writes) return { tag: "database", form: databaseBridge(value as PluginDatabase, writes, channel) };
    if (channel && (isRoutedControl(value) || isActivePluginRouteControl(value))) {
      return { tag: "route_control", form: { token: registerCallHandle(channel, value, onDrop), ...value } };
    }
    // Only a live call's: the activation's would be held until the plugin stops, and an ended call's would never be dropped.
    if (binding instanceof HostCall && binding.live && binding !== binding.owner.activation && isBlobSource(value)) {
      return { tag: "blob", form: { token: registerCallHandle(channel, blobWithin(binding, value), onDrop), ...value } };
    }
    return undefined;
  });
}

function databaseBridge(database: PluginDatabase, writes: PluginDatabaseWrites, channel: string): ExtensionHostDatabaseBridge {
  // The database's other members (reads, the journal's reads, approval rules and history) cross as they are.
  const { transaction: _transaction, get, all, ...members } = database;
  return {
    ...members,
    get: (sql, parameters) => get(sql, parameters as never),
    all: (sql, parameters) => all(sql, parameters as never),
    prepare: () => writes.prepare(),
    write: body => writes.writeNow(handle => withLiveHandle(channel, handle, token => { body(transactionForm(handle, token)); })),
  };
}

/**
 * What the plugin's body is handed: the transaction handle's members as plain functions (a getter would be read once, as it crosses). A
 * savepoint calls the plugin's own body back the same way. Nothing else of the handle crosses: no after-commit or before-commit effects.
 */
function transactionForm(handle: PluginDatabaseTransaction, token: string): ExtensionHostTransaction {
  // A Home library's transaction has no journal.
  const journal: unknown = handle.journal;
  return {
    token,
    get: (sql, parameters) => handle.get(sql, parameters as never),
    all: (sql, parameters) => handle.all(sql, parameters as never),
    run: (sql, parameters) => handle.run(sql, parameters as never),
    ...(journal ? { journal } : {}),
    decision: () => handle.decision,
    requests: { done: (operation, key) => handle.requests.done(operation, key), doneOf: (operation, keys) => handle.requests.doneOf(operation, keys),
      once: (request, make) => handle.requests.once(request as never, () => make()), onceEach: requests => handle.requests.onceEach(requests as never) },
    savepoint: body => handle.savepoint(() => ({ keep: body() === true, value: undefined })),
  };
}

// ---------------------------------------------------------------------------
// Host refusal vouching, error reconstruction, and UI text bridge
// ---------------------------------------------------------------------------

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
  assistantName?(): string;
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
export const hostUiTextBridge = {
  context: () => {
    const provider = hostUiText();
    if (!provider) return null;
    const locale = provider.locale();
    return {
      id: providerIdOf(provider),
      locale,
      intl: locale !== null ? provider.intlLocale?.(locale) : undefined,
      noContext: provider.noContext(),
      assistant: provider.assistantName?.(),
    };
  },
  intlLocale: (tag: string) => hostUiText()?.intlLocale?.(tag),
  ownerOfPrefix: (prefix: string) => hostUiText()?.ownerOfPrefix(prefix) ?? null,
  message: (owner: string, key: string, locale: string) => hostUiText()?.message(owner, key, locale) ?? null,
  defaultLocale: (owner: string) => hostUiText()?.defaultLocale(owner) ?? null,
  problem: (problem: unknown) => { hostUiText()?.problem?.(problem); },
};
/** The same for a plugin whose words are the person's: one it does not find is told to nobody, for its name may be what they wrote. */
export const quietUiTextBridge = { ...hostUiTextBridge, problem: () => {} };

// ---------------------------------------------------------------------------
// Per-plugin Host call scope and channel
// ---------------------------------------------------------------------------

const calling = new AsyncLocalStorage<HostCall>();
const looking = new AsyncLocalStorage<true>();
/** Runs a read the Host makes for itself, to see what a plugin shows: whoever asks whether somebody is in the middle of something does not find this one, still going on or given up. */
export const asHostLook = <T>(read: () => Promise<T>): Promise<T> => looking.run(true, read);

/** A Host call a plugin is running in: the token the plugin carries back, and the Host context its calls run in. */
export class HostCall {
  readonly token = randomBytes(16).toString("base64url");
  readonly invocation: { readonly signal?: AbortSignal; readonly caller: Pick<ActionCallContext, "principal" | "project_id" | "runtime_session_id"> } | undefined = currentPluginInvocation();
  /** Begun inside a page's own request, which has no caller of its own. */
  readonly routed = insideOpenPluginCall();
  readonly looks = looking.getStore() === true;
  /** Who waits for it, as the person is told. */
  get by(): PluginInUseBy {
    const caller = this.invocation?.caller, project_id = caller?.project_id ?? null;
    if (!caller) return { by: this.routed ? "person" : "background", project_id };
    const { principal, runtime_session_id: session_id } = caller, whose = { project_id, ...(session_id ? { session_id } : {}) };
    switch (principal.kind) {
      case "human": return { by: "person", ...whose };
      case "assistant": return { by: "assistant", ...whose };
      case "workflow": case "scheduled_task": return { by: "workflow", ...whose };
      case "mcp_client": return { by: "outside_tool", ...whose };
      case "plugin": return principal.plugin_uuid === this.owner.about.plugin_uuid ? { by: "background", ...whose } : { by: "plugin", plugin_id: principal.plugin_uuid, ...whose };
      case "system": return { by: "background", ...whose };
    }
  }
  readonly channel: string;
  readonly #parent = calling.getStore();
  #context = AsyncLocalStorage.snapshot();
  constructor(readonly owner: PluginChannel) { this.channel = owner.plugin; }
  /** Whether what is handed out in this call is still dropped at its end. */
  get live(): boolean { return this.owner.calls.has(this.token) || this.owner.kept.has(this); }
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

export interface PluginChannelHost {
  send(message: ToExtensionHost): void;
  next(plugin: string): CallMessage;
  silenceMs(): number;
  onSyncTimeout(plugin: string): void;
}

export class PluginChannel {
  readonly calls = new Map<string, HostCall>();
  readonly kept = new Set<HostCall>();
  /** Told once, as soon as a call ends or the worker does. */
  readonly callEnded = new Set<() => void>();
  readonly refusals = new Map<string, { readonly error: ActionError; readonly call: HostCall }>();
  readonly activation: HostCall;
  readonly peer: Peer<HostCall>;
  loading?: { resolve(definition: PluginDefinition): void; reject(error: unknown): void };
  idle?: { lastUsed: number; hasResults(): boolean; unload?(): Promise<void>; renew(): Promise<void> };
  /** The time zone its worker was started in, and tells local time in for as long as it runs. */
  zone = "";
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

  /** Who waits for something of it; what it keeps running in the background is not, nor is what the Host reads for itself. */
  calling(): PluginInUseBy[] { return [...this.calls.values()].flatMap(call => call === this.activation || call.looks ? [] : [call.by]); }

  tellCallEnded(): void { const told = [...this.callEnded]; this.callEnded.clear(); for (const tell of told) tell(); }

  /** Started, with no call under way and nothing it answered with still held. */
  quiet(): boolean { return this.idle !== undefined && this.calls.size === 1 && !this.kept.size && !this.idle.hasResults(); }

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

  fail(error: Error): void {
    this.onEnd?.();
    this.clearSyncWatch();
    this.loading?.reject(error);
    this.loading = undefined;
    for (const kept of this.kept) this.peer.table.drop(kept);
    this.kept.clear();
    this.peer.fail(error);
    for (const call of this.calls.values()) this.peer.table.drop(call);
    this.calls.clear();
    this.refusals.clear();
    releaseChannelHandles(this.plugin);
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
      this.tellCallEnded();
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

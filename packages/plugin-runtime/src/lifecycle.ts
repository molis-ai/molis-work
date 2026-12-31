import { types } from "node:util";
import {
  ACTION_ERROR_TEXT_KEYS,
  ActionError,
  errorCode,
  actionErrorFromAvailability,
  isActionErrorKind,
  isActionRecovery,
  isSharedRefusalTextKey,
  platformErrorKind,
  pluginMayNameTextKey,
  type ActionAvailability,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  PluginContribution,
  PluginDefinition,
  PluginInstanceRecord,
  PluginLifecycleState,
  PluginManifest,
  PluginPackagePayload,
  PluginRuntimeRepository,
  PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { STATE_VOCABULARIES } from "@molis-ai/molis-work-contracts/platform/state-vocabulary";
import { canonicalJsonText, sha256CanonicalJson } from "@molis-ai/molis-work-plugin-sdk";
import { defineStateMachine, stateMachineErrors } from "@molis-ai/molis-work-plugin-sdk/state-machine";
import type { PluginEventContract } from "./events.js";

/** One activated Plugin instance, resolved lazily when work arrives for it. */
export interface PluginActiveInstance {
  install_id: string;
  /** False once the Host revoked or stopped this instance mid-flight. */
  active(): boolean;
  /**
   * Tell `stopped` once, when this instance is no longer active: the plugin was disabled, revoked, stopped, quarantined, failed, or
   * replaced by an upgrade, a reinstall or a rollback. Event-driven (the Supervisor's changes and the activation's end), no timer. It only
   * ends the caller's wait in time: what the call may still write is refused where it writes. The returned function ends the watch;
   * calling it again does nothing.
   */
  watch(stopped: () => void): () => void;
  contribution: PluginContribution;
  /** The exact redeemed definition and activation, available only while this offer is current. */
  source?(): PluginContributionSource | undefined;
}

export interface PluginContributionSource {
  readonly manifest: PluginManifest;
  readonly activation: PluginStartContext;
}

/**
 * The Host side that coordination services (events, wiring) depend on.
 *
 * They never reach into lifecycle state themselves: enabling, activation,
 * isolation and revocation stay with whoever owns the Plugin set.
 */
export interface PluginHostLifecycle {
  manifest(pluginId: string): PluginManifest | undefined;
  contract(pluginId: string): PluginEventContract | undefined;
  /**
   * The Plugin's enablement epoch. It stays stable across a restart, so work
   * already queued survives one; only revoking the Plugin invalidates it.
   * `undefined` means the Plugin is not enabled and must receive nothing.
   */
  generation(pluginId: string): number | undefined;
  /**
   * Durable identity from Runtime; unlike generation(), it survives Host restart. `holds` answers, at the moment it is asked, whether the
   * installation holds a permission: the Host's permission service decides (`PluginRuntimeApi.holds`), never a list kept on the record.
   */
  installation(pluginId: string): { install_id: string; installation_generation: string; manifest_digest: string; running: boolean; holds(permission: string): boolean } | undefined;
  enabledPluginIds(): readonly string[];
  /** Passive observation: never starts, enables, recovers or creates an owner store. */
  activeInstance?(pluginId: string): PluginActiveInstance | undefined;
  ensureStarted(pluginId: string): Promise<PluginActiveInstance | undefined>;
}

// ── Lifecycle state machine (formerly lifecycle-machine.ts) ────────────────

/**
 * The lifecycle of one installation, declared with the same helper plugin authors use (specs/state-machine-platform SMP-20):
 * its states and families are the public vocabulary's, its transitions are the ones the Runtime performs. No state is terminal:
 * an uninstallation can be installed again.
 */
export const PLUGIN_LIFECYCLE_MACHINE = defineStateMachine({
  machine_id: "platform.plugin-runtime.lifecycle",
  version: 1,
  states: STATE_VOCABULARIES.pluginLifecycle.states,
  initial: "installed",
  terminal: [],
  transitions: {
    /** A confirmed install over the record an uninstall left behind. */
    install: { from: ["uninstalled"], to: "installed" },
    /** A version change, or a recovery that leaves it ready to start. */
    reset: { from: ["disabled", "crashed"], to: "installed" },
    /** Stopped while it stays enabled (a Host stopping, a restart). */
    pause: { from: ["running"], to: "installed" },
    start: { from: ["installed", "disabled", "crashed"], to: "running" },
    disable: { from: ["installed", "running", "crashed"], to: "disabled" },
    crash: { from: ["installed", "running", "disabled"], to: "crashed" },
    quarantine: { from: ["crashed"], to: "quarantined" },
    release: { from: ["quarantined"], to: "crashed" },
    uninstall: { from: ["installed", "running", "disabled", "crashed", "quarantined"], to: "uninstalled" },
  },
});

const STEPS = new Set(Object.values(PLUGIN_LIFECYCLE_MACHINE.definition.transitions).flatMap(edge => edge.from.map(from => `${from}>${edge.to}`)));

/**
 * Refuses a lifecycle write the machine does not declare: an unknown state, a first record that is not `installed`, or a step
 * between two states no transition connects. Writing the state it already has is not a step.
 */
export function assertLifecycleStep(from: PluginLifecycleState | undefined, to: PluginLifecycleState): void {
  PLUGIN_LIFECYCLE_MACHINE.family(to);
  if (from === to) return;
  if (from === undefined ? to !== PLUGIN_LIFECYCLE_MACHINE.definition.initial : !STEPS.has(`${from}>${to}`)) {
    throw stateMachineErrors.transition_invalid(`Invalid ${PLUGIN_LIFECYCLE_MACHINE.definition.machine_id} transition from ${from ?? "uninstalled"} to ${to}`, { key: "common.error.conflict" });
  }
}

export interface LifecycleGuardedRepository extends PluginRuntimeRepository {
  /** Validate and save `record` against a `previous` record the caller already read under its lock, avoiding a redundant `get`. */
  saveFrom(previous: PluginInstanceRecord | null | undefined, record: PluginInstanceRecord, manifest?: PluginManifest): void;
}

/** The Runtime's own view of its repository: every record it saves is a declared lifecycle step from the record it replaces. */
export function lifecycleGuarded(repository: PluginRuntimeRepository, changed?: () => void): LifecycleGuardedRepository {
  const saveFrom = (previous: PluginInstanceRecord | null | undefined, record: PluginInstanceRecord, manifest?: PluginManifest) => {
    assertLifecycleStep(previous?.state, record.state);
    repository.save(record, manifest);
    if (previous?.state !== record.state || previous.manifest_digest !== record.manifest_digest) changed?.();
  };
  return {
    get: installId => repository.get(installId),
    list: pluginId => repository.list(pluginId),
    saveFrom,
    save(record: PluginInstanceRecord, manifest?: PluginManifest) {
      saveFrom(repository.get(record.install_id), record, manifest);
    },
  };
}

// ── Frozen platform definitions (formerly platform-definitions.ts) ─────────

/**
 * The platform's view of a plugin definition: the same object for everything but its `manifest`, which is a deep-frozen copy the
 * platform made the first time it was given that definition. Whoever handed the definition over (a start list, an install, an
 * upgrade) may keep changing its own Manifest object; the Runtime, the supervisor and everything that reads a running instance's
 * Manifest through them read the platform's copy, which nobody can change. A changed caller object therefore has no effect on a
 * running instance by construction, instead of being found later by comparing serializations.
 *
 * The view is a Proxy over the original definition. Everything else is the original's: its own properties are read from it, its
 * methods run with `this` bound to it (as when they were called on it directly), and writes other than to `manifest` reach it.
 * `definitionOrigin` maps a view back to that original, so identities the Host keyed by its own definition objects still match.
 *
 * Only plain JSON data is copied (plain objects and arrays, enumerable string-keyed data properties, no function, symbol or bigint
 * values, no `toJSON`, no Proxy, no cycle); a definition whose Manifest is anything else, or whose `manifest` or methods cannot be
 * reported differently because they are frozen in place, is used as it is, and whoever compares its Manifest keeps comparing its
 * serialization.
 */
const snapshots = new WeakSet<object>();
const views = new WeakMap<PluginDefinition, { readonly manifest: PluginManifest; readonly declaration?: string; readonly view: PluginDefinition }>();
const origins = new WeakMap<PluginDefinition, PluginDefinition>();

/**
 * The platform's view of `definition`, made when the platform is handed it (a start, an install, an upgrade): the same view again
 * while the original still holds the same, unchanged Manifest, and a fresh one when the caller handed it over again with another
 * declaration, as that new act would have read. Between those acts nothing the caller does to its objects reaches a view. Itself for
 * a view, or for a definition left as it is.
 */
export function platformDefinition<D extends PluginDefinition>(definition: D): D {
  if (origins.has(definition)) return definition;
  const known = views.get(definition);
  if (known && known.manifest === definition.manifest && (known.manifest === known.view.manifest || JSON.stringify(definition.manifest) === known.declaration)) return known.view as D;
  const snapshot = reportable(definition) ? snapshotOf(definition.manifest) : undefined;
  if (!snapshot) return definition;
  const bound = new Map<Function, Function>();
  const view = new Proxy(definition, {
    get(target, key) {
      if (key === "manifest") return snapshot;
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      let method = bound.get(value);
      if (!method) bound.set(value, method = value.bind(target));
      return method;
    },
    getOwnPropertyDescriptor(target, key) {
      const own = Reflect.getOwnPropertyDescriptor(target, key);
      return key === "manifest" && own ? { ...own, value: snapshot } : own;
    },
    set: (target, key, value) => key !== "manifest" && Reflect.set(target, key, value, target),
    defineProperty: (target, key, descriptor) => key !== "manifest" && Reflect.defineProperty(target, key, descriptor),
    deleteProperty: (target, key) => key !== "manifest" && Reflect.deleteProperty(target, key),
  });
  views.set(definition, { manifest: definition.manifest, declaration: snapshot === definition.manifest ? undefined : JSON.stringify(snapshot), view });
  origins.set(view, definition);
  return view;
}

/** The definition object `definition` is the platform's view of; `definition` itself when it is not such a view. */
export function definitionOrigin<D extends PluginDefinition>(definition: D): D {
  return (origins.get(definition) as D | undefined) ?? definition;
}

/**
 * Whether `value` is a Manifest copy the platform deep-froze, so its JSON serialization cannot change any more. A `toJSON` added to
 * the shared prototypes would still change it, so that case answers false.
 */
export function isFrozenRegisteredManifest(value: object): boolean {
  return snapshots.has(value) && !("toJSON" in Object.prototype) && !("toJSON" in Array.prototype);
}

/** A Proxy must report a frozen-in-place property as it is, so a definition whose `manifest` or own methods are frozen is not viewed. */
function reportable(definition: PluginDefinition): boolean {
  if (types.isProxy(definition)) return false;
  for (const key of Reflect.ownKeys(definition)) {
    const own = Object.getOwnPropertyDescriptor(definition, key)!;
    if ((key === "manifest" || typeof own.value === "function") && !own.configurable && !own.writable) return false;
  }
  return true;
}

function snapshotOf(manifest: PluginManifest): PluginManifest | undefined {
  if (snapshots.has(manifest)) return manifest;
  if (typeof manifest !== "object" || manifest === null || !plainData(manifest, new Set())) return undefined;
  return freezeSnapshot(structuredClone(manifest));
}

/** The platform owns freshly decoded catalog data, so each partition can use it directly. */
export function freezeCatalogManifest(manifest: PluginManifest): void {
  if (plainData(manifest, new Set())) freezeSnapshot(manifest);
}

function freezeSnapshot(manifest: PluginManifest): PluginManifest {
  deepFreeze(manifest);
  snapshots.add(manifest);
  return manifest;
}

function plainData(value: object, path: Set<object>): boolean {
  if (path.has(value) || types.isProxy(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (Array.isArray(value) ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return false;
  path.add(value);
  for (const key of Reflect.ownKeys(value)) {
    if (key === "length" && Array.isArray(value)) continue;
    const property = Object.getOwnPropertyDescriptor(value, key)!;
    if (typeof key === "symbol" || key === "toJSON" || !property.enumerable || !("value" in property)) return false;
    const child: unknown = property.value;
    if (typeof child === "function" || typeof child === "symbol" || typeof child === "bigint") return false;
    if (typeof child === "object" && child !== null && !plainData(child, path)) return false;
  }
  path.delete(value);
  return true;
}

const deeplyFrozen = new WeakSet<object>();

/**
 * Whether `value` is plain JSON data its owner froze all the way down (a build's compiled-in catalog freezes its Manifests where it lists
 * them): like the platform's own snapshots, it can never change, so whatever is worked out from it once stays true. Checked once per object
 * (a frozen object never thaws); a `toJSON` added to the shared prototypes still makes it answer false, as for a snapshot.
 */
export function isDeeplyFrozenManifest(value: object): boolean {
  if ("toJSON" in Object.prototype || "toJSON" in Array.prototype) return false;
  if (deeplyFrozen.has(value)) return true;
  if (!Object.isFrozen(value) || !frozenThroughout(value, new Set()) || !plainData(value, new Set())) return false;
  deeplyFrozen.add(value);
  return true;
}

function frozenThroughout(value: object, seen: Set<object>): boolean {
  if (seen.has(value)) return true;
  seen.add(value);
  if (types.isProxy(value) || !Object.isFrozen(value)) return false;
  for (const child of Object.values(value)) if (typeof child === "object" && child !== null && !frozenThroughout(child, seen)) return false;
  return true;
}

/** Freezes plain data all the way down, and through parts that were frozen before. */
export function deepFreeze<T extends object>(value: T): T {
  for (const child of Object.values(value)) if (typeof child === "object" && child !== null) deepFreeze(child as object);
  return Object.freeze(value);
}

// ── Manifest and package digests (formerly identity.ts) ────────────────────

const manifestDigests = new WeakMap<PluginManifest, string>();

/**
 * Canonical identity of the Manifest stored with a Runtime installation. Kept per object only for a Manifest that can never change: a
 * platform snapshot (`isFrozenRegisteredManifest`) or plain data its owner froze all the way down (`isDeeplyFrozenManifest`).
 */
export function pluginManifestDigest(manifest: PluginManifest): string {
  const frozen = isFrozenRegisteredManifest(manifest) || isDeeplyFrozenManifest(manifest);
  const known = frozen ? manifestDigests.get(manifest) : undefined;
  if (known !== undefined) return known;
  const digest = sha256CanonicalJson(manifest);
  if (frozen) manifestDigests.set(manifest, digest);
  return digest;
}

/**
 * Freezes a decoded Manifest (`freezeCatalogManifest`) and keeps a digest already known for it (`pluginManifestDigest`), so nothing computes
 * it again: the one the application's build computed for the release's preinstalled list (129-6 ②, trusted as the application's own files
 * are), or one just computed from this very object (an installation's stored Manifest, `readInstalledManifest`). A Manifest that is not
 * plain data stays unfrozen, and its digest is computed when asked.
 */
export function freezeManifestWithDigest(manifest: PluginManifest, digest: string): void {
  freezeCatalogManifest(manifest);
  if (isFrozenRegisteredManifest(manifest) && !manifestDigests.has(manifest)) manifestDigests.set(manifest, digest);
}

/** Digest of the parsed payload, including all code and resource bytes. */
export function pluginPackageDigest(payload: PluginPackagePayload): string {
  return sha256CanonicalJson(payload);
}

/** Shared by Manifest identity and the Runtime's sync declaration comparison. */
export function canonicalJson(value: unknown): string {
  return canonicalJsonText(value, "null");
}

// ── Plugin refusal attribution door (formerly plugin-refusal-door.ts) ──────

/**
 * Apply the contract's `pluginMayNameTextKey` rule to a plugin's failures and availability. Strip a foreign key and its arguments
 * together, preserving the plugin's code, kind, details and message.
 */
export interface PluginRefusalDoor {
  error(thrown: unknown): unknown;
  availability(state: ActionAvailability): ActionAvailability;
  guard<T>(run: () => T): T;
}

const vouched = new WeakSet<object>();
const refusedBy = new WeakMap<object, object>();
const fromPluginCode = new WeakSet<object>();

/**
 * A failure of a plugin's own code: one that arrived from its process (the extension host rebuilds it there), or one that passed its
 * refusal door in either process. It never becomes the platform's: the Host does not vouch for it, and it reads only in its owner's words,
 * a shared refusal word or its kind's sentence, never a sentence or next step only the platform may give (a model, sync or code sentence).
 */
export function pluginRaised<E extends object>(error: E): E {
  fromPluginCode.add(error);
  return error;
}

export function isPluginRaised(failure: unknown): boolean {
  return !!failure && typeof failure === "object" && fromPluginCode.has(failure);
}

/** The activation whose action refused, whose dictionary reads its key: recorded even when its key is absent or stripped. */
export function refusingActivation(failure: unknown): object | undefined {
  return failure && typeof failure === "object" ? refusedBy.get(failure) : undefined;
}

/** Discovery returns availability, not the thrown error. Keep the door's attribution when the Host reports that refusal. */
export function refusalFromAvailability(state: Extract<ActionAvailability, { available: false }>): ActionError {
  const error = actionErrorFromAvailability(state);
  const activation = refusedBy.get(state);
  if (activation) refusedBy.set(error, activation);
  if (fromPluginCode.has(state)) fromPluginCode.add(error);
  return error;
}

/**
 * Copy the door's plugin ownership and attribution onto a rebuilt refusal (e.g. `assistantFailure`) so a non-`ActionError`
 * coded object raised by a plugin never loses `isPluginRaised` or `refusingActivation`.
 */
export function copyPluginRefusalOrigin<E extends object>(source: unknown, target: E): E {
  if (isPluginRaised(source)) fromPluginCode.add(target);
  const activation = refusingActivation(source);
  if (activation) refusedBy.set(target, activation);
  return target;
}

/**
 * A refusal of the Host's own that repeats what a plugin said when it caused it: `activation` is the instance whose door let those words
 * through, and the key reads only in its dictionary. The refusal stays the Host's, so a plugin it is handed to passes it on as it was
 * raised; that plugin's door would take another plugin's own failure for one naming words that are not its to name.
 */
export function inPluginWords<E extends object>(activation: object, refusal: E): E {
  refusedBy.set(refusal, activation);
  return refusal;
}

/**
 * A failure the platform raised itself around a plugin's call — the extension host's "this plugin is not answering" — whose words are the
 * Host's own: it passes the plugin's door as it is. Only Host code holds this; a plugin's code in the extension process cannot reach it.
 */
export function platformRefusal<E extends object>(error: E): E {
  vouched.add(error);
  return error;
}

/**
 * Whether a failure is one the Host knows the owner of: its own (`platformRefusal`), or an owner's refusal a door already attributed.
 * A plugin that lets it through unchanged passes it on as it was raised, never as its own.
 */
export function isOwnedRefusal(failure: unknown): boolean {
  return !!failure && typeof failure === "object" && (vouched.has(failure) || refusedBy.has(failure));
}

/**
 * A platform service's client as a plugin is given it: what it refuses is the platform's own refusal (`platformRefusal`), so it keeps its
 * words when the plugin lets it through. Only the Host wraps its own clients; a plugin cannot vouch for what it raises itself.
 */
export function platformClient<T extends object>(client: T): T {
  const vouch = (error: unknown): unknown => error instanceof ActionError && !isPluginRaised(error) ? platformRefusal(error) : error;
  const wrapped = Object.fromEntries(Object.entries(client).map(([name, value]) => [name, typeof value !== "function" ? value
    : (...args: unknown[]) => {
      try {
        const result: unknown = value.apply(client, args);
        return result instanceof Promise ? result.catch((error: unknown) => { throw vouch(error); }) : result;
      } catch (error) { throw vouch(error); }
    }]));
  return Object.freeze(wrapped) as T;
}

/** `activation` is the running instance whose actions pass this door. */
export function pluginRefusalDoor(textPrefix: string, activation: object): PluginRefusalDoor {
  const mayName = (key: unknown): boolean => typeof key !== "string" || pluginMayNameTextKey(key, textPrefix);
  // Whatever passes is the plugin's own (`pluginRaised`), a shared key included: in this process as in the extension host's.
  const attribute = <T extends object>(failure: T, key?: unknown): T => {
    if (typeof key !== "string" || !isSharedRefusalTextKey(key)) refusedBy.set(failure, activation);
    return pluginRaised(failure);
  };
  const error = (thrown: unknown): unknown => {
    // The platform's own refusal, or one another owner's door already attributed, keeps its owner and its words.
    if (!thrown || typeof thrown !== "object" || vouched.has(thrown) || refusedBy.has(thrown)) return thrown;
    const failure = thrown as { readonly code?: unknown; readonly message?: unknown; readonly name?: unknown; readonly stack?: unknown; readonly kind?: unknown; readonly details?: unknown; readonly text_key?: unknown; readonly recovery?: unknown };
    if (mayName(failure.text_key)) return attribute(thrown, failure.text_key);
    // Rebuilt rather than edited: a frozen error cannot lose a field, and `cause` would carry the key along.
    const message = typeof failure.message === "string" ? failure.message : "";
    const details = failure.details && typeof failure.details === "object" && !Array.isArray(failure.details) ? failure.details as Record<string, unknown> : undefined;
    // A key the plugin may not name gives way to the shared sentence for its kind.
    const kind = typeof failure.code === "string" ? isActionErrorKind(failure.kind) ? failure.kind : platformErrorKind(failure.code) ?? "invalid" : "internal";
    const rebuilt = typeof failure.code === "string"
      ? new ActionError(failure.code, message, { ...(isActionErrorKind(failure.kind) ? { kind: failure.kind } : {}), ...(details ? { details } : {}),
        text_key: ACTION_ERROR_TEXT_KEYS[kind], ...(isActionRecovery(failure.recovery) ? { recovery: failure.recovery } : {}) })
      : Object.assign(new Error(message), typeof failure.name === "string" ? { name: failure.name } : {});
    if (typeof failure.stack === "string") rebuilt.stack = failure.stack;
    return attribute(rebuilt);
  };
  const availability = (state: ActionAvailability): ActionAvailability => {
    if (state.available) return state;
    if (mayName(state.text_key)) return attribute(state, state.text_key);
    const { text_key: _key, text_args: _args, ...rest } = state;
    return attribute(rest);
  };
  const guard = <T>(run: () => T): T => {
    let result: T;
    try { result = run(); } catch (thrown) { throw error(thrown); }
    return result instanceof Promise ? result.then(undefined, (thrown: unknown) => { throw error(thrown); }) as T : result;
  };
  return { error, availability, guard };
}

/** The refusal of a call into an instance that is over. */
export const pluginStopped = (message = "The plugin instance stopped"): ActionError =>
  platformRefusal(new ActionError("actions.plugin_unavailable", message, { text_key: "common.error.plugin-unavailable" }));

/** An error's code when it is short and well formed enough to keep with a record, else `fallback`. */
export function boundedErrorCode(error: unknown, fallback: string): string {
  const code = errorCode(error);
  return code !== undefined && /^[a-z][a-z0-9_.]{1,63}$/u.test(code) ? code : fallback;
}

export function addListener<T>(listeners: Set<T>, listener: T): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Waits until nothing is pending any more, work queued by the work it waited for included. */
export async function drainWork(pending: () => readonly Promise<unknown>[]): Promise<void> {
  for (let guard = 0; guard < 1000; guard += 1) {
    const work = pending();
    if (!work.length) return;
    await Promise.all(work);
  }
}

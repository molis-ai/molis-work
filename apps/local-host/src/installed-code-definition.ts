import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { type ActionCallContext, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { declaresOnly, PLUGIN_PACKAGE_FILES, type PluginContribution, type PluginDefinition, pluginErrors, type PluginEventType, type PluginManifest, type PluginRouteRequest, type PluginSource, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { DocumentReader, RecentMailReader, SiteReader, WebSearchReader } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import { attachNonBlockingCall } from "@molis-ai/molis-work-kernel";
import { assertCapturedPluginActionCurrent, assertContributionMatchesManifest, buildEventContract, currentPluginAction, definitionOrigin, inPluginInstance, outsidePluginAction, type PluginLocaleReader, pluginRefusalDoor, validAvailabilityAsks } from "@molis-ai/molis-work-plugin-runtime";
import { createExecutionLifetime, dispatchChunkedJsonRoute, isCodedFailure, ownerAvailability } from "@molis-ai/molis-work-plugin-sdk";
import { pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { activeSyncProjections, needsOwnerProjection, servesSyncCollection } from "./declared-plugin-sync.js";
import { type ExtensionHost, pluginStopped } from "./extension-host/extension-host.js";
import type { LocalAccessPolicy } from "./extension-host/launch.js";
import { forwarderProxyUrl } from "./extension-host/network-forwarder.js";
import { nonBlockingStub, type NonBlockingStubOptions } from "./extension-host/peer.js";
import { hostLog, runWithPluginText } from "@molis-ai/molis-work-host-base";
import type { InstalledRelease } from "./installed-release.js";
import { hasHomePermissionStore, homePermissionServiceFor, onHomePermissionRevoked } from "./permission-host.js";

/**
 * The methods and Agent prompts an installed package ships, with the bodies its kept files hold: what its definition offers before it
 * starts, as a built-in plugin's definition carries its own.
 */
export function packageAgentBodies(release: Pick<InstalledRelease, "packaged">): Pick<PluginDefinition, "methods" | "prompt_bodies"> {
  const packaged = release.packaged, bodies = packaged.agentBodies;
  return {
    ...(bodies ? {
      methods: packaged.manifest.methods?.map(({ body: _path, ...declared }) => ({
        ...declared, body: bodies.find(item => item.entry_id === declared.skill_id)?.body ?? "",
      })) ?? [],
    } : {}),
    ...(packaged.promptBodies ? { prompt_bodies: packaged.promptBodies } : {}),
  };
}

export interface InstalledLocalAccess {
  readonly policy: LocalAccessPolicy;
  release(): void;
}

/** Resolve the worker's tier and subscribe in the same turn, before any asynchronous process launch (C-09). */
export function installedLocalAccess(home: string, partitionId: string | null | undefined, manifest: PluginManifest,
  revoke: () => Promise<void> | undefined): InstalledLocalAccess | undefined {
  const declared = manifest.local_access;
  if ((!declared?.files && !declared?.network) || !hasHomePermissionStore(home)) return undefined;
  const service = homePermissionServiceFor(home);
  const subjectKey = subjectKeyOf({ kind: "plugin", pluginUuid: manifest.plugin_uuid });
  const scopes = [permissionScopeKey({ kind: "home" }), ...(partitionId ? [permissionScopeKey({ kind: "partition", partitionId })] : [])];
  const granted = (cap: string): boolean => {
    const rows = scopes.flatMap(scopeKey => service.listGrantsSync({ scopeKey, subjectKey, capabilityPrefix: cap }))
      .filter(row => row.capability === cap);
    return rows.some(row => row.effect === "allow") && !rows.some(row => row.effect === "deny");
  };
  const files = declared.files === true && granted(capability.localFiles);
  const network = declared.network === true && granted(capability.localNetwork);
  if (!files && !network) return undefined;

  const release = onHomePermissionRevoked(home, (event, waitUntil) => {
    if (event.subjectKey !== subjectKey || !scopes.includes(event.scopeKey)) return;
    if ((files && event.capability === capability.localFiles) || (network && event.capability === capability.localNetwork)) {
      const ended = revoke();
      if (ended) {
        waitUntil?.(ended);
        // The permission writer receives the original acknowledgement, including a forwarder failure.
        void ended.then(release, release);
      } else release();
    }
  });
  return { policy: { files, network }, release };
}

/** How long the Host waits for an author's stop hook (BL-367, user 2026-11-09). */
export const PLUGIN_STOP_HOOK_MS = 2_000;

export type PluginStopExecution = PluginDefinition["execution"];

/**
 * Waits for one installation's stop hook, the one wait point both executors share (BL-367). The caller has already revoked the old
 * activation's authority, and disposes its session after this returns or throws, so the time counted here is the hook alone.
 */
export async function awaitPluginStopHook(definition: PluginDefinition, context: PluginStartContext, scope: "home" | "project",
  execution: PluginStopExecution = definition.execution, timeoutMs = PLUGIN_STOP_HOOK_MS, activation: object = context): Promise<void> {
  if (!definition.stop) return;
  const refusals = pluginRefusalDoor(pluginTextOwner(definition.manifest).prefix, activation);
  if (execution === "sandbox") { await refusals.guard(async () => { await definition.stop!(context); }); return; }
  // A worker's hook is asked without blocking the Host on it: one that never gives its thread back would hold up everything here, this limit included.
  const asked = nonBlockingStub(definition.stop), pending: unknown = refusals.guard(() => asked ? asked([context]) : definition.stop!(context));
  if (!pending || typeof (pending as PromiseLike<void>).then !== "function") return;
  const expired = pluginErrors.stop_timeout("Timed out waiting for the plugin stop hook", { key: "common.error.timeout" });
  const lifetime = createExecutionLifetime({ timeout: { milliseconds: timeoutMs, reason: expired } });
  try { await lifetime.wait(pending as PromiseLike<void>); } catch (error) {
    if (error !== expired) throw refusals.error(error);
    hostLog.warn("plugins", "plugin_stop_timeout", undefined, { code: "plugin.stop_timeout", plugin_id: definition.manifest.plugin_uuid,
      install_id: context.install_id, installation_generation: context.installation_generation, scope, timeout_ms: timeoutMs });
  } finally { lifetime.dispose(); }
}

export interface CodeDefinitionPorts {
  /** The Home's ExtensionHost (optionally for an approved `local_access` tier). */
  host(localAccess?: LocalAccessPolicy): Promise<ExtensionHost>;
  /** Take the worker's approved local access and subscribe to its withdrawal before loading any code. */
  localAccess?(manifest: PluginManifest, projectId: string | null | undefined, revoke: () => Promise<void> | undefined): InstalledLocalAccess | undefined;
  /** Hold the definition's Agent declarations while an instance runs; the returned function withdraws them. */
  hold?(definition: PluginDefinition, installId: string): (() => void) | undefined;
  /** It runs on a copy of the person's data (`copiesExtensionHost`): what it throws is not written to the Host's log (S-studio-sandbox-contained). */
  readonly quiet?: true;
  /** Runs on a throwaway copy: end the worker directly without waiting for its graceful stop hook. */
  readonly skipStopHook?: true;
  /** Its errors say where in its own code they were thrown: the sandboxes of Plugin Studio's team only, and none on a copy. */
  readonly traced?: boolean;
}

interface ExtensionCodeSpec {
  readonly manifest: PluginManifest;
  readonly entry: string;
  readonly packageDigest?: string;
  readonly prompt_bodies?: Readonly<Record<string, string>>;
  readonly methods?: readonly PluginMethodDefinition[];
}

/** Runs a plugin's `start()` as its activation's: until it settles, it may keep the activation's jobs (`HostSession.starting`, S-52). */
type StartWindow = <T>(run: () => T) => T;

interface Instance {
  readonly key: string;
  readonly context: PluginStartContext;
  /** Every worker's `start()` runs in it: the first, and each one after a crash, an idle unload or a change of time zone. */
  readonly starting: StartWindow;
  readonly deferred: boolean;
  firstLoadFailed?: (error: unknown) => Promise<void>;
  host?: ExtensionHost;
  loaded?: PluginDefinition;
  contribution?: PluginContribution;
  restarting?: Promise<void>;
  releaseAccess?: () => void;
  revokeNetwork?: () => Promise<void>;
  ending?: Promise<void>;
  /** The stop hook of a worker that went idle. Its next call waits for the hook, then loads the code again. */
  retiring?: Promise<void>;
  /** Being started afresh while idle: its actions stay offered, and a call waits for the new worker. */
  renewing?: boolean;
  /** Its `start` and idle `stop` under way, told apart so that a call made inside one of them can be recognised. */
  readonly transitions: Set<symbol>;
  stopped: boolean;
}

interface LazyLoadGuard {
  beforeLoad?(args: never[]): void;
  afterLoad?(args: never[]): void | Promise<void>;
}

/** The transitions the current call is inside, through whichever plugins it passed. */
const transitionsInside = new AsyncLocalStorage<readonly symbol[]>();
function inTransition(instance: Instance, run: () => Promise<void>): Promise<void> {
  const id = Symbol();
  instance.transitions.add(id);
  return transitionsInside.run([...transitionsInside.getStore() ?? [], id], () => outsidePluginAction(run)).finally(() => instance.transitions.delete(id));
}

const available = () => ({ available: true as const });
/** How a loaded action says whether it is available: what only asks for its owner and other actions is the Host's to answer, any other is asked of the plugin. */
function loadedAvailability(instance: Instance, action: NonNullable<PluginContribution["actions"]>[number] | undefined) {
  const asks = action?.availability_asks;
  if (asks === undefined) return action?.availability;
  if (!validAvailabilityAsks(action!.capability_id, asks)) {
    return () => ({ available: false as const, code: "actions.unredeemed", reason: "Invalid availability declaration", text_key: "common.error.invalid" });
  }
  return (caller: ActionCallContext) => ownerAvailability(instance.context, asks, caller);
}
let serial = 0;
type Handler = (...args: never[]) => unknown;
type Path = ReadonlyArray<string | number>;
const isPlain = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const at = (root: unknown, path: Path): unknown => path.reduce<unknown>((value, step) => (value as Record<string | number, unknown> | undefined)?.[step], root);

function loadsOnFirstUse(manifest: PluginManifest): boolean {
  return !manifest.ui.views?.length && !manifest.events?.subscribes?.length && !manifest.background?.jobs.length
    && !manifest.ports?.inputs.length && !manifest.judgment_uses?.length && !manifest.databases?.partition
    && !manifest.sync && !manifest.overview_projection;
}

export interface HostPluginDefinition extends PluginDefinition {
  /** Code in the ExtensionHost may be started more than once in one activation; `starting` is what each of those starts runs in. */
  start(context: PluginStartContext, starting?: StartWindow): Promise<PluginContribution>;
  /** Only the Host opening a partition can register the Manifest in place of running the code. */
  startOnFirstUse?(context: PluginStartContext, failed?: Instance["firstLoadFailed"], starting?: StartWindow): Promise<PluginContribution>;
}

type PartitionCodeDefinition = HostPluginDefinition & Pick<import("./plugin-platform.js").PartitionPluginEntry, "preparePartitionSync">;

interface ExtensionCodeState {
  readonly manifest: PluginManifest;
  readonly entry: string;
  readonly about: { readonly plugin_uuid: string; readonly name: string };
  readonly ports: CodeDefinitionPorts;
  readonly canDefer: boolean;
  readonly own: string;
  readonly instances: Map<string, Instance>;
  readonly held: WeakMap<Instance, (() => void) | undefined>;
  definition?: PartitionCodeDefinition;
  readonly passive: { readonly needed: boolean; readonly key: string; host?: ExtensionHost; loaded?: PluginDefinition; loading?: Promise<void> };
}

const keyOfInstance = (state: ExtensionCodeState, projectId?: string) => `${state.own}/${projectId ?? "home"}`;
const isWorkerLive = (instance: Instance) =>
  !instance.stopped && !instance.restarting && !instance.retiring && !!instance.contribution && !!instance.host?.running(instance.key);

function assertWorkerLive(manifest: PluginManifest, instance: Instance): ExtensionHost {
  if (instance.stopped || !instance.host?.running(instance.key)) throw pluginStopped(manifest.plugin_uuid);
  return instance.host;
}

function verifyEventTypes(manifest: PluginManifest, loaded: PluginDefinition): void {
  if ((manifest.events?.publishes?.length ?? 0) > 0 || (loaded.event_types?.length ?? 0) > 0) buildEventContract({ ...loaded, manifest });
}

async function startLoadedWorker(manifest: PluginManifest, loaded: PluginDefinition, { context, starting }: Instance) {
  // P2: wrap lazy start() / restart() in the plugin's own text context so dictionary reads never drop or cross-read another plugin.
  const started = await runWithPluginText(context, () => starting(() => loaded.start(context)));
  if (!manifest.sync || !manifest.databases?.partition) return started;
  return { ...started, syncProjections: activeSyncProjections({ manifest, syncProjection: loaded.syncProjection }, context, started) };
}

function endExtensionWorker(instance: Instance): Promise<void> {
  return instance.ending ??= Promise.all([instance.revokeNetwork?.(), instance.host?.unload(instance.key)]).then(() => {
    instance.loaded = undefined;
    instance.contribution = undefined;
    instance.releaseAccess?.();
    instance.releaseAccess = undefined;
    instance.revokeNetwork = undefined;
  });
}

async function loadExtensionWorker(state: ExtensionCodeState, instance: Instance, onRevoked?: () => void): Promise<PluginDefinition> {
  const { manifest, entry, about, ports } = state;
  await instance.retiring;
  if (instance.host || instance.ending) await endExtensionWorker(instance);
  if (instance.stopped) throw pluginStopped(manifest.plugin_uuid);
  instance.ending = undefined;
  instance.host = undefined;
  let revoked = false;
  const access = ports.localAccess?.(manifest, instance.context.project_id, () => {
    revoked = true;
    onRevoked?.();
    return endExtensionWorker(instance);
  });
  instance.releaseAccess = access?.release;
  const assertGranted = () => { if (revoked || instance.stopped) throw pluginStopped(manifest.plugin_uuid); };
  const activeHost = await ports.host(access?.policy);
  assertGranted();
  instance.host = activeHost;
  const forwarder = access?.policy.network && activeHost.forwarder;
  if (!forwarder) {
    if (access?.policy.network) {
      throw new ActionError("extension_host.runtime_unavailable", "The network tier has no Host forwarder", { kind: "unavailable", text_key: "common.error.unavailable" });
    }
    return activeHost.load(instance.key, entry, about, { traced: ports.traced });
  }
  // Subscribe before awaiting issue: a withdrawal in this window must wait for the new credential to be taken back.
  const issued = forwarder.issue();
  let token: string | undefined, revoking: Promise<void> | undefined;
  const revoke = () => revoking ??= token === undefined ? issued.then(value => forwarder.revoke(value), () => {}) : forwarder.revoke(token);
  instance.revokeNetwork = revoke;
  token = await issued;
  assertGranted();
  return activeHost.load(instance.key, entry, about, {
    proxy: forwarderProxyUrl(token, forwarder.port), traced: ports.traced,
    // A crash has no caller to await it. A concurrent stop or permission change joins this same acknowledgement.
    onEnd: () => { void revoke().catch(() => {}); },
  });
}

/** An idle worker gets the same stop hook as a stopped one. Withdrawn access still ends it at once. */
function retireExtensionWorker(state: ExtensionCodeState, instance: Instance): Promise<void> {
  return instance.retiring ??= inTransition(instance, () =>
    awaitPluginStopHook({ ...instance.loaded!, manifest: state.manifest }, instance.context, instance.context.project_id ? "project" : "home", "host"))
    .catch((error: unknown) => {
      hostLog.warn("plugins", "plugin_idle_stop_failed", state.ports.quiet ? undefined : error, { plugin_id: state.manifest.plugin_uuid, install_id: instance.context.install_id });
    })
    .then(() => endExtensionWorker(instance))
    .finally(() => { instance.retiring = undefined; });
}

async function loadExtensionInstance(state: ExtensionCodeState, instance: Instance): Promise<void> {
  let accessRevoked = false;
  try {
    const loaded = await loadExtensionWorker(state, instance, () => { accessRevoked = true; });
    assertWorkerLive(state.manifest, instance);
    verifyEventTypes(state.manifest, loaded);
    instance.loaded = loaded;
    if (!state.held.has(instance)) state.held.set(instance, state.ports.hold?.(state.definition!, instance.context.install_id));
    const contribution = await startLoadedWorker(state.manifest, loaded, instance);
    const host = assertWorkerLive(state.manifest, instance);
    // The Runtime validates a routed contribution itself. For a deferred start it only saw the declarations.
    if (instance.deferred) assertContributionMatchesManifest(state.manifest, contribution);
    host.whenIdle(instance.key, { renew: () => renewExtensionWorker(state, instance),
      ...(state.canDefer ? { unload: () => retireExtensionWorker(state, instance) } : {}) });
    instance.contribution = contribution;
    instance.firstLoadFailed = undefined;
  } catch (error) {
    const revokedByAccess = accessRevoked;
    await endExtensionWorker(instance);
    // A local_access withdrawal recycles only the elevated worker so the next call degrades to the remaining grants (C-09).
    if (!instance.stopped && !revokedByAccess) await instance.firstLoadFailed?.(error);
    throw error;
  }
}

function restartExtensionInstance(state: ExtensionCodeState, instance: Instance): Promise<void> {
  // `start` or `stop` cannot wait for an answer that waits for it to finish.
  if (transitionsInside.getStore()?.some(id => instance.transitions.has(id))) {
    return Promise.reject(new ActionError("actions.plugin_unavailable", "Plugin cannot await its own action during start or stop", { text_key: "common.error.unavailable" }));
  }
  return instance.restarting ??= inTransition(instance, () => loadExtensionInstance(state, instance)).finally(() => { instance.restarting = undefined; });
}

/** An idle worker that must stay up is stopped and started again at once. One that cannot start is tried again by its next call, as after a crash. */
async function renewExtensionWorker(state: ExtensionCodeState, instance: Instance): Promise<void> {
  instance.renewing = true;
  try {
    await retireExtensionWorker(state, instance);
    if (!instance.stopped) await restartExtensionInstance(state, instance);
  } catch (error) {
    if (!instance.stopped) hostLog.warn("plugins", "plugin_renew_failed", state.ports.quiet ? undefined : error, { plugin_id: state.manifest.plugin_uuid, install_id: instance.context.install_id });
  } finally { instance.renewing = false; }
}

function routeLoadGuard(manifest: PluginManifest, instance: Instance, routeId: string): LazyLoadGuard {
  const routePermission = manifest.routes?.find(route => route.route_id === routeId)?.permission ?? null;
  const assertRouteAllowed = (args: never[]) => {
    const request = args[0] as PluginRouteRequest | undefined;
    const signal = request?.execution?.signal;
    if (signal?.aborted) {
      throw isCodedFailure(signal.reason) ? signal.reason : new ActionError("actions.cancelled", "Request cancelled", { text_key: "common.error.cancelled" });
    }
    request?.execution?.assert_authority_current?.();
    if (routePermission) {
      try { outsidePluginAction(() => instance.context.requireGrant(routePermission)); }
      catch (error) {
        if (error instanceof ActionError && error.code === "plugin.grant_denied") {
          throw new ActionError("actions.forbidden", "Local action grant expired", { text_key: "workbench.installed.error.permission-expired" });
        }
        throw error;
      }
    }
  };
  return {
    beforeLoad: assertRouteAllowed,
    afterLoad: async args => {
      assertRouteAllowed(args);
      const request = args[0] as PluginRouteRequest | undefined;
      await request?.execution?.beforeEffect?.();
      assertRouteAllowed(args);
    },
  };
}

/** Both first use and recovery resolve the handler on the worker that actually started. */
function workerHandler<T extends Handler>(
  state: ExtensionCodeState, instance: Instance, select: (contribution?: PluginContribution) => T | undefined, guard?: LazyLoadGuard,
): T {
  const invoke = (args: never[], options?: NonBlockingStubOptions) => {
    if (instance.stopped) throw pluginStopped(state.manifest.plugin_uuid);
    const current = () => {
      assertWorkerLive(state.manifest, instance);
      const fn = select(instance.contribution);
      if (typeof fn !== "function") throw pluginStopped(state.manifest.plugin_uuid);
      const call = options && nonBlockingStub(fn);
      return call ? call(args, options) : fn(...args);
    };
    if (isWorkerLive(instance)) return current();
    const unloaded = select();
    if (unloaded) return unloaded(...args);
    const action = currentPluginAction();
    const caller = action && inPluginInstance(action, instance.context) ? action : undefined;
    caller?.signal?.throwIfAborted();
    guard?.beforeLoad?.(args);
    return restartExtensionInstance(state, instance).then(async () => {
      assertWorkerLive(state.manifest, instance);
      // Repeat admission with the loaded handler's availability, for each waiting caller.
      assertCapturedPluginActionCurrent(caller, instance.context);
      await guard?.afterLoad?.(args);
      assertWorkerLive(state.manifest, instance);
      return current();
    });
  };
  return attachNonBlockingCall((...args: never[]) => invoke(args), async (args, options) => invoke(args, options ?? {})) as T;
}

function declaredContribution(state: ExtensionCodeState, instance: Instance): PluginContribution {
  const { manifest } = state;
  const sources: Record<string, PluginSource> = {};
  const accounts: NonNullable<PluginContribution["accounts"]> = Object.fromEntries((manifest.connection_services ?? []).flatMap(service => {
    const id = service.service_id;
    return service.account_reader ? [[id, { identity: workerHandler(state, instance, c => c?.accounts?.[id]?.identity) }]] : [];
  }));
  const searches: Record<string, WebSearchReader> = {};
  const documents: Record<string, DocumentReader> = {};
  const recent_mail: Record<string, RecentMailReader> = {};
  const site_readers: Record<string, SiteReader> = {};
  for (const { kind, integration_id: id } of manifest.integrations ?? []) {
    if (kind === "source") sources[id] = workerHandler(state, instance, c => c?.sources?.[id]);
    if (kind === "document_import") documents[id] = { read: workerHandler(state, instance, c => c?.documents?.[id]?.read) };
    if (kind === "recent_mail") recent_mail[id] = { read: workerHandler(state, instance, c => c?.recent_mail?.[id]?.read) };
    if (kind === "site_reader") site_readers[id] = { read: workerHandler(state, instance, c => c?.site_readers?.[id]?.read) };
    if (kind === "web_search") searches[id] = { search: workerHandler(state, instance, c => c?.web_search?.[id]?.search) };
  }
  return {
    actions: manifest.actions?.map(({ capability_id }) => {
      const action = (c?: PluginContribution) => c?.actions?.find(h => h.capability_id === capability_id);
      return {
        capability_id,
        availability: workerHandler(state, instance, c => loadedAvailability(instance, action(c)) ?? available),
        handle: workerHandler(state, instance, c => action(c)?.handle),
      };
    }),
    routes: manifest.routes?.map(({ route_id }) => ({
      route_id,
      handle: workerHandler(state, instance, c => {
        const route = c?.routes?.find(r => r.route_id === route_id);
        return route?.chunked_json ? (request: PluginRouteRequest) => dispatchChunkedJsonRoute(route, request) : route?.handle;
      }, routeLoadGuard(manifest, instance, route_id)),
    })),
    ...(Object.keys(sources).length ? { sources } : {}),
    ...(Object.keys(accounts).length ? { accounts } : {}),
    ...(Object.keys(documents).length ? { documents } : {}),
    ...(Object.keys(recent_mail).length ? { recent_mail } : {}),
    ...(Object.keys(site_readers).length ? { site_readers } : {}),
    ...(Object.keys(searches).length ? { web_search: searches } : {}),
    ...(manifest.source_presentations?.length ? { presentSource: workerHandler(state, instance, c => c?.presentSource) } : {}),
    state_machines: manifest.state_machines,
  };
}

/** Keep the full shape of contributions needed at startup, routing their calls through the same worker lookup. */
function routedContribution(state: ExtensionCodeState, instance: Instance, value: unknown, path: Path, seen: WeakMap<object, unknown>): unknown {
  if (typeof value === "function") {
    const [group, index, ...rest] = path;
    if (group === "actions" && typeof index === "number") {
      const id = instance.contribution!.actions![index]!.capability_id;
      if (rest[0] === "availability") {
        return workerHandler(state, instance, c => loadedAvailability(instance, c?.actions?.find(h => h.capability_id === id)) ?? (state.canDefer || instance.renewing ? available : undefined));
      }
      return workerHandler(state, instance, c => at(c?.actions?.find(h => h.capability_id === id), rest) as Handler);
    }
    if (group === "routes" && typeof index === "number") {
      const id = instance.contribution!.routes![index]!.route_id;
      return workerHandler(state, instance, c => at(c?.routes?.find(r => r.route_id === id), rest) as Handler, routeLoadGuard(state.manifest, instance, id));
    }
    return workerHandler(state, instance, c => at(c, path) as Handler);
  }
  if (!value || typeof value !== "object" || (!Array.isArray(value) && !isPlain(value))) return value;
  if (seen.has(value)) return seen.get(value);
  const copy: Record<string, unknown> | unknown[] = Array.isArray(value) ? [] : {};
  seen.set(value, copy);
  for (const [key, item] of Object.entries(value)) {
    (copy as Record<string, unknown>)[key] = routedContribution(state, instance, item, [...path, Array.isArray(value) ? Number(key) : key], seen);
  }
  return copy;
}

function declaredEventTypeProxies(state: ExtensionCodeState): readonly PluginEventType[] | undefined {
  // Pre-start event_types proxies allow `buildEventContract` to pass before the worker loads; `verifyEventTypes` rechecks on load.
  return state.manifest.events?.publishes?.length
    ? state.manifest.events.publishes.map(declared => ({
        event_type_id: declared.event_type_id,
        type_version: declared.type_version,
        validate(payload: unknown, projectId?: string) {
          const instance = state.instances.get(keyOfInstance(state, projectId));
          if (!instance || !isWorkerLive(instance)) throw pluginStopped(state.manifest.plugin_uuid);
          const validator = instance.loaded?.event_types?.find(item => item.event_type_id === declared.event_type_id && item.type_version === declared.type_version);
          if (!validator) throw pluginErrors.event_type_missing(`Missing validator for event ${declared.event_type_id}@${declared.type_version}`, { key: "common.error.invalid" });
          return validator.validate(payload);
        },
      }))
    : undefined;
}

async function preparePassiveSyncWorker(state: ExtensionCodeState): Promise<void> {
  const { passive } = state;
  if (!passive.needed || (passive.loaded && passive.host?.running(passive.key))) return;
  if (passive.loading) return passive.loading;
  // The Home's current host, never a cached one: a host stopped with its Home does not start again (a reopened Home has a new one).
  const loading = Promise.resolve(state.ports.host()).then(async host => {
    if (passive.loading !== loading) throw pluginStopped(state.manifest.plugin_uuid);
    passive.host = host;
    const loaded = await host.load(passive.key, state.entry, state.about, { passive: true });
    if (passive.loading !== loading) throw pluginStopped(state.manifest.plugin_uuid);
    passive.loaded = loaded;
  }).finally(() => { if (passive.loading === loading) passive.loading = undefined; });
  passive.loading = loading;
  return loading;
}

async function startExtensionInstance(
  state: ExtensionCodeState, context: PluginStartContext, deferred: boolean, starting: StartWindow = run => run(), firstLoadFailed?: Instance["firstLoadFailed"],
): Promise<PluginContribution> {
  const key = keyOfInstance(state, context.project_id);
  if (state.instances.has(key)) throw pluginErrors.state_invalid("Plugin instance already running", { key: "workbench.installed.error.already-running" });
  const instance: Instance = { key: `${key}/${++serial}`, context, starting, deferred, firstLoadFailed, transitions: new Set(), stopped: false };
  state.instances.set(key, instance);
  try {
    if (deferred) {
      // A restored installation must have a confined launch here before its actions can be offered.
      await state.ports.host();
      if (instance.stopped) throw pluginStopped(state.manifest.plugin_uuid);
      state.held.set(instance, state.ports.hold?.(state.definition!, context.install_id));
      return declaredContribution(state, instance);
    }
    await loadExtensionInstance(state, instance);
    return routedContribution(state, instance, instance.contribution, [], new WeakMap()) as PluginContribution;
  } catch (error) {
    if (state.instances.get(key) === instance) state.instances.delete(key);
    instance.stopped = true;
    await endExtensionWorker(instance);
    state.held.get(instance)?.();
    throw error;
  }
}

async function stopExtensionInstance(state: ExtensionCodeState, context: PluginStartContext): Promise<void> {
  const key = keyOfInstance(state, context.project_id);
  const instance = state.instances.get(key);
  if (!instance) return;
  state.instances.delete(key);
  const running = isWorkerLive(instance);
  instance.stopped = true;
  try { if (running && !state.ports.skipStopHook) await awaitPluginStopHook({ ...instance.loaded!, manifest: state.manifest }, context, context.project_id ? "project" : "home", "host"); }
  catch (error) { if (!instance.ending || !(error instanceof ActionError) || error.code !== "extension_host.plugin_stopped") throw error; }
  finally {
    await instance.retiring;
    await endExtensionWorker(instance);
    if (state.instances.size === 0) {
      // Cancel only this discovery: a closed partition can still request its own projection later.
      state.passive.loading = undefined;
      state.passive.loaded = undefined;
      if (state.passive.host?.running(state.passive.key)) await state.passive.host.unload(state.passive.key);
    }
    state.held.get(instance)?.();
    state.held.delete(instance);
  }
}

function extensionCodeDefinition(spec: ExtensionCodeSpec, ports: CodeDefinitionPorts): PartitionCodeDefinition {
  const { manifest, entry } = spec;
  const canDefer = loadsOnFirstUse(manifest);
  // One definition object per release: two releases of one plugin briefly running side by side (an upgrade) are two instances.
  const own = `${manifest.plugin_uuid}/${++serial}`;
  const needsPassiveWorker = Boolean(manifest.sync?.collections.some(c => needsOwnerProjection(c) && servesSyncCollection(c, "passive")));
  const state: ExtensionCodeState = {
    manifest, entry, about: { plugin_uuid: manifest.plugin_uuid, name: manifest.name }, ports, canDefer, own,
    instances: new Map(), held: new WeakMap(),
    passive: { needed: needsPassiveWorker, key: `${own}/partition-sync` },
  };
  const definition: PartitionCodeDefinition = {
    manifest, execution: "sandbox",
    ...(spec.packageDigest !== undefined ? { package_digest: spec.packageDigest } : {}),
    // Always the package's own files, never what its running code says: the code cannot change the instructions a person reads and edits.
    ...(spec.prompt_bodies !== undefined ? { prompt_bodies: spec.prompt_bodies } : {}),
    ...(spec.methods !== undefined ? { methods: spec.methods } : {}),
    // The supervisor retains this contract across restarts. A worker's validator expires when it stops.
    event_types: declaredEventTypeProxies(state),
    // An idle worker can go away without withdrawing its package declarations.
    preparePartitionSync: () => preparePassiveSyncWorker(state),
    ...(needsPassiveWorker ? {
      syncProjection(id, context) {
        if (!state.passive.loaded?.syncProjection || !state.passive.host?.running(state.passive.key)) throw pluginStopped(manifest.plugin_uuid);
        return state.passive.loaded.syncProjection(id, context);
      },
    } : {}),
    start: (context, starting) => startExtensionInstance(state, context, false, starting),
    ...(canDefer ? { startOnFirstUse: (context: PluginStartContext, failed?: Instance["firstLoadFailed"], starting?: StartWindow) => startExtensionInstance(state, context, true, starting, failed) } : {}),
    stop: context => stopExtensionInstance(state, context),
  };
  state.definition = definition;
  return definition;
}

export function codePackageDefinition(release: InstalledRelease, ports: CodeDefinitionPorts): PartitionCodeDefinition {
  const bodies = packageAgentBodies(release);
  const definition = extensionCodeDefinition({
    manifest: release.packaged.manifest,
    entry: join(release.directory, PLUGIN_PACKAGE_FILES.entry),
    packageDigest: release.digest,
    ...bodies,
  }, ports);
  installedAssets.set(definition, { localePacks: release.packaged.localePacks, iconDataUris: release.packaged.iconDataUris });
  return definition;
}

/** What a project's installed plugins build their definitions from (code packages and content packs). */
export interface InstalledDefinitionPorts {
  /** Hold verified Agent declarations while an instance runs. */
  holdAgentDefinitions?(definition: PluginDefinition, installId: string): (() => void) | undefined;
  /** The Home's ExtensionHost, where every code package runs alongside shipped built-ins. */
  extensionHost?(localAccess?: LocalAccessPolicy): Promise<ExtensionHost>;
  /** Resolve approved `local_access` (`local:files` / `local:network`) from `UnifiedPermissionService` for the active partition (or Home). */
  localAccess?: CodeDefinitionPorts["localAccess"];
}

/** The words and icons of each definition built from a package, stored or preinstalled, keyed by the definition the Runtime holds. */
const installedAssets = new WeakMap<PluginDefinition, Pick<InstalledRelease["packaged"], "localePacks" | "iconDataUris">>();

/** The words a package ships, stored or preinstalled, for its pages and its Manifest's texts; none for any other definition. */
export const installedLocalePacks = (definition: PluginDefinition): PluginLocaleReader | null =>
  installedAssets.get(definitionOrigin(definition))?.localePacks ?? null;

export const installedIcons = (definition: PluginDefinition) => installedAssets.get(definitionOrigin(definition))?.iconDataUris;

const releaseDefinitionKey = (release: InstalledRelease) => JSON.stringify([release.pluginId, release.digest]);

/**
 * The definition of each stored package release, built once: Plugin Runtime keeps the implementation of a release across
 * replacements so returning after a refused switch hands it the same object.
 */
export function installedDefinitions(ports: InstalledDefinitionPorts) {
  const definitions = new Map<string, { pluginId: string; value: PluginDefinition }>();
  return {
    definition(release: InstalledRelease): PluginDefinition {
      const prior = definitions.get(releaseDefinitionKey(release));
      if (prior) return prior.value;
      let value: PluginDefinition;
      if (declaresOnly(release.packaged.manifest)) value = contentPackageDefinition(release, ports.holdAgentDefinitions);
      else {
        if (!release.packaged.code) throw new Error("Expected a code or content package");
        if (!ports.extensionHost) throw new Error("No extension host attached");
        value = codePackageDefinition(release, { host: ports.extensionHost, ...(ports.localAccess ? { localAccess: ports.localAccess } : {}), hold: ports.holdAgentDefinitions });
      }
      if (!release.packaged.code) installedAssets.set(value, { localePacks: release.packaged.localePacks });
      definitions.set(releaseDefinitionKey(release), { pluginId: release.pluginId, value });
      return value;
    },
    manifestOf(release: InstalledRelease): PluginManifest | undefined { return definitions.get(releaseDefinitionKey(release))?.value.manifest; },
    forget(pluginId: string): void { for (const [key, entry] of definitions) if (entry.pluginId === pluginId) definitions.delete(key); },
  };
}

/** A content package's definition: no code to run; each running instance holds the package's declarations until it stops. */
function contentPackageDefinition(release: InstalledRelease, hold: InstalledDefinitionPorts["holdAgentDefinitions"]): PluginDefinition {
  const held = new Map<string, (() => void) | undefined>();
  const keyOf = (context: PluginStartContext) => `${context.install_id}/${context.project_id ?? "home"}`;
  const definition: PluginDefinition = {
    manifest: release.packaged.manifest,
    execution: "sandbox",
    package_digest: release.digest,
    ...packageAgentBodies(release),
    async start(context) {
      held.get(keyOf(context))?.();
      held.set(keyOf(context), hold?.(definition, context.install_id));
      return {};
    },
    async stop(context) {
      const withdraw = held.get(keyOf(context));
      held.delete(keyOf(context));
      withdraw?.();
    },
  };
  return definition;
}

import { activeSyncProjections, needsOwnerProjection, servesSyncCollection } from "./declared-plugin-sync.js";
/**
 * The definition of an installed code package (`PLUGIN_PACKAGE_FILES`): what Plugin Runtime holds for it, while its code runs in the
 * Home's ExtensionHost (`extension-host/`). Everything the Runtime reads before the plugin starts comes from the package (its
 * Manifest, its methods' and roles' bodies). A partition opening can defer its worker until a call. An explicit start runs the code.
 * Stopping an instance in one partition drops everything the Host handed it there (C-09).
 *
 * A failed first load is a failed start. After a successful start, a worker that crashed or timed out is started again on the next use of the
 * instance: the call that finds it gone loads the code again, starts it with the context it was started with, and runs on the new
 * worker. A call that was running when the worker ended is not repeated: it failed, and said why. An instance being stopped, or stopped,
 * is never started again that way: a load that finishes after the stop began ends its worker and fails.
 *
 * Ordinary stopping runs the plugin's stop hook (BL-367). A local-access withdrawal ends the worker as soon as UPS reports the commit
 * and can interrupt an ongoing stop hook. Any later load uses the remaining grants (C-09).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { DocumentReader, RecentMailReader, SiteReader, WebSearchReader } from '@molis-ai/molis-work-contracts/platform/plugin-readers';
import {
  declaresOnly,
  PLUGIN_PACKAGE_FILES, pluginErrors,
  type PluginContribution, type PluginDefinition, type PluginEventType, type PluginManifest, type PluginRouteRequest, type PluginSource, type PluginStartContext,
} from '@molis-ai/molis-work-contracts/platform/plugin';
import type { AgentSkillDefinition, PluginMethodDefinition } from '@molis-ai/molis-work-contracts/platform/plugin-agent';
import { dispatchChunkedJsonRoute, isCodedFailure } from '@molis-ai/molis-work-plugin-sdk';
import { runWithPluginText } from './web-locale.js';
import { assertCapturedPluginActionCurrent, assertContributionMatchesManifest, buildEventContract, currentPluginAction, definitionOrigin, inPluginInstance, outsidePluginAction, type PluginLocaleReader } from '@molis-ai/molis-work-plugin-runtime';
import { attachNonBlockingCall } from '@molis-ai/molis-work-kernel';
import { pluginStopped, type ExtensionHost } from './extension-host/extension-host.js';
import { nonBlockingStub, type NonBlockingStubOptions } from './extension-host/peer.js';
import { BUILTIN_PLUGINS_DIRECTORY, type LocalAccessPolicy } from './extension-host/launch.js';
import { forwarderProxyUrl } from './extension-host/network-forwarder.js';
import { packageAgentBodies } from './installed-agent-bodies.js';
import type { InstalledRelease } from './installed-release.js';
import type { InstalledLocalAccess } from './installed-local-access.js';
import { hostLog } from './host-log.js';
import { awaitPluginStopHook } from './plugin-stop-hook.js';

export interface CodeDefinitionPorts {
  /** The Home's ExtensionHost (optionally for an approved `local_access` tier). */
  host(localAccess?: LocalAccessPolicy): Promise<ExtensionHost>;
  /** Take the worker's approved local access and subscribe to its withdrawal before loading any code. */
  localAccess?(manifest: PluginManifest, projectId: string | null | undefined, revoke: () => Promise<void> | undefined): InstalledLocalAccess | undefined;
  /** Hold the definition's Agent declarations while an instance runs; the returned function withdraws them. */
  hold?(definition: PluginDefinition, installId: string): (() => void) | undefined;
}

/** Static pre-start metadata written by `scripts/build-builtin-plugins.mjs` beside each bundled built-in `index.mjs`. */
interface BuiltinCodeMeta {
  readonly plugin_uuid: string;
  readonly entry_sha256: string;
  readonly has_health: boolean;
  readonly has_event_types: boolean;
  readonly prompt_bodies?: Readonly<Record<string, string>>;
  readonly agent_skills?: readonly AgentSkillDefinition[];
  readonly methods?: readonly PluginMethodDefinition[];
}

interface ExtensionCodeSpec {
  readonly manifest: PluginManifest;
  readonly entry: string;
  readonly packageDigest?: string;
  readonly prompt_bodies?: Readonly<Record<string, string>>;
  readonly agent_skills?: readonly AgentSkillDefinition[];
  readonly methods?: readonly PluginMethodDefinition[];
  readonly hasHealth?: boolean;
}

interface Instance {
  readonly key: string;
  readonly context: PluginStartContext;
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
  /** Its `start` and idle `stop` under way, told apart so that a call made inside one of them can be recognised. */
  readonly transitions: Set<symbol>;
  stopped: boolean;
}

/** The transitions the current call is inside, through whichever plugins it passed. */
const transitionsInside = new AsyncLocalStorage<readonly symbol[]>();
function inTransition(instance: Instance, run: () => Promise<void>): Promise<void> {
  const id = Symbol();
  instance.transitions.add(id);
  return transitionsInside.run([...transitionsInside.getStore() ?? [], id], () => outsidePluginAction(run)).finally(() => instance.transitions.delete(id));
}

const available = () => ({ available: true as const });
let serial = 0;
type Handler = (...args: never[]) => unknown;
type Path = ReadonlyArray<string | number>;
const isPlain = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const at = (root: unknown, path: Path): unknown => path.reduce<unknown>((value, step) => (value as Record<string | number, unknown> | undefined)?.[step], root);

function loadsOnFirstUse(manifest: PluginManifest): boolean {
  return !manifest.ui.views?.length && !manifest.events?.subscribes?.length && !manifest.background?.jobs.length
    && !manifest.ports?.inputs.length && !manifest.action_scenes?.length && !manifest.databases?.partition
    && !manifest.sync && !manifest.overview_projection;
}

export interface HostPluginDefinition extends PluginDefinition {
  /** Only the Host opening a partition can register the Manifest in place of running the code. */
  startOnFirstUse?(context: PluginStartContext, failed?: Instance['firstLoadFailed']): Promise<PluginContribution>;
}

type PartitionCodeDefinition = HostPluginDefinition & Pick<import('./plugin-platform.js').PartitionPluginEntry, 'preparePartitionSync'>;

function extensionCodeDefinition(spec: ExtensionCodeSpec, ports: CodeDefinitionPorts): PartitionCodeDefinition {
  const { manifest, entry } = spec;
  const canDefer = loadsOnFirstUse(manifest);
  const about = { plugin_uuid: manifest.plugin_uuid, name: manifest.name };
  // One definition object per release: two releases of one plugin briefly running side by side (an upgrade) are two instances.
  const own = `${manifest.plugin_uuid}/${++serial}`;
  const keyOf = (projectId?: string) => `${own}/${projectId ?? 'home'}`;
  const instances = new Map<string, Instance>();
  /** What each running instance holds of the Agent declarations, withdrawn when it stops. */
  const held = new WeakMap<Instance, (() => void) | undefined>();
  let latest: PluginDefinition | undefined;
  const needsPassiveWorker = manifest.sync?.collections.some(c => needsOwnerProjection(c) && servesSyncCollection(c, "passive"));
  let passiveHost: ExtensionHost | undefined;
  const passiveKey = `${own}/partition-sync`;
  let passiveLoaded: PluginDefinition | undefined, passiveLoading: Promise<void> | undefined;

  // A worker under the key while the code is being started again is the new one, not the one `loaded` came from.
  const live = (instance: Instance) => !instance.stopped && !instance.restarting && !instance.retiring && !!instance.contribution && !!instance.host?.running(instance.key);

  function verifyEventTypes(loaded: PluginDefinition): void {
    if ((manifest.events?.publishes?.length ?? 0) > 0 || (loaded.event_types?.length ?? 0) > 0) {
      buildEventContract({ ...loaded, manifest });
    }
  }

  async function startLoaded(loaded: PluginDefinition, context: PluginStartContext) {
    // P2: wrap lazy start() / restart() in the plugin's own text context so dictionary reads never drop or cross-read another plugin.
    const started = await runWithPluginText(context, () => loaded.start(context));
    if (!manifest.sync || !manifest.databases?.partition) return started;
    return { ...started, syncProjections: activeSyncProjections({ manifest, syncProjection: loaded.syncProjection }, context, started) };
  }

  async function loadWorker(instance: Instance, onRevoked?: () => void): Promise<PluginDefinition> {
    await instance.retiring;
    if (instance.host || instance.ending) await endWorker(instance);
    if (instance.stopped) throw pluginStopped(manifest.plugin_uuid);
    instance.ending = undefined;
    instance.host = undefined;
    let revoked = false;
    const access = ports.localAccess?.(manifest, instance.context.project_id, () => {
      revoked = true;
      onRevoked?.();
      return endWorker(instance);
    });
    instance.releaseAccess = access?.release;
    const assertGranted = () => { if (revoked || instance.stopped) throw pluginStopped(manifest.plugin_uuid); };
    const activeHost = await ports.host(access?.policy);
    assertGranted();
    instance.host = activeHost;
    const forwarder = access?.policy.network && activeHost.forwarder;
    if (!forwarder) {
      if (access?.policy.network) {
        throw new ActionError('extension_host.runtime_unavailable', 'The network tier has no Host forwarder', { kind: 'unavailable', text_key: 'common.error.unavailable' });
      }
      return activeHost.load(instance.key, entry, about);
    }

    // Subscribe before awaiting issue: a withdrawal in this window must wait for the new credential to be taken back.
    const issued = forwarder.issue();
    let token: string | undefined, revoking: Promise<void> | undefined;
    const revoke = () => revoking ??= token === undefined
      ? issued.then(value => forwarder.revoke(value), () => {})
      : forwarder.revoke(token);
    instance.revokeNetwork = revoke;
    token = await issued;
    assertGranted();
    return activeHost.load(instance.key, entry, about, {
      proxy: forwarderProxyUrl(token, forwarder.port),
      // A crash has no caller to await it. A concurrent stop or permission change joins this same acknowledgement.
      onEnd: () => { void revoke().catch(() => {}); },
    });
  }

  function endWorker(instance: Instance): Promise<void> {
    return instance.ending ??= Promise.all([instance.revokeNetwork?.(), instance.host?.unload(instance.key)]).then(() => {
      if (latest === instance.loaded) latest = [...instances.values()].find(other => other !== instance && live(other))?.loaded;
      instance.loaded = undefined;
      instance.contribution = undefined;
      instance.releaseAccess?.();
      instance.releaseAccess = undefined;
      instance.revokeNetwork = undefined;
    });
  }

  /** An idle worker gets the same stop hook as a stopped one. Withdrawn access still ends it at once. */
  function retireWorker(instance: Instance): Promise<void> {
    return instance.retiring ??= inTransition(instance, () =>
      awaitPluginStopHook({ ...instance.loaded!, manifest }, instance.context, instance.context.project_id ? 'project' : 'home', 'host'))
      .catch((error: unknown) => {
        hostLog.warn('plugins', 'plugin_idle_stop_failed', error, { plugin_id: manifest.plugin_uuid, install_id: instance.context.install_id });
      })
      .then(() => endWorker(instance))
      .finally(() => { instance.retiring = undefined; });
  }

  function assertWorkerLive(instance: Instance): ExtensionHost {
    if (instance.stopped || !instance.host?.running(instance.key)) throw pluginStopped(manifest.plugin_uuid);
    return instance.host;
  }

  async function load(instance: Instance): Promise<void> {
    let accessRevoked = false;
    try {
      const loaded = await loadWorker(instance, () => { accessRevoked = true; });
      assertWorkerLive(instance);
      verifyEventTypes(loaded);
      // Holding the declarations can publish this worker's skills before start succeeds.
      instance.loaded = loaded;
      if (!held.has(instance)) {
        latest = loaded;
        held.set(instance, ports.hold?.(definition, instance.context.install_id));
      }
      const contribution = await startLoaded(loaded, instance.context);
      const host = assertWorkerLive(instance);
      // The Runtime validates a routed contribution itself. For a deferred start it only saw the declarations.
      if (instance.deferred) assertContributionMatchesManifest(manifest, contribution);
      if (canDefer) host.unloadWhenIdle(instance.key, () => retireWorker(instance));
      latest = loaded;
      instance.contribution = contribution;
      instance.firstLoadFailed = undefined;
    } catch (error) {
      const revokedByAccess = accessRevoked;
      await endWorker(instance);
      // A local_access withdrawal recycles only the elevated worker so the next call degrades to the remaining grants (C-09).
      if (!instance.stopped && !revokedByAccess) await instance.firstLoadFailed?.(error);
      throw error;
    }
  }

  function restarted(instance: Instance): Promise<void> {
    // `start` or `stop` cannot wait for an answer that waits for it to finish.
    if (transitionsInside.getStore()?.some(id => instance.transitions.has(id))) {
      return Promise.reject(new ActionError('actions.plugin_unavailable', 'Plugin cannot await its own action during start or stop', { text_key: 'common.error.unavailable' }));
    }
    return instance.restarting ??= inTransition(instance, () => load(instance)).finally(() => { instance.restarting = undefined; });
  }

  interface LazyLoadGuard {
    beforeLoad?(args: never[]): void;
    afterLoad?(args: never[]): void | Promise<void>;
  }

  function routeLoadGuard(instance: Instance, routeId: string): LazyLoadGuard {
    const routePermission = manifest.routes?.find(route => route.route_id === routeId)?.permission ?? null;
    const assertRouteAllowed = (args: never[]) => {
      const request = args[0] as PluginRouteRequest | undefined;
      const signal = request?.execution?.signal;
      if (signal?.aborted) {
        throw isCodedFailure(signal.reason) ? signal.reason : new ActionError('actions.cancelled', 'Request cancelled', { text_key: 'common.error.cancelled' });
      }
      request?.execution?.assert_authority_current?.();
      if (routePermission) {
        try {
          outsidePluginAction(() => instance.context.requireGrant(routePermission));
        } catch (error) {
          if (error instanceof ActionError && error.code === 'plugin.grant_denied') {
            throw new ActionError('actions.forbidden', 'Local action grant expired', { text_key: 'workbench.installed.error.permission-expired' });
          }
          throw error;
        }
      }
    };
    return {
      beforeLoad: assertRouteAllowed,
      afterLoad: async (args) => {
        assertRouteAllowed(args);
        const request = args[0] as PluginRouteRequest | undefined;
        await request?.execution?.beforeEffect?.();
        assertRouteAllowed(args);
      },
    };
  }

  /** Both first use and recovery resolve the handler on the worker that actually started. */
  function handler<T extends Handler>(instance: Instance, select: (contribution?: PluginContribution) => T | undefined, guard?: LazyLoadGuard): T {
    const invoke = (args: never[], options?: NonBlockingStubOptions) => {
      if (instance.stopped) throw pluginStopped(manifest.plugin_uuid);
      const current = () => {
        assertWorkerLive(instance);
        const fn = select(instance.contribution);
        if (typeof fn !== 'function') throw pluginStopped(manifest.plugin_uuid);
        const call = options && nonBlockingStub(fn);
        return call ? call(args, options) : fn(...args);
      };
      if (live(instance)) return current();
      const unloaded = select();
      if (unloaded) return unloaded(...args);
      const action = currentPluginAction();
      const caller = action && inPluginInstance(action, instance.context) ? action : undefined;
      caller?.signal?.throwIfAborted();
      guard?.beforeLoad?.(args);
      return restarted(instance).then(async () => {
        assertWorkerLive(instance);
        // Repeat admission with the loaded handler's availability, for each waiting caller.
        assertCapturedPluginActionCurrent(caller, instance.context);
        await guard?.afterLoad?.(args);
        assertWorkerLive(instance);
        return current();
      });
    };
    return attachNonBlockingCall((...args: never[]) => invoke(args), async (args, options) => invoke(args, options ?? {})) as T;
  }

  function declared(instance: Instance): PluginContribution {
    const sources: Record<string, PluginSource> = {};
    const accounts: NonNullable<PluginContribution['accounts']> = Object.fromEntries((manifest.connection_services ?? []).flatMap(service => {
      const id = service.service_id;
      return service.account_reader ? [[id, { identity: handler(instance, c => c?.accounts?.[id]?.identity) }]] : [];
    }));
    const searches: Record<string, WebSearchReader> = {};
    const documents: Record<string, DocumentReader> = {};
    const recent_mail: Record<string, RecentMailReader> = {};
    const site_readers: Record<string, SiteReader> = {};
    for (const { kind, integration_id: id } of manifest.integrations ?? []) {
      if (kind === 'source') sources[id] = handler(instance, c => c?.sources?.[id]);
      if (kind === 'document_import') documents[id] = { read: handler(instance, c => c?.documents?.[id]?.read) };
      if (kind === 'recent_mail') recent_mail[id] = { read: handler(instance, c => c?.recent_mail?.[id]?.read) };
      if (kind === 'site_reader') site_readers[id] = { read: handler(instance, c => c?.site_readers?.[id]?.read) };
      if (kind === 'web_search') searches[id] = { search: handler(instance, c => c?.web_search?.[id]?.search) };
    }
    return {
      actions: manifest.actions?.map(({ capability_id }) => {
        const action = (c?: PluginContribution) => c?.actions?.find(h => h.capability_id === capability_id);
        return {
          capability_id,
          availability: handler(instance, c => action(c)?.availability ?? available),
          handle: handler(instance, c => action(c)?.handle),
        };
      }),
      routes: manifest.routes?.map(({ route_id }) => ({
        route_id,
        handle: handler(instance, c => {
          const route = c?.routes?.find(r => r.route_id === route_id);
          return route?.chunked_json ? (request: PluginRouteRequest) => dispatchChunkedJsonRoute(route, request) : route?.handle;
        }, routeLoadGuard(instance, route_id)),
      })),
      ...(Object.keys(sources).length ? { sources } : {}),
      ...(Object.keys(accounts).length ? { accounts } : {}),
      ...(Object.keys(documents).length ? { documents } : {}),
      ...(Object.keys(recent_mail).length ? { recent_mail } : {}),
      ...(Object.keys(site_readers).length ? { site_readers } : {}),
      ...(Object.keys(searches).length ? { web_search: searches } : {}),
      ...(manifest.source_presentations?.length ? { presentSource: handler(instance, c => c?.presentSource) } : {}),
      state_machines: manifest.state_machines,
    };
  }

  /** Keep the full shape of contributions needed at startup, routing their calls through the same worker lookup. */
  function routed(instance: Instance, value: unknown, path: Path, seen: WeakMap<object, unknown>): unknown {
    if (typeof value === 'function') {
      const [group, index, ...rest] = path;
      if (group === 'actions' && typeof index === 'number') {
        const id = instance.contribution!.actions![index]!.capability_id;
        if (canDefer && rest[0] === 'availability') return handler(instance, c => c?.actions?.find(h => h.capability_id === id)?.availability ?? available);
        return handler(instance, c => at(c?.actions?.find(h => h.capability_id === id), rest) as Handler);
      }
      if (group === 'routes' && typeof index === 'number') {
        const id = instance.contribution!.routes![index]!.route_id;
        return handler(instance, c => at(c?.routes?.find(r => r.route_id === id), rest) as Handler, routeLoadGuard(instance, id));
      }
      return handler(instance, c => at(c, path) as Handler);
    }
    if (!value || typeof value !== 'object' || (!Array.isArray(value) && !isPlain(value))) return value;
    if (seen.has(value)) return seen.get(value);
    const copy: Record<string, unknown> | unknown[] = Array.isArray(value) ? [] : {};
    seen.set(value, copy);
    for (const [key, item] of Object.entries(value)) (copy as Record<string, unknown>)[key] = routed(instance, item, [...path, Array.isArray(value) ? Number(key) : key], seen);
    return copy;
  }

  // Pre-start event_types proxies allow `buildEventContract` to pass before the worker loads; `verifyEventTypes` rechecks the worker's
  // real validators on load. One definition can run in several projects, each with its own worker and lifetime.
  const declaredEventTypes: readonly PluginEventType[] | undefined = manifest.events?.publishes?.length
    ? manifest.events.publishes.map(declared => ({
        event_type_id: declared.event_type_id,
        type_version: declared.type_version,
        validate(payload: unknown, projectId?: string) {
          const instance = instances.get(keyOf(projectId));
          if (!instance || !live(instance)) throw pluginStopped(manifest.plugin_uuid);
          const validator = instance.loaded?.event_types?.find(item => item.event_type_id === declared.event_type_id && item.type_version === declared.type_version);
          if (!validator) throw pluginErrors.event_type_missing(`Missing validator for event ${declared.event_type_id}@${declared.type_version}`, { key: "common.error.invalid" });
          return validator.validate(payload);
        },
      }))
    : undefined;

  async function start(context: PluginStartContext, deferred: boolean, firstLoadFailed?: Instance['firstLoadFailed']): Promise<PluginContribution> {
    const key = keyOf(context.project_id);
    if (instances.has(key)) throw pluginErrors.state_invalid('Plugin instance already running', { key: 'workbench.installed.error.already-running' });
    const instance: Instance = { key: `${key}/${++serial}`, context, deferred, firstLoadFailed, transitions: new Set(), stopped: false };
    instances.set(key, instance);
    try {
      if (deferred) {
        // A restored installation must have a confined launch here before its actions can be offered.
        await ports.host();
        if (instance.stopped) throw pluginStopped(manifest.plugin_uuid);
        held.set(instance, ports.hold?.(definition, context.install_id));
        return declared(instance);
      }
      await load(instance);
      return routed(instance, instance.contribution, [], new WeakMap()) as PluginContribution;
    } catch (error) {
      if (instances.get(key) === instance) instances.delete(key);
      instance.stopped = true;
      await endWorker(instance);
      held.get(instance)?.();
      throw error;
    }
  }

  const definition: PartitionCodeDefinition = {
    manifest,
    execution: 'sandbox',
    ...(spec.packageDigest !== undefined ? { package_digest: spec.packageDigest } : {}),
    // Always the package's own files, never what its running code says: the code cannot change the instructions a person reads and edits.
    ...(spec.prompt_bodies !== undefined ? { prompt_bodies: spec.prompt_bodies } : {}),
    ...(spec.methods !== undefined ? { methods: spec.methods } : {}),
    // The supervisor retains this contract across restarts. A worker's validator expires when it stops.
    event_types: declaredEventTypes,
    // An idle worker can go away without withdrawing its package declarations.
    get agent_skills() { return canDefer ? spec.agent_skills : latest?.agent_skills ?? spec.agent_skills; },

    async preparePartitionSync() {
      if (!needsPassiveWorker || (passiveLoaded && passiveHost?.running(passiveKey))) return;
      if (passiveLoading) return passiveLoading;
      // The Home's current host, never a cached one: a host stopped with its Home does not start again (a reopened Home has a new one).
      const loading = Promise.resolve(ports.host()).then(async host => {
        if (passiveLoading !== loading) throw pluginStopped(manifest.plugin_uuid);
        passiveHost = host;
        const loaded = await host.load(passiveKey, entry, about, { passive: true });
        if (passiveLoading !== loading) throw pluginStopped(manifest.plugin_uuid);
        passiveLoaded = loaded;
      }).finally(() => { if (passiveLoading === loading) passiveLoading = undefined; });
      passiveLoading = loading;
      return loading;
    },
    ...(needsPassiveWorker ? {
      syncProjection(id, context) {
        if (!passiveLoaded?.syncProjection || !passiveHost?.running(passiveKey)) throw pluginStopped(manifest.plugin_uuid);
        return passiveLoaded.syncProjection(id, context);
      },
    } : {}),

    ...(spec.hasHealth ? {
      async health(context: PluginStartContext) {
        const instance = instances.get(keyOf(context.project_id));
        if (!instance || instance.stopped) throw pluginStopped(manifest.plugin_uuid);
        if (!live(instance)) await restarted(instance);
        assertWorkerLive(instance);
        if (!instance.loaded?.health) return { ok: true, message: 'ok' };
        return instance.loaded.health(context);
      },
    } : {}),

    start: context => start(context, false),
    ...(canDefer ? { startOnFirstUse: (context: PluginStartContext, failed?: Instance['firstLoadFailed']) => start(context, true, failed) } : {}),

    async stop(context) {
      const key = keyOf(context.project_id);
      const instance = instances.get(key);
      if (!instance) return;
      instances.delete(key);
      const running = live(instance);
      instance.stopped = true;
      try { if (running) await awaitPluginStopHook({ ...instance.loaded!, manifest }, context, context.project_id ? 'project' : 'home', 'host'); }
      catch (error) {
        if (!instance.ending || !(error instanceof ActionError) || error.code !== 'extension_host.plugin_stopped') throw error;
      }
      finally {
        await instance.retiring;
        await endWorker(instance);
        if (instances.size === 0) {
          // Cancel only this discovery: a closed partition can still request its own projection later.
          passiveLoading = undefined;
          passiveLoaded = undefined;
          if (passiveHost?.running(passiveKey)) await passiveHost.unload(passiveKey);
        }
        held.get(instance)?.();
        held.delete(instance);
      }
    },
  };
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

/**
 * A shipped built-in plugin definition executed inside the exact same confined `ExtensionHost` process as installed packages (113-5 ②,
 * SLIM-07 / C-10). Its bundle and static pre-start metadata live in `BUILTIN_PLUGINS_DIRECTORY/<plugin_uuid>/`.
 */
export function builtinCodeDefinition(manifest: PluginManifest, ports: CodeDefinitionPorts, builtinsDirectory = BUILTIN_PLUGINS_DIRECTORY): PartitionCodeDefinition {
  const directory = join(builtinsDirectory, manifest.plugin_uuid);
  const meta = JSON.parse(readFileSync(join(directory, 'meta.json'), 'utf8')) as BuiltinCodeMeta;
  if (meta.plugin_uuid !== manifest.plugin_uuid) {
    throw pluginErrors.declaration_invalid(`Bundled plugin metadata mismatch for ${manifest.plugin_uuid}`, { key: "common.error.invalid" });
  }
  return extensionCodeDefinition({
    manifest,
    entry: join(directory, 'index.mjs'),
    ...(meta.prompt_bodies !== undefined ? { prompt_bodies: meta.prompt_bodies } : {}),
    ...(meta.agent_skills !== undefined ? { agent_skills: meta.agent_skills } : {}),
    ...(meta.methods !== undefined ? { methods: meta.methods } : {}),
    hasHealth: meta.has_health,
  }, ports);
}

/** What a project's installed plugins build their definitions from (code packages and content packs). */
export interface InstalledDefinitionPorts {
  /** Hold verified Agent declarations while an instance runs. */
  holdAgentDefinitions?(definition: PluginDefinition, installId: string): (() => void) | undefined;
  /** The Home's ExtensionHost, where every code package runs alongside shipped built-ins. */
  extensionHost?(localAccess?: LocalAccessPolicy): Promise<ExtensionHost>;
  /** Resolve approved `local_access` (`local:files` / `local:network`) from `UnifiedPermissionService` for the active partition (or Home). */
  localAccess?: CodeDefinitionPorts['localAccess'];
}

/** The words of each definition built from a stored package, keyed by the definition the Runtime holds. */
const installedAssets = new WeakMap<PluginDefinition, Pick<InstalledRelease['packaged'], 'localePacks' | 'iconDataUris'>>();

/** The words a stored package ships, for its pages and its Manifest's texts; none for any other definition. */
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
        if (!release.packaged.code) throw new Error('Expected a code or content package');
        if (!ports.extensionHost) throw new Error('No extension host attached');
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
function contentPackageDefinition(release: InstalledRelease, hold: InstalledDefinitionPorts['holdAgentDefinitions']): PluginDefinition {
  const held = new Map<string, (() => void) | undefined>();
  const keyOf = (context: PluginStartContext) => `${context.install_id}/${context.project_id ?? 'home'}`;
  const definition: PluginDefinition = {
    manifest: release.packaged.manifest,
    execution: 'sandbox',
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

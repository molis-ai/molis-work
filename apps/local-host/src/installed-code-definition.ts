import { activeSyncProjections, needsOwnerProjection, servesSyncCollection } from "./declared-plugin-sync.js";
/**
 * The definition of an installed code package (`PLUGIN_PACKAGE_FILES`): what Plugin Runtime holds for it, while its code runs in the
 * Home's ExtensionHost (`extension-host/`). Everything the Runtime reads before the plugin starts comes from the package (its
 * Manifest, its methods' and roles' bodies); the plugin's code is loaded when an instance starts, one worker per running instance, so
 * stopping an instance in one partition drops everything the Host handed it there (C-09).
 *
 * A worker that ended without being stopped (it kept the Host waiting too long, or crashed) is started again on the next use of the
 * instance: the call that finds it gone loads the code again, starts it with the context it was started with, and runs on the new
 * worker. A call that was running when the worker ended is not repeated: it failed, and said why. An instance being stopped, or stopped,
 * is never started again that way: a load that finishes after the stop began ends its worker and fails.
 *
 * Ordinary stopping runs the plugin's stop hook (BL-367). A local-access withdrawal ends the worker as soon as UPS reports the commit
 * and can interrupt an ongoing stop hook. Any later load uses the remaining grants (C-09).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import type { InstructionPrompt } from '@molis-ai/molis-work-contracts/platform/model-prompts';
import {
  declaresOnly,
  PLUGIN_PACKAGE_FILES, pluginErrors,
  type PluginContribution, type PluginDefinition, type PluginEventType, type PluginManifest, type PluginStartContext,
} from '@molis-ai/molis-work-contracts/platform/plugin';
import type { AgentPromptText, AgentSkillDefinition, PluginMethodDefinition } from '@molis-ai/molis-work-contracts/platform/plugin-agent';
import { buildEventContract, definitionOrigin, type PluginLocaleReader } from '@molis-ai/molis-work-plugin-runtime';
import { attachNonBlockingCall } from '@molis-ai/molis-work-kernel';
import { pluginStopped, type ExtensionHost } from './extension-host/extension-host.js';
import { nonBlockingStub } from './extension-host/peer.js';
import { BUILTIN_PLUGINS_DIRECTORY, type LocalAccessPolicy } from './extension-host/launch.js';
import { forwarderProxyUrl } from './extension-host/network-forwarder.js';
import { packageAgentBodies } from './installed-agent-bodies.js';
import type { InstalledRelease } from './installed-release.js';
import type { InstalledLocalAccess } from './installed-local-access.js';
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
  readonly agent_prompts?: readonly AgentPromptText[];
  readonly agent_prompt_names?: Readonly<Record<string, { title: string; purpose: string }>>;
  readonly agent_skills?: readonly AgentSkillDefinition[];
  readonly instructions?: readonly InstructionPrompt[];
  readonly methods?: readonly PluginMethodDefinition[];
}

interface ExtensionCodeSpec {
  readonly manifest: PluginManifest;
  readonly entry: string;
  readonly packageDigest?: string;
  readonly agent_prompts?: readonly AgentPromptText[];
  readonly agent_prompt_names?: Readonly<Record<string, { title: string; purpose: string }>>;
  readonly agent_skills?: readonly AgentSkillDefinition[];
  readonly instructions?: readonly InstructionPrompt[];
  readonly methods?: readonly PluginMethodDefinition[];
  readonly hasHealth?: boolean;
  readonly passive?: boolean;
}

interface Instance {
  readonly key: string;
  readonly context: PluginStartContext;
  /** Counts the loads of this instance's code: a function from an earlier load finds its counterpart in the current one. */
  generation: number;
  host?: ExtensionHost;
  loaded?: PluginDefinition;
  contribution?: PluginContribution;
  restarting?: Promise<void>;
  releaseAccess?: () => void;
  revokeNetwork?: () => Promise<void>;
  ending?: Promise<void>;
  stopped: boolean;
}

let serial = 0;
type Path = ReadonlyArray<string | number>;
const isPlain = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const at = (root: unknown, path: Path): unknown => path.reduce<unknown>((value, step) => (value as Record<string | number, unknown> | undefined)?.[step], root);

type PartitionCodeDefinition = PluginDefinition & Pick<import('./plugin-platform.js').PartitionPluginEntry, 'preparePartitionSync'>;

function extensionCodeDefinition(spec: ExtensionCodeSpec, ports: CodeDefinitionPorts): PartitionCodeDefinition {
  const { manifest, entry } = spec;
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
  const live = (instance: Instance) => !instance.stopped && !instance.restarting && !!instance.loaded && !!instance.host?.running(instance.key);

  function verifyEventTypes(loaded: PluginDefinition): void {
    if ((manifest.events?.publishes?.length ?? 0) > 0 || (loaded.event_types?.length ?? 0) > 0) {
      buildEventContract({ ...loaded, manifest });
    }
  }

  async function startLoaded(loaded: PluginDefinition, context: PluginStartContext) {
    const started = await loaded.start(context);
    if (!manifest.sync || !manifest.databases?.partition) return started;
    return { ...started, syncProjections: activeSyncProjections({ manifest, syncProjection: loaded.syncProjection }, context, started) };
  }

  async function loadWorker(instance: Instance): Promise<PluginDefinition> {
    if (instance.host || instance.ending) await endWorker(instance);
    if (instance.stopped) throw pluginStopped(manifest.plugin_uuid);
    instance.ending = undefined;
    instance.host = undefined;
    let revoked = false;
    const access = ports.localAccess?.(manifest, instance.context.project_id, () => {
      revoked = true;
      return endWorker(instance);
    });
    instance.releaseAccess = access?.release;
    const assertGranted = () => { if (revoked || instance.stopped) throw pluginStopped(manifest.plugin_uuid); };
    const activeHost = await ports.host(access?.policy);
    assertGranted();
    instance.host = activeHost;
    const options = spec.passive ? { passive: true } : undefined;
    const forwarder = access?.policy.network && activeHost.forwarder;
    if (!forwarder) {
      if (access?.policy.network) {
        throw new ActionError('extension_host.runtime_unavailable', 'The network tier has no Host forwarder', { kind: 'unavailable' });
      }
      return activeHost.load(instance.key, entry, about, options);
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
      ...options, proxy: forwarderProxyUrl(token, forwarder.port),
      // A crash has no caller to await it. A concurrent stop or permission change joins this same acknowledgement.
      onEnd: () => { void revoke().catch(() => {}); },
    });
  }

  function endWorker(instance: Instance): Promise<void> {
    return instance.ending ??= Promise.all([instance.revokeNetwork?.(), instance.host?.unload(instance.key)]).then(() => {
      instance.releaseAccess?.();
      instance.releaseAccess = undefined;
      instance.revokeNetwork = undefined;
    });
  }

  function assertWorkerLive(instance: Instance): void {
    if (instance.stopped || !instance.host?.running(instance.key)) throw pluginStopped(manifest.plugin_uuid);
  }

  async function load(instance: Instance): Promise<void> {
    try {
      const loaded = await loadWorker(instance);
      assertWorkerLive(instance);
      verifyEventTypes(loaded);
      const contribution = await startLoaded(loaded, instance.context);
      assertWorkerLive(instance);
      instance.generation += 1;
      instance.loaded = latest = loaded;
      instance.contribution = contribution;
    } catch (error) {
      await endWorker(instance);
      throw error;
    }
  }

  function restarted(instance: Instance): Promise<void> {
    return instance.restarting ??= load(instance).finally(() => { instance.restarting = undefined; });
  }

  /** The contribution as the Runtime holds it: each function reaches the instance's current worker, starting it again when it is gone. */
  function routed(instance: Instance, value: unknown, path: Path, seen: WeakMap<object, unknown>): unknown {
    if (typeof value === 'function') {
      const generation = instance.generation;
      const invoke = (...args: unknown[]) => {
        if (instance.stopped) throw pluginStopped(manifest.plugin_uuid);
        if (live(instance)) return (instance.generation === generation ? value as (...a: unknown[]) => unknown : current(instance, path))(...args);
        return restarted(instance).then(() => current(instance, path)(...args));
      };
      return attachNonBlockingCall(invoke, async (args, options) => {
        if (instance.stopped) throw pluginStopped(manifest.plugin_uuid);
        if (!live(instance)) await restarted(instance);
        if (instance.stopped) throw pluginStopped(manifest.plugin_uuid);
        const target = instance.generation === generation ? value as (...a: unknown[]) => unknown : current(instance, path);
        const call = nonBlockingStub(target);
        return call ? await call(args, options) : await target(...args);
      });
    }
    if (!value || typeof value !== 'object' || (!Array.isArray(value) && !isPlain(value))) return value;
    if (seen.has(value)) return seen.get(value);
    const copy: Record<string, unknown> | unknown[] = Array.isArray(value) ? [] : {};
    seen.set(value, copy);
    for (const [key, item] of Object.entries(value)) (copy as Record<string, unknown>)[key] = routed(instance, item, [...path, Array.isArray(value) ? Number(key) : key], seen);
    return copy;
  }

  function current(instance: Instance, path: Path): (...args: unknown[]) => unknown {
    const fn = at(instance.contribution, path);
    // The code started again gave no function where it gave one before: the plugin changed what it contributes, and this call has nowhere to go.
    if (typeof fn !== 'function') throw pluginStopped(manifest.plugin_uuid);
    return fn as (...args: unknown[]) => unknown;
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
          if (!validator) throw pluginErrors.event_type_missing(`发布事件 ${declared.event_type_id}@${declared.type_version} 没有对应的类型校验器`);
          return validator.validate(payload);
        },
      }))
    : undefined;

  const definition: PartitionCodeDefinition = {
    manifest,
    execution: 'sandbox',
    ...(spec.packageDigest !== undefined ? { package_digest: spec.packageDigest } : {}),
    ...(spec.agent_prompts !== undefined ? { agent_prompts: spec.agent_prompts } : {}),
    ...(spec.agent_prompt_names !== undefined ? { agent_prompt_names: spec.agent_prompt_names } : {}),
    ...(spec.methods !== undefined ? { methods: spec.methods } : {}),
    // The supervisor retains this contract across restarts. A worker's validator expires when it stops.
    event_types: declaredEventTypes,
    // Static metadata (when shipped) is visible before `start()`; live code overrides after load.
    get instructions() { return latest?.instructions ?? spec.instructions; },
    get agent_skills() { return latest?.agent_skills ?? spec.agent_skills; },

    async preparePartitionSync() {
      if (!needsPassiveWorker || (passiveLoaded && passiveHost?.running(passiveKey))) return;
      passiveLoading ??= (async () => {
        passiveHost ??= await ports.host();
        if (passiveLoaded && passiveHost.running(passiveKey)) return;
        passiveLoaded = await passiveHost.load(passiveKey, entry, about, { passive: true });
      })().finally(() => { passiveLoading = undefined; });
      return passiveLoading;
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
        if (!instance.loaded?.health) return { ok: true, message: 'ok' };
        return instance.loaded.health(context);
      },
    } : {}),

    async start(context) {
      const key = keyOf(context.project_id);
      if (instances.has(key)) throw pluginErrors.state_invalid('这个插件在这里已经在运行');
      const instance: Instance = { key: `${key}/${++serial}`, context, generation: 0, stopped: false };
      instances.set(key, instance);
      let withdraw: (() => void) | undefined;
      try {
        // The code is loaded before the Agent declarations are held: what it declares is what is held.
        const loaded = await loadWorker(instance);
        assertWorkerLive(instance);
        verifyEventTypes(loaded);
        latest = loaded;
        withdraw = ports.hold?.(definition, context.install_id);
        const contribution = await startLoaded(loaded, context);
        assertWorkerLive(instance);
        Object.assign(instance, { loaded, contribution, generation: 1 });
        held.set(instance, withdraw);
        return routed(instance, contribution, [], new WeakMap()) as PluginContribution;
      } catch (error) {
        if (instances.get(key) === instance) instances.delete(key);
        instance.stopped = true;
        await endWorker(instance);
        withdraw?.();
        throw error;
      }
    },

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
        await endWorker(instance);
        if (instances.size === 0 && passiveHost?.running(passiveKey)) {
          const unloaded = passiveHost.unload(passiveKey);
          passiveLoaded = undefined;
          await unloaded;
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
  return extensionCodeDefinition({
    manifest: release.packaged.manifest,
    entry: join(release.directory, PLUGIN_PACKAGE_FILES.entry),
    packageDigest: release.digest,
    ...bodies,
  }, ports);
}

/**
 * A shipped built-in plugin definition executed inside the exact same confined `ExtensionHost` process as installed packages (113-5 ②,
 * SLIM-07 / C-10). Its bundle and static pre-start metadata live in `BUILTIN_PLUGINS_DIRECTORY/<plugin_uuid>/`.
 */
export function builtinCodeDefinition(manifest: PluginManifest, ports: CodeDefinitionPorts, builtinsDirectory = BUILTIN_PLUGINS_DIRECTORY): PartitionCodeDefinition {
  const directory = join(builtinsDirectory, manifest.plugin_uuid);
  const meta = JSON.parse(readFileSync(join(directory, 'meta.json'), 'utf8')) as BuiltinCodeMeta;
  if (meta.plugin_uuid !== manifest.plugin_uuid) {
    throw pluginErrors.declaration_invalid(`内置插件包 ${manifest.plugin_uuid} 元数据不匹配`);
  }
  return extensionCodeDefinition({
    manifest,
    entry: join(directory, 'index.mjs'),
    ...(meta.agent_prompts !== undefined ? { agent_prompts: meta.agent_prompts } : {}),
    ...(meta.agent_prompt_names !== undefined ? { agent_prompt_names: meta.agent_prompt_names } : {}),
    ...(meta.agent_skills !== undefined ? { agent_skills: meta.agent_skills } : {}),
    ...(meta.instructions !== undefined ? { instructions: meta.instructions } : {}),
    ...(meta.methods !== undefined ? { methods: meta.methods } : {}),
    hasHealth: meta.has_health,
  }, ports);
}

/**
 * A shipped integration definition executed inside the exact same confined `ExtensionHost` process as installed integration
 * packages (Wave B2, SLIM-07 / C-02 / C-04 / C-10).
 */
export function integrationCodeDefinition(manifest: PluginManifest, entry: string, ports: CodeDefinitionPorts): PluginDefinition {
  return extensionCodeDefinition({ manifest, entry, passive: true }, ports);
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
const installedWords = new WeakMap<PluginDefinition, PluginLocaleReader | null>();

/** The words a stored package ships, for its pages and its Manifest's texts; none for any other definition. */
export const installedLocalePacks = (definition: PluginDefinition): PluginLocaleReader | null =>
  installedWords.get(definitionOrigin(definition)) ?? null;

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
        if (!release.packaged.code) throw new Error('只运行代码包或内容包格式的插件');
        if (!ports.extensionHost) throw new Error('这个宿主没有接上插件进程');
        value = codePackageDefinition(release, { host: ports.extensionHost, ...(ports.localAccess ? { localAccess: ports.localAccess } : {}), hold: ports.holdAgentDefinitions });
      }
      installedWords.set(value, release.packaged.localePacks ?? null);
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

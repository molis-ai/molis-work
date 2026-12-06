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
 * Stopping an instance waits for the plugin's own stop hook as long as the Host waits for any plugin's (`PLUGIN_STOP_HOOK_MS`, BL-367),
 * then ends its worker whatever the hook did: a hook that hangs holds up no stop, uninstall or upgrade.
 */
import { join } from 'node:path';
import { PLUGIN_PACKAGE_FILES, pluginErrors, type PluginContribution, type PluginDefinition, type PluginStartContext } from '@molis-ai/molis-work-contracts/platform/plugin';
import { pluginStopped, type ExtensionHost } from './extension-host/extension-host.js';
import { packageAgentBodies } from './installed-agent-bodies.js';
import type { InstalledRelease } from './installed-release.js';
import { awaitPluginStopHook } from './plugin-stop-hook.js';

export interface CodeDefinitionPorts {
  /** The Home's ExtensionHost. */
  host(): Promise<ExtensionHost>;
  /** Hold the definition's Agent declarations while an instance runs; the returned function withdraws them. */
  hold?(definition: PluginDefinition, installId: string): (() => void) | undefined;
}

interface Instance {
  readonly key: string;
  readonly context: PluginStartContext;
  /** Counts the loads of this instance's code: a function from an earlier load finds its counterpart in the current one. */
  generation: number;
  loaded?: PluginDefinition;
  contribution?: PluginContribution;
  restarting?: Promise<void>;
  stopped: boolean;
}

let serial = 0;
type Path = ReadonlyArray<string | number>;
const isPlain = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const at = (root: unknown, path: Path): unknown => path.reduce<unknown>((value, step) => (value as Record<string | number, unknown> | undefined)?.[step], root);

export function codePackageDefinition(release: InstalledRelease, ports: CodeDefinitionPorts): PluginDefinition {
  const packaged = release.packaged, manifest = packaged.manifest, entry = join(release.directory, PLUGIN_PACKAGE_FILES.entry);
  const about = { plugin_uuid: manifest.plugin_uuid, name: manifest.name };
  // One definition object per release: two releases of one plugin briefly running side by side (an upgrade) are two instances.
  const own = `${manifest.plugin_uuid}/${++serial}`;
  const keyOf = (context: Pick<PluginStartContext, 'project_id'>) => `${own}/${context.project_id ?? 'home'}`;
  const instances = new Map<string, Instance>();
  /** What each running instance holds of the Agent declarations, withdrawn when it stops. */
  const held = new WeakMap<Instance, (() => void) | undefined>();
  let host: ExtensionHost | undefined, latest: PluginDefinition | undefined;

  // A worker under the key while the code is being started again is the new one, not the one `loaded` came from.
  const live = (instance: Instance) => !instance.stopped && !instance.restarting && !!instance.loaded && !!host?.running(instance.key);

  async function load(instance: Instance): Promise<void> {
    if (instance.stopped) throw pluginStopped(manifest.plugin_uuid);
    host ??= await ports.host();
    const loaded = await host.load(instance.key, entry, about);
    try {
      const contribution = await loaded.start(instance.context);
      // Stopped while its code was starting again: the worker it started is not kept.
      if (instance.stopped) throw pluginStopped(manifest.plugin_uuid);
      instance.generation += 1;
      instance.loaded = latest = loaded;
      instance.contribution = contribution;
    } catch (error) {
      // The worker under this key is this load's, unless the instance was stopped and started anew: that worker is the new instance's.
      if ((instances.get(instance.key) ?? instance) === instance && host.running(instance.key)) host.unload(instance.key);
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
      return (...args: unknown[]) => {
        if (instance.stopped) throw pluginStopped(manifest.plugin_uuid);
        if (live(instance)) return (instance.generation === generation ? value as (...a: unknown[]) => unknown : current(instance, path))(...args);
        return restarted(instance).then(() => current(instance, path)(...args));
      };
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

  const bodies = packageAgentBodies(release);
  const definition: PluginDefinition = {
    manifest,
    execution: 'sandbox',
    package_digest: release.digest,
    ...bodies,
    // What the code declares besides its contribution is read from the code last loaded: the Runtime reads it once the instance started.
    get event_types() { return latest?.event_types; },
    get instructions() { return latest?.instructions; },
    get agent_skills() { return latest?.agent_skills; },

    async start(context) {
      const key = keyOf(context);
      if (instances.has(key)) throw pluginErrors.state_invalid('这个插件在这里已经在运行');
      const instance: Instance = { key, context, generation: 0, stopped: false };
      instances.set(key, instance);
      let withdraw: (() => void) | undefined;
      try {
        host ??= await ports.host();
        // Stopped while the Host was being reached: no worker was loaded for it yet, and none is.
        if (instance.stopped) throw pluginStopped(manifest.plugin_uuid);
        // The code is loaded before the Agent declarations are held: what it declares is what is held.
        const loaded = await host.load(key, entry, about);
        if (instance.stopped) throw pluginStopped(manifest.plugin_uuid);
        latest = loaded;
        withdraw = ports.hold?.(definition, context.install_id);
        const contribution = await loaded.start(context);
        if (instance.stopped) throw pluginStopped(manifest.plugin_uuid);
        Object.assign(instance, { loaded, contribution, generation: 1 });
        held.set(instance, withdraw);
        return routed(instance, contribution, [], new WeakMap()) as PluginContribution;
      } catch (error) {
        // A stop that came first already let go of the key; a start after it may hold the key now, and its worker is not this one's.
        if (instances.get(key) !== instance && instances.has(key)) {
          instance.stopped = true;
          withdraw?.();
          throw error;
        }
        instances.delete(key);
        instance.stopped = true;
        if (host?.running(key)) host.unload(key);
        withdraw?.();
        throw error;
      }
    },

    async stop(context) {
      const instance = instances.get(keyOf(context));
      if (!instance) return;
      instances.delete(instance.key);
      const running = live(instance);
      instance.stopped = true;
      // The worker's own stop hook, waited for as an in-process one is; the worker ends after it, or once the Host stops waiting.
      try { if (running) await awaitPluginStopHook({ ...instance.loaded!, manifest }, context, context.project_id ? 'project' : 'home', 'host'); }
      finally {
        if (host?.running(instance.key)) host.unload(instance.key);
        held.get(instance)?.();
        held.delete(instance);
      }
    },

    ...(manifest.upgrade_compatibility?.migratable_from_versions?.length ? {
      /** A declared upgrade's check runs in a worker of its own, started for it and ended after it. */
      async validateUpgrade(input: Parameters<NonNullable<PluginDefinition['validateUpgrade']>>[0]) {
        host ??= await ports.host();
        const key = `${own}/upgrade/${++serial}`;
        try {
          const loaded = await host.load(key, entry, about);
          if (!loaded.validateUpgrade) throw pluginErrors.declaration_invalid('插件声明了可迁移的旧版本，但代码没有 validateUpgrade');
          await loaded.validateUpgrade(input);
        } finally { if (host.running(key)) host.unload(key); }
      },
    } : {}),
  };
  return definition;
}

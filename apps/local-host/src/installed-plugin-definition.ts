import type { PluginDefinition, PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { SandboxEffects, SandboxIdentity } from '@molis-ai/molis-work-contracts/platform/plugin-sandbox';
import type { SandboxServices, SandboxServiceContext } from '@molis-ai/molis-work-plugin-sandbox';
import { sandboxedPluginDefinition } from './installed-plugin-sandbox-definition.js';
import { codePackageDefinition } from './installed-code-definition.js';
import type { ExtensionHost } from './extension-host/extension-host.js';
import type { CatalogCapability } from './installed-plugin-catalog.js';
import type { InstalledRelease } from './installed-release.js';
import { covered } from './installed-plugin-lifecycle.js';
import { rememberInstalledActionSource } from './installed-action-registration.js';
import { projectInstalledPermissions } from './installed-permission-projection.js';
import { lastUsedLocale } from './ui-locale-memory.js';

/** What a project's installed plugins and the Home's both build their sandboxed definitions from (BL-628). */
export interface InstalledDefinitionPorts {
  /** The already selected Home, not a value supplied by the package. */
  readonly home: string;
  catalog(): Promise<CatalogCapability[]>;
  callCatalog?(context: SandboxServiceContext): Promise<CatalogCapability[]>;
  capabilityFor(live: (identity: Readonly<SandboxIdentity>) => boolean): NonNullable<SandboxServices['capability']>;
  network: NonNullable<SandboxServices['network']>;
  /** Throws when the installation this identity names is no longer the running one. */
  assertInstalled(identity: Readonly<SandboxIdentity>): void;
  grantedCapabilities(identity: Readonly<SandboxIdentity>): readonly string[];
  /** A project package's executor has no Home services; hold only its verified Agent declarations while this definition runs. */
  holdAgentDefinitions?(definition: PluginDefinition, installId: string): (() => void) | undefined;
  /** The Home's ExtensionHost, where every code package's code runs. */
  extensionHost?(): Promise<ExtensionHost>;
  /** An integration package's definition (BL-530): only the Home's instance runs them, so only the Home gives this. */
  integration?(release: InstalledRelease, approved: SandboxEffects, assertLive: (identity: Readonly<SandboxIdentity>) => void): PluginDefinition;
}

const keyOf = (release: InstalledRelease) => JSON.stringify([release.pluginId, release.buildId, release.version, release.packaged?.manifest.version ?? null]);

/**
 * The sandboxed definition of each release, built once: Plugin Runtime keeps the implementation of a release across version switches, so
 * the return after a failed upgrade must hand it the same object. Every Host call the sandbox makes first checks that its installation is still the running one.
 */
export function installedDefinitions(ports: InstalledDefinitionPorts) {
  const definitions = new Map<string, { pluginId: string; value: PluginDefinition }>();
  return {
    definition(release: InstalledRelease, approved: SandboxEffects): PluginDefinition {
      // An installation runs what a signed package holds and nothing else (PG-083): a release that is not from one is not started.
      if (!release.packaged) throw new Error('只运行从签名的安装包装进来的插件');
      if (!covered(release.permissions, approved)) throw new Error('此版本的安装批准不足，请重新确认权限');
      const prior = definitions.get(keyOf(release));
      if (prior) return prior.value;
      if (release.packaged.code) {
        if (!ports.extensionHost) throw new Error('这个宿主没有接上插件进程');
        const value = codePackageDefinition(release, { host: ports.extensionHost, hold: ports.holdAgentDefinitions });
        rememberInstalledActionSource(value, release, ports.grantedCapabilities); projectInstalledPermissions(value, release);
        definitions.set(keyOf(release), { pluginId: release.pluginId, value });
        return value;
      }
      if (release.packaged.manifest.kind === 'integration') {
        if (!ports.integration) throw new Error('这个宿主没有接上集成包的运行');
        const value = ports.integration(release, release.permissions, ports.assertInstalled);
        rememberInstalledActionSource(value, release);
        definitions.set(keyOf(release), { pluginId: release.pluginId, value });
        return value;
      }
      const capability = ports.capabilityFor(() => true);
      const guard = <Context extends { identity: Readonly<SandboxIdentity>; signal: AbortSignal; beforeEffect?(): Promise<void> | void }>(context: Context): Context & { beforeEffect(): Promise<void> } => ({ ...context, beforeEffect: async () => {
        await context.beforeEffect?.(); context.signal.throwIfAborted(); ports.assertInstalled(context.identity);
      } });
      const sandbox = sandboxedPluginDefinition(release, release.permissions, release.packaged.manifest, {
        capabilities: ports.callCatalog ?? ports.catalog, assertLive: ports.assertInstalled, grantedCapabilities: ports.grantedCapabilities,
        backgroundLocale: () => lastUsedLocale(ports.home),
        capability: { async call(context, id, input) { const guarded = guard(context); await guarded.beforeEffect(); return capability.call(guarded, id, input); } },
        network: { async request(context, input, authorization) { const guarded = guard(context); await guarded.beforeEffect(); return ports.network.request(guarded, input, authorization); } },
      });
      let withdraw: (() => void) | undefined;
      const value: PluginDefinition = ports.holdAgentDefinitions ? { ...sandbox,
        async start(context) {
          const held = ports.holdAgentDefinitions!(value, context.install_id); withdraw = held;
          try { return await sandbox.start(context); }
          catch (error) { if (withdraw === held) withdraw = undefined; held?.(); throw error; }
        },
        async stop(context) {
          const held = withdraw; withdraw = undefined;
          try { await sandbox.stop?.(context); } finally { held?.(); }
        },
      } : sandbox;
      // The wrapper is what the Runtime holds, so it carries the same release's action source and switches (BL-701).
      if (value !== sandbox) { rememberInstalledActionSource(value, release, ports.grantedCapabilities); projectInstalledPermissions(value, release); }
      definitions.set(keyOf(release), { pluginId: release.pluginId, value });
      return value;
    },
    /** The Manifest a release was started with, for the declaration its capability calls run under (S-15). */
    manifestOf(release: InstalledRelease): PluginManifest | undefined { return definitions.get(keyOf(release))?.value.manifest; },
    /** An uninstalled plugin's code is not kept. */
    forget(pluginId: string): void { for (const [key, entry] of definitions) if (entry.pluginId === pluginId) definitions.delete(key); },
  };
}

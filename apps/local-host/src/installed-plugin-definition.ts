import type { PluginDefinition, PluginManifest } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { SandboxIdentity } from '@molis-ai/molis-work-contracts/platform/plugin-sandbox';
import { codePackageDefinition } from './installed-code-definition.js';
import type { ExtensionHost } from './extension-host/extension-host.js';
import type { InstalledRelease } from './installed-release.js';
import { covered } from './installed-plugin-lifecycle.js';
import { rememberInstalledActionSource } from './installed-action-registration.js';
import { projectInstalledPermissions } from './installed-permission-projection.js';

/** What a project's installed plugins and the Home's both build their definitions from. */
export interface InstalledDefinitionPorts {
  grantedCapabilities(identity: Readonly<SandboxIdentity>): readonly string[];
  /** A project package's executor has no Home services; hold only its verified Agent declarations while this definition runs. */
  holdAgentDefinitions?(definition: PluginDefinition, installId: string): (() => void) | undefined;
  /** The Home's ExtensionHost, where every code package's code runs. */
  extensionHost?(): Promise<ExtensionHost>;
}

const keyOf = (release: InstalledRelease) => JSON.stringify([release.pluginId, release.buildId, release.version, release.packaged?.manifest.version ?? null]);

/**
 * The definition of each release, built once: Plugin Runtime keeps the implementation of a release across version switches, so the return
 * after a failed upgrade must hand it the same object.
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
      // Every installed plugin is a code package (manifest.json + index.mjs): its code runs in the Home's ExtensionHost.
      if (!release.packaged.code) throw new Error('只运行代码包格式的插件');
      if (!ports.extensionHost) throw new Error('这个宿主没有接上插件进程');
      const value = codePackageDefinition(release, { host: ports.extensionHost, hold: ports.holdAgentDefinitions });
      rememberInstalledActionSource(value, release, ports.grantedCapabilities); projectInstalledPermissions(value, release);
      definitions.set(keyOf(release), { pluginId: release.pluginId, value });
      return value;
    },
    /** The Manifest a release was started with, for the declaration its capability calls run under (S-15). */
    manifestOf(release: InstalledRelease): PluginManifest | undefined { return definitions.get(keyOf(release))?.value.manifest; },
    /** An uninstalled plugin's code is not kept. */
    forget(pluginId: string): void { for (const [key, entry] of definitions) if (entry.pluginId === pluginId) definitions.delete(key); },
  };
}

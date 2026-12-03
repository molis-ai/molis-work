import type { PluginDefinition, PluginEffects, PluginManifest, PluginStartContext } from '@molis-ai/molis-work-contracts/platform/plugin';
import { packageAgentBodies } from './installed-agent-bodies.js';
import type { PluginLocaleReader } from '@molis-ai/molis-work-plugin-runtime';
import { definitionOrigin } from '@molis-ai/molis-work-plugin-runtime';
import { codePackageDefinition } from './installed-code-definition.js';
import type { ExtensionHost } from './extension-host/extension-host.js';
import type { InstalledRelease } from './installed-release.js';
import { covered } from './installed-plugin-lifecycle.js';

/** What a project's installed plugins and the Home's both build their definitions from. */
export interface InstalledDefinitionPorts {
  /** A project package's executor has no Home services; hold only its verified Agent declarations while this definition runs. */
  holdAgentDefinitions?(definition: PluginDefinition, installId: string): (() => void) | undefined;
  /** The Home's ExtensionHost, where every code package's code runs. */
  extensionHost?(): Promise<ExtensionHost>;
}

/** The words of each definition built from an installed package, by the definition the Runtime holds. */
const installedWords = new WeakMap<PluginDefinition, PluginLocaleReader | null>();

/** Whether the Runtime's definition is one built from an installed package (not a plugin that ships with the app). */
export const isInstalledDefinition = (definition: PluginDefinition): boolean => installedWords.has(definitionOrigin(definition));

/** The words an installed package ships, for its pages and its Manifest's texts; none for any other definition. */
export const installedLocalePacks = (definition: PluginDefinition): PluginLocaleReader | null => installedWords.get(definitionOrigin(definition)) ?? null;

const keyOf = (release: InstalledRelease) => JSON.stringify([release.pluginId, release.packaged.manifest.publisher.signature, release.packaged.manifest.version]);

/**
 * The definition of each release, built once: Plugin Runtime keeps the implementation of a release across version switches, so the return
 * after a failed upgrade must hand it the same object.
 */
export function installedDefinitions(ports: InstalledDefinitionPorts) {
  const definitions = new Map<string, { pluginId: string; value: PluginDefinition }>();
  return {
    definition(release: InstalledRelease, approved: PluginEffects): PluginDefinition {
      if (!covered(release.permissions, approved)) throw new Error('此版本的安装批准不足，请重新确认权限');
      const prior = definitions.get(keyOf(release));
      if (prior) return prior.value;
      // A content package has no code: only its declarations (Skills, roles) are held while it runs. Every other installed plugin is a
      // code package (manifest.json + index.mjs) whose code runs in the Home's ExtensionHost.
      let value: PluginDefinition;
      if (release.packaged.manifest.kind === 'content') value = contentPackageDefinition(release, ports.holdAgentDefinitions);
      else {
        if (!release.packaged.code) throw new Error('只运行代码包或内容包格式的插件');
        if (!ports.extensionHost) throw new Error('这个宿主没有接上插件进程');
        value = codePackageDefinition(release, { host: ports.extensionHost, hold: ports.holdAgentDefinitions });
      }
      installedWords.set(value, release.packaged.localePacks ?? null);
      definitions.set(keyOf(release), { pluginId: release.pluginId, value });
      return value;
    },
    /** The Manifest a release was started with. */
    manifestOf(release: InstalledRelease): PluginManifest | undefined { return definitions.get(keyOf(release))?.value.manifest; },
    /** An uninstalled plugin's code is not kept. */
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
    ...packageAgentBodies(release),
    async start(context) {
      held.get(keyOf(context))?.();
      held.set(keyOf(context), hold?.(definition, context.install_id));
      return { kind: 'app', views: [], actions: [] };
    },
    async stop(context) {
      const withdraw = held.get(keyOf(context));
      held.delete(keyOf(context));
      withdraw?.();
    },
  };
  return definition;
}

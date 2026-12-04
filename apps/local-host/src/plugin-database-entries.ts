import { pluginSyncDatabaseDeclaration } from './plugin-sync-database.js';
import { pluginErrors, type HomePluginDatabaseDeclaration, type PluginDefinition, type PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InstalledLibraryOwner } from "./installed-plugin-libraries.js";
import type { PluginPlatformHome } from "./home-side.js";

/** A plugin on the Host's start list; the library in the Home it is given, if any, is the one its Manifest declares (`databases.home`). */
interface PluginDatabaseEntry {
  readonly definition: PluginDefinition;
}

/**
 * What the Host's own start list says about libraries, checked before anything on the list starts (a mistake in the Host's
 * composition, not in a plugin): the list is refused whole, and no library is made.
 *
 * The library is the plugin's own declaration (`databases.home` in its Manifest), at `<Home>/libraries/<plugin_uuid>.db` like every plugin
 * library, so `uninstall --purge-user-data` reaches it with the rest of `libraries/` and no other plugin can name it. Installed code packages
 * (their library is their partition's) and platforms that reach no Home cannot be given one, and the permissions it uses must be declared.
 */
export function assertDatabaseEntries(entries: readonly PluginDatabaseEntry[], home: PluginPlatformHome | null): void {
  for (const { definition } of entries) {
    const rawDatabase = definition.manifest.databases?.home;
    const database = rawDatabase && pluginSyncDatabaseDeclaration(definition.manifest, rawDatabase);
    if (!database) continue;
    const id = definition.manifest.plugin_uuid;
    if (definition.execution === "sandbox") throw pluginErrors.declaration_invalid(`装好的代码包 ${id} 不能声明 Home 库：它的库放在安装它的分区里`);
    if (home === null) throw new Error(`插件 ${id} 声明了 Home 库，但这个插件平台没有 Home`);
    const declared = new Set(definition.manifest.permissions.map(item => item.permission));
    for (const permission of ["storage:private", database.read_permission, database.write_permission]) {
      if (!declared.has(permission)) throw new Error(`插件 ${id} 的数据库权限 ${permission} 未在清单声明`);
    }
  }
}

/** What a running definition is given: the library its Manifest declares, named for `plugin_uuid`, and, for a plugin the Host did not ship, the install record's owner. */
export interface HomeLibraryGrant {
  readonly declaration: HomePluginDatabaseDeclaration;
  /** The UUID the library file is named for: the install record's for an installed plugin, the shipped Manifest's otherwise. */
  readonly plugin_uuid: string;
  /** Set for an installed plugin: its library is made and checked through the ledger (`openInstalledPluginLibrary`). */
  readonly installed?: InstalledLibraryOwner;
}

/**
 * The library a running definition is given, `given` being what the Host's start list holds for it (`pluginEntryIdentity`) and `record`
 * its install record. None when its Manifest declares none. A plugin on the list gets its declared library. One that is not on it, run by
 * the Host (not sandboxed), gets its declared library under the ledger, named for the UUID its install record holds
 * (`openInstalledPluginLibrary`). An installed code package (`execution: "sandbox"`) gets the same, always under its install record, even
 * when a start list names a binding for its id.
 */
export function homeLibraryFor(definition: PluginDefinition, given: HomePluginDatabaseDeclaration | undefined, record: PluginInstanceRecord | null): HomeLibraryGrant | undefined {
  const declared = definition.manifest.databases?.home, id = definition.manifest.plugin_uuid;
  if (declared === undefined) return undefined;
  // Sandbox definitions use the installed owner even when a start list gives an unrelated native binding.
  if (given !== undefined && definition.execution !== "sandbox") return { declaration: pluginSyncDatabaseDeclaration(definition.manifest, given), plugin_uuid: id };
  if (record === null || record.plugin_id !== id) {
    throw pluginErrors.declaration_invalid(`插件 ${id} 声明了 Home 库，但没有它的安装记录：库的归属取自安装记录`);
  }
  return { declaration: pluginSyncDatabaseDeclaration(definition.manifest, declared), plugin_uuid: record.plugin_id, installed: { plugin_id: record.plugin_id, publisher_signature: record.publisher_signature } };
}

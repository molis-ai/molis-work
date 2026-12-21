import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { declaresOnly } from "@molis-ai/molis-work-contracts/platform/plugin";
import { readInstalledManifest, type PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { homeExtensionHost, standaloneExtensionHost } from "./extension-host/home-extension-host.js";
import { isHomePluginStoreRefusal, withReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { codePackageDefinition, type CodeDefinitionPorts } from "./installed-code-definition.js";
import { installedLocalAccess } from "./installed-local-access.js";
import { hasPackage, isAvailableInstallState } from "./installed-release.js";
import type { PartitionPluginEntry } from "./plugin-platform.js";
import { installedPackage } from "./plugin-package-store.js";
import { isWithdrawnRecord } from "./preinstalled-packages.js";

/**
 * An installation every partition runs an entry for, the one rule for every plugin (129-6 ⑤a): one with a package whose Home row is
 * available. One off, quarantined or uninstalled has none: the installed-package host brings it back off, where it is enabled, restarted
 * or released again (R8, C-09).
 */
const isPartitionInstallation = (record: PluginInstanceRecord): record is PluginInstanceRecord & { readonly package_digest: string } =>
  hasPackage(record) && isAvailableInstallState(record);

/**
 * The plugins of `home` whose lifecycle each partition keeps, read from its install rows alone, without building an entry: every installation
 * a partition runs an entry for whose Manifest (as its row keeps it) declares code, unless the release that installed it no longer ships it.
 */
export function partitionInstallationIds(home: string): ReadonlySet<string> {
  try {
    return withReadOnlyHomePluginStore(home, db => new Set(pluginInstallRecords(db).list()
      .filter(record => isPartitionInstallation(record) && !isWithdrawnRecord(record))
      .filter(record => { const manifest = readInstalledManifest(db, record); return manifest !== null && !declaresOnly(manifest); })
      .map(record => record.plugin_id))) ?? new Set();
  } catch (error) {
    if (isHomePluginStoreRefusal(error)) return new Set();
    throw error;
  }
}

/**
 * The entry a partition runs an installation from, the one way for every plugin (129-6 ②): its package as the installation names it
 * (`installedPackage`), its code run in the extension process, and the grants and deployment its row holds, so a start replays the
 * row and never installs one. None for a content package (nothing runs per partition) or a row whose package cannot be read (that
 * plugin alone does not run; the failure is logged).
 */
export function installedPartitionEntry(record: PluginInstanceRecord & { readonly package_digest: string }, options: { readonly home?: string } & Pick<CodeDefinitionPorts, "host" | "localAccess">): PartitionPluginEntry | undefined {
  try {
    const release = installedPackage(record, options.home === undefined ? {} : { home: options.home });
    if (!release.packaged.code) return undefined;
    const definition = codePackageDefinition(release, { host: options.host, ...(options.localAccess ? { localAccess: options.localAccess } : {}) });
    return { definition, preparePartitionSync: definition.preparePartitionSync, deployment: record.deployment, grants: record.grants,
      localePacks: () => release.packaged.localePacks ?? null };
  } catch (error) {
    hostLog.warn("plugins", "installation_manifest_unavailable", error, { install_id: record.install_id, plugin_id: record.plugin_id });
    return undefined;
  }
}

/**
 * The entries a library without a Home runs (PG094-CLI-02/03): every installation of its own install table that is not uninstalled, read from
 * the application's folder (it keeps no packages), run in the library's confined standalone ExtensionHost. Kept as before 129-6 ⑤a: such a
 * library has no installed-package host, so a row off or quarantined in its table keeps its entry. The overlay keeps stops in memory; a stored
 * `disabled` would start again, and `quarantined` stays down until it is released (R8, C-09).
 */
export function standaloneInstalledEntries(installDb: PluginRuntimeDatabase, scopeKey: string): PartitionPluginEntry[] {
  return pluginInstallRecords(installDb).list().filter(record => record.install_id === record.plugin_id)
    .filter((record): record is PluginInstanceRecord & { readonly package_digest: string } => hasPackage(record) && record.state !== "uninstalled")
    .flatMap(record => installedPartitionEntry(record, { host: () => standaloneExtensionHost(scopeKey) }) ?? []);
}

const entryCache = new Map<string, { readonly stamp: string; readonly entry: PartitionPluginEntry }>();

/** Drops cached `PartitionPluginEntry` definitions for `home` (or one `pluginId` in `home`). */
export function forgetInstalledPackageEntry(home: string, pluginId?: string): void {
  if (pluginId) { entryCache.delete(`${home}\0${pluginId}`); return; }
  const prefix = `${home}\0`;
  for (const key of [...entryCache.keys()]) if (key.startsWith(prefix)) entryCache.delete(key);
}

/** Reads available package rows and the live install-store stamp without loading package bytes; fails closed on store refusal. */
function readAvailablePackageSnapshot(home: string, previousStamp: string | null | undefined): {
  readonly stamp: string | null;
  readonly records: Array<PluginInstanceRecord & { readonly package_digest: string }>;
} {
  try {
    const result = withReadOnlyHomePluginStore(home, (db, stamp) => ({
      stamp,
      records: stamp === previousStamp ? [] : pluginInstallRecords(db).list().filter(isPartitionInstallation),
    }));
    return result ?? { stamp: null, records: [] };
  } catch (error) {
    if (isHomePluginStoreRefusal(error)) return { stamp: null, records: [] };
    throw error;
  }
}

function buildInstalledEntry(home: string, record: PluginInstanceRecord & { readonly package_digest: string }): PartitionPluginEntry | undefined {
  const key = `${home}\0${record.plugin_id}`;
  const stamp = JSON.stringify([record.package_digest, record.deployment, record.grants]);
  const cached = entryCache.get(key);
  if (cached?.stamp === stamp) return cached.entry;
  const entry = installedPartitionEntry(record, { home, host: localAccess => homeExtensionHost(home, localAccess),
    localAccess: (manifest, projectId, revoke) => installedLocalAccess(home, projectId, manifest, revoke) });
  if (entry) entryCache.set(key, { stamp, entry });
  return entry;
}

/**
 * Reads the live install-store stamp and derives the entries of every available installation of `home`, the release's preinstalled packages
 * and the packages its people installed alike, skipping package loads
 * completely when `previousStamp` already matches the live SQLite stamp (`P0-1 / host-01`).
 */
export function readInstalledPackageEntries(
  home: string,
  previousStamp: string | null | undefined,
): { readonly unchanged: true; readonly stamp: string | null } | { readonly unchanged: false; readonly stamp: string | null; readonly entries: ReadonlyMap<string, PartitionPluginEntry> } {
  const snapshot = readAvailablePackageSnapshot(home, previousStamp);
  if (previousStamp !== undefined && snapshot.stamp === previousStamp) {
    return { unchanged: true, stamp: snapshot.stamp };
  }
  const entries = new Map<string, PartitionPluginEntry>();
  for (const record of snapshot.records) {
    if (entries.has(record.plugin_id)) continue;
    const entry = buildInstalledEntry(home, record);
    if (entry) entries.set(record.plugin_id, entry);
  }
  return { unchanged: false, stamp: snapshot.stamp, entries };
}

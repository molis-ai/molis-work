import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { readPluginRuntimeRecords } from "@molis-ai/molis-work-plugin-runtime";
import { homeExtensionHost } from "./extension-host/home-extension-host.js";
import { isHomePluginStoreRefusal, withReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { hostLog } from "./host-log.js";
import { codePackageDefinition } from "./installed-code-definition.js";
import { installedLocalAccess } from "./installed-local-access.js";
import { hasStoredPackage, isPersonalScopePackage } from "./installed-release.js";
import type { PartitionPluginEntry } from "./plugin-platform.js";
import { PluginPackageStore } from "./plugin-package-store.js";

const isAvailableInstallState = (record: PluginInstanceRecord): boolean =>
  record.state !== "uninstalled" && record.state !== "disabled" && record.state !== "quarantined";

const isAvailableStoredPackage = (record: PluginInstanceRecord): record is PluginInstanceRecord & { readonly package_digest: string } =>
  hasStoredPackage(record) && isAvailableInstallState(record);

const entryCache = new Map<string, { readonly stamp: string; readonly entry: PartitionPluginEntry }>();

/** Drops cached `PartitionPluginEntry` definitions for `home` (or one `pluginId` in `home`). */
export function forgetInstalledPackageEntry(home: string, pluginId?: string): void {
  if (pluginId) { entryCache.delete(`${home}\0${pluginId}`); return; }
  const prefix = `${home}\0`;
  for (const key of [...entryCache.keys()]) if (key.startsWith(prefix)) entryCache.delete(key);
}

/** Reads available stored-package rows and the live install-store stamp without loading package bytes; fails closed on store refusal. */
function readAvailablePackageSnapshot(home: string, pluginId?: string): {
  readonly stamp: string | null;
  readonly records: Array<PluginInstanceRecord & { readonly package_digest: string }>;
} {
  try {
    const result = withReadOnlyHomePluginStore(home, (db, stamp) => ({
      stamp,
      records: readPluginRuntimeRecords(db)
        .filter(isAvailableStoredPackage)
        .filter(record => pluginId === undefined || record.plugin_id === pluginId),
    }));
    return result ?? { stamp: null, records: [] };
  } catch (error) {
    if (isHomePluginStoreRefusal(error)) return { stamp: null, records: [] };
    throw error;
  }
}

/** Membership lookup entry for a plugin recorded in Home's `plugin_runtime_installs`. */
export interface InstalledPackageMembership {
  readonly available: boolean;
  readonly personalScope: boolean;
}

/**
 * Membership lookup map for installations recorded in Home's `plugin_runtime_installs`, distinguishing available stored packages
 * (and personal-scope `runtime.scope === "home"` packages) from disabled, quarantined or uninstalled records (`C-09`).
 */
export function installedPackageMembershipMap(home: string): ReadonlyMap<string, InstalledPackageMembership> {
  let records: readonly PluginInstanceRecord[];
  try {
    records = withReadOnlyHomePluginStore(home, db => readPluginRuntimeRecords(db)) ?? [];
  } catch (error) {
    if (isHomePluginStoreRefusal(error)) return new Map();
    throw error;
  }
  if (records.length === 0) return new Map();
  const packages = new PluginPackageStore(home);
  const map = new Map<string, InstalledPackageMembership>();
  for (const record of records) {
    if (isAvailableStoredPackage(record)) {
      const manifest = packages.installedManifest(record);
      map.set(record.plugin_id, { available: true, personalScope: isPersonalScopePackage(manifest) });
    } else if (!isAvailableInstallState(record) && !map.has(record.plugin_id)) {
      map.set(record.plugin_id, { available: false, personalScope: false });
    }
  }
  return map;
}

function buildInstalledEntry(home: string, record: PluginInstanceRecord & { readonly package_digest: string }): PartitionPluginEntry | undefined {
  const key = `${home}\0${record.plugin_id}`;
  const stamp = JSON.stringify([record.package_digest, record.deployment, record.grants]);
  const cached = entryCache.get(key);
  if (cached?.stamp === stamp) return cached.entry;
  try {
    const release = new PluginPackageStore(home).load(record.plugin_id, record.package_digest);
    if (!release.packaged.code) return undefined;
    const definition = codePackageDefinition(release, {
      host: localAccess => homeExtensionHost(home, localAccess),
      localAccess: (manifest, projectId, revoke) => installedLocalAccess(home, projectId, manifest, revoke),
    });
    const entry: PartitionPluginEntry = {
      definition, preparePartitionSync: definition.preparePartitionSync,
      deployment: record.deployment,
      grants: record.grants,
      localePacks: () => release.packaged.localePacks ?? null,
    };
    entryCache.set(key, { stamp, entry });
    return entry;
  } catch (error) {
    hostLog.warn("plugins", "installation_manifest_unavailable", error, { install_id: record.install_id, plugin_id: record.plugin_id });
    return undefined;
  }
}

/**
 * Reads the live install-store stamp and derives all available stored code-package entries for `home`, skipping package loads
 * completely when `previousStamp` already matches the live SQLite stamp (`P0-1 / host-01`).
 */
export function readInstalledPackageEntries(
  home: string,
  previousStamp: string | null | undefined,
): { readonly unchanged: true; readonly stamp: string | null } | { readonly unchanged: false; readonly stamp: string | null; readonly entries: ReadonlyMap<string, PartitionPluginEntry> } {
  const snapshot = readAvailablePackageSnapshot(home);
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

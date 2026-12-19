import type { ProjectPluginRegistry } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PluginInstanceRecord, PluginManifest, PluginRuntimeRepository } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isFrozenRegisteredManifest, readInstalledManifest, readPluginRuntimeRecord, resolveActionProviderId, type PluginRuntime, type PluginSupervisor } from "@molis-ai/molis-work-plugin-runtime";
import { resolveHomeDirectory, scopedMolisWorkHome } from "@molis-ai/molis-work-storage";
import { HOST_SURFACE_REGISTRATIONS } from "./host-surface-list.js";
import { pluginChanged } from "./plugin-manifest-changes.js";
import { installedManifestMatches, runningInstallationMatches } from "./installed-stage-identity.js";
import { hasPackage, isAvailableInstallState, isPersonalScopePackage } from "./installed-release.js";
import { heldPermissions } from "./plugin-callers.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { withReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { everyShippedPluginWithoutCatalog } from "./home-side.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { readPartitionReachSync } from "./partition-plugin-reach.js";
import { projectCompanions, shippedParts, type ProjectPluginDeclaration } from "./plugin-registry.js";
import { defaultInitialProjectPluginIds } from "@molis-ai/molis-work-module-projects";
import { activeReleaseProfile } from "./active-release-profile.js";
import { defaultProjectPluginUuids } from "./release-profile.js";
import { PREINSTALLED_PACKAGES } from "./preinstalled-packages.js";
import { pluginTextReader, type PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { pluginPackageText } from "./ui-text-provider.js";

export { onPluginChanged, pluginChanged } from "./plugin-manifest-changes.js";

/** One assembly's declarations. A known but inactive plugin shadows its install-time declaration. */
export interface PluginManifestView {
  effectiveManifests(): readonly PluginManifest[];
  knownPluginIds(): readonly string[];
  providerId?(pluginId: string): string | undefined;
  /** The language files of the running release that declared this very Manifest. */
  text?(manifest: PluginManifest): PluginTextReader | null;
  alive(): boolean;
  readonly project_id?: string | null;
}

const views = new Map<PluginManifestView, { projectId?: string | null; home?: string }>();
export function watchPluginManifests(view: PluginManifestView, projectId = view.project_id, home?: string): () => void {
  views.set(view, { projectId, home: home && resolveHomeDirectory(home) });
  pluginChanged(home);
  return () => { if (views.delete(view)) pluginChanged(home); };
}

/** Install inventory includes disabled and unreadable installations for status/diagnostic reads. */
export interface PluginDeclaration {
  readonly plugin_id: string;
  readonly manifest?: PluginManifest;
  readonly record?: PluginInstanceRecord;
  /** `builtin`: a platform part the Host mounts (Shelf); `installed`: a plugin, preinstalled or installed by a person. */
  readonly source: "builtin" | "installed";
  /**
   * A plugin the release preinstalls (129-6 ②): its Manifest is the release list's, read for its installation row (or, before the Home
   * has one, the list's own). Until the pages, words, settings and export read every plugin the one way (129-6 ③–⑤), those paths ask it.
   */
  readonly preinstalled?: true;
  /** Q3: absent without a confirmed installation of this declaration; an empty grant set is valid. */
  readonly confirmedGrants?: readonly string[];
}

/** Whether a declaration is one the application ships: a platform part, or a package the release preinstalls. */
export const shippedDeclaration = (entry: Pick<PluginDeclaration, "source" | "preinstalled"> | undefined): boolean =>
  entry?.source === "builtin" || entry?.preinstalled === true;

// A data or schema change advances the stamp. Package files are checked live even when the rows are unchanged.
const storedDeclarations = new WeakMap<object, { stamp: string; rows: ReadonlyArray<{ record: PluginInstanceRecord; manifest: PluginManifest | null }> }>();
const installedManifestSources = new WeakMap<PluginManifest, { readonly home: string; readonly record: PluginInstanceRecord }>();

// Only an immutable declaration keeps its confirmed permissions. Installation state is always applied from the current Home below.
const declarations = new WeakMap<PluginManifest, PluginDeclaration>();

function buildDeclaration(manifest: PluginManifest): PluginDeclaration {
  const known = declarations.get(manifest);
  if (known) return known;
  const preinstalled = PREINSTALLED_PACKAGES.has(manifest.plugin_uuid);
  const entry: PluginDeclaration = Object.freeze({ plugin_id: manifest.plugin_uuid, manifest, source: preinstalled ? "installed" : "builtin",
    ...(preinstalled ? { preinstalled: true as const } : {}), confirmedGrants: Object.freeze(manifest.permissions.map(item => item.permission)) });
  if (isFrozenRegisteredManifest(manifest)) declarations.set(manifest, entry);
  return entry;
}

function readPluginDeclarations(home: string | undefined, selection: "effective" | "installed" | "reach"): Map<string, PluginDeclaration> {
  // R8 product decision Q3: the release confirms the Manifests it lists, for the installation row running that package. A package a person
  // installed uses only its locally confirmed installation.
  const entries = new Map<string, PluginDeclaration>(shippedParts().map(({ manifest }) =>
    [manifest.plugin_uuid, buildDeclaration(manifest)]));
  if (home) withReadOnlyHomePluginStore(home, (db, stamp) => {
    let packages: PluginPackageStore | undefined;
    const kept = storedDeclarations.get(db);
    let stored = kept?.stamp === stamp ? kept.rows : undefined;
    if (!stored) {
      stored = pluginInstallRecords(db).list()
        .map(record => ({ record, manifest: !entries.has(record.plugin_id) && (record.state !== "uninstalled" || record.retain_private_data)
          ? readInstalledManifest(db, record) : null }));
      storedDeclarations.set(db, { stamp, rows: stored });
    }
    for (const { record, manifest: storedManifest } of stored) {
      // C-10/C-11: the runtime installs under the manifest UUID. Another live record cannot claim that UUID.
      if (record.install_id !== record.plugin_id) continue;
      if (selection === "effective" && record.state !== "installed" && record.state !== "running") {
        entries.delete(record.plugin_id);
        continue;
      }
      const shipped = entries.get(record.plugin_id);
      // C-10 / S-75: a package that is not the listed one cannot occupy a UUID the release preinstalls. Keep its status for diagnostics only.
      if (shipped && hasPackage(record) && !PREINSTALLED_PACKAGES.matches(record.plugin_id, record.package_digest, record.manifest_digest)) {
        entries.set(record.plugin_id, { plugin_id: record.plugin_id, record, source: "installed" });
        continue;
      }
      if (record.state === "uninstalled") {
        if (selection === "reach") {
          entries.set(record.plugin_id, { plugin_id: record.plugin_id, record, source: shipped?.source ?? "installed", ...(shipped?.preinstalled ? { preinstalled: true } : {}),
            manifest: shipped ? shipped.manifest : storedManifest ?? (packages ??= new PluginPackageStore(home)).installedManifest(record) });
        } else if (shipped) {
          entries.set(record.plugin_id, { ...shipped, confirmedGrants: undefined });
        }
        continue;
      }
      if (shipped) {
        // The row runs the listed package (the Home reconciled it at start): the list declares its Manifest and permissions.
        entries.set(record.plugin_id, { ...shipped, record });
        continue;
      }
      const confirmed = storedManifest ?? (packages ??= new PluginPackageStore(home)).installedManifest(record);
      if (confirmed && hasPackage(record) && isAvailableInstallState(record)) {
        installedManifestSources.set(confirmed, { home, record });
      }
      entries.set(record.plugin_id, { plugin_id: record.plugin_id, manifest: confirmed,
        record, source: "installed",
        confirmedGrants: confirmed && heldPermissions(confirmed, record.grants) });
    }
  });
  return entries;
}

/**
 * The plugins whose data can be exported: a platform part's (`source: "builtin"`), and every installation by the one rule (129-6 ⑤a),
 * preinstalled or installed by the person: its row runs the Manifest it declares, is not quarantined, and kept its data if uninstalled.
 */
export function exportablePluginDeclarations(home: string) {
  return new Map([...homeInstallationDirectory(home)].filter(([, entry]) => entry.manifest && (entry.source === "builtin" || (entry.record && installedManifestMatches(entry.record, entry.manifest)
      && entry.record.state !== "quarantined" && (entry.record.state !== "uninstalled" || entry.record.retain_private_data)))));
}

export function installedPluginDeclarations(home?: string): PluginDeclaration[] {
  return [...readPluginDeclarations(home, "installed").values()];
}

/** Single-key installation declaration read for `pluginId`, avoiding a full `plugin_runtime_installs` table scan. */
export function installedPluginDeclaration(home: string | undefined, pluginId: string): PluginDeclaration | undefined {
  const builtin = shippedParts().find(({ manifest }) => manifest.plugin_uuid === pluginId);
  const shipped: PluginDeclaration | undefined = builtin ? buildDeclaration(builtin.manifest) : undefined;
  if (!home) return shipped;
  let resolved: PluginDeclaration | undefined = shipped;
  withReadOnlyHomePluginStore(home, db => {
    const record = readPluginRuntimeRecord(db, pluginId);
    if (!record || record.install_id !== record.plugin_id) return;
    // C-10 / S-75: a package that is not the listed one cannot occupy a UUID the release preinstalls.
    if (shipped && hasPackage(record) && !PREINSTALLED_PACKAGES.matches(record.plugin_id, record.package_digest, record.manifest_digest)) {
      resolved = { plugin_id: record.plugin_id, record, source: "installed" };
      return;
    }
    if (record.state === "uninstalled") {
      resolved = shipped ? { ...shipped, confirmedGrants: undefined } : undefined;
      return;
    }
    if (shipped) {
      resolved = { ...shipped, record };
      return;
    }
    const confirmed = readInstalledManifest(db, record) ?? new PluginPackageStore(home).installedManifest(record);
    if (confirmed && hasPackage(record) && isAvailableInstallState(record)) {
      installedManifestSources.set(confirmed, { home, record });
    }
    resolved = {
      plugin_id: record.plugin_id,
      manifest: confirmed,
      record,
      source: "installed",
      confirmedGrants: confirmed && heldPermissions(confirmed, record.grants),
    };
  });
  return resolved;
}

/** Installations and declarations selected together, including withdrawn rows needed for data retention. */
export function homeInstallationDirectory(home: string): ReadonlyMap<string, PluginDeclaration> {
  return readPluginDeclarations(home, "reach");
}

/** Actual installations from the same UUID directory, without waking a plugin. */
export function readHomePluginInstallations(home: string, selection: { availableOnly?: boolean; installId?: string } = {}) {
  return [...homeInstallationDirectory(home).values()].flatMap(({ manifest, record }) =>
    record && installedManifestMatches(record, manifest) && record.state !== "uninstalled" && (!selection.installId || record.install_id === selection.installId)
      && (!selection.availableOnly || isAvailableInstallState(record))
      ? [{ install_id: record.install_id, state: record.state, manifest }] : []);
}

/** A reach snapshot retains withdrawn records so a stale partition membership cannot revive them. */
export function pluginReachDirectory(home?: string): ReadonlyMap<string, PluginDeclaration> {
  const entries = readPluginDeclarations(home, "reach");
  for (const surface of HOST_SURFACE_REGISTRATIONS) entries.delete(surface.manifest.plugin_uuid);
  return entries;
}

/** The partition switch wins over both explicit membership and a personal-space declaration. */
export function partitionReachesPlugin(key: string, manifest: Pick<PluginManifest, "runtime"> | undefined,
  reachable: ReadonlySet<string> | null, disabled: ReadonlySet<string>, fixture = false): boolean {
  return reachable !== null && !disabled.has(key) && (reachable.has(key) || isPersonalScopePackage(manifest) || fixture);
}

/**
 * P1. With a partition, local declarations take precedence over shared ones. With a Home, installed
 * packages are readable even before a runtime opens. Reading never starts a plugin or grants access.
 * Match a saved declaration before coalescing live versions of one UUID. Known IDs always shadow
 * lower scopes, even when none of the active versions match.
 */
export function effectivePluginManifests(projectId?: string | null, home = scopedMolisWorkHome(),
  matches?: (manifest: PluginManifest) => boolean): PluginManifest[] {
  const homeKey = home && resolveHomeDirectory(home);
  const local: PluginManifestView[] = [], shared: PluginManifestView[] = [];
  for (const [view, owner] of views) {
    if (owner.home !== homeKey) continue;
    if (!view.alive()) { views.delete(view); continue; }
    if (projectId === undefined || (projectId !== null && owner.projectId === projectId)) local.push(view);
    else if (owner.projectId == null) shared.push(view);
  }
  const reach = home && projectId ? readPartitionReachSync(home, projectId) : undefined;
  const unscoped = !home || !projectId || (reach === undefined && everyShippedPluginWithoutCatalog(home));
  const declarations = new Map<string, PluginManifest>();
  const include = (manifest: PluginManifest, entry: PluginDeclaration) => {
    if (home && projectId === null) return HOST_SURFACE_REGISTRATIONS.some(entry => entry.manifest.plugin_uuid === manifest.plugin_uuid);
    // R8, directory data: a bare Home without a partition catalog still has the release's declarations. Its scoped runtime supplies active installations below.
    if (reach === undefined) return unscoped || shippedDeclaration(entry);
    return !!reach && partitionReachesPlugin(manifest.plugin_uuid, manifest, reach.reachable, reach.disabled);
  };
  const inventory = readPluginDeclarations(home, "effective");
  for (const entry of inventory.values()) {
    const { manifest } = entry;
    if (manifest && (!matches || matches(manifest)) && include(manifest, entry)) declarations.set(manifest.plugin_uuid, manifest);
  }
  for (const scope of [shared, local]) {
    for (const view of scope) for (const id of view.knownPluginIds()) declarations.delete(id);
    for (const view of scope) for (const manifest of view.effectiveManifests()) {
      const installation = inventory.get(manifest.plugin_uuid);
      if ((!installation || installation.manifest) && (!matches || matches(manifest))) declarations.set(manifest.plugin_uuid, manifest);
    }
  }
  return [...declarations.values()].filter(manifest => !reach?.disabled.has(manifest.plugin_uuid));
}

/** Local installation status includes a package whose declaration is unavailable for enablement. */
export function installedProjectPlugins(home?: string) {
  return installedPluginDeclarations(home).filter(({ plugin_id }) =>
    !HOST_SURFACE_REGISTRATIONS.some(part => part.manifest.plugin_uuid === plugin_id));
}

export function projectPluginCatalog(home?: string): ProjectPluginDeclaration[] {
  return installedProjectPlugins(home).flatMap(({ manifest }) => manifest ? [{ manifest }] : []);
}

export function homeProjectPlugins(home: string): ProjectPluginRegistry {
  return {
    has: id => projectPluginCatalog(home).some(entry => entry.manifest.plugin_uuid === id),
    // The release profile's defaults, restricted to the Home's available installations (129-6 ②): a plugin the person uninstalled is not
    // added to a new project. A listed plugin the Home has no row for yet is installed when the Home is next reconciled.
    initial: () => defaultInitialProjectPluginIds([...homeInstallationDirectory(home).values()].flatMap(({ manifest, record }) =>
      manifest && (!record || isAvailableInstallState(record)) ? [{ manifest }] : []), defaultProjectPluginUuids(activeReleaseProfile())),
    companions: id => projectCompanions(id, projectPluginCatalog(home), "all"),
    requires: id => projectCompanions(id, projectPluginCatalog(home), "required"),
  };
}

export function supervisedPluginManifests(supervisor: PluginSupervisor, runtime: PluginRuntime, records: PluginRuntimeRepository, alive: () => boolean): PluginManifestView {
  return {
    alive,
    providerId: pluginId => {
      const install = supervisor.installation(pluginId);
      return install ? resolveActionProviderId(runtime.get(install.install_id)) : undefined;
    },
    effectiveManifests: () => {
      // S-81: another partition can uninstall the shared record while this instance still holds a contribution.
      return supervisor.enabledPluginIds().flatMap(pluginId => {
        const record = records.get(pluginId);
        if (record?.state !== "running" || record.plugin_id !== pluginId || supervisor.state(pluginId)?.install_id !== record.install_id) return [];
        let current: PluginManifest | undefined;
        runtime.contribution(record.install_id, source => {
          if (runningInstallationMatches(record, source)) current = source.manifest;
        });
        return current ? [current] : [];
      });
    },
    knownPluginIds: () => supervisor.states().map(state => state.plugin_id),
    text: manifest => {
      const record = records.get(manifest.plugin_uuid);
      let reader: PluginTextReader | null = null;
      if (record?.state === "running") runtime.contribution(record.install_id, source => {
        if (source.manifest === manifest && runningInstallationMatches(record, source)) reader = pluginTextReader(source.activation);
      });
      return reader;
    },
  };
}

/**
 * An effective Manifest's own language files, from the live release that declared it (`effectivePluginManifests`) or, when cold, the
 * package its installation runs (`pluginPackageText`), the same for every plugin. A listed Manifest is shared by every Home, so its
 * installation is read in the Home asked about, never remembered across Homes.
 */
export function effectiveManifestText(manifest: PluginManifest, home?: string): PluginTextReader | null {
  for (const view of views.keys()) {
    const reader = view.alive() ? view.text?.(manifest) : null;
    if (reader) return reader;
  }
  const source = installedManifestSources.get(manifest);
  if (source && hasPackage(source.record)) {
    try {
      return new PluginPackageStore(source.home).installedDeclaration(source.record)?.localePacks ?? null;
    } catch {
      return null;
    }
  }
  return pluginPackageText(manifest, home ?? scopedMolisWorkHome());
}

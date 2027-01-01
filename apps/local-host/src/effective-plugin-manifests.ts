import type { ProjectPluginRegistry } from "@molis-ai/molis-work-contracts/modules/projects";
import type { ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest, PluginRuntimeRepository } from "@molis-ai/molis-work-contracts/platform/plugin";
import { defaultInitialProjectPluginIds } from "@molis-ai/molis-work-module-projects";
import { offeredCapabilities, readInstalledManifest, readPluginRuntimeRecord, resolveActionProviderId, stateMachineActionProvider, type PluginRuntime, type PluginSupervisor } from "@molis-ai/molis-work-plugin-runtime";
import { resolveHomeDirectory, scopedMolisWorkHome } from "@molis-ai/molis-work-storage";
import { pluginTextReader, type PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { activeReleaseProfile } from "./active-release-profile.js";
import { withReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { everyShippedPluginWithoutCatalog } from "./home-side.js";
import { HOST_SURFACE_REGISTRATIONS, SHELF_SURFACE } from "./platform-sync-catalog.js";
import { hasPackage, isAvailableInstallState, isPersonalScopePackage } from "./installed-release.js";
import { installedManifestMatches, runningInstallationMatches } from "./installed-stage-identity.js";
import { pluginChanged, readPartitionReachSync } from "./partition-plugin-scope.js";
import { heldPermissions } from "./plugin-callers.js";
import type { PluginDataExportPorts } from "./plugin-data-export.js";
import { pluginInstallRecords, pluginsHeldBack } from "./plugin-install-records.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { assertTrialMayJoin } from "./plugin-trial.js";
import { projectCompanions, shippedParts, type ProjectPluginDeclaration } from "./plugin-registry.js";
import { isListedPackageDigest, isWithdrawnRecord, PREINSTALLED_LIST, PREINSTALLED_PACKAGES, preinstalledEntryOf } from "./preinstalled-packages.js";
import { defaultProjectPluginUuids } from "./release-profile.js";
import { pluginPackageText } from "./ui-text-provider.js";

export { onPluginChanged, pluginChanged } from "./partition-plugin-scope.js";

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
  /** Shelf is a platform part. Every plugin is an installation. */
  readonly source: "platform" | "installed";
  /** Q3: absent without a confirmed installation of this declaration; an empty grant set is valid. */
  readonly confirmedGrants?: readonly string[];
}

// A data or schema change advances the stamp. Package files are checked live even when the rows are unchanged.
const storedDeclarations = new WeakMap<object, { stamp: string; rows: ReadonlyArray<{ record: PluginInstanceRecord; manifest: PluginManifest | null }> }>();
const installedManifestSources = new WeakMap<PluginManifest, { readonly home: string; readonly record: PluginInstanceRecord }>();

type Selection = "effective" | "installed" | "reach";
const shelf = SHELF_SURFACE.manifest;
const platform: PluginDeclaration = Object.freeze({
  plugin_id: shelf.plugin_uuid, manifest: shelf, source: "platform",
  confirmedGrants: Object.freeze(shelf.permissions.map(item => item.permission)),
});

/** Without a Home, standalone tools can inspect the release. These declarations cannot grant a Home permission. */
function standaloneDeclaration(manifest: PluginManifest): PluginDeclaration {
  return manifest === shelf ? platform : { plugin_id: manifest.plugin_uuid, manifest, source: "installed" };
}

function needsArchive(record: PluginInstanceRecord): boolean {
  return record.plugin_id !== shelf.plugin_uuid && !preinstalledEntryOf(record)
    && (record.state !== "uninstalled" || !!record.retain_private_data);
}

/** C-10/C-11, S-75. Single-key and batch reads select the same installation, including a retained uninstall for cleanup only. */
function rowDeclaration(home: string, record: PluginInstanceRecord, selection: Selection, archived: PluginManifest | null): PluginDeclaration | undefined {
  const { plugin_id, state } = record;
  if (record.install_id !== plugin_id || (selection !== "reach" && state === "uninstalled")
    || (selection === "effective" && state !== "installed" && state !== "running")) return;
  const status: PluginDeclaration = { plugin_id, record, source: "installed" };
  if (plugin_id === shelf.plugin_uuid) return hasPackage(record) ? status : { ...platform, record };
  if (state === "uninstalled" && !record.retain_private_data) return status;
  const listed = preinstalledEntryOf(record);
  if (listed && record.execution !== "sandbox") return status;
  if (!listed && (PREINSTALLED_PACKAGES.has(plugin_id) || (record.package_digest && isListedPackageDigest(record.package_digest)))) return status;
  // Withdrawn installations can identify their retained data, but never authorize actions.
  const withdrawn = isWithdrawnRecord(record);
  if (withdrawn && selection === "effective") return status;
  const manifest = listed?.manifest ?? archived ?? new PluginPackageStore(home).installedManifest(record);
  if (!installedManifestMatches(record, manifest)) return status;
  if (!listed && hasPackage(record) && isAvailableInstallState(record)) installedManifestSources.set(manifest, { home, record });
  return {
    ...status,
    manifest,
    confirmedGrants: withdrawn || state === "uninstalled" ? undefined : heldPermissions(manifest, record.grants),
  };
}

// Stable presentation and companion selection order, independent of the install table's UUID lookup order.
const releaseOrder = new Map(PREINSTALLED_LIST.map((entry, index) => [entry.plugin_uuid, index]));
const position = (record: PluginInstanceRecord) => releaseOrder.get(record.plugin_id) ?? Infinity;

function readPluginDeclarations(home: string | undefined, selection: Selection): Map<string, PluginDeclaration> {
  if (!home) return new Map(shippedParts().map(({ manifest }) => [manifest.plugin_uuid, standaloneDeclaration(manifest)]));
  const entries = new Map<string, PluginDeclaration>([[platform.plugin_id, platform]]);
  withReadOnlyHomePluginStore(home, (db, stamp) => {
    const kept = storedDeclarations.get(db);
    let stored = kept?.stamp === stamp ? kept.rows : undefined;
    if (!stored) {
      stored = pluginInstallRecords(db).list()
        .sort((left, right) => position(left) - position(right) || left.installed_at.localeCompare(right.installed_at))
        .map(record => ({ record, manifest: needsArchive(record) ? readInstalledManifest(db, record) : null }));
      storedDeclarations.set(db, { stamp, rows: stored });
    }
    for (const { record, manifest } of stored) {
      const entry = rowDeclaration(home, record, selection, manifest);
      if (entry) entries.set(entry.plugin_id, entry);
    }
  });
  return entries;
}

/**
 * The plugins whose data can be exported: a platform part's (`source: "platform"`), and every installation by the one rule (129-6 ⑤a),
 * preinstalled or installed by the person: its row runs the Manifest it declares, is not quarantined, and kept its data if uninstalled.
 */
export function exportablePluginDeclarations(home: string) {
  return new Map([...homeInstallationDirectory(home)].filter(([, entry]) => entry.manifest && (entry.source === "platform" || (entry.record && installedManifestMatches(entry.record, entry.manifest)
      && entry.record.state !== "quarantined" && (entry.record.state !== "uninstalled" || entry.record.retain_private_data)))));
}

export function installedPluginDeclarations(home?: string): PluginDeclaration[] {
  return [...readPluginDeclarations(home, "installed").values()];
}

/** Single-key installation declaration read for `pluginId`, avoiding a full `plugin_runtime_installs` table scan. */
export function installedPluginDeclaration(home: string | undefined, pluginId: string): PluginDeclaration | undefined {
  if (!home) {
    const part = shippedParts().find(({ manifest }) => manifest.plugin_uuid === pluginId);
    return part && standaloneDeclaration(part.manifest);
  }
  return withReadOnlyHomePluginStore(home, db => {
    const record = readPluginRuntimeRecord(db, pluginId);
    if (record?.plugin_id !== pluginId) return;
    return rowDeclaration(home, record, "installed", needsArchive(record) ? readInstalledManifest(db, record) : null);
  }) ?? (pluginId === platform.plugin_id ? platform : undefined);
}

/** Installations and declarations selected together, including withdrawn rows needed for data retention. */
export function homeInstallationDirectory(home: string): ReadonlyMap<string, PluginDeclaration> {
  return readPluginDeclarations(home, "reach");
}

/**
 * Every plugin this Home knows by its Manifest, one that is off, withdrawn or uninstalled too: to tell what something kept from before is of, never
 * what may be used now.
 */
export function knownPluginManifests(home: string): PluginManifest[] {
  const known = [...HOST_SURFACE_REGISTRATIONS, ...PREINSTALLED_LIST, ...homeInstallationDirectory(home).values(), ...effectivePluginManifests(undefined, home).map(manifest => ({ manifest }))];
  return [...new Map(known.flatMap(({ manifest }) => manifest ? [[manifest.plugin_uuid, manifest] as const] : [])).values()];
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
export function partitionReachesPlugin(
  key: string,
  manifest: Pick<PluginManifest, "runtime"> | undefined,
  reachable: ReadonlySet<string> | null,
  disabled: ReadonlySet<string>,
  fixture = false,
): boolean {
  return reachable !== null && !disabled.has(key) && (reachable.has(key) || isPersonalScopePackage(manifest) || fixture);
}

/**
 * P1. With a partition, local declarations take precedence over shared ones. With a Home, installed
 * packages are readable even before a runtime opens. Reading never starts a plugin or grants access.
 * Match a saved declaration before coalescing live versions of one UUID. Known IDs always shadow
 * lower scopes, even when none of the active versions match.
 */
export function effectivePluginManifests(
  projectId?: string | null,
  home = scopedMolisWorkHome(),
  matches?: (manifest: PluginManifest) => boolean,
): PluginManifest[] {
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
    if (home && projectId === null) return HOST_SURFACE_REGISTRATIONS.some(item => item.manifest.plugin_uuid === manifest.plugin_uuid);
    if (reach === undefined) return unscoped || entry.source === "platform";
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

/**
 * Whether a capability a plugin `requires` is offered in this partition: an action of the platform or of a running plugin (`available`), or
 * one a plugin that is on here declares, started yet or not. The preview, the install and every start ask this one rule.
 */
export function capabilityOffered(projectId: string, home: string | undefined, capabilityId: string, pluginId: string, available: (reference: { capability_id: string }) => boolean): boolean {
  return available({ capability_id: capabilityId })
    || effectivePluginManifests(projectId, home).some(manifest => manifest.plugin_uuid !== pluginId && offeredCapabilities(manifest).has(capabilityId));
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
  // A fresh catalog chooses defaults before the Host first reconciles a Home. This plan is only for membership,
  // never for the inventory, a plugin's words or its permissions. Even an uninstall tombstone wins.
  const catalog = (availableOnly = false): ProjectPluginDeclaration[] => {
    const directory = homeInstallationDirectory(home);
    const result = [...directory.values()].flatMap(({ source, manifest, record }) =>
      source === "installed" && manifest && record && record.state !== "uninstalled" && (!availableOnly || isAvailableInstallState(record))
        ? [{ manifest }] : []);
    if (![...directory.values()].some(entry => entry.record?.package_source === "release")) {
      for (const { manifest } of PREINSTALLED_LIST) if (!directory.has(manifest.plugin_uuid)) result.push({ manifest });
    }
    return result;
  };
  return {
    has: id => catalog().some(entry => entry.manifest.plugin_uuid === id),
    initial: () => defaultInitialProjectPluginIds(catalog(true), defaultProjectPluginUuids(activeReleaseProfile())),
    companions: id => projectCompanions(id, catalog(), "all"),
    requires: id => projectCompanions(id, catalog(), "required"),
    assertMayJoin: (id, partitionId) => assertTrialMayJoin(homeInstallationDirectory(home).get(id)?.record?.trial, partitionId),
    heldBack: partitionId => pluginsHeldBack(home, partitionId),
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

/** State-machine diagnostics include stopped or damaged installations. The query starts nothing. */
export function stateMachineRegistryProvider(ports?: PluginDataExportPorts): ActionProviderRegistration {
  return stateMachineActionProvider(ports && (async (projectId, assertCurrent, filter) => {
    if (projectId) await ports.resolveProject(projectId);
    assertCurrent();
    if (filter?.plugin_id !== undefined) {
      if (!filter.plugin_id || (filter.install_id !== undefined && filter.install_id !== filter.plugin_id)) return [];
      const found = installedPluginDeclaration(ports.homeDirectory, filter.plugin_id);
      return found ? [found] : [];
    }
    return installedPluginDeclarations(ports.homeDirectory);
  }));
}

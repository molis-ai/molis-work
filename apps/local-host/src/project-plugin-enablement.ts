import { builtinPluginByManifestId, builtinPluginByProjectKey, PLATFORM_PLUGIN_REGISTRATIONS } from "./plugin-registry.js";
import type { ProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginPlatform, PluginPlatformEntry } from "./plugin-platform.js";
import { isPersonalScopePackage } from "./installed-release.js";
import { everyShippedPluginWithoutCatalog, pluginCatalogFor } from "./home-side.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import { cachedProjectReachablePlugins, pluginReachable, projectMembershipReach } from "./project-action-availability.js";

function enablementMap(reachable: ReadonlySet<string>): ReadonlyMap<string, boolean> {
  return new Map(PLATFORM_PLUGIN_REGISTRATIONS.map(entry => [entry.manifest.plugin_uuid, pluginReachable(entry, reachable)]));
}

/**
 * What a partition's membership read gave, the one judgement every plugin path takes it by (built-in and installed alike, C-09):
 * - `known`: the project catalog lists the partition, and `value` is what it holds for it.
 * - `every`: no catalog is bound and the Home's Host was built with `membersWithoutCatalog` (a disposable Host that never binds one: a test's,
 *   the demo seed's), or a platform a test starts with no Host and that option on its ports (`everyWithoutCatalog`): every plugin is a member.
 * - `unknown`: no catalog is bound (before the Host binds it, or once its Home side is released while closing), or the catalog does not list the
 *   partition. Nothing starts, stops or is written because of it: a stop would also drop the plugin's due entries and overview rows there.
 *   A project deleted or put in the recycle bin (here, or by a synced recycle through `admitSync`) is closed first by the project deletion
 *   service (`project-deletion-service.ts`: its plugin instances, clock and Home jobs stop, and a recycled one cannot reopen), never by this read.
 */
export type PartitionMembershipRead<T> = { readonly state: "known"; readonly value: T } | { readonly state: "unknown" } | { readonly state: "every" };

/** Reads a partition's membership from the Home's project catalog; `read` answers null when the catalog does not list the partition. */
export async function readPartitionMembership<T>(
  home: string,
  read: (catalog: MolisWorkProjectCatalog) => T | null,
  everyWithoutCatalog = false,
): Promise<PartitionMembershipRead<T>> {
  const catalog = pluginCatalogFor(home);
  if (!catalog) return { state: everyWithoutCatalog || everyShippedPluginWithoutCatalog(home) ? "every" : "unknown" };
  const value = await catalog({ homeDirectory: home }, value => read(value));
  return value === null ? { state: "unknown" } : { state: "known", value };
}

/**
 * One partition's member and disabled plugin UUIDs, normalized once from the project catalog so built-in plugins
 * (stored in `partition_plugins` by `project_plugin_id`) and installed packages
 * (stored by `plugin_uuid`) are judged by the exact same `members.has(plugin_id)` / `disabled.has(plugin_id)` rule.
 */
export interface PartitionPluginMembershipSet {
  readonly members: ReadonlySet<string>;
  readonly disabled: ReadonlySet<string>;
}

/** Reads a partition's member and disabled plugin UUID sets from the project catalog. */
export async function readPartitionPluginMembershipSet(
  home: string | undefined,
  partitionId: string,
  everyWithoutCatalog = false,
): Promise<PartitionMembershipRead<PartitionPluginMembershipSet>> {
  if (!home) return { state: "unknown" };
  return readPartitionMembership(home, catalog => {
    if (!catalog.listPartitions().some(row => row.project_id === partitionId)) return null;
    const membership = catalog.projectPluginMembership(partitionId);
    const pluginId = (key: string) => builtinPluginByProjectKey(key)?.manifest.plugin_uuid ?? key;
    const members = new Set([...membership.plugins, ...projectMembershipReach(membership)].map(pluginId));
    const disabled = new Set(catalog.disabledPartitionPlugins(partitionId).map(pluginId));
    return { members, disabled };
  }, everyWithoutCatalog);
}

/**
 * The single judgment of whether a Home install record belongs to the personal space (`personal`), shared by
 * `personalSpacePlugins` (`plugins.home.installed.list@1`) and `scopeInstallations` (Home-scope AI kits and skills), and whether the
 * personal space switched it off:
 * - Personal Skill packs (`isPersonalSkill`) belong to every partition (user decision 2026-11-28).
 * - Under `every` (disposable Host without a catalog) every record belongs; under `unknown` only personal Skill packs belong (C-09).
 * - Under `known`, built-in and installed plugins go through the exact same `members.has(record.plugin_id)` check.
 */
export function personalSpaceMembershipOf(
  record: Pick<PluginInstanceRecord, "plugin_id">,
  context: {
    readonly membership: PartitionMembershipRead<PartitionPluginMembershipSet>;
    readonly isPersonalSkill?: boolean;
  },
): { readonly disabled: boolean } | null {
  const { membership } = context;
  const member = membership.state === "every" || (membership.state === "known" && membership.value.members.has(record.plugin_id));
  if (!member && !context.isPersonalSkill) return null;
  return { disabled: membership.state === "known" && membership.value.disabled.has(record.plugin_id) };
}

/**
 * Which built-in plugins a project enables, by the one list actions and routes read (PG-013), so what a project runs and what it may call
 * never disagree. The catalog remains the only project enablement fact. No Home is a standalone fixture: every plugin is a member.
 */
export async function projectPluginEnablement(home: string | undefined, projectId: string, everyWithoutCatalog = false): Promise<PartitionMembershipRead<ReadonlyMap<string, boolean>>> {
  if (!home) return { state: "every" };
  const read = await readPartitionMembership(home, catalog => cachedProjectReachablePlugins(catalog, projectId), everyWithoutCatalog);
  return read.state === "known" ? { state: "known", value: enablementMap(read.value) } : read;
}

/** Which of a partition's plugins it enables now, and whether that was read from the catalog at all. */
export interface PartitionPluginMembers {
  readonly members: readonly string[];
  /** Plugins offered by this partition but currently off. Omit packages installed only in a different partition. */
  readonly off: ReadonlySet<string>;
  /** False when the membership is unknown (`PartitionMembershipRead`): nothing is stopped or disabled because of it. */
  readonly known: boolean;
}

/**
 * The plugins of `entries` (built-ins, fixtures, and available Home-installed packages) this partition enables now (`PG-013`, `P0-1 / host-01`):
 * built-ins and installed packages both go through `readPartitionPluginMembershipSet` (`C-09` fail-closed while membership is unknown);
 * personal-scope packages remain active across partitions unless disabled in `partition_plugins`; standalone test fixtures remain enabled.
 */
export async function partitionPluginMembers(
  home: string,
  partitionId: string,
  entries: ReadonlyMap<string, Pick<PluginPlatformEntry, "definition">>,
  declaredIds: ReadonlySet<string>,
  everyWithoutCatalog = false,
  disabledInInstance: (pluginId: string) => boolean = () => false,
): Promise<PartitionPluginMembers> {
  const read = await readPartitionPluginMembershipSet(home, partitionId, everyWithoutCatalog);
  const pluginIds = [...entries.keys()];
  if (read.state === "every") {
    // This disposable Host has no catalog to remember switches. The running instance still knows a person's disable.
    const off = new Set(pluginIds.filter(disabledInInstance));
    return { members: pluginIds.filter(id => !off.has(id)), off, known: true };
  }
  if (read.state === "unknown") {
    return { members: pluginIds.filter(id => declaredIds.has(id) && !builtinPluginByManifestId(id)), off: new Set(), known: false };
  }
  const { members: catalogMembers, disabled } = read.value;
  const members = pluginIds.filter(id => {
    if (disabled.has(id)) return false;
    if (builtinPluginByManifestId(id)) return catalogMembers.has(id);
    if (declaredIds.has(id)) return true;
    const entry = entries.get(id);
    return catalogMembers.has(id) || (entry !== undefined && isPersonalScopePackage(entry.definition.manifest));
  });
  const off = new Set([...declaredIds, ...disabled]);
  for (const id of members) off.delete(id);
  return { members, off, known: true };
}

/** Compare what the supervisor is expected to run on either side of the committed Catalog change. */
export function changedProjectPluginEnablement(before: ProjectPluginMembership, after: ProjectPluginMembership): ReadonlyMap<string, boolean> {
  const previous = projectMembershipReach(before), saved = projectMembershipReach(after);
  const changed = new Map<string, boolean>();
  for (const entry of PLATFORM_PLUGIN_REGISTRATIONS) {
    const desired = pluginReachable(entry, saved);
    if (desired !== pluginReachable(entry, previous)) changed.set(entry.manifest.plugin_uuid, desired);
  }
  return changed;
}

/** Only uninstall suppresses project startup (BL-755, Root choice A). Stored disabled records are retried under their existing grants. */
export function installationSwitchedOff(platform: Pick<PluginPlatform, "runtime">, pluginId: string): boolean {
  return platform.runtime.list().some(record => record.plugin_id === pluginId && record.state === "uninstalled");
}

/** One switch a refresh could not finish; only `ProjectPluginRefreshResult` leaves this module. */
interface ProjectPluginRefreshFailure {
  readonly plugin_id: string;
  readonly desired_enabled: boolean;
  readonly reason: string;
}

export type ProjectPluginRefreshResult = readonly ProjectPluginRefreshFailure[];

import { builtinPluginByManifestId, builtinPluginByProjectKey, PLATFORM_PLUGIN_REGISTRATIONS } from "./plugin-registry.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import { pluginErrors, type PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginSupervisorState } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginPlatform } from "./plugin-platform.js";
import { everyShippedPluginWithoutCatalog, pluginCatalogFor } from "./home-side.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import { cachedProjectReachablePlugins, pluginReachable, projectMembershipReach, projectReachStamp } from "./project-action-availability.js";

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
 * (stored in `partition_plugins` by `project_plugin_id`, plus any `embedded_plugins` reach) and installed packages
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
    const reachable = cachedProjectReachablePlugins(catalog, partitionId);
    if (reachable === null) return null;
    const members = new Set<string>(catalog.projectPluginMembership(partitionId).plugins);
    for (const key of reachable) {
      const builtin = builtinPluginByProjectKey(key);
      if (builtin) members.add(builtin.manifest.plugin_uuid);
    }
    const disabled = new Set<string>();
    for (const id of catalog.disabledPartitionPlugins(partitionId)) {
      disabled.add(id);
      const builtin = builtinPluginByProjectKey(id);
      if (builtin) disabled.add(builtin.manifest.plugin_uuid);
    }
    return { members, disabled };
  }, everyWithoutCatalog);
}

/**
 * The single judgment of whether a Home install record belongs to the personal space (`personal`), shared by
 * `personalSpacePlugins` (`plugins.home.installed.list@1`) and `scopeInstallations` (Home-scope AI kits and skills):
 * - Home's own registered surfaces (`homeOwn`, e.g. Shelf) always belong.
 * - Personal Skill packs (`isPersonalSkill`) belong to every partition (user decision 2026-11-28).
 * - Under `every` (disposable Host without a catalog) every record belongs; under `unknown` only `homeOwn` and
 *   personal Skill packs belong (C-09).
 * - Under `known`, built-in and installed plugins go through the exact same `members.has(record.plugin_id)` check.
 */
export function personalSpaceMembershipOf(
  record: Pick<PluginInstanceRecord, "plugin_id">,
  context: {
    readonly homeOwn: ReadonlySet<string>;
    readonly membership: PartitionMembershipRead<PartitionPluginMembershipSet>;
    readonly isPersonalSkill?: boolean;
  },
): { readonly included: boolean; readonly disabled: boolean } {
  if (context.homeOwn.has(record.plugin_id)) return { included: true, disabled: false };
  const disabled = context.membership.state === "known" && context.membership.value.disabled.has(record.plugin_id);
  if (context.isPersonalSkill) return { included: true, disabled };
  if (context.membership.state === "every") return { included: true, disabled: false };
  if (context.membership.state !== "known") return { included: false, disabled: false };
  const included = context.membership.value.members.has(record.plugin_id);
  return { included, disabled: included && disabled };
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
  /** False when the membership is unknown (`PartitionMembershipRead`): nothing is stopped or disabled because of it. */
  readonly known: boolean;
}

/**
 * The plugins of `pluginIds` this partition enables now, by the same reach its actions and routes are judged by (PG-013): those the
 * partition lists. One outside the build's catalog (a test fixture) is enabled. While the membership is unknown no plugin of the build is a
 * member (C-09): nothing the person turned off here may start because the list could not be read.
 */
export async function partitionPluginMembers(home: string, partitionId: string, pluginIds: readonly string[], everyWithoutCatalog = false): Promise<PartitionPluginMembers> {
  const read = await readPartitionMembership(home, catalog => cachedProjectReachablePlugins(catalog, partitionId), everyWithoutCatalog);
  if (read.state === "every") return { members: pluginIds, known: true };
  if (read.state === "unknown") return { members: pluginIds.filter(pluginId => !builtinPluginByManifestId(pluginId)), known: false };
  const reachable = read.value;
  return { members: pluginIds.filter(pluginId => {
    const entry = builtinPluginByManifestId(pluginId);
    return !entry || pluginReachable(entry, reachable);
  }), known: true };
}

/** Compare what the supervisor is expected to run on either side of the committed Catalog change. */
export function changedProjectPluginEnablement(before: ProjectPluginMembership, after: ProjectPluginMembership): ReadonlyMap<string, boolean> {
  const previous = projectMembershipReach(before), saved = projectMembershipReach(after);
  const changed = new Map<string, boolean>();
  for (const entry of PLATFORM_PLUGIN_REGISTRATIONS) {
    if (!entry.project_runtime) continue;
    const desired = pluginReachable(entry, saved);
    if (desired !== pluginReachable(entry, previous)) changed.set(entry.manifest.plugin_uuid, desired);
  }
  return changed;
}

/** Only uninstall suppresses project startup (BL-755, Root choice A). Stored disabled records are retried under their existing grants. */
export function installationSwitchedOff(platform: Pick<PluginPlatform, "runtime">, pluginId: string): boolean {
  return platform.runtime.list().some(record => record.plugin_id === pluginId && record.state === "uninstalled");
}

/**
 * Serialize reads with activation changes, so an earlier enable cannot outlive a later disable. Requests that queue while a round waits its
 * turn share that round: it reads the catalog only after every one of them asked, so none consumes a reading older than its request (BCC-04).
 * A round that has started reading is never joined, and a finished or failed one is never reused.
 */
export function projectPluginEnablementRefresh(
  platform: PluginPlatform,
  home: string | undefined,
  projectId: string,
  onDisabled?: (pluginId: string) => void,
): () => Promise<ProjectPluginRefreshResult | null> {
  const pending = new Map<string, { desired: boolean; install: InstallIdentity | null }>();
  let tail: Promise<unknown> = Promise.resolve();
  let queued: Promise<ProjectPluginRefreshResult | null> | undefined;
  let lastStamp: string | null = null;
  let lastEnabled: ReadonlyMap<string, boolean> | undefined;
  const resetCache = (): null => {
    lastStamp = null;
    lastEnabled = undefined;
    return null;
  };
  return () => {
    if (queued) return queued;
    const next = tail.then(async () => {
      queued = undefined;
      const catalog = home ? pluginCatalogFor(home) : undefined;
      if (!catalog || !home) return resetCache();
      const read = await catalog({ homeDirectory: home }, value => {
        const stamp = projectReachStamp(value);
        if (pending.size === 0 && stamp !== null && stamp === lastStamp && lastEnabled !== undefined) {
          return { stamp, enabled: lastEnabled };
        }
        const reachable = cachedProjectReachablePlugins(value, projectId);
        return { stamp, enabled: reachable ? enablementMap(reachable) : undefined };
      });
      const enabled = read.enabled;
      if (!enabled) return resetCache();
      const active = new Set(platform.supervisor.enabledPluginIds());
      const unfinished: ProjectPluginRefreshFailure[] = [];
      let switched = false;
      for (const { plugin_id } of platform.supervisor.states()) {
        const previous = pending.get(plugin_id);
        const desired = enabled.get(plugin_id);
        if (!previous && (desired === undefined || desired === active.has(plugin_id))) continue;
        switched = true;
        // An earlier switch may await plugin code while the Catalog changes.
        const latest = await projectPluginEnablement(home, projectId);
        if (latest.state !== "known") return resetCache();
        const wanted = latest.value.get(plugin_id);
        const state = platform.supervisor.state(plugin_id);
        if (wanted === undefined || !state) { pending.delete(plugin_id); continue; }
        const install = readInstallation(platform, plugin_id, state.install_id);
        const resuming = previous?.desired === wanted && sameInstallation(previous.install, install);
        if (!resuming) pending.delete(plugin_id);
        const isActive = platform.supervisor.enabledPluginIds().includes(plugin_id);
        if (!resuming && wanted === isActive) continue;
        // Membership alone cannot restart an explicitly uninstalled plugin (BL-755).
        if (wanted && (install?.state === "uninstalled" || (!install && installationSwitchedOff(platform, plugin_id)))) {
          pending.delete(plugin_id);
          continue;
        }
        const refusal = wanted ? enableRefusal(state, install) : undefined;
        if (refusal !== undefined) { unfinished.push({ plugin_id, desired_enabled: wanted, reason: refusal }); continue; }
        pending.set(plugin_id, { desired: wanted, install: installationIdentity(install) });
        const reason = wanted ? await enableProjectPlugin(platform, plugin_id) : await disableProjectPlugin(platform, plugin_id, install, isActive);
        if (reason === undefined) {
          pending.delete(plugin_id);
          if (!wanted) onDisabled?.(plugin_id);
          continue;
        }
        unfinished.push({ plugin_id, desired_enabled: wanted, reason });
        const current = readInstallation(platform, plugin_id, platform.supervisor.state(plugin_id)?.install_id);
        if (!install) pending.set(plugin_id, { desired: wanted, install: installationIdentity(current) });
        else if (!sameInstallation(install, current)) pending.delete(plugin_id);
      }
      if (!switched && unfinished.length === 0 && pending.size === 0 && read.stamp !== null) {
        lastStamp = read.stamp;
        lastEnabled = enabled;
      } else {
        lastStamp = null;
        lastEnabled = undefined;
      }
      return unfinished;
    });
    queued = next; tail = next.then(() => undefined, () => undefined);
    return next;
  };
}

/** One switch a refresh could not finish; only `ProjectPluginRefreshResult` leaves this module. */
interface ProjectPluginRefreshFailure {
  readonly plugin_id: string;
  readonly desired_enabled: boolean;
  readonly reason: string;
}

export type ProjectPluginRefreshResult = readonly ProjectPluginRefreshFailure[];

type InstallIdentity = Pick<PluginInstanceRecord, "install_id" | "installation_generation">;

function installationIdentity(install: PluginInstanceRecord | null): InstallIdentity | null {
  return install && { install_id: install.install_id, installation_generation: install.installation_generation };
}

function sameInstallation(first: InstallIdentity | null, current: InstallIdentity | null): boolean {
  return first?.install_id === current?.install_id && first?.installation_generation === current?.installation_generation;
}

function readInstallation(platform: PluginPlatform, pluginId: string, installId: string | null | undefined): PluginInstanceRecord | null {
  if (!installId) return null;
  const record = platform.runtime.get(installId);
  if (record.install_id !== installId || record.plugin_id !== pluginId) throw pluginErrors.install_replaced("项目插件的运行实例与安装记录不一致");
  return record;
}

function enableRefusal(state: PluginSupervisorState, install: PluginInstanceRecord | null): string | undefined {
  if (state.status === "blocked") return state.message ?? "插件的依赖未满足";
  if (install?.state === "quarantined") return "插件已隔离，需要解除隔离后才能启用";
}

async function enableProjectPlugin(platform: PluginPlatform, pluginId: string): Promise<string | undefined> {
  const state = await platform.supervisor.enable(pluginId);
  if (state.status !== "running") return state.message ?? "插件启用未完成";
}

function alreadyStopped(install: PluginInstanceRecord): boolean {
  return install.state === "disabled" || install.state === "uninstalled" || install.state === "quarantined";
}

async function disableProjectPlugin(platform: PluginPlatform, pluginId: string, install: PluginInstanceRecord | null, active: boolean): Promise<string | undefined> {
  if (active) platform.supervisor.revoke(pluginId);
  // A crashed or never-started installation still needs its disabled record. A quarantine stays in place (RAC-1120).
  if (!install || alreadyStopped(install)) return;
  try {
    const { install: stopped } = await platform.runtime.stop(install.install_id);
    if (!sameInstallation(install, stopped) || stopped.plugin_id !== pluginId) throw pluginErrors.install_replaced("停用的插件安装已变化");
  } catch (error) {
    if (error instanceof ActionError) {
      if (error.code === "plugin.state_invalid") {
        const current = readInstallation(platform, pluginId, install.install_id);
        if (current && sameInstallation(install, current) && alreadyStopped(current)) return;
      } else if (error.code !== "plugin.executor_failed") {
        throw error;
      }
      return error.message;
    }
    return "插件停用未完成";
  }
}

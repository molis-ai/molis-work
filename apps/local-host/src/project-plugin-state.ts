import { AsyncLocalStorage } from "node:async_hooks";
import type { ActionAvailability, ActionCallContext, ActionError, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { partitionReachesPlugin, pluginReachDirectory, type PluginDeclaration } from "./effective-plugin-manifests.js";
import { everyShippedPluginWithoutCatalog, fixtureDeclarationsFor, pluginCatalogFor } from "./home-side.js";
import { hasPackage, isAvailableInstallState } from "./installed-release.js";
import { pluginStopReason } from "./partition-plugin-scope.js";
import { DISABLED_IN_PROJECT, pluginOffHere, pluginsHeldBack } from "./plugin-install-records.js";
import type { PluginPlatform, PluginPlatformEntry } from "./plugin-platform.js";
import { PREINSTALLED_PACKAGES } from "./preinstalled-packages.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import type { LocalProjectDatabase } from "./project-database-schema.js";
import type { ProjectPluginPorts } from "./project-plugins.js";
import { resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

// What runs of a project's plugins now, its catalog membership, and action availability.
// A leaf: `project-plugins.ts` starts, refreshes and releases plugins and keeps these tables;
// pages, words and the permission service ask here and can start nothing.

export interface ProjectPluginState {
  /**
   * The plugin ids this project's Runtime is meant to run, known before it starts: a plugin listed here and not running is
   * unavailable, not absent, even when the whole partition failed to open.
   */
  plugins?: readonly string[];
  /** Why opening the partition's plugins failed. Whether one plugin runs is that plugin's own state (`projectPluginProblem`). */
  failure?: Pick<ActionError, "code" | "kind" | "text_args" | "details" | "recovery"> & { text_key: string };
  /** Opening diagnostic for the installer. Pages resolve the failure in the reader's language. */
  readonly error?: string;
  updateObservers?(): void;
  stopObservers?(): void;
  refreshEnablement?(reason?: "open" | "refresh"): Promise<ProjectPluginRefreshResult | null>;
  /** The `consentRevision` this project last reconciled its default wirings at. */
  reconciledAt?: number;
  /** This partition's view of the per-partition assembly: every project plugin runs as its own (plugin, partition) instance. */
  partitions?: ProjectPartitionPlugins;
}

/** The plugins of a project that run as their own (plugin, partition) instance, as one project reads them. */
export interface ProjectPartitionPlugins {
  /** Whether this plugin runs per partition (whether or not it runs here now). */
  runs(pluginId: string): boolean;
  platform(pluginId: string): PluginPlatform | undefined;
  platforms(): PluginPlatform[];
  failure(pluginId: string): { reason: string; code: string | null; text_key?: string; text_args?: ActionError["text_args"]; details?: Readonly<Record<string, number>> } | undefined;
}

/**
 * Why one plugin of the project is not running, or null when it runs: the project refused its database, or the supervisor's own
 * state says why. Every plugin is read the same way; `reason` is null when nothing says why (the project does not run it at all).
 */
export function projectPluginProblem(state: ProjectPluginState, pluginId: string): { readonly reason: string | null } | null {
  const platform = projectPluginPlatform(state, pluginId), active = platform?.supervisor.state(pluginId);
  if (active?.status === "running") return null;
  // The platform's words for why it stopped (`pluginStopReason`), never the message its start threw.
  return {
    reason: (platform ? pluginStopReason(platform, pluginId) : null)
      ?? state.partitions?.failure(pluginId)?.reason ?? resolveActionErrorText(state.failure),
  };
}

/**
 * The platform a plugin of this project runs on: its own (plugin, partition) instance in the per-partition assembly.
 * None when it is not running now.
 */
export function projectPluginPlatform(state: Pick<ProjectPluginState, "partitions">, pluginId: string): PluginPlatform | null {
  return state.partitions?.platform(pluginId) ?? null;
}

/** A synchronous view of the state of a finished startup. */
export const currentProjectPluginState = (store: LocalProjectDatabase, projectId: string): ProjectPluginState | null =>
  started.get(store)?.get(projectId)?.current ?? null;

/** The state of the project's plugins when they are running; never starts them. */
export async function runningProjectPluginState(store: LocalProjectDatabase, projectId: string): Promise<ProjectPluginState | null> {
  const opening = started.get(store)?.get(projectId);
  return opening ? opening.ready : null;
}

/** Every (plugin, partition) instance running in this project now. */
export function projectPluginPlatforms(state: Pick<ProjectPluginState, "partitions">): PluginPlatform[] {
  return state.partitions?.platforms() ?? [];
}

/** One project whose plugins were asked to start: the ports they run on, and the state they settle in. */
export type StartedProject = { ports: ProjectPluginPorts; ready: Promise<ProjectPluginState>; current?: ProjectPluginState };
/** Written only by `project-plugins.ts`, which starts and releases them. */
export const started = new WeakMap<LocalProjectDatabase, Map<string, StartedProject>>();

/** Every (plugin, partition) instance running in this project now; never starts one. */
export async function runningProjectPluginPlatforms(store: LocalProjectDatabase, projectId: string): Promise<PluginPlatform[]> {
  const opening = started.get(store)?.get(projectId);
  return opening ? projectPluginPlatforms(await opening.ready) : [];
}

/** The platform this plugin of the project runs on now, when the project's plugins are running; never starts one. */
export async function runningPluginPlatform(store: LocalProjectDatabase, projectId: string, pluginId: string): Promise<PluginPlatform | null> {
  const opening = started.get(store)?.get(projectId);
  return opening ? projectPluginPlatform(await opening.ready, pluginId) : null;
}

/**
 * Every platform running plugins for a partition now, from its creation until its stop, its plugins' starts included (batch 113 P3): the one
 * list of a partition's platforms, read by the Host's permission service as the partition's enabled set, so a plugin's start is served like
 * its later calls. A platform joins it when it is created (`platformRuns`) and leaves when it stops.
 */
const live = new WeakMap<LocalProjectDatabase, Map<string, Set<PluginPlatform>>>();
const liveIn = new WeakMap<PluginPlatform, Set<PluginPlatform>>();
export function platformRuns(ports: Pick<ProjectPluginPorts, "store" | "projectId">, platform: PluginPlatform): PluginPlatform {
  const partitions = live.get(ports.store) ?? new Map<string, Set<PluginPlatform>>();
  live.set(ports.store, partitions);
  const set = partitions.get(ports.projectId) ?? new Set<PluginPlatform>();
  partitions.set(ports.projectId, set);
  set.add(platform); liveIn.set(platform, set);
  return platform;
}
export function platformStopped(platform: PluginPlatform): void { liveIn.get(platform)?.delete(platform); }
export const currentProjectPluginPlatforms = (store: LocalProjectDatabase, projectId: string): PluginPlatform[] => [...live.get(store)?.get(projectId) ?? []];

/** The action handle the project's platform registers its plugins' actions with: whoever runs plugins on it registers through the same one. */
export const projectPlatformActions = (store: LocalProjectDatabase, projectId: string) => started.get(store)?.get(projectId)?.ports.actions;

/** Whether the project's plugins are still starting, or one of them has work running that closing the project would end. */
export function projectPluginsHaveWork(store: LocalProjectDatabase, projectId: string): boolean {
  const opening = started.get(store)?.get(projectId);
  return !!opening && (!opening.current || projectPluginPlatforms(opening.current).some(platform => platform.hasProjectWork(projectId)));
}

/** Synchronous count of active background executions and command-kept jobs in this project's built-in plugins. */
export function projectPluginsActiveWorkCount(store: LocalProjectDatabase, projectId: string): number {
  const current = started.get(store)?.get(projectId)?.current;
  return current ? projectPluginPlatforms(current).reduce((sum, platform) => sum + platform.activeWorkCount(), 0) : 0;
}

type ReachCatalog = Pick<MolisWorkProjectCatalog, "projectPluginMembership"> & {
  readonly listPartitions?: MolisWorkProjectCatalog["listPartitions"];
  readonly disabledPartitionPlugins?: (partitionId: string) => readonly string[];
  readonly projectPluginRemovals?: MolisWorkProjectCatalog["projectPluginRemovals"];
  readonly catalogDataStamp?: () => string | null;
  readonly homeDirectory?: string;
};

interface ProjectMembership {
  readonly stored: { plugins: readonly string[]; disabled: readonly string[] };
  readonly members: ReadonlySet<string>;
  readonly disabled: ReadonlySet<string>;
  readonly removed: ReadonlySet<string>;
}

const projectReachCache = new WeakMap<object, Map<string, { stamp: string; value: ProjectMembership | null }>>();

/** Assembly, installed packages and action discovery use the same membership, only while its live catalog stamp agrees. */
export function projectMembership(catalog: ReachCatalog, projectId: string): ProjectMembership | null {
  // What the Home holds back here is no change of the catalog's.
  const stampNow = () => { const stamp = catalog.catalogDataStamp?.(); return stamp == null || catalog.homeDirectory === undefined ? stamp : [stamp, ...pluginsHeldBack(catalog.homeDirectory, projectId)].join(" "); };
  const before = stampNow();
  const cached = projectReachCache.get(catalog)?.get(projectId);
  if (cached && cached.stamp === before) return cached.value;
  const value = readProjectMembership(catalog, projectId);
  // A catalog inside a transaction has no stamp and must always be read directly.
  if (before != null && stampNow() === before) {
    let entries = projectReachCache.get(catalog);
    if (!entries) projectReachCache.set(catalog, entries = new Map());
    entries.set(projectId, { stamp: before, value });
    while (entries.size > 64) entries.delete(entries.keys().next().value!);
  }
  return value;
}

function readProjectMembership(catalog: ReachCatalog, projectId: string): ProjectMembership | null {
  if (catalog.listPartitions && !catalog.listPartitions().some(row => row.project_id === projectId)) return null;
  try {
    const { plugins } = catalog.projectPluginMembership(projectId);
    const disabled = catalog.disabledPartitionPlugins?.(projectId) ?? [];
    const members = new Set(plugins);
    const removed = new Set(catalog.projectPluginRemovals?.(projectId).filter(id => !members.has(id)));
    return { stored: { plugins, disabled }, members, disabled: new Set(disabled), removed };
  } catch (error) {
    // Deleted or standalone projects have no catalog installation; never crash MCP discovery or grant access.
    if ((error as { code?: string })?.code === "catalog.project_not_found") return null;
    throw error;
  }
}

type ReachState = "reachable" | "outside" | "unavailable" | undefined;

export function projectReachState(catalog: ReachCatalog, projectId: string, home = catalog.homeDirectory, directory?: ReadonlyMap<string, PluginDeclaration>) {
  const membership = projectMembership(catalog, projectId);
  const reachable = membership?.members ?? null, disabled = membership?.disabled ?? new Set<string>();
  const fixtures = new Set(fixtureDeclarationsFor(home, "project").map(entry => entry.definition.manifest.plugin_uuid));
  return (pluginId: string): ReachState => {
    if (!isPluginUuid(pluginId)) return undefined;
    if (disabled.has(pluginId)) return "outside";
    directory ??= pluginReachDirectory(home);
    const entry = directory.get(pluginId);
    if (!entry) {
      // An old action cannot finish a write after removal, even if the installation disappeared too.
      if (membership?.removed.has(pluginId)) return "outside";
      if (fixtures.has(pluginId) && !PREINSTALLED_PACKAGES.has(pluginId)) return reachable && !disabled.has(pluginId) ? "reachable" : "outside";
      return reachable?.has(pluginId) ? "unavailable" : undefined;
    }
    if (!entry.manifest || entry.record && !isAvailableInstallState(entry.record)) return "unavailable";
    // R8, C-10: only Host-injected test fixtures outside the build catalog run without a catalog membership.
    const member = partitionReachesPlugin(pluginId, entry.manifest, reachable, disabled, fixtures.has(pluginId) && !PREINSTALLED_PACKAGES.has(pluginId) && !hasPackage(entry.record));
    return member ? "reachable" : "outside";
  };
}

/** A missing installation has no project verdict. A withdrawn installation cannot be reached through a saved membership. */
export function projectPluginJudge(catalog: ReachCatalog, projectId: string, home = catalog.homeDirectory) {
  const judge = projectReachState(catalog, projectId, home);
  return (pluginId: string): boolean | undefined => {
    const state = judge(pluginId);
    return state === undefined ? undefined : state === "reachable";
  };
}

/** Installation failures belong to the runtime. Only a project membership refusal is reported as a project switch. */
export function projectActionAvailability(withCatalog: LocalWebCatalogRunner, homeDirectory: string) {
  const projectPolicy = (projectId: string) => withCatalog({ homeDirectory }, catalog => {
    const judge = projectReachState(catalog, projectId, homeDirectory);
    return ({ provider }: Pick<ActionView, "provider">): ActionAvailability =>
      provider.plugin_id && judge(provider.plugin_id) === "outside" ? pluginOffHere(homeDirectory, projectId, provider.plugin_id) : { available: true };
  });
  const homePolicy = () => {
    let directory: ReadonlyMap<string, PluginDeclaration> | undefined;
    return ({ provider }: Pick<ActionView, "provider">): ActionAvailability => {
      if (!isPluginUuid(provider.plugin_id)) return { available: true };
      directory ??= pluginReachDirectory(homeDirectory);
      return directory.has(provider.plugin_id) ? DISABLED_IN_PROJECT : { available: true };
    };
  };
  const livePolicy = (caller: ActionCallContext, action: Pick<ActionView, "provider">): ActionAvailability | Promise<ActionAvailability> => {
    if (!isPluginUuid(action.provider.plugin_id)) return { available: true };
    return caller.project_id == null ? homePolicy()(action) : projectPolicy(caller.project_id).then(judge => judge(action));
  };
  return Object.assign(livePolicy, {
    snapshotForDiscovery: async (caller: ActionCallContext) => {
      const judge = caller.project_id == null ? homePolicy() : await projectPolicy(caller.project_id);
      return (_caller: ActionCallContext, action: Pick<ActionView, "provider">) => judge(action);
    },
  });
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

interface MembershipRound {
  home: string;
  runner: ReturnType<typeof pluginCatalogFor>;
  catalog?: MolisWorkProjectCatalog;
}
const membershipCatalog = new AsyncLocalStorage<MembershipRound>();

/** Borrow one connection for the round. After each await, membership is still read live, including at lease acquisition. */
export async function withPartitionMembershipCatalog<T>(home: string, run: () => Promise<T>): Promise<T> {
  const runner = pluginCatalogFor(home);
  const current = membershipCatalog.getStore();
  if (!runner || (current?.home === home && current.runner === runner && current.catalog)) return run();
  return runner({ homeDirectory: home }, async catalog => {
    const loan: MembershipRound = { home, runner, catalog };
    try { return await membershipCatalog.run(loan, run); }
    finally { loan.catalog = undefined; }
  });
}

/** Reads a partition's membership from the Home's project catalog; `read` answers null when the catalog does not list the partition. */
export async function readPartitionMembership<T>(
  home: string,
  read: (catalog: MolisWorkProjectCatalog) => T | null,
  everyWithoutCatalog = false,
): Promise<PartitionMembershipRead<T>> {
  const catalog = pluginCatalogFor(home);
  if (!catalog) return { state: everyWithoutCatalog || everyShippedPluginWithoutCatalog(home) ? "every" : "unknown" };
  const loan = membershipCatalog.getStore();
  let value: T | null;
  if (loan?.home === home && loan.runner === catalog && loan.catalog) {
    loan.catalog.assertCurrentSchema();
    value = read(loan.catalog);
  } else value = await catalog({ homeDirectory: home }, read);
  return value === null ? { state: "unknown" } : { state: "known", value };
}

/** A partition's stored membership and its explicit off switches, both keyed by UUID. */
export interface PartitionPluginMembershipSet {
  readonly members: ReadonlySet<string>;
  readonly disabled: ReadonlySet<string>;
  readonly removed: ReadonlySet<string>;
}

/** Reads a partition's member and disabled plugin UUID sets from the project catalog. */
export async function readPartitionPluginMembershipSet(
  home: string | undefined,
  partitionId: string,
  everyWithoutCatalog = false,
): Promise<PartitionMembershipRead<PartitionPluginMembershipSet>> {
  if (!home) return { state: "unknown" };
  return readPartitionMembership(home, catalog => projectMembership(catalog, partitionId), everyWithoutCatalog);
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

/** Which of a partition's plugins it enables now, and whether that was read from the catalog at all. */
export interface PartitionPluginMembers {
  readonly members: readonly string[];
  /** Explicitly disabled or removed here, or a stopped Host fixture. */
  readonly off: ReadonlySet<string>;
  /** False when the membership is unknown (`PartitionMembershipRead`): nothing is stopped or disabled because of it. */
  readonly known: boolean;
}

/**
 * The plugins of `entries` (every available installation of the Home, and the Host's fixtures) this partition enables now (`PG-013`,
 * `P0-1 / host-01`): all go through `readPartitionPluginMembershipSet` (`C-09` fail-closed while membership is unknown); personal-scope
 * packages remain active across partitions unless disabled in `partition_plugins`. Only an explicit removal, switch or Host fixture
 * reserves a disabled action here. A package installed only in another partition never publishes its actions here.
 */
export async function partitionPluginMembers(
  home: string,
  partitionId: string,
  entries: ReadonlyMap<string, Pick<PluginPlatformEntry, "definition">>,
  fixtures: ReadonlySet<string>,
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
    return { members: pluginIds.filter(id => fixtures.has(id)), off: new Set(), known: false };
  }
  const { members: catalogMembers, disabled, removed } = read.value;
  const members = pluginIds.filter(id => partitionReachesPlugin(id, entries.get(id)!.definition.manifest,
    catalogMembers, disabled, fixtures.has(id)));
  const off = new Set([...fixtures, ...disabled, ...removed]);
  for (const id of members) off.delete(id);
  return { members, off, known: true };
}

/** Compare what the supervisor is expected to run on either side of the committed Catalog change. */
export function changedProjectPluginEnablement(before: readonly string[], after: readonly string[]): ReadonlyMap<string, boolean> {
  const previous = new Set(before), saved = new Set(after);
  const changed = new Map<string, boolean>();
  for (const id of new Set([...previous, ...saved])) {
    const desired = saved.has(id);
    if (desired !== previous.has(id)) changed.set(id, desired);
  }
  return changed;
}

/** Only uninstall suppresses project startup (BL-755, Root choice A). Stored disabled records are retried under their existing grants. */
export function installationSwitchedOff(platform: Pick<PluginPlatform, "installRecords">, pluginId: string): boolean {
  const record = platform.installRecords.get(pluginId);
  return record?.plugin_id === pluginId && record.state === "uninstalled";
}

/** One switch a refresh could not finish; only `ProjectPluginRefreshResult` leaves this module. */
interface ProjectPluginRefreshFailure {
  readonly plugin_id: string;
  readonly desired_enabled: boolean;
  readonly reason: string;
}

export type ProjectPluginRefreshResult = readonly ProjectPluginRefreshFailure[];

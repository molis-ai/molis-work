import { inLanguagePreview, languagePreviewUnavailable } from "./web-locale.js";
import { scheduleServiceFor } from "./project-clock.js";
import type { ProjectVersionStores } from "./project-version-stores.js";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginPlatform, type PluginPlatform, type PluginPlatformEntry } from "./plugin-platform.js";
import type { DemoAcceptanceRequest } from "./plugin-demo-seed.js";
import { closePlugin, supervisedInstall } from "./plugin-platform-close.js";
import { noteProjectOpened, noteProjectReleased } from "./running-project-platforms.js";
import type { LocalProjectDatabase } from "./project-database.js";
import { installIdentity, SqlitePluginPrivateStorage } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginDependencyCheck } from "./plugin-actions-client.js";
import { consentRevision } from "./consent-revision.js";
import { bindDeclaredDefaults } from "./plugin-default-bindings.js";
import { afterTransaction } from "@molis-ai/molis-work-module-artifacts";
import { hostLog } from "./host-log.js";
import { pluginStopReason } from "./plugin-stop-words.js";
import { registeredNativePlugin } from "./native-plugin-release-artifact.js";
import { fixtureAdmission, fixtureDeclarationsFor, installedFixturesFor, pluginHomeFor, projectFixtureEntries } from "./home-side.js";
import { installationSwitchedOff, projectPluginEnablement, projectPluginEnablementRefresh, type ProjectPluginRefreshResult } from "./project-plugin-enablement.js";
import { projectPluginDatabaseRefusal, withoutRefusedPlugins } from "./project-plugin-databases.js";
import { reviewSettlementForwarder, type ObserveReviewSettlements } from "./review-settlement-events.js";
import { continuationForwarder, type ObserveContinuations } from "./agent-continuation-starts.js";
import { builtinPluginByManifestId, projectRuntimeDeclarations } from "./plugin-registry.js";
import { assembledPerPartition, PARTITION_MAIN_GROUP, type PartitionPluginScope } from "./partition-plugin-assembly.js";
import { existingPartitionPluginHost, partitionPluginHostFor, partitionPluginMembershipChanged, releasePartitionPlugins, type PartitionPeers, type PartitionPluginInstance } from "./partition-plugin-host.js";
import type { PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";

export interface ProjectPluginPorts {
  /** Settled person-reviewed plugin operations, sent to the installation that asked as `host.review.settled@1` (X-6). */
  observeReviewSettlements?: ObserveReviewSettlements;
  /** Continuations of the project's plugins' Agent sessions that may go on, sent to the owner as `host.agent.continuation.ready@1`. */
  observeContinuations?: ObserveContinuations;
  store: LocalProjectDatabase;
  /** The library's 成果库 and process items: the runtime's one pair, which the platform writes through too (D3). */
  artifacts: ProjectVersionStores["artifacts"];
  processItems: ProjectVersionStores["processItems"];
  projectId: string;
  actorId: string;
  dependencyCheck?: PluginDependencyCheck;
  actions: import("./plugin-platform.js").PluginPlatformOptions["actions"];
  /** The Host's permission service for the platform services this partition's plugins use (batch 113 P3). */
  servicePermits?: import("./plugin-platform.js").PluginPlatformOptions["servicePermits"];
  /**
   * Given only by a disposable Host built to run every shipped plugin (`membersWithoutCatalog`: a test's, the demo seed's throwaway Home, the
   * plugin-development door's own Home; never a Host that serves a person's Home, RAC-995). Its being built so is the setup that turns them on,
   * so it is recorded as the person's enable of the shipped plugins about to start (决定 70 行为即授权, 统筹 12-05 ruling): only what has no
   * record yet, so a refusal already there stays.
   */
  consentEveryMember?: (pluginIds: readonly string[]) => Promise<void>;
  routePrefix?: string;
  homeDirectory?: string;
  /**
   * Tests only, for a platform a test starts with no Host (the Host's own option `membersWithoutCatalog` does it for every platform a
   * Host starts): while no catalog is bound, every plugin the app ships is a member. A Host never sets it here (RAC-995).
   */
  membersWithoutCatalog?: "every shipped plugin";
  /** Definitions a test installs into this platform by hand, which its Runtime then admits to the process (S-75 ⑥); none in production. */
  installedByHand?: ReadonlySet<PluginDefinition>;
  /** Protected Host review seam for a plugin's `demo_seed` when its sample needs accepted requirements. */
  acceptDemoRequirements?: (items: readonly DemoAcceptanceRequest[]) => Promise<void>;
}

export interface ProjectPluginState {
  platform: PluginPlatform | null;
  /**
   * The plugin ids this project's Runtime is meant to run, known before it starts: a plugin listed here and not running is
   * unavailable, not absent, even when the whole platform failed.
   */
  plugins?: readonly string[];
  /** Why the platform itself did not start. Whether one plugin runs is that plugin's own state (`projectPluginProblem`). */
  error?: string;
  updateObservers?(): void;
  stopObservers?(): void;
  refreshEnablement?(): Promise<ProjectPluginRefreshResult | null>;
  /** The `consentRevision` this project last reconciled its default wirings at. */
  reconciledAt?: number;
  /** This partition's view of the per-partition assembly: the plugins it runs per partition and their instances here (batch 107). */
  partitions?: ProjectPartitionPlugins;
}

/** The plugins of a project that run as their own (plugin, partition) instance, as one project reads them. */
export interface ProjectPartitionPlugins {
  /** Whether this plugin runs per partition (whether or not it runs here now). */
  runs(pluginId: string): boolean;
  platform(pluginId: string): PluginPlatform | undefined;
  platforms(): PluginPlatform[];
  failure(pluginId: string): { reason: string; code: string | null } | undefined;
}

/**
 * Why one plugin of the project is not running, or null when it runs: the project refused its database, or the supervisor's own
 * state says why. Every plugin is read the same way; `reason` is null when nothing says why (the project does not run it at all).
 */
export function projectPluginProblem(state: ProjectPluginState, store: LocalProjectDatabase, pluginId: string): { readonly reason: string | null } | null {
  const platform = projectPluginPlatform(state, pluginId), active = platform?.supervisor.state(pluginId);
  if (active?.status === "running") return null;
  // The platform's words for why it stopped (`pluginStopReason`), never the message its start threw.
  return { reason: projectPluginDatabaseRefusal(store.db, pluginId)?.message ?? (platform ? pluginStopReason(platform, pluginId) : null)
    ?? state.partitions?.failure(pluginId)?.reason ?? state.error ?? null };
}

/**
 * The platform a plugin of this project runs on: its own instance when it keeps a library in each partition (the per-partition assembly,
 * batch 107), else the project's platform. None when it runs on neither now.
 */
export function projectPluginPlatform(state: Pick<ProjectPluginState, "platform" | "partitions">, pluginId: string): PluginPlatform | null {
  if (state.partitions?.runs(pluginId)) return state.partitions.platform(pluginId) ?? null;
  return state.platform;
}

/** A synchronous view of the state of a finished startup. */
export const currentProjectPluginState = (store: LocalProjectDatabase, projectId: string): ProjectPluginState | null =>
  started.get(store)?.get(projectId)?.current ?? null;

/** The state of the project's plugins when they are running; never starts them. */
export async function runningProjectPluginState(store: LocalProjectDatabase, projectId: string): Promise<ProjectPluginState | null> {
  const opening = started.get(store)?.get(projectId);
  return opening ? opening.ready : null;
}

/** Every platform this project's plugins run on now: the project's own, then each per-partition instance in it. */
export function projectPluginPlatforms(state: Pick<ProjectPluginState, "platform" | "partitions">): PluginPlatform[] {
  return [...state.platform ? [state.platform] : [], ...state.partitions?.platforms() ?? []];
}

type StartedProject = { ports: ProjectPluginPorts; ready: Promise<ProjectPluginState>; current?: ProjectPluginState };
const started = new WeakMap<LocalProjectDatabase, Map<string, StartedProject>>();
/** A project's plugin platform when it is already running; never starts one. */
export async function runningProjectPlatform(store: LocalProjectDatabase, projectId: string): Promise<PluginPlatform | null> {
  const opening = started.get(store)?.get(projectId);
  return opening ? (await opening.ready).platform : null;
}

/** Every platform this project's plugins run on now (the project's, and each per-partition instance in it); never starts one. */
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
 * its later calls. A platform joins it when it is created (`running`) and leaves when it stops.
 */
const live = new WeakMap<LocalProjectDatabase, Map<string, Set<PluginPlatform>>>();
const liveIn = new WeakMap<PluginPlatform, Set<PluginPlatform>>();
function running(ports: ProjectPluginPorts, platform: PluginPlatform): PluginPlatform {
  const partitions = live.get(ports.store) ?? new Map<string, Set<PluginPlatform>>();
  live.set(ports.store, partitions);
  const set = partitions.get(ports.projectId) ?? new Set<PluginPlatform>();
  partitions.set(ports.projectId, set);
  set.add(platform); liveIn.set(platform, set);
  return platform;
}
export const currentProjectPluginPlatforms = (store: LocalProjectDatabase, projectId: string): PluginPlatform[] => [...live.get(store)?.get(projectId) ?? []];

/** The action handle the project's platform registers its plugins' actions with: whoever runs plugins on it registers through the same one. */
export const projectPlatformActions = (store: LocalProjectDatabase, projectId: string) => started.get(store)?.get(projectId)?.ports.actions;

/** A synchronous view of a finished startup, for reads that cannot wait for plugin activation. */
export const currentProjectPlatform = (store: LocalProjectDatabase, projectId: string) =>
  started.get(store)?.get(projectId)?.current?.platform ?? null;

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

/** Reconcile through the project's existing queue without starting a plugin platform. */
export async function refreshRunningProjectPlugins(store: LocalProjectDatabase, projectId: string): Promise<ProjectPluginRefreshResult | null> {
  const opening = started.get(store)?.get(projectId);
  if (!opening) return null;
  const state = await opening.ready;
  const result = await state.refreshEnablement?.();
  if (result == null) throw new ActionError("actions.service_unavailable", "项目插件平台当前无法刷新");
  return result;
}

/** Drops a project's platform, so a closed project does not keep one alive. */
export async function releaseProjectPlugins(store: LocalProjectDatabase, projectId: string): Promise<void> {
  const boards = started.get(store);
  const opening = boards?.get(projectId);
  if (!opening) {
    await releasePartitionPlugins(store, projectId);
    return;
  }
  boards!.delete(projectId);
  noteProjectReleased(opening);
  const record = await opening.ready;
  released.add(record);
  record.stopObservers?.();
  const failures: unknown[] = [];
  // Every instance of the partition runs on this store, the main-library group's included, so they stop before it closes.
  await releasePartitionPlugins(store, projectId).catch(error => { failures.push(error); });
  await homelessInstances.get(record)?.stop().catch(error => { failures.push(error); });
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "项目插件停止失败");
}

async function stopProjectPlugins(platform: PluginPlatform, projectId: string): Promise<void> {
  try { await stopPlatformPlugins(platform, projectId); } finally { liveIn.get(platform)?.delete(platform); }
}

async function stopPlatformPlugins(platform: PluginPlatform, projectId: string): Promise<void> {
  const failures: unknown[] = [];
  // Each step is isolated: a failure to stop the jobs or close the coordination still closes every plugin, and is reported with them.
  try { await platform.stopProjectJobs(projectId); } catch (error) { failures.push(error); }
  try { await platform.closeCoordination(); } catch (error) { failures.push(error); }
  // Closing the project is not switching the plugin off (see closePlugin): the next start runs it, and only a plugin list keeps a
  // project plugin off; stored disabled records are restarted, with grants still checked (BL-755, choice A).
  for (const pluginId of platform.supervisor.enabledPluginIds()) await closePlugin(platform, pluginId, supervisedInstall(platform, pluginId), failures);
  // A project deleted with its runtime still open (MCP, the demo's remove and rebuild: project-deleted-runtime.ts) is closed after its
  // library was unlinked. The Runtime has stopped the plugin by then; only the record of that stop has nowhere to go. In the rollback
  // journal the project library uses for pinning (batch 06 N12) SQLite refuses that write as SQLITE_READONLY_DBMOVED, where WAL used to
  // write it into the unlinked file. Either way nothing is kept, so it is not a failure of the close. This holds on every close, not only
  // a deletion's, on purpose: whatever moved the file, a record written now has nowhere to go. A plugin whose own stop failed there is
  // recorded as crashed by the same write, so that report is dropped with it, which a library that is gone cannot keep anyway.
  const kept = failures.filter(failure => !libraryMoved(failure));
  if (kept.length) throw new AggregateError(kept, "项目插件停止失败");
}

/** SQLite's extended result SQLITE_READONLY_DBMOVED: the database file was renamed or unlinked under the open connection. */
const SQLITE_READONLY_DBMOVED = 1032;
const libraryMoved = (error: unknown) => (error as { errcode?: unknown } | null)?.errcode === SQLITE_READONLY_DBMOVED;

export async function ensureProjectPlugins(ports: ProjectPluginPorts): Promise<ProjectPluginState> {
  const boards = started.get(ports.store) ?? new Map<string, StartedProject>();
  const existing = boards.get(ports.projectId);
  if (existing) {
    if (existing.ports.actorId !== ports.actorId || existing.ports.homeDirectory !== ports.homeDirectory
      || existing.ports.actions.project_id !== ports.actions.project_id) throw new Error("项目插件实例的 Home、用户或项目身份不一致");
    if (inLanguagePreview()) return existing.ready;
    // Entry-point adapters can arrive after headless discovery; identity and storage stay bound.
    for (const key of ["routePrefix", "observeReviewSettlements", "observeContinuations"] as const) {
      if (ports[key] !== undefined) Object.assign(existing.ports, { [key]: ports[key] });
    }
    const state = await existing.ready;
    await state.refreshEnablement?.();
    state.updateObservers?.();
    // Reconcile a changed consent ledger on this next project request; revoking itself does not broadcast to open projects.
    if (state.platform && state.reconciledAt !== consentRevision()) { state.reconciledAt = consentRevision(); bindDeclaredDefaults(state.platform, ports.projectId, ports.actorId); }
    return state;
  }
  if (inLanguagePreview()) throw languagePreviewUnavailable();
  started.set(ports.store, boards);
  const configuration = { ...ports };
  const opening = openPartitionPlugins(configuration);
  const project: StartedProject = { ports: configuration, ready: opening.then(state => { project.current = state; return state; }) };
  boards.set(ports.projectId, project);
  noteProjectOpened(project);
  return project.ready;
}

/** Partition declarations used before the first partition opens, so a due entry can resolve its own plugin on cold start. */
export function declarePartitionPlugins(home: string): void {
  const fixtures = fixtureDeclarationsFor(home, "project");
  // Execution checks for fixtures belong to their partition's opening (`openPartitionPlugins`).
  const sandboxFixtures = new Set(fixtures.filter(entry => entry.definition.execution === "sandbox").map(entry => entry.definition));
  partitionPluginHostFor(home, startPartitionPluginInstance).declare([...projectPluginEntries(), ...fixtures].filter(({ definition }) =>
    assembledPerPartition(definition.manifest) && !sandboxFixtures.has(definition)));
}

/**
 * Opens a partition's plugins on the Home's one per-partition assembly (specs/unified-partition-plugins §4.2 第 2 条, batch 109): a plugin with a
 * library in each partition as its own (plugin, partition) instance, every other plugin of the build (main-library, library-less, the Host's
 * fixtures) as a member of the partition's main-library group instance, all read from the Home's one install table. This is only the door: the
 * state it answers reads the assembly's instances as they are now (`platform` is the group's while it runs), and closing the partition stops them.
 */
async function openPartitionPlugins(ports: ProjectPluginPorts): Promise<ProjectPluginState> {
  const all = [...projectPluginEntries(), ...projectFixtureEntries(ports.homeDirectory)];
  const partitioned = all.filter(entry => assembledPerPartition(entry.definition.manifest));
  const group = all.filter(entry => !assembledPerPartition(entry.definition.manifest));
  const record: ProjectPluginState = { platform: null, plugins: [...group, ...partitioned].map(entry => entry.definition.manifest.plugin_uuid) };
  if (ports.homeDirectory === undefined) return openHomelessPartition(ports, record, group.filter(entry => !entry.definition.manifest.databases?.home));
  const home = ports.homeDirectory, partitionId = ports.projectId;
  const host = partitionPluginHostFor(home, startPartitionPluginInstance);
  host.declare(partitioned);
  host.declareGroup(group);
  host.noteStore(ports.store, partitionId);
  const live = () => existingPartitionPluginHost(home);
  // The group's platform while this opening is the partition's; a released one keeps none.
  Object.defineProperty(record, "platform", { enumerable: true, configurable: true, get: () => released.has(record) ? null : live()?.groupPlatform(partitionId) ?? null });
  const ids = new Set(partitioned.map(entry => entry.definition.manifest.plugin_uuid));
  record.partitions = {
    runs: pluginId => ids.has(pluginId) || !!live()?.signedPlatform(pluginId, partitionId),
    platform: pluginId => live()?.platform(pluginId, partitionId),
    platforms: () => live()?.platforms(partitionId) ?? [],
    failure: pluginId => live()?.failure(pluginId, partitionId),
  };
  record.updateObservers = () => live()?.updateObservers(partitionId);
  record.refreshEnablement = async () => {
    const own = live();
    return own ? own.refresh(partitionId) : null;
  };
  record.reconciledAt = consentRevision();
  try {
    // A plugin that did not start here is unavailable on its own; the partition's other plugins run.
    await host.openPartition(ports);
    if (!host.groupPlatform(partitionId)) record.error = host.failure(PARTITION_MAIN_GROUP, partitionId)?.reason ?? "项目插件平台启动失败";
  } catch (error) {
    try { await releasePartitionPlugins(ports.store, partitionId); }
    catch (cleanupError) { error = new AggregateError([error, cleanupError], "项目插件启动及清理失败"); }
    record.error = error instanceof Error ? error.message : "项目插件平台启动失败";
  }
  return record;
}

/** A library outside any Home (a test's standalone one): its main-library group instance runs on its own, with the install table beside its data. */
async function openHomelessPartition(ports: ProjectPluginPorts, record: ProjectPluginState, group: readonly PluginPlatformEntry[]): Promise<ProjectPluginState> {
  try {
    const instance = await startGroupInstance(ports, group, undefined, undefined);
    record.platform = instance.platform;
    record.updateObservers = instance.updateObservers;
    record.refreshEnablement = instance.refresh;
    record.reconciledAt = consentRevision();
    homelessInstances.set(record, instance);
  } catch (error) {
    record.error = error instanceof Error ? error.message : "项目插件平台启动失败";
  }
  return record;
}
const homelessInstances = new WeakMap<ProjectPluginState, PartitionPluginInstance>();
/** Openings released since: their state no longer reads the partition's instances. */
const released = new WeakSet<ProjectPluginState>();

/**
 * The per-partition assembly's starter (`partition-plugin-assembly.ts`): a platform of its own for one instance in one partition, over that
 * partition's main library, with installation records from the Home's one install table. The main-library group instance (`PARTITION_MAIN_GROUP`)
 * is given every member it may run; a (plugin, partition) instance its one plugin, with its libraries under the partition root. Stopping it stops
 * only that instance. It joins the partition's `peers` the assembly gives it (events, and output ports as sources); started without them (a
 * test's bare instance) it works with no other instance.
 */
export async function startPartitionPluginInstance(ports: ProjectPluginPorts, scope: PartitionPluginScope, entries: readonly PluginPlatformEntry[],
  installDatabase: PluginRuntimeDatabase, peers?: PartitionPeers, options: { keepFailedInstallation?: boolean } = {}): Promise<PartitionPluginInstance> {
  if (scope.partition_id !== ports.projectId) throw new Error("分区插件实例的分区与入口不一致");
  if (scope.plugin_id === PARTITION_MAIN_GROUP) {
    if (entries.some(entry => assembledPerPartition(entry.definition.manifest))) throw new Error("分区独立库插件不进分区主库组");
    return startGroupInstance(ports, entries, installDatabase, peers);
  }
  // A signed package that keeps a library in each partition (ruling (b), batch 109-3) is its own (package, partition) instance, started bare:
  // its installed-plugin host installs, restores and upgrades the package on it as on any platform, and nothing else runs there.
  if (entries.length === 0) {
    const platform = instancePlatform(ports, scope, installDatabase), observers = instanceObservers(platform, ports, peers);
    const stop = () => {
      observers.stop();
      return stopProjectPlugins(platform, ports.projectId);
    };
    return { platform, updateObservers: observers.update, stop };
  }
  const [entry] = entries;
  if (!entry || entries.length !== 1 || entry.definition.manifest.plugin_uuid !== scope.plugin_id || scope.install_id !== installIdentity(entry.definition.manifest)) {
    throw new Error("分区插件实例的插件、安装或分区与入口不一致");
  }
  const platform = instancePlatform(ports, scope, installDatabase);
  const observers = instanceObservers(platform, ports, peers);
  try {
    // Only an uninstall keeps it from running (BL-755): the instance is there, and its routes and actions answer that it is not installed.
    const uninstalled = installationSwitchedOff(platform, scope.plugin_id);
    if (!uninstalled && ports.consentEveryMember && builtinPluginByManifestId(scope.plugin_id)
      && (await projectPluginEnablement(ports.homeDirectory, ports.projectId, ports.membersWithoutCatalog === "every shipped plugin")).state === "every") {
      await ports.consentEveryMember([scope.plugin_id]);
    }
    const report = await platform.start([{ ...entry, enabled: !uninstalled }]);
    // An uninstalled one is held back (`plugin.revoked`), which is not a failed start.
    const failed = uninstalled ? undefined : report.failed.find(item => item.plugin_id === scope.plugin_id) ?? report.blocked.find(item => item.plugin_id === scope.plugin_id);
    // For the partition's assembly (`keepFailedInstallation`), a failed start of a plugin the Runtime holds an installation of (crashed,
    // quarantined, an old build) is the system's stop, kept in this instance's memory as in the main-library group (user decision 2026-11-28,
    // batch 109-3): the instance stays, its routes say why, and its restart, release-quarantine and upgrade routes recover it
    // (`plugin-route-operations.ts`). A start refused before any installation (an admission the Host denies), or a bare start, is no instance.
    // Only a crash of the plugin's own code is kept (its Runtime lifecycle crashed or quarantined, with no cause but its entrypoint failing).
    // A start the platform refused for the plugin's own declaration, tables or library (a declaration that is not valid, a structure that does
    // not match, a store too new, an upgrade that failed) is no instance: nothing there to restart, and its stage draws the reason or the
    // upgrade card; once the person mends it, the next request (the card's reload) starts it again.
    const lifecycle = failed && heldInstallation(platform, failed.install_id) ? platform.runtime.get(failed.install_id!) : null;
    const lastError = lifecycle?.last_error_code ?? null;
    const crashed = !!lifecycle && (lifecycle.state === "crashed" || lifecycle.state === "quarantined") && (lastError === null || lastError === "plugin.executor_failed");
    if (failed && options.keepFailedInstallation && crashed) return { platform, updateObservers: observers.update, stop: () => {
      observers.stop();
      return stopProjectPlugins(platform, ports.projectId);
    } };
    if (failed || (!uninstalled && !report.running.includes(scope.plugin_id))) {
      // The supervisor can report a generic entrypoint failure. This partition's instance still has the original code until shutdown.
      const cause = failed?.code === "plugin.executor_failed" ? lastError : null;
      throw new ActionError("actions.plugin_unavailable", "这个插件在这里没能启动", { details: { plugin_id: scope.plugin_id, code: cause ?? failed?.code ?? null } });
    }
  } catch (error) {
    observers.stop();
    await stopProjectPlugins(platform, ports.projectId).catch(() => {});
    throw error;
  }
  return { platform, updateObservers: observers.update, stop: () => {
    observers.stop();
    return stopProjectPlugins(platform, ports.projectId);
  } };
}

/** The definitions a partition may run, in any of its instances: the build's and the Host's fixtures, looked up by plugin id. */
function partitionSources(ports: ProjectPluginPorts): (pluginId: string) => PluginPlatformEntry | undefined {
  return pluginId => [...projectPluginEntries(), ...projectFixtureEntries(ports.homeDirectory)].find(entry => entry.definition.manifest.plugin_uuid === pluginId);
}

/** Whether the instance's Runtime holds this installation (its lifecycle is the instance's to recover), not a start refused before installing. */
function heldInstallation(platform: PluginPlatform, installId: string | null | undefined): boolean {
  if (!installId) return false;
  try { platform.runtime.get(installId); return true; } catch { return false; }
}

/** The platform of one (plugin, partition) instance: over the partition's main library and the Home's one install table, scoped to its partition. */
function instancePlatform(ports: ProjectPluginPorts, scope: PartitionPluginScope, installDatabase: PluginRuntimeDatabase): PluginPlatform {
  const storage = new SqlitePluginPrivateStorage(ports.store.db);
  return running(ports, createPluginPlatform({ scheduler: scheduleServiceFor(ports.store.db, { home: ports.homeDirectory, projectId: ports.projectId }),
    project_id: ports.projectId, actor_id: ports.actorId, db: ports.store.db, journal: ports.store, artifacts: ports.artifacts, processItems: ports.processItems,
    ui: new UiHost(), privateStorageFor: (context, manifest) => storage.forPlugin(context, manifest),
    deleteInstallationData: installId => storage.deleteInstallationData(installId),
    capturePrivateData: installId => storage.snapshotInstallationData(installId),
    restorePrivateData: (installId, snapshot) => storage.restoreInstallationData(installId, snapshot as ReturnType<typeof storage.snapshotInstallationData>),
    ...(ports.dependencyCheck ? { dependencyCheck: ports.dependencyCheck } : {}),
    ...(ports.acceptDemoRequirements ? { acceptDemoRequirements: ports.acceptDemoRequirements } : {}),
    inProcess: fixtureAdmission(projectFixtureEntries(ports.homeDirectory), ports.installedByHand ?? installedFixturesFor(ports.homeDirectory)),
    actions: ports.actions, ...ports.servicePermits ? { servicePermits: ports.servicePermits } : {}, home: ports.homeDirectory ? pluginHomeFor(ports.homeDirectory) : null,
    installDatabase, partitionScope: scope, peerSources: partitionSources(ports),
  }));
}

/**
 * A partition's main-library group instance (user 2026-11-28): one platform over the partition's main library for every member, so their
 * same-connection transactions (C7), events and default port wiring hold. Which members run is `partition_plugins`, switched one by one by its
 * refresh without restarting it; only an uninstall keeps a listed member from running (BL-755). Started and stopped as one by the assembly.
 */
async function startGroupInstance(ports: ProjectPluginPorts, entries: readonly PluginPlatformEntry[], installDatabase: PluginRuntimeDatabase | undefined,
  peers: PartitionPeers | undefined): Promise<PartitionPluginInstance> {
  const storage = new SqlitePluginPrivateStorage(ports.store.db);
  // The only definitions that run in the Host's process without the Host owning them are the Host's test fixtures, admitted as the objects they are (S-75 ⑥); a product Host is given none.
  const platform = running(ports, createPluginPlatform({ scheduler: scheduleServiceFor(ports.store.db, { home: ports.homeDirectory, projectId: ports.projectId }),
    inProcess: fixtureAdmission(projectFixtureEntries(ports.homeDirectory), ports.installedByHand ?? installedFixturesFor(ports.homeDirectory)),
    project_id: ports.projectId, actor_id: ports.actorId, db: ports.store.db, journal: ports.store, artifacts: ports.artifacts, processItems: ports.processItems,
    ui: new UiHost(), privateStorageFor: (context, manifest) => storage.forPlugin(context, manifest),
    deleteInstallationData: installId => storage.deleteInstallationData(installId),
    capturePrivateData: installId => storage.snapshotInstallationData(installId),
    restorePrivateData: (installId, snapshot) => storage.restoreInstallationData(installId, snapshot as ReturnType<typeof storage.snapshotInstallationData>),
    ...(ports.dependencyCheck ? { dependencyCheck: ports.dependencyCheck } : {}),
    ...(ports.acceptDemoRequirements ? { acceptDemoRequirements: ports.acceptDemoRequirements } : {}),
    actions: ports.actions, ...ports.servicePermits ? { servicePermits: ports.servicePermits } : {}, home: ports.homeDirectory ? pluginHomeFor(ports.homeDirectory) : null,
    ...(installDatabase ? { installDatabase } : {}), peerSources: partitionSources(ports),
  }));
  const observers = instanceObservers(platform, ports, peers);
  try {
    // The one membership read the partition host and installed packages take too (C-09): while it is unknown (no catalog bound, or a project
    // the catalog does not list) no plugin of the build is enabled, and the group's refresh switches them on once the catalog lists it. A
    // fixture outside the build keeps its own rule, and a disposable Host built with `membersWithoutCatalog` (a test's, the demo seed's) or
    // with no Home at all enables every one.
    const read = await projectPluginEnablement(ports.homeDirectory, ports.projectId, ports.membersWithoutCatalog === "every shipped plugin");
    const enabled = (pluginId: string) => read.state === "known" ? read.value.get(pluginId) ?? true : read.state === "every" || !builtinPluginByManifestId(pluginId);
    if (read.state === "every" && ports.consentEveryMember) await ports.consentEveryMember(entries.map(entry => entry.definition.manifest.plugin_uuid)
      .filter(pluginId => builtinPluginByManifestId(pluginId) && !installationSwitchedOff(platform, pluginId)));
    await platform.start(withoutRefusedPlugins(ports.store.db, entries, entry => entry.definition.manifest.plugin_uuid).map(entry => {
      const pluginId = entry.definition.manifest.plugin_uuid;
      return { ...entry, enabled: enabled(pluginId) && !installationSwitchedOff(platform, pluginId) };
    }));
    bindDeclaredDefaults(platform, ports.projectId, ports.actorId);
  } catch (error) {
    observers.stop();
    await stopProjectPlugins(platform, ports.projectId).catch(() => {});
    throw error;
  }
  const home = ports.homeDirectory;
  const refresh = projectPluginEnablementRefresh(platform, home, ports.projectId, home ? pluginId => partitionPluginMembershipChanged(home, pluginId, ports.projectId, false) : undefined);
  return { platform, updateObservers: observers.update, refresh, stop: () => {
    observers.stop();
    return stopProjectPlugins(platform, ports.projectId);
  } };
}

/**
 * The forwarders every instance has: its installations hear their settled reviews and continuations (X-6), and it joins the other instances
 * of its partition (`PartitionPeers`): their plugin events, and their output ports as sources for its inputs.
 */
function instanceObservers(platform: PluginPlatform, ports: ProjectPluginPorts, peers: PartitionPeers | undefined): { update(): void; stop(): void } {
  const settlements = reviewSettlementForwarder(platform.hostEvents), continuations = continuationForwarder(platform.hostEvents);
  let closed = false;
  // A peer's change is read once the partition's library is out of any transaction, never by an instance that has stopped.
  const whenCommitted = (work: () => void) => afterTransaction(ports.store.db, () => {
    if (closed) return;
    try { work(); } catch (error) { hostLog.warn("plugins", "partition_peer_inputs_failed", error, { partition_id: ports.projectId }); }
  });
  const leavePeers = peers?.join({ events: platform.events, wiring: platform.wiring, supervisor: platform.supervisor,
    inputsChanged: () => whenCommitted(() => platform.wiring.evaluateAll()),
    defaultsChanged: () => whenCommitted(() => bindDeclaredDefaults(platform, ports.projectId, ports.actorId)) });
  const update = () => {
    if (closed) return;
    settlements.update(ports.observeReviewSettlements);
    continuations.update(ports.observeContinuations);
  };
  update();
  const stop = () => {
    closed = true;
    leavePeers?.();
    settlements.stop();
    continuations.stop();
  };
  return { update, stop };
}

/**
 * The built-in plugins every partition may run, before fixtures and refusals: each registration's `project_runtime` (PG-067). Independent
 * companions start together so their Artifact inputs and outputs can connect; browsing roots come from current-project settings capabilities.
 */
function projectPluginEntries(): PluginPlatformEntry[] {
  return projectRuntimeDeclarations().map(entry => ({
    ...registeredNativePlugin(entry),
  }));
}

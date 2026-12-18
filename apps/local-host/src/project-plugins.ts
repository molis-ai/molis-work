import path from "node:path";
import { inLanguagePreview, languagePreviewUnavailable } from "./web-locale.js";
import type { ProjectVersionStores } from "./project-version-stores.js";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginPlatform, type PluginPlatform, type PluginPlatformEntry, type PartitionPluginEntry } from "./plugin-platform.js";
import { closePlugin, supervisedInstall } from "./plugin-platform-close.js";
import { noteProjectOpened, noteProjectReleased } from "./running-project-platforms.js";
import type { LocalProjectDatabase } from "./project-database.js";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { PartitionPrivateStorage } from "./partition-private-storage.js";
import type { PluginDependencyCheck } from "./plugin-actions-client.js";
import { consentRevision } from "./consent-revision.js";
import { bindDeclaredDefaults } from "./plugin-default-bindings.js";
import { afterTransaction } from "@molis-ai/molis-work-module-artifacts";
import { hostLog } from "./host-log.js";
import { resolveActionErrorText } from "./ui-error-words.js";
import { pluginStopReason } from "./plugin-stop-words.js";
import { registeredNativePlugin } from "./host-code-registration.js";
import { fixtureAdmission, fixtureDeclarationsFor, installedFixturesFor, pluginHomeFor, projectFixtureEntries } from "./home-side.js";
import { installationSwitchedOff, type ProjectPluginRefreshResult } from "./project-plugin-enablement.js";
import { reviewSettlementForwarder, type ObserveReviewSettlements } from "./review-settlement-events.js";
import { continuationForwarder, type ObserveContinuations } from "./agent-continuation-starts.js";
import { builtinPluginByManifestId, projectRuntimeDeclarations } from "./plugin-registry.js";
import { closeStandaloneExtensionHost } from "./extension-host/home-extension-host.js";
import { homelessInstallDatabase, isPartitionConnection, partitionHomeOf } from "./plugin-install-records.js";
import { standalonePartitionPluginScope, type PartitionPluginScope } from "./partition-plugin-assembly.js";
import { existingPartitionPluginHost, partitionPluginHostFor, PartitionPeers, releasePartitionPlugins, type PartitionPluginInstance } from "./partition-plugin-host.js";
import type { PluginRuntimeDatabase } from "@molis-ai/molis-work-plugin-runtime";
import { resolveConfiguredHome } from "./product-home.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { isPreinstalledDefinition } from "./preinstalled-packages.js";
import { ensurePreinstalled } from "./preinstall-reconcile.js";
import type { SurfaceInstallRegistry } from "./surface-installation.js";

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
  /** Q3: record the current build's declared permissions for an admitted member of this partition before its start uses them. */
  recordBuildMemberPermissions?: (pluginIds: readonly string[]) => Promise<void>;
  routePrefix?: string;
  homeDirectory?: string;
  /**
   * Tests only, for a platform a test starts with no Host (the Host's own option `membersWithoutCatalog` does it for every platform a
   * Host starts): while no catalog is bound, every plugin the app ships is a member. A Host never sets it here (RAC-995).
   */
  membersWithoutCatalog?: "every shipped plugin";
  /** Definitions a test installs into this platform by hand, which its Runtime then admits to the process (S-75 ⑥); none in production. */
  installedByHand?: ReadonlySet<PluginDefinition>;
}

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
export function projectPluginProblem(state: ProjectPluginState, _store: LocalProjectDatabase, pluginId: string): { readonly reason: string | null } | null {
  const platform = projectPluginPlatform(state, pluginId), active = platform?.supervisor.state(pluginId);
  if (active?.status === "running") return null;
  // The platform's words for why it stopped (`pluginStopReason`), never the message its start threw.
  return { reason: (platform ? pluginStopReason(platform, pluginId) : null)
    ?? state.partitions?.failure(pluginId)?.reason ?? resolveActionErrorText(state.failure) };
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

type StartedProject = { ports: ProjectPluginPorts; ready: Promise<ProjectPluginState>; current?: ProjectPluginState };
const started = new WeakMap<LocalProjectDatabase, Map<string, StartedProject>>();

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
  if (result == null) throw new ActionError("actions.service_unavailable", "Cannot refresh project plugins", { text_key: "common.error.unavailable" });
  return result;
}

/** Drops a project's platform, so a closed project does not keep one alive. */
export async function releaseProjectPlugins(store: LocalProjectDatabase, projectId: string): Promise<void> {
  const boards = started.get(store);
  const opening = boards?.get(projectId);
  if (!opening) {
    const stopStandalone = standaloneTeardowns.get(store)?.get(projectId);
    standaloneTeardowns.get(store)?.delete(projectId);
    if (stopStandalone) await stopStandalone();
    await releasePartitionPlugins(store, projectId);
    return;
  }
  boards!.delete(projectId);
  noteProjectReleased(opening);
  const record = await opening.ready;
  released.add(record);
  record.stopObservers?.();
  const failures: unknown[] = [];
  const flatten = (error: unknown): unknown[] => error instanceof AggregateError ? error.errors.flatMap(flatten) : [error];
  const stopStandalone = standaloneTeardowns.get(store)?.get(projectId);
  standaloneTeardowns.get(store)?.delete(projectId);
  if (stopStandalone) await stopStandalone().catch(error => { failures.push(...flatten(error)); });
  // Every instance of the partition runs on this store, so all stop before it closes.
  await releasePartitionPlugins(store, projectId).catch(error => { failures.push(...flatten(error)); });
  if (failures.length) throw new AggregateError(failures, "Project plugin shutdown failed");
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
  // project plugin off; stored disabled records are restarted, with grants still checked (BL-755, choice A). Include previously
  // revoked states so a retry after a failed stop still drains any installation the Runtime never finished stopping.
  const pluginIds = [...new Set([...platform.supervisor.enabledPluginIds(), ...platform.supervisor.states().map(state => state.plugin_id)])].sort();
  for (const pluginId of pluginIds) await closePlugin(platform, pluginId, supervisedInstall(platform, pluginId), failures);
  try { platform.closeOwnedStores(); } catch (error) { failures.push(error); }
  // A project deleted with its runtime still open (MCP, the demo's remove and rebuild: project-deleted-runtime.ts) is closed after its
  // library was unlinked. The Runtime has stopped the plugin by then; only the record of that stop has nowhere to go. In the rollback
  // journal the project library uses for pinning (batch 06 N12) SQLite refuses that write as SQLITE_READONLY_DBMOVED, where WAL used to
  // write it into the unlinked file. Either way nothing is kept, so it is not a failure of the close. This holds on every close, not only
  // a deletion's, on purpose: whatever moved the file, a record written now has nowhere to go. A plugin whose own stop failed there is
  // recorded as crashed by the same write, so that report is dropped with it, which a library that is gone cannot keep anyway.
  const kept = failures.filter(failure => !libraryMoved(failure));
  if (kept.length) throw new AggregateError(kept, "Project plugin shutdown failed");
}

/** SQLite's extended result SQLITE_READONLY_DBMOVED: the database file was renamed or unlinked under the open connection. */
const SQLITE_READONLY_DBMOVED = 1032;
const libraryMoved = (error: unknown) => (error as { errcode?: unknown } | null)?.errcode === SQLITE_READONLY_DBMOVED;

export async function ensureProjectPlugins(ports: ProjectPluginPorts, reason: "open" | "refresh" = "refresh"): Promise<ProjectPluginState> {
  const homeDirectory = ports.homeDirectory === undefined ? undefined : resolveConfiguredHome(ports.homeDirectory);
  const boards = started.get(ports.store) ?? new Map<string, StartedProject>();
  const existing = boards.get(ports.projectId);
  if (existing) {
    if (existing.ports.actorId !== ports.actorId || existing.ports.homeDirectory !== homeDirectory
      || existing.ports.actions.project_id !== ports.actions.project_id) throw new Error("Project plugin home, actor or project mismatch");
    if (inLanguagePreview()) return existing.ready;
    // Entry-point adapters can arrive after headless discovery; identity and storage stay bound.
    for (const key of ["routePrefix", "observeReviewSettlements", "observeContinuations"] as const) {
      if (ports[key] !== undefined) Object.assign(existing.ports, { [key]: ports[key] });
    }
    const state = await existing.ready;
    await state.refreshEnablement?.(reason);
    state.updateObservers?.();
    // Reconcile a changed consent ledger on this next project request; revoking itself does not broadcast to open projects.
    if (state.reconciledAt !== consentRevision()) {
      state.reconciledAt = consentRevision();
      for (const platform of projectPluginPlatforms(state)) bindDeclaredDefaults(platform, ports.projectId, ports.actorId);
    }
    return state;
  }
  if (inLanguagePreview()) throw languagePreviewUnavailable();
  started.set(ports.store, boards);
  const configuration = { ...ports, homeDirectory };
  const opening = openPartitionPlugins(configuration);
  const project: StartedProject = { ports: configuration, ready: opening.then(state => { project.current = state; return state; }) };
  boards.set(ports.projectId, project);
  noteProjectOpened(project);
  return project.ready;
}

/**
 * The Home's plugins as the Host starts: the release's preinstalled packages are reconciled into its install table (`ensurePreinstalled`),
 * and the partition declarations are made before the first partition opens, so a due entry can resolve its own plugin on cold start.
 * `registry`: the Host's, for the system actions a preinstalled presentation may name.
 */
export function declarePartitionPlugins(home: string, registry?: SurfaceInstallRegistry): void {
  partitionPluginHostFor(home, startPartitionPluginInstance).preinstall(registry);
  const builtins = projectPluginEntries(home);
  const builtinIds = new Set(builtins.map(entry => entry.definition.manifest.plugin_uuid));
  const fixtures = fixtureDeclarationsFor(home, "project").filter(entry => !builtinIds.has(entry.definition.manifest.plugin_uuid));
  // Execution checks for fixtures belong to their partition's opening (`openPartitionPlugins`).
  const sandboxFixtures = new Set(fixtures.filter(entry => entry.definition.execution === "sandbox").map(entry => entry.definition));
  const host = partitionPluginHostFor(home, startPartitionPluginInstance);
  const admitted = fixtures.filter(({ definition }) => !sandboxFixtures.has(definition));
  host.declare([...builtins, ...admitted], admitted);
  host.syncInstalledEntries();
}

/**
 * Opens a partition's plugins on the Home's one per-partition assembly (specs/unified-partition-plugins §4.2 第 2 条, 113-4): every project
 * plugin (with a partition library, library-less like Git/Diff, or a Host test fixture) runs as its own (plugin, partition) instance, all
 * reading the Home's one install table. Closing the partition stops all of them.
 */
async function openPartitionPlugins(ports: ProjectPluginPorts): Promise<ProjectPluginState> {
  const builtins = projectPluginEntries(ports.homeDirectory);
  const builtinIds = new Set(builtins.map(entry => entry.definition.manifest.plugin_uuid));
  // Fixtures off the built-in start list never shadow or block a built-in plugin sharing its UUID (RAC-565, S-08, S-15).
  const fixtures = projectFixtureEntries(ports.homeDirectory).filter(entry => !builtinIds.has(entry.definition.manifest.plugin_uuid));
  const all = [...builtins, ...fixtures];
  const record: ProjectPluginState = {
    plugins: all.map(entry => entry.definition.manifest.plugin_uuid),
    get error() { return this.failure?.code; },
  };
  if (ports.homeDirectory === undefined) {
    if (isPartitionConnection(ports.store.db) || partitionHomeOf(ports.store.db) !== undefined) {
      record.failure = { code: "actions.service_unavailable", text_key: "common.error.unavailable" };
      return record;
    }
    return openStandalonePartitionPlugins(ports);
  }
  const home = ports.homeDirectory, partitionId = ports.projectId;
  const host = partitionPluginHostFor(home, startPartitionPluginInstance);
  // A partition opened with no Host (a test's) reconciles the Home first; with a Host this was done as it started.
  host.preinstall();
  host.declare(all, fixtures);
  host.noteStore(ports.store, partitionId);
  const live = () => released.has(record) ? undefined : existingPartitionPluginHost(home);
  const ids = new Set(all.map(entry => entry.definition.manifest.plugin_uuid));
  record.partitions = {
    runs: pluginId => ids.has(pluginId) || !!live()?.platform(pluginId, partitionId),
    platform: pluginId => live()?.platform(pluginId, partitionId),
    platforms: () => live()?.platforms(partitionId) ?? [],
    failure: pluginId => live()?.failure(pluginId, partitionId),
  };
  record.updateObservers = () => live()?.updateObservers(partitionId);
  record.refreshEnablement = async reason => {
    const own = live();
    return own ? own.refresh(partitionId, reason) : null;
  };
  record.reconciledAt = consentRevision();
  try {
    // A plugin that did not start here is unavailable on its own; the partition's other plugins run.
    await host.openPartition(ports);
  } catch (error) {
    try { await releasePartitionPlugins(ports.store, partitionId); }
    catch (cleanupError) { error = new AggregateError([error, cleanupError], "Project plugin startup and cleanup failed"); }
    if (error instanceof ActionError) {
      const { code, kind, details, recovery } = error;
      record.failure = {
        code, kind, details, recovery,
        ...(error.text_key ? { text_key: error.text_key, text_args: error.text_args }
          : { text_key: "workbench.project-plugin-stages.start-failed" }),
      };
    } else record.failure = { code: "actions.service_unavailable", text_key: "workbench.project-plugin-stages.start-failed" };
  }
  return record;
}
/** Openings released since: their state no longer reads the partition's instances. */
const released = new WeakSet<ProjectPluginState>();
const standaloneTeardowns = new WeakMap<LocalProjectDatabase, Map<string, () => Promise<void>>>();

/**
 * Runs built-in project plugins for a Home-free standalone project database (PG094-CLI-02/03) in the confined standalone
 * ExtensionHost without creating or touching any Home directory; its partition libraries sit beside `ports.store.path`.
 */
async function openStandalonePartitionPlugins(ports: ProjectPluginPorts): Promise<ProjectPluginState> {
  const scopeKey = ports.store.path;
  const builtins = standaloneProjectPluginEntries(scopeKey);
  const record: ProjectPluginState = { plugins: builtins.map(entry => entry.definition.manifest.plugin_uuid) };
  const rootDirectory = path.dirname(scopeKey);
  const installDb = homelessInstallDatabase(ports.store.db);
  // A library without a Home installs the release's packages into its own table; no consents are recorded there.
  ensurePreinstalled({ key: installDb, db: installDb });
  const peers = new PartitionPeers();
  const instances = new Map<string, PartitionPluginInstance>();
  const failures = new Map<string, { code: string | null; text_key: string; text_args?: ActionError["text_args"]; details?: Readonly<Record<string, number>> }>();
  const ids = new Set(builtins.map(entry => entry.definition.manifest.plugin_uuid));
  const active = () => !released.has(record);
  record.partitions = {
    runs: pluginId => ids.has(pluginId),
    platform: pluginId => active() ? instances.get(pluginId)?.platform : undefined,
    platforms: () => active() ? [...instances.values()].map(item => item.platform) : [],
    failure: pluginId => {
      const failure = active() ? failures.get(pluginId) : undefined;
      return failure && { ...failure, reason: resolveActionErrorText(failure) ?? "" };
    },
  };
  record.updateObservers = () => { if (active()) for (const item of instances.values()) item.updateObservers(); };
  record.reconciledAt = consentRevision();
  const teardown = async () => {
    const stopErrors: unknown[] = [];
    for (const item of [...instances.values()]) await item.stop().catch(error => { stopErrors.push(error); });
    instances.clear();
    await closeStandaloneExtensionHost(scopeKey).catch(error => { stopErrors.push(error); });
    if (stopErrors.length) throw new AggregateError(stopErrors, "Standalone project plugin shutdown failed");
  };
  let byProject = standaloneTeardowns.get(ports.store);
  if (!byProject) { byProject = new Map(); standaloneTeardowns.set(ports.store, byProject); }
  byProject.set(ports.projectId, teardown);
  await Promise.all(builtins.map(async entry => {
    const pluginId = entry.definition.manifest.plugin_uuid;
    const scope = standalonePartitionPluginScope(rootDirectory, ports.projectId, pluginId, installIdentity(entry.definition.manifest));
    try {
      const instance = await startPartitionPluginInstance(ports, scope, [entry], installDb, peers, { openingPartition: true });
      instances.set(pluginId, instance);
    } catch (error) {
      const code = error instanceof ActionError && typeof error.details?.code === "string" ? error.details.code : error instanceof ActionError ? error.code : null;
      const versionDetails = error instanceof ActionError && error.details && typeof error.details.version === "object" && error.details.version !== null
        ? error.details.version as Readonly<Record<string, number>> : undefined;
      failures.set(pluginId, { code, ...(versionDetails ? { details: versionDetails } : {}),
        ...(error instanceof ActionError && error.text_key ? { text_key: error.text_key, text_args: error.text_args }
          : { text_key: "workbench.project-plugin-stages.start-failed" }) });
    }
  }));
  return record;
}

/**
 * The per-partition assembly's starter (`partition-plugin-assembly.ts`): a platform of its own for one (plugin, partition) instance,
 * reading installation records from the Home's one install table and opening its own partition library when declared. Stopping it stops
 * only that instance. It joins the partition's `peers` the assembly gives it (events, and output ports as sources); started without them (a
 * test's bare instance) it works with no other instance.
 */
export async function startPartitionPluginInstance(ports: ProjectPluginPorts, scope: PartitionPluginScope, entries: readonly PluginPlatformEntry[],
  installDatabase: PluginRuntimeDatabase, peers?: PartitionPeers, options: { keepFailedInstallation?: boolean; openingPartition?: boolean } = {}): Promise<PartitionPluginInstance> {
  if (scope.partition_id !== ports.projectId) throw new Error("Plugin partition does not match the entry");
  // An installed package is its own (package, partition) instance, started bare:
  // its installed-plugin host installs, restores and upgrades the package on it as on any platform, and nothing else runs there.
  if (entries.length === 0) {
    const { platform, closeStorage } = instancePlatform(ports, scope, installDatabase), observers = instanceObservers(platform, ports, peers);
    const stop = async () => {
      observers.stop();
      try { await stopProjectPlugins(platform, ports.projectId); } finally { closeStorage(); }
    };
    return { platform, updateObservers: observers.update, stop };
  }
  const [entry] = entries;
  if (!entry || entries.length !== 1 || entry.definition.manifest.plugin_uuid !== scope.plugin_id || scope.install_id !== installIdentity(entry.definition.manifest)) {
    throw new Error("Plugin, installation or partition does not match the entry");
  }
  const { platform, closeStorage } = instancePlatform(ports, scope, installDatabase);
  const observers = instanceObservers(platform, ports, peers);
  try {
    // Only an uninstall keeps it from running (BL-755): the instance is there, and its routes and actions answer that it is not installed.
    const uninstalled = installationSwitchedOff(platform, scope.plugin_id);
    // C-10: only the definition the build registered can exercise its confirmation.
    if (!uninstalled && ports.recordBuildMemberPermissions && isPreinstalledDefinition(entry.definition)) {
      await ports.recordBuildMemberPermissions([scope.plugin_id]);
    }
    const report = await platform.start([{ ...entry, enabled: !uninstalled }], { openingPartition: options.openingPartition });
    // An uninstalled one is held back (`plugin.revoked`), which is not a failed start.
    const failed = uninstalled ? undefined : report.failed.find(item => item.plugin_id === scope.plugin_id) ?? report.blocked.find(item => item.plugin_id === scope.plugin_id);
    const lifecycle = failed && heldInstallation(platform, failed.install_id) ? platform.runtime.get(failed.install_id!) : null;
    const lastError = lifecycle?.last_error_code ?? null;
    const crashed = !!lifecycle && (lifecycle.state === "crashed" || lifecycle.state === "quarantined") && (lastError === null || lastError === "plugin.executor_failed");
    if (failed && options.keepFailedInstallation && crashed) return { platform, updateObservers: observers.update, stop: async () => {
      observers.stop();
      try { await stopProjectPlugins(platform, ports.projectId); } finally { closeStorage(); }
    } };
    if (failed || (!uninstalled && !report.running.includes(scope.plugin_id))) {
      // The supervisor can report a generic entrypoint failure. This partition's instance still has the original code until shutdown.
      const cause = failed?.code === "plugin.executor_failed" ? lastError : null;
      throw new ActionError("actions.plugin_unavailable", "Plugin failed to start in this partition", { text_key: "workbench.project-plugin-stages.start-failed", details: { plugin_id: scope.plugin_id, code: cause ?? failed?.code ?? null, ...(failed?.details ? { version: failed.details } : {}) } });
    }
    if (!uninstalled) bindDeclaredDefaults(platform, ports.projectId, ports.actorId);
  } catch (error) {
    observers.stop();
    try { await stopProjectPlugins(platform, ports.projectId).catch(() => {}); } finally { closeStorage(); }
    throw error;
  }
  return { platform, updateObservers: observers.update, stop: async () => {
    observers.stop();
    try { await stopProjectPlugins(platform, ports.projectId); } finally { closeStorage(); }
  } };
}

/** The definitions a partition may run, in any of its instances: the build's and the Host's fixtures, looked up by plugin id. */
function partitionSources(ports: ProjectPluginPorts): (pluginId: string) => PluginPlatformEntry | undefined {
  return pluginId => [...(ports.homeDirectory ? projectPluginEntries(ports.homeDirectory) : standaloneProjectPluginEntries(ports.store.path)), ...projectFixtureEntries(ports.homeDirectory)]
    .find(entry => entry.definition.manifest.plugin_uuid === pluginId);
}

/** Whether the instance's Runtime holds this installation (its lifecycle is the instance's to recover), not a start refused before installing. */
function heldInstallation(platform: PluginPlatform, installId: string | null | undefined): boolean {
  if (!installId) return false;
  try { platform.runtime.get(installId); return true; } catch { return false; }
}

/** The platform of one (plugin, partition) instance: over the partition's main library and the Home's one install table, scoped to its partition. */
function instancePlatform(ports: ProjectPluginPorts, scope: PartitionPluginScope, installDatabase: PluginRuntimeDatabase): { platform: PluginPlatform; closeStorage: () => void } {
  const storage = new PartitionPrivateStorage({ homeDirectory: ports.homeDirectory ?? null, partitionRoot: scope.root });
  const platform = running(ports, createPluginPlatform({
    project_id: ports.projectId, actor_id: ports.actorId, db: ports.store.db, journal: ports.store, artifacts: ports.artifacts, processItems: ports.processItems,
    ui: new UiHost(), privateStorageFor: (context, manifest) => storage.forPlugin(context, manifest),
    deleteInstallationData: installId => storage.deleteInstallationData(installId),
    ...(ports.dependencyCheck ? { dependencyCheck: ports.dependencyCheck } : {}),
    inProcess: fixtureAdmission(
      projectFixtureEntries(ports.homeDirectory).filter(entry => !builtinPluginByManifestId(entry.definition.manifest.plugin_uuid)),
      ports.installedByHand ?? installedFixturesFor(ports.homeDirectory),
    ),
    actions: ports.actions, ...ports.servicePermits ? { servicePermits: ports.servicePermits } : {}, home: ports.homeDirectory ? pluginHomeFor(ports.homeDirectory) : null,
    installDatabase, partitionScope: scope, peerSources: partitionSources(ports),
  }));
  return { platform, closeStorage: () => storage.close() };
}

/** A consumer takes a value this long after it was published at most for the move to be shown (it may have had to start first). */
const JUST_PUBLISHED_MS = 15_000;
/** One plugin's values reaching another are shown at most this often; the moves between lose only the picture. */
const HINT_EVERY_MS = 1_000;

/**
 * The forwarders every instance has: its installations hear their settled reviews and continuations (X-6), and it joins the other instances
 * of its partition (`PartitionPeers`): their plugin events, and their output ports as sources for its inputs. Its inputs' arrivals are told
 * to the open pages as a picture to show.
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
  // One plugin's output reached another: the pages open now may show it going there (spatial transfer, T-25). Only a value given just
  // now; inputs handed over again when the instance starts moved nothing.
  // Each value once: another input arriving hands the consumer all of them again.
  const home = ports.homeDirectory, told = new Map<string, { published_at: string; at: number }>();
  const stopHints = home ? platform.wiring.observeDeliveries(({ plugin_id, sources }) => {
    if (closed) return;
    for (const source of sources) {
      const now = Date.now(), pair = source.plugin_id + ">" + plugin_id, last = told.get(pair);
      if (!(now - Date.parse(source.published_at) <= JUST_PUBLISHED_MS) || (last && (source.published_at <= last.published_at || now - last.at < HINT_EVERY_MS))) continue;
      told.set(pair, { published_at: source.published_at, at: now });
      pluginPagesFor(home).events.transferHint(ports.projectId, { from: { kind: "plugin", plugin_id: source.plugin_id }, to: { kind: "plugin", plugin_id } });
    }
  }) : undefined;
  const update = () => {
    if (closed) return;
    settlements.update(ports.observeReviewSettlements);
    continuations.update(ports.observeContinuations);
  };
  update();
  const stop = () => {
    closed = true;
    stopHints?.();
    leavePeers?.();
    settlements.stop();
    continuations.stop();
  };
  return { update, stop };
}

/**
 * The built-in plugins every partition may run, before fixtures and refusals: each declaration's bundled entrypoint,
 * executed inside the Home's single confined ExtensionHost (`113-5 ②`, `SLIM-07` / `C-10`). Independent companions start together
 * so their Artifact inputs and outputs can connect; browsing roots come from current-project settings capabilities.
 */
function projectPluginEntries(homeDirectory?: string): PartitionPluginEntry[] {
  return projectRuntimeDeclarations().map(entry => ({
    ...registeredNativePlugin(entry, homeDirectory),
  }));
}

function standaloneProjectPluginEntries(standaloneScopeKey: string): PartitionPluginEntry[] {
  return projectRuntimeDeclarations().map(entry => ({
    ...registeredNativePlugin(entry, undefined, standaloneScopeKey),
  }));
}

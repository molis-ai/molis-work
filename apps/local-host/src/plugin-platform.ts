import { watch } from "node:fs";
import type { ArtifactsApplicationApi, ProcessItemsApplicationApi } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, type PieceOfWork, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONTINUE_JOB, type PluginContinuation } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentContinuationStartAnswer } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { PluginDefinition, PluginDueContext, PluginDueDelivery, PluginDueOutcome, PluginInstanceRecord, PluginManifest, PluginPrivateStorage, PluginRuntimeRepository, PluginStartContext, PluginStartControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConsentKind, PluginConsentRecord } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { portTypeKey } from "@molis-ai/molis-work-contracts/platform/plugin-wiring";
import { SYSTEM_OUTPUT_SOURCES, systemOutputSource } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { UiHostApi } from "@molis-ai/molis-work-contracts/platform/ui";
import { afterTransaction, onVersionStoreWrite } from "@molis-ai/molis-work-module-artifacts";
import { consentStands, consentSubject, definitionOrigin, holdsInstalledEdition, type InProcessAdmission, ledBy, onPluginActivationRevoked, outsidePluginAction, platformRefusal, pluginActivationOpen, pluginCallSignal, type PluginConsentLedger, PluginEventBus, type PluginEventsDatabase, pluginHoldsNow, PluginHostEvents, PluginInputGraph, type PluginLocaleReader, pluginRefusalDoor, PluginRouteRouter, PluginRuntime, PluginSupervisor, type PluginSupervisorEntry, type PluginSupervisorReport, type PluginUpgradeCandidate, type PluginWiringDatabase, SqlitePluginEventsRepository, SqlitePluginWiringRepository } from "@molis-ai/molis-work-plugin-runtime";
import { pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { homeKey, type LocalSqliteJournal } from "@molis-ai/molis-work-storage";
import { bindProjectArtifacts } from "./version-bodies.js";
import { capabilityOffered, pluginChanged, supervisedPluginManifests, watchPluginManifests } from "./effective-plugin-manifests.js";
import { openHomePluginStore } from "./home-plugin-store.js";
import { bundledDirectoryFor, type PluginPlatformHome } from "./home-side.js";
import { HOST_CODE_OWNERS } from "./host-code-owners.js";
import { releasePackagesFor } from "./host-plugin-ids.js";
import { installedIcons, installedLocalePacks } from "./installed-code-definition.js";
import { openPluginInstallationDirectory } from "./installed-stage-identity.js";
import { hasIntegrationDeclarations } from "@molis-ai/molis-work-service-connectors";
import { integrationRegistryFor } from "./integration-registry.js";
import { tellPluginEvents } from "./notifications/platform-notices.js";
import { pluginStartNotices } from "./partition-plugin-assembly.js";
import type { PluginDependencyCheck } from "./plugin-actions-client.js";
import { PluginHostExecutor, type PluginHostExecutorOptions, type ProjectLibrary } from "./plugin-executor.js";
import { homelessInstallDatabase, isPartitionConnection, partitionHomeOf, pluginInstallRecords } from "./plugin-install-records.js";
import { assertHomeOnlyDeclarations } from "./plugin-local-tools-service.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { assertSurfacePresentation } from "./surface-installation.js";

/** Re-read the committed journal after a local write or a filesystem notification from another writer. */
export function observePluginArtifacts(projectId: string, journal: LocalSqliteJournal, wiring: PluginInputGraph): () => void {
  let cursor = -1, stopped = false, queued = false;
  const suspend = () => {
    cursor = -1;
    wiring.suspend("Artifact journal unreadable, input delivery suspended");
  };
  const refresh = () => {
    queued = false;
    if (stopped) return;
    if (!journal.db.open) { stop(); return; }
    try {
      // Ports carry process items and selected 成果; a committed change to either can change an input.
      const current = Math.max(journal.eventCursor(projectId, "artifact"), journal.eventCursor(projectId, "process_item"));
      if (current === cursor) return;
      wiring.evaluateAll();
      cursor = current;
    } catch { suspend(); }
  };
  // Never notify a consumer from a transaction whose outer owner can still roll back: wait until this connection has none.
  const schedule = () => { if (!queued && !stopped) { queued = true; afterTransaction(journal.db, refresh); } };
  const file = journal.db.name;
  // R8, SQLite format: a file-backed project keeps its WAL open for the life of this connection.
  // A read opens the WAL before subscribing. Watch the file itself so unrelated directory traffic never wakes the Host.
  let watcher: ReturnType<typeof watch> | undefined;
  if (file && file !== ":memory:") {
    const wal = journal.db.pragma("journal_mode", { simple: true }) === "wal";
    journal.eventCursor(projectId);
    watcher = watch(wal ? file + "-wal" : file, { persistent: false }, schedule);
    watcher.on("error", suspend);
  }
  const unlisten = onVersionStoreWrite(journal.db, schedule);
  const stop = () => { stopped = true; unlisten(); watcher?.close(); };
  schedule();
  return stop;
}

/**
 * Only the Host's actual definition objects may inherit the Host's per-entry facts. The Runtime hands back its view of such
 * an object (`platformDefinition`: the same object with the platform's frozen Manifest copy), so each lookup asks about the
 * object that view was made from; any other object, a copy included, is not one of the Host's.
 */
export function pluginEntryIdentity() {
  const locales = new WeakMap<PluginDefinition, NonNullable<PluginPlatformEntry["localePacks"]>>();
  return {
    localePacks: (definition: PluginDefinition) => locales.get(definitionOrigin(definition))?.(definition) ?? null,
    /** The Host's own definition objects, with the per-entry facts they carry. */
    remember(entries: readonly PluginPlatformEntry[]) {
      for (const entry of entries) {
        if (entry.localePacks) locales.set(entry.definition, entry.localePacks);
      }
    },
  };
}

/**
 * One project's v2 Plugin platform, assembled in a single place.
 *
 * Construction order is a real constraint, not a preference: the event bus and
 * input graph need a lifecycle, the lifecycle needs the Plugin Runtime, and the
 * Runtime needs the executor. This factory owns that order and uses the
 * executor's one `attach` seam to close the loop, so no caller has to
 * rediscover it.
 */

export type PluginPlatformDatabase = PluginEventsDatabase & PluginWiringDatabase & {
  exec(sql: string): unknown;
  readonly inTransaction?: boolean;
  /** The file the connection is: the project's library, which plugins' own tables live in. */
  readonly name?: string;
  /** False once the connection is closed. */
  readonly open?: boolean;
};

/**
 * One entry of the Host's own start list. Home stores belong to trusted platform components.
 * Installed plugins declare `databases.partition` for `services.database`; `assertDatabaseEntries` checks the list.
 */
export interface PluginPlatformEntry extends PluginSupervisorEntry {
  readonly localePacks?: (definition: PluginDefinition) => PluginLocaleReader | null;
}

/** An entry in the partition directory, also usable before any partition instance has started. */
export interface PartitionPluginEntry extends PluginPlatformEntry {
  preparePartitionSync(): Promise<void>;
}

export interface PluginPlatformOptions {
  project_id: string;
  actor_id: string;
  db: PluginPlatformDatabase;
  /** Domain journal from the same project connection; ordinary queries stay direct. */
  journal?: LocalSqliteJournal;
  artifacts: ArtifactsApplicationApi;
  /** Exchange data plugins record for each other, kept out of the 成果库 (specs/artifact-positioning A2). */
  processItems: ProcessItemsApplicationApi;
  ui: UiHostApi;
  privateStorageFor(context: Omit<PluginStartContext, "services">, manifest: PluginManifest): PluginPrivateStorage;
  /** The Host's permission service for the platform services this partition's plugins use (batch 113 P3, `servicePermission`). */
  servicePermits?: import("@molis-ai/molis-work-plugin-runtime").PluginServicePermits;
  /** Test seam for `services.sourcePull`: the fetch its public-feed pulls go through. Production never passes it. */
  sourcePullFetch?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  /** Test seam for the Git executable used by repository snapshots. Production never passes it. */
  sourcePullGit?: import("./configured-sources.js").SnapshotGit;
  /** Test seam for `services.sourcePull.connector`: the Home's integration registry, with providers of the test's own. Production never passes it. */
  sourcePullIntegrations?: () => Promise<import("./integration-registry.js").IntegrationRegistry>;
  /** The owner of private KV supplies whole-installation cleanup for synchronous non-retaining reinstalls. */
  deleteInstallationData?(installId: string): void;
  /** Whether an action a plugin calls is registered and ready in this project (`services.actions.availability`). */
  dependencyCheck?: PluginDependencyCheck;
  /** Stands in for the Home's project catalog behind `services.projects` (S-96), for a test that has no Home. */
  projects?: PluginHostExecutorOptions["projects"];
  /** Shared system registry plus the trusted project identity for this activation. */
  actions: PluginHostExecutorOptions["actions"];
  /**
   * The Home this platform reaches in process, or `null` when it reaches none (a generated plugin's platform, a test without a
   * Home). Required, so that no caller leaves it out by accident: a platform that was never told serves its plugins nothing of
   * a Home, and nobody would notice.
   */
  home: PluginPlatformHome | null;
  /** The consent ledger for a platform that has no Home of its own to take it from (a generated plugin's platform, a test). */
  consents?: PluginConsentLedger;
  /**
   * Which definitions this platform's Runtime lets run in the Host's process without owning them (BL-588, S-75 ⑥): the Host's own
   * code names them (a Host's test fixtures; none in production). A platform given none checks nothing, which only a test's does;
   * `tests/plugin-in-process-call-sites.test.ts` has every production construction name it.
   */
  inProcess?: InProcessAdmission;
  /**
   * Opaque scope key stamped on every Plugin output in this project, so the
   * Host can tell two inputs belong to the same scope. Defaults to the board.
   */
  scopeKey?: string | null;
  /**
   * Where the installation records, install directory and installed release packages are. A per-partition instance's platform reads the Home's one install table (`plugin-runtime.db`,
   * specs/unified-partition-plugins §4.2 第 1 条); absent: the records in `db`, as the old assemblies keep them until batch 109 deletes them.
   */
  installDatabase?: import("@molis-ai/molis-work-plugin-runtime").PluginRuntimeDatabase;
  /** The (plugin, partition) instance's scope when this platform runs one plugin for the per-partition assembly; its libraries are the scope's. */
  partitionScope?: import("./partition-plugin-scope.js").PartitionPluginScope;
  /** Management-only registry handle (never runs plugins): skip attaching an empty supervisor to the artifact directories. */
  managementOnly?: boolean;
}

export interface PluginPlatform {
  readonly runtime: PluginRuntime;
  /**
   * The installation records this platform reads and writes. A per-partition instance's keep its lifecycle in memory and hand durable facts to
   * the Home install table, so the partition's other readers read this instance's record through them (`plugin-install-records.ts`).
   */
  readonly installRecords: PluginRuntimeRepository;
  /** Whether this platform instance holds in-memory lifecycle state for `pluginId` (including hand-started test fixtures outside Supervisor). */
  hasInstanceRecord(pluginId: string): boolean;
  invokeOwnedAction<Input, Output>(expected: { actor_id: string; project_id: string; plugin_id: string; install_id: string; installation_generation: string },
    reference: import("@molis-ai/molis-work-contracts/platform/actions").ExactActionReference, input: Input,
    control: import("@molis-ai/molis-work-contracts/platform/plugin").PluginExecutionControl): Promise<Output>;
  /**
   * Hands one due entry to the running plugin's `onDue` (batch 108), outside every action: what it does there is its own background work.
   * Answers its outcome, or undefined when it gives no handler or no longer holds the permission this entry `needs`; refused when the plugin is not
   * running here. What it does carries on the pieces of work `behind` the change it is told of.
   */
  deliverDue(pluginId: string, delivery: PluginDueDelivery, about?: DueAbout): Promise<PluginDueOutcome | undefined>;
  /**
   * Starts the next round of one of the running installation's sessions, as its job `continue`: the way the one that waited was started
   * (`goOn`), or, for a round the plugin queued (`queued`), which only it knows, with its own code (`PluginContribution.onContinue`).
   * Refused when that installation does not run here.
   */
  continueRound(owner: { plugin_id: string; install_id: string }, session: PluginContinuation, queued?: boolean): Promise<AgentContinuationStartAnswer>;
  /** Grants effective right now for an installation. */
  readonly supervisor: PluginSupervisor;
  readonly events: PluginEventBus;
  /** What the Host itself tells one running installation (X-6, S-54): not stored, never replayed. */
  readonly hostEvents: PluginHostEvents;
  readonly wiring: PluginInputGraph;
  /** Stop input refresh/delivery and events before stopping plugins or closing storage. */
  closeCoordination(): Promise<void>;
  /** Closes dedicated platform-owned install DB handles after all plugins have stopped. */
  closeOwnedStores(): void;
  /** Cancel this project's activation jobs and wait for their actual cleanup before storage is released. */
  stopProjectJobs(projectId: string): Promise<void>;
  /** Whether a plugin of this project has work running that closing the project would end. */
  hasProjectWork(projectId: string): boolean;
  /** Synchronous count of active background executions and command-kept jobs across this project's plugins. */
  activeWorkCount(): number;
  /** Sum of domain journal cursors across active sessions' own partition libraries. */
  journalCursor(): number;
  /**
   * The consent ledger this platform installs against and reads defaults from (a default wiring binds only on a standing agreement),
   * or `null` when it has none: then nothing is agreed to and no default binds.
   */
  readonly consents: PluginConsentLedger | null;
  /** Built after `start`, from the Manifests that actually activated. */
  router(): PluginRouteRouter;
  start(entries: readonly PluginPlatformEntry[], control?: PluginStartControl): Promise<PluginSupervisorReport>;
  upgradeCandidates(): PluginUpgradeCandidate[];
  upgrade(pluginId: string, definition?: PluginDefinition, options?: Parameters<PluginSupervisor["upgrade"]>[2]): Promise<ReturnType<PluginSupervisor["state"]>>;
}

function buildPlatformRouter(supervisor: PluginSupervisor): PluginRouteRouter {
  return new PluginRouteRouter(supervisor, supervisor.states().flatMap(state => {
    const manifest = supervisor.manifest(state.plugin_id);
    return manifest ? [manifest] : [];
  }));
}

async function startPlatformEntries(ctx: {
  options: PluginPlatformOptions;
  identity: ReturnType<typeof pluginEntryIdentity>;
  supervisor: PluginSupervisor;
  runtime: PluginRuntime;
  wiring: PluginInputGraph;
  events: PluginEventBus;
  closed(): boolean;
}, entries: readonly PluginPlatformEntry[], control?: PluginStartControl): Promise<PluginSupervisorReport> {
  control?.assertCurrent?.();
  const listed = new Set<string>();
  for (const { definition } of entries) {
    if (listed.has(definition.manifest.plugin_uuid)) throw new Error(`Duplicate plugin in startup list: ${definition.manifest.plugin_uuid}`);
    listed.add(definition.manifest.plugin_uuid);
  }
  assertHomeOnlyDeclarations(entries);
  ctx.identity.remember(entries);
  const report = await ctx.supervisor.start(entries, control);
  control?.assertCurrent?.();
  ctx.wiring.evaluateAll();
  await ctx.events.resume(ctx.options.project_id);
  return report;
}

type ActiveDueEntry = { pluginId: string; controller: AbortController; done: Promise<void> };

function attachPlatformIntegrations(ctx: {
  directoryHome: string | undefined;
  projectId: string;
  closed: () => boolean;
  identity: ReturnType<typeof pluginEntryIdentity>;
  records: PluginRuntimeRepository;
  supervisor: () => PluginSupervisor;
  integrations: Set<() => void>;
}, definition: PluginDefinition, activation: PluginStartContext): void {
  // A closing platform offers nothing, and the stop that follows ends this start like any other.
  if (ctx.closed() || !ctx.directoryHome || !hasIntegrationDeclarations(definition.manifest)) return;
  const registry = integrationRegistryFor(ctx.directoryHome);
  const reader = ctx.identity.localePacks(definition) ?? installedLocalePacks(definition);
  const icons = installedIcons(definition);
  const { plugin_id, install_id, installation_generation } = activation;
  const current = () => {
    if (ctx.closed() || !pluginActivationOpen(activation)) return null;
    const record = ctx.records.get(install_id);
    return record?.installation_generation === installation_generation ? record : null;
  };
  const instance = {
    definition, activation, installId: install_id, partitionId: ctx.projectId,
    contribution: () => ctx.supervisor().contribution(plugin_id),
    current: () => !!current(),
    live: () => current()?.state === "running" && ctx.supervisor().state(plugin_id)?.status === "running",
    granted: (permission: string) => pluginHoldsNow(activation, permission),
  };
  if (!registry.attach(instance, reader, icons)) throw new ActionError("actions.plugin_unavailable", "Installation changed during plugin startup", { text_key: "workbench.plugin-platform.error.installation-changed" });
  const detach = () => { unwatch(); ctx.integrations.delete(detach); registry.detach(plugin_id, instance); };
  const unwatch = onPluginActivationRevoked(activation, () => { if (!pluginActivationOpen(activation)) detach(); });
  ctx.integrations.add(detach);
}

/** What the Host knows of a due entry and does not tell the plugin. */
interface DueAbout { readonly needs?: string; readonly behind?: readonly PieceOfWork[] }

async function deliverPlatformDue(
  supervisor: PluginSupervisor,
  projectId: string,
  activeDue: Set<ActiveDueEntry>,
  isClosed: () => boolean,
  pluginId: string,
  delivery: PluginDueDelivery,
  { needs, behind = [] }: DueAbout = {},
): Promise<PluginDueOutcome | undefined> {
  const instance = supervisor.activeInstance(pluginId);
  if (!instance || isClosed()) throw new ActionError("actions.plugin_unavailable", "Plugin is not running in this partition", { text_key: "common.error.plugin-unavailable" });
  const { contribution, install_id: installId } = instance;
  if (!contribution.onDue) return undefined;
  const source = instance.source?.();
  if (needs && !(source && pluginHoldsNow(source.activation, needs))) return undefined;
  const manifest = source?.manifest ?? supervisor.manifest(pluginId);
  const refusals = manifest ? pluginRefusalDoor(pluginTextOwner(manifest).prefix, source?.activation ?? contribution) : undefined;
  const handler = contribution.onDue, controller = new AbortController();
  // A replacement grant or activation cannot authorize a delivery that began under the previous one.
  const signal = pluginCallSignal(source?.activation, controller.signal)!;
  const beforeEffect = () => {
    if (isClosed() || !instance.active()) throw platformRefusal(new ActionError("actions.plugin_unavailable", "Plugin instance stopped", { text_key: "common.error.plugin-unavailable" }));
    if (signal.aborted && signal.reason instanceof ActionError) throw platformRefusal(signal.reason);
    signal.throwIfAborted();
    if (needs) source!.activation.requireGrant(needs);
  };
  const context: PluginDueContext = { project_id: projectId, plugin_id: pluginId, install_id: installId, signal, beforeEffect };
  let resolveDone!: () => void;
  const done = new Promise<void>(resolve => { resolveDone = resolve; });
  const active: ActiveDueEntry = { pluginId, controller, done };
  activeDue.add(active);
  try {
    const invoke = () => { beforeEffect(); return handler.call(contribution, structuredClone(delivery), context); };
    const outcome = await outsidePluginAction(() => ledBy(behind, () => Promise.resolve().then(() => refusals ? refusals.guard(invoke) : invoke())));
    // A reminder still requires a Host write. Do not turn an already completed job without a reminder into a retry.
    if (outcome?.reminder || (delivery.source === "overview" && outcome?.reminder === undefined)) beforeEffect();
    return outcome ?? undefined;
  } finally {
    activeDue.delete(active);
    controller.abort();
    resolveDone();
  }
}

export function createPluginPlatform(options: PluginPlatformOptions): PluginPlatform {
  if (options.journal && options.journal.db !== options.db) throw new Error("Plugin journal.db must match the project database connection");
  if (options.home === undefined) throw new Error("Plugin platform requires an explicit Home or null");
  const identity = pluginEntryIdentity();
  const consents = options.consents ?? options.home?.consents ?? null;
  // One install table in the Home (§4.2 第 1 条, batch 109): every (plugin, partition) instance
  // keeps its durable installation records, install directory and installed release packages there, while keeping its own per-partition
  // runtime state (`running`/`crashed`/idle stop) in memory so stopping or crashing partition B never corrupts partition A's running state or
  // skips A's cleanup; a person's 「停用」 in a partition is kept in its `partition_plugins` row as well, so it outlives a restart. A platform
  // given no install table runs over a partition of a Home (a test's) with the Home's own, opened here; or without a Home at all (a test's
  // standalone library) with one beside its data (`homelessInstallDatabase`).
  const partitionHome = options.installDatabase ? undefined : partitionHomeOf(options.db);
  const ownedInstalls = partitionHome === undefined ? undefined : openHomePluginStore(partitionHome).db;
  const homeInstalls = options.installDatabase ?? ownedInstalls;
  const installDb = homeInstalls ?? homelessInstallDatabase(options.db);
  // A per-partition instance reads the Home's one install table, and only for the partition it was started for.
  if (options.partitionScope && (!homeInstalls || homeInstalls === options.db || options.partitionScope.partition_id !== options.project_id)) {
    if (ownedInstalls?.isOpen) ownedInstalls.close();
    throw new Error("Partition plugin requires the Home install table and its own partition");
  }
  const instanceRecords = homeInstalls ? partitionInstanceInstallRecords(installDb) : null;
  const records: PluginRuntimeRepository = instanceRecords ?? pluginInstallRecords(installDb);
  let closed = false;
  // In a per-partition assembly, `records` overlays only this instance's in-memory running state; the installation
  // directory (`services.installations` and `services.notifications`) must see every running peer instance in this partition.
  const directoryRecords: PluginRuntimeRepository = homeInstalls && isPartitionConnection(options.db) ? pluginInstallRecords(options.db) : records;
  const installations = openPluginInstallationDirectory(installDb, directoryRecords, pluginId => supervisor.manifest(pluginId));
  const executor = new PluginHostExecutor({
    installations: installations.client, record: installId => records.get(installId),
    localePacks: identity.localePacks, projectLibrary: projectLibraryOf(options),
    // A version switch that moves a package's library writes its new edition into this platform's install table (ruling (a), batch 109-3).
    ...(options.partitionScope && homeInstalls ? { partitionScope: options.partitionScope } : {}),
    ...(options.projects ? { projects: options.projects } : {}),
    ...(options.sourcePullFetch ? { sourcePullFetch: options.sourcePullFetch } : {}),
    ...(options.sourcePullGit ? { sourcePullGit: options.sourcePullGit } : {}),
    ...(options.sourcePullIntegrations ? { sourcePullIntegrations: options.sourcePullIntegrations } : {}),
    project_id: options.project_id, actor_id: options.actor_id, artifacts: options.artifacts, processItems: options.processItems,
    actions: options.actions, home: options.home, ui: options.ui, privateStorageFor: options.privateStorageFor,
    deleteInstallationData: options.deleteInstallationData,
  });
  const directoryHome = options.home?.directory ?? partitionHome;
  const changed = () => pluginChanged(directoryHome);
  const integrations = new Set<() => void>();
  const registerIntegrations = (definition: PluginDefinition, activation: PluginStartContext) => attachPlatformIntegrations(
    { directoryHome, projectId: options.project_id, closed: () => closed, identity, records, supervisor: () => supervisor, integrations }, definition, activation);
  const runtime: PluginRuntime = new PluginRuntime(records, executor,
    { registerIntegrations, installationChanged: changed, inProcess: options.inProcess, owners: HOST_CODE_OWNERS, ...options.home ? { home: homeKey(options.home.directory), notice: pluginStartNotices(options.home.directory, options.project_id) } : {}, releaseIds: releasePackagesFor(bundledDirectoryFor(options.home?.directory)), ...consents ? { consents } : {},
      assertPresentation: manifest => assertSurfacePresentation(manifest, { db: installDb, home: options.home?.directory, projectId: options.project_id, registry: options.actions.registry }),
      actions: { ...options.actions, answers: (_manifest, { install_id }) => executor.answers(install_id) }, ...options.servicePermits ? { servicePermits: options.servicePermits } : {} });
  const supervisor = new PluginSupervisor(runtime, { changed,
    offered: (capabilityId, pluginId) => capabilityOffered(options.project_id, directoryHome, capabilityId, pluginId,
      reference => options.dependencyCheck?.(reference).available === true) });
  const view = options.managementOnly ? undefined : supervisedPluginManifests(supervisor, runtime, records, () => !closed && options.db.open !== false);
  const leaveDirectory = view ? watchPluginManifests(view, options.project_id, directoryHome) : () => {};
  // S-81: a known Home install with no active instance here cannot fall back to the shipped writer.
  const unbindArtifacts = view ? bindProjectArtifacts(options.db, { ...view,
    knownPluginIds: () => [...view.knownPluginIds(), ...runtime.list().map(record => record.plugin_id)],
  }) : () => {};
  const wiring = new PluginInputGraph({
    projectId: options.project_id, lifecycle: supervisor, canReadCommitted: () => options.db.inTransaction !== true,
    repository: new SqlitePluginWiringRepository(options.db), systemSources: SYSTEM_OUTPUT_SOURCES,
    artifacts: {
      read: reference => options.processItems.query.getArtifactVersion(options.project_id, reference) ?? options.artifacts.query.getArtifactVersion(options.project_id, reference),
      library: reference => options.artifacts.query.getArtifactVersion(options.project_id, reference),
    },
  });
  const events = new PluginEventBus({ projectId: options.project_id, lifecycle: supervisor, repository: new SqlitePluginEventsRepository(options.db) });
  const noticeHome = options.home?.directory;
  if (noticeHome) events.observeFailures(() => tellPluginEvents(noticeHome, options.project_id, events));
  const hostEvents = new PluginHostEvents({ projectId: options.project_id, lifecycle: supervisor });
  executor.attach({ supervisor, events, hostEvents, wiring, ...(options.dependencyCheck === undefined ? {} : { dependencyCheck: options.dependencyCheck }), scopeKey: options.scopeKey ?? options.project_id });
  let stopArtifactRefresh: (() => void) | undefined;
  const activeDue = new Set<ActiveDueEntry>();
  const abortDue = (pluginId?: string) => {
    for (const active of activeDue) {
      if (pluginId === undefined || active.pluginId === pluginId) {
        active.controller.abort(platformRefusal(new ActionError("actions.plugin_unavailable", "Plugin instance stopped", { text_key: "common.error.plugin-unavailable" })));
      }
    }
  };
  const shell = options.home && pluginPagesFor(options.home.directory).events;
  const detachActivation = supervisor.observeActivation(pluginId => {
    shell?.directory(options.project_id);
    const state = supervisor.state(pluginId);
    if (state?.status !== "running") abortDue(pluginId); else if (state.install_id) executor.resumeAgents(state.install_id);
    if (!stopArtifactRefresh && options.journal && supervisor.manifest(pluginId)?.ports?.inputs.length) {
      stopArtifactRefresh = observePluginArtifacts(options.project_id, options.journal, wiring);
    }
    wiring.revoke(pluginId); wiring.evaluate(pluginId); void events.resume(options.project_id);
  });
  return {
    runtime, installRecords: records,
    hasInstanceRecord: pluginId => instanceRecords?.hasLocal(pluginId) ?? false,
    invokeOwnedAction: (expected, reference, input, control) => executor.invokeOwnedAction(expected, reference, input, control),
    supervisor, events, hostEvents, wiring,
    stopProjectJobs: async projectId => {
      abortDue();
      const pendingDue = [...activeDue].map(item => item.done);
      await Promise.all([executor.stopProjectJobs(projectId), Promise.allSettled(pendingDue)]);
    },
    hasProjectWork: projectId => executor.hasProjectWork(projectId) || activeDue.size > 0,
    activeWorkCount: () => executor.activeWorkCount() + activeDue.size,
    journalCursor: () => closed ? 0 : executor.journalCursor(),
    async closeCoordination() {
      closed = true; abortDue(); installations.dispose(); leaveDirectory(); unbindArtifacts();
      stopArtifactRefresh?.(); detachActivation();
      for (const detach of integrations) detach();
      await wiring.close(); await events.close(); await hostEvents.close();
    },
    closeOwnedStores: () => { if (ownedInstalls?.isOpen) ownedInstalls.close(); },
    deliverDue: (pluginId, delivery, about) => deliverPlatformDue(supervisor, options.project_id, activeDue, () => closed, pluginId, delivery, about),
    async continueRound({ plugin_id, install_id }, session, queued) {
      const state = supervisor.state(plugin_id), contribution = supervisor.contribution(plugin_id);
      if (closed || state?.status !== "running" || state.install_id !== install_id) {
        throw new ActionError("actions.plugin_unavailable", "Plugin does not start this session's rounds here", { text_key: "common.error.plugin-unavailable" });
      }
      return executor.runJob(install_id, CONTINUE_JOB, control =>
        queued && contribution?.onContinue ? contribution.onContinue(structuredClone(session), control) : executor.goOn(install_id, session, control));
    },
    router: () => buildPlatformRouter(supervisor),
    consents, upgradeCandidates: () => supervisor.upgradeCandidates(),
    upgrade: (pluginId, definition, opt) => supervisor.upgrade(pluginId, definition, opt),
    start: (entries, control) => startPlatformEntries({ options, identity, supervisor, runtime, wiring, events, closed: () => closed }, entries, control),
  };
}

/**
 * The project's library, when the platform runs on the Host's own connection to its file (which says its file
 * and whether it is in a transaction); otherwise none, and a plugin that declares tables there does not start.
 */
function projectLibraryOf(options: PluginPlatformOptions): ProjectLibrary | null {
  const { db, journal } = options;
  if (typeof db.name !== "string" || typeof db.inTransaction !== "boolean") return null;
  return { db, path: db.name, ...(journal ? { journal: { project_id: options.project_id, actor_id: options.actor_id, writer: journal } } : {}) };
}

type PartitionInstanceState = Pick<PluginInstanceRecord, "plugin_id" | "installation_generation" | "package_digest" | "manifest_digest" | "state" | "recovery_count" | "last_error_code" | "updated_at">;

function durableInstallFieldsChanged(stored: PluginInstanceRecord, next: PluginInstanceRecord): boolean {
  return stored.installation_generation !== next.installation_generation
    || stored.plugin_id !== next.plugin_id
    || stored.publisher_id !== next.publisher_id
    || stored.package_digest !== next.package_digest
    || stored.manifest_digest !== next.manifest_digest
    || stored.deployment !== next.deployment
    || stored.selected_entrypoint !== next.selected_entrypoint
    || stored.execution !== next.execution
    || stored.installed_at !== next.installed_at
    || stored.uninstalled_at !== next.uninstalled_at
    || stored.retain_private_data !== next.retain_private_data
    || (stored.holds_owner_files === true) !== (next.holds_owner_files === true)
    || stored.package_source !== next.package_source
    || stored.went_back !== next.went_back || stored.previous?.package_digest !== next.previous?.package_digest || stored.previous?.replaced_at !== next.previous?.replaced_at
    || stored.trial?.since !== next.trial?.since || stored.trial?.source.plugin_id !== next.trial?.source.plugin_id || stored.trial?.source.ref !== next.trial?.source.ref
    || stored.grants.length !== next.grants.length
    || stored.grants.some((grant, index) => grant !== next.grants[index]);
}

/**
 * Splits durable Home installation facts (`plugin-runtime.db`) from one `(plugin, partition)` instance's ephemeral runtime state.
 * Durable installation changes (install, upgrade, grants, uninstall) persist to Home; per-partition start/stop/crash stays local to
 * this platform instance so another partition stopping or crashing never invalidates this instance's running state or skips cleanup.
 * Durable Home `disabled` / `uninstalled` and generation/edition changes still take immediate effect on reads.
 *
 * Only the stops the system makes (an error, idle) are this memory alone. A person's 「停用」 in a partition is also kept in that partition's
 * member row (`partition_plugins.disabled_at`, user decision 2026-11-28), never in the Home row: after a restart the partition's installed
 * plugins restore it off from there (`installedPackageRecovery`'s `heldOffHere`), recorded here as `disabled` again, until the person enables it.
 */
export function partitionInstanceInstallRecords(db: NonNullable<PluginPlatformOptions["installDatabase"]>): PluginRuntimeRepository & { hasLocal(pluginId: string): boolean } {
  const base = pluginInstallRecords(db);
  const local = new Map<string, PartitionInstanceState>();
  const project = (stored: PluginInstanceRecord | null): PluginInstanceRecord | null => {
    if (!stored) return null;
    if (stored.state === "uninstalled" || stored.state === "disabled") return stored;
    const instance = local.get(stored.install_id);
    if (instance
      && instance.installation_generation === stored.installation_generation
      && instance.package_digest === stored.package_digest
      && instance.manifest_digest === stored.manifest_digest) {
      return {
        ...stored,
        state: instance.state,
        recovery_count: instance.recovery_count,
        last_error_code: instance.last_error_code,
        updated_at: instance.updated_at,
      };
    }
    return stored.state === "running" ? { ...stored, state: "installed" } : stored;
  };
  return {
    hasLocal: pluginId => {
      for (const state of local.values()) if (state.plugin_id === pluginId) return true;
      return false;
    },
    get: installId => project(base.get(installId)),
    list: pluginId => base.list(pluginId).map(stored => project(stored)!),
    save(record: PluginInstanceRecord, manifest?: PluginManifest) {
      if (record.state === "uninstalled") {
        local.delete(record.install_id);
        base.save(record, manifest);
        return;
      }
      const stored = base.get(record.install_id);
      // Installs and replacements supply a manifest. Without one, the stop of an instance whose edition the Home row no longer holds (another
      // partition uninstalled, replaced or reinstalled it meanwhile) stays this instance's own and never brings that edition back.
      const lateEdition = !manifest && record.state !== "running" && stored !== null && !holdsInstalledEdition(stored, record);
      const durableChanged = !lateEdition && (!stored
        || stored.state === "uninstalled"
        || (stored.state === "disabled" && record.state === "running")
        || durableInstallFieldsChanged(stored, record));
      if (durableChanged) {
        base.save({ ...record, state: "installed", recovery_count: 0, last_error_code: null }, manifest);
      } else if (manifest) {
        base.save(stored, manifest);
      }
      local.set(record.install_id, {
        plugin_id: record.plugin_id,
        installation_generation: record.installation_generation,
        package_digest: record.package_digest,
        manifest_digest: record.manifest_digest,
        state: record.state,
        recovery_count: record.recovery_count,
        last_error_code: record.last_error_code,
        updated_at: record.updated_at,
      });
    },
  };
}

/**
 * Bind what the running plugins' Manifests declare as defaults (BL-087, W4-03): each input port's `default_source` and each
 * plugin's default input group. Only where nothing was previously chosen: a port that already reads another plugin's output or a
 * fixed 成果 version the person gave it keeps what it reads (installing a default would also drop that fixed version), and a
 * plugin whose group was selected keeps it. A default whose source is not running here (in this platform or another instance of the same
 * partition), has no such output, or offers another type is left unbound, as the person would find it; the source's instance joining the
 * partition binds it then.
 *
 * Apply an agreed default to its declared source UUID and port (S-76). Revocation removes an automatic binding.
 * The person's own port choice and an already selected input group keep their existing behavior.
 */
export function bindDeclaredDefaults(platform: PluginPlatform, projectId: string, actorId: string): void {
  if (!platform.supervisor.enabledPluginIds().some(id => {
    const ports = platform.supervisor.manifest(id)?.ports;
    return ports?.inputs.length || ports?.input_groups?.length;
  })) return;
  const rows = new Map<string, readonly PluginConsentRecord[]>();
  const agreed = (manifest: PluginManifest, kind: PluginConsentKind, subject: string): boolean => {
    if (!rows.has(manifest.plugin_uuid)) rows.set(manifest.plugin_uuid, platform.consents?.consents(manifest.plugin_uuid) ?? []);
    return consentStands(rows.get(manifest.plugin_uuid)!, kind, subject);
  };
  // A running plugin or a platform producer can supply the declared output.
  const sourceOf = (pluginId: string) => {
    const system = systemOutputSource(pluginId);
    if (system) return { outputs: system.outputs };
    // A plugin of this platform, or one another instance of the same partition runs (`PartitionPeers`).
    const manifest = platform.wiring.sourceManifest(pluginId);
    return manifest ? { outputs: manifest.ports?.outputs ?? [] } : undefined;
  };
  const wiring = (target: PluginManifest, port: string, source: { plugin_id: string; port: string }): boolean => {
    const available = sourceOf(source.plugin_id);
    return available !== undefined && agreed(target, "default_wiring", consentSubject.defaultWiring(port, source));
  };
  for (const target of platform.wiring.view().plugins) {
    const manifest = platform.supervisor.manifest(target.plugin_id);
    if (!manifest) continue;
    for (const input of manifest.ports?.inputs ?? []) {
      const current = target.ports.find(port => port.port === input.port);
      // A source that runs nowhere here now takes its default off (S-78); its plugin's start in this platform or another instance of the
      // partition binds it again (`PartitionPeers`: each plugin's activation has the others bind their defaults again).
      if (current?.origin === "default" && current.source && !wiring(manifest, input.port, { plugin_id: current.source.source_plugin_id, port: current.source.source_port })) {
        platform.wiring.unbind(target.plugin_id, input.port);
        continue;
      }
      const source = input.default_source;
      if (!source || !wiring(manifest, input.port, source)) continue;
      const output = sourceOf(source.plugin_id)?.outputs.find(port => port.port === source.port);
      if (!output || portTypeKey(output.artifact_type_id, output.schema_version) !== portTypeKey(input.artifact_type_id, input.schema_version)) continue;
      if (current?.source || current?.artifact) continue;
      platform.wiring.bind({ project_id: projectId, actor_id: actorId, target_plugin_id: target.plugin_id, target_port: input.port,
        source_plugin_id: source.plugin_id, source_port: source.port, origin: "default" });
    }
    const group = manifest.ports?.input_groups?.find(candidate => candidate.default === true);
    if (group && agreed(manifest, "default_group", consentSubject.defaultGroup(group.group_id)) && platform.wiring.selectedGroup(target.plugin_id) === undefined) {
      platform.wiring.selectInputGroup(target.plugin_id, group.group_id);
    }
  }
  platform.wiring.evaluateAll();
}

/** The parts of a platform that closing it touches. */
type ClosingPlatform = Pick<PluginPlatform, "runtime" | "supervisor">;

/**
 * Closes one plugin of a platform that is closing. Closing a project or the Host is not switching a plugin off: it is stopped with its record
 * kept enabled (`preserve_enabled`), and then revoked (the supervisor's own revoke would stop it as disabled). The Host does not start a
 * plugin whose record is disabled; a project restarts it all the same (BL-755, choice A), so there only the stored state differs.
 *
 * Only a record the Runtime itself reports as running is stopped. The Supervisor does not see everything the Runtime records: a plugin it counts as
 * running may have crashed there, or been stopped with `preserve_enabled` by someone else (now `installed`), and one it counts as failed may still
 * run there (an upgrade refused before the Runtime was asked, T-227b). The Runtime refuses a shutdown stop of one that is not running
 * (`state_invalid`), as it does of a quarantined one, so those are left as they are, and still revoked.
 *
 * Only this installation's record is read, so one that cannot be read does not keep another from being closed. A record that is gone is still
 * stopped: the instance it activated in this process is let go, and the stop reports the missing record (T-124). A record that cannot be read for
 * any other reason is not stopped. Either is one entry of `failures`, not the end of the loop; the caller throws them together once every plugin
 * has been closed.
 */
export async function closePlugin(platform: ClosingPlatform, pluginId: string, installId: string | null, failures: unknown[]): Promise<void> {
  const failed = failures.length;
  if (installId) await shutdownStop(platform, installId, failures);
  platform.supervisor.revoke(pluginId, { preserve_enabled: true });
  // A start, recovery or upgrade already under way (an input's first delivery can begin one) sees the revoke when it ends and stops
  // what it started, kept enabled as this close's own stop is; the close waits for that, so nothing it started outlives the platform.
  // One still live then, whose stop above did not already fail (a rollback could not stop it), is stopped here, and that failure is this close's.
  await platform.supervisor.settle(pluginId);
  if (installId && failures.length === failed && platform.runtime.contribution(installId) !== null) await shutdownStop(platform, installId, failures);
}

/**
 * The installation the Supervisor holds for the plugin, whatever it counts it as: the one its revoke would stop. A failed upgrade can leave it
 * counting the plugin as failed with the installation the Runtime still runs, and that one is stopped kept enabled too (T-227b); whether a
 * close stops it is still the Runtime's answer (shutdownStops).
 */
export function supervisedInstall(platform: ClosingPlatform, pluginId: string): string | null {
  return platform.supervisor.state(pluginId)?.install_id ?? null;
}

/** The shutdown stop of one installation, when shutdownStops says so. The read is inside the try: a record the Runtime cannot give is one failure of this close, not the end of the loop. */
async function shutdownStop(platform: ClosingPlatform, installId: string, failures: unknown[]): Promise<void> {
  try { if (shutdownStops(platform, installId)) await platform.runtime.stop(installId, { preserve_enabled: true }); } catch (error) { failures.push(error); }
}

/** Whether a close stops this installation: one that is running, holds a live instance in this process, or whose record is gone (the stop lets its instance go). */
function shutdownStops(platform: ClosingPlatform, installId: string): boolean {
  try { return platform.runtime.get(installId).state === "running" || platform.runtime.contribution(installId) !== null; } catch (error) {
    if (errorCode(error) === "plugin.definition_missing") return true;
    throw error;
  }
}

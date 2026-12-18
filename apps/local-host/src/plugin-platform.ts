import { definitionOrigin, onPluginActivationRevoked, platformRefusal, pluginActivationOpen, pluginHoldsNow, pluginRefusalDoor, type PluginLocaleReader } from "@molis-ai/molis-work-plugin-runtime";
import { pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { hasIntegrationDeclarations } from "./integration-declarations.js";
import { integrationRegistryFor } from "./integration-registry.js";
import { installedIcons, installedLocalePacks } from "./installed-code-definition.js";
import { buildRegistration } from "./plugin-registry.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { SYSTEM_OUTPUT_SOURCES } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { openPluginInstallationDirectory } from "./plugin-installation-directory.js";
import { pluginChanged, supervisedPluginManifests, watchPluginManifests } from "./effective-plugin-manifests.js";
import { bindProjectArtifacts } from "./declared-types.js";
import { homelessInstallDatabase, isPartitionConnection, partitionHomeOf, pluginInstallRecords } from "./plugin-install-records.js";
import { openHomePluginStore } from "./home-plugin-store.js";
import type { ArtifactsApplicationApi, ProcessItemsApplicationApi } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type {
  PluginDefinition,
  PluginStartControl,
  PluginDueContext,
  PluginDueDelivery,
  PluginDueOutcome,
  PluginInstanceRecord,
  PluginManifest,
  PluginPrivateStorage,
  PluginRuntimeRepository,
  PluginStartContext,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiHostApi } from "@molis-ai/molis-work-contracts/platform/ui";

import {
  PluginEventBus,
  PluginHostEvents,
  PluginInputGraph,
  PluginRouteRouter,
  PluginRuntime,
  PluginSupervisor,
  SqlitePluginEventsRepository,
  SqlitePluginWiringRepository,
  holdsInstalledEdition,
  outsidePluginAction,
  type InProcessAdmission,
  type PluginConsentLedger,
  type PluginEventsDatabase,
  type PluginSupervisorEntry,
  type PluginUpgradeCandidate,
  type PluginSupervisorReport,
  type PluginWiringDatabase,
} from "@molis-ai/molis-work-plugin-runtime";

import { PluginHostExecutor, type PluginHostExecutorOptions } from "./plugin-executor.js";
import { bundledDirectoryFor, type PluginPlatformHome } from "./home-side.js";
import type { LocalSqliteJournal } from "@molis-ai/molis-work-storage";
import { observePluginArtifacts } from "./plugin-artifact-refresh.js";
import { pluginEntryIdentity } from "./plugin-entry-identity.js";
import { HOST_CODE_OWNERS } from "./host-code-owners.js";
import { releasePackagesFor } from "./host-plugin-ids.js";
import type { ProjectLibrary } from "./plugin-executor.js";
import { assertHomeOnlyDeclarations } from "./plugin-declared-services.js";
import type { PluginDependencyCheck } from "./plugin-actions-client.js";
import { assertSurfacePresentation } from "./surface-installation.js";
import { pluginStartNotices } from "./partition-observation.js";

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
  sourcePullGit?: import("./source-git-snapshot.js").SnapshotGit;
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
  partitionScope?: import("./partition-plugin-assembly.js").PartitionPluginScope;
  /**
   * The definitions the partition's other instances may run: a default wiring's source among them is one the Host agrees to on its build's
   * behalf when it installs a plugin here, as for a source in this platform's own start list (`PluginSupervisor` `peerSources`).
   */
  peerSources?: (pluginId: string) => PluginPlatformEntry | undefined;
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
   * Answers its outcome, or undefined when it gives no handler; refused when the plugin is not running here.
   */
  deliverDue(pluginId: string, delivery: PluginDueDelivery): Promise<PluginDueOutcome | undefined>;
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
  const directoryRecords: PluginRuntimeRepository = homeInstalls && isPartitionConnection(options.db)
    ? pluginInstallRecords(options.db)
    : records;
  const installations = openPluginInstallationDirectory(installDb, directoryRecords, pluginId => supervisor.manifest(pluginId));
  const executor = new PluginHostExecutor({
    installations: installations.client, record: installId => records.get(installId),
    localePacks: identity.localePacks,
    projectLibrary: projectLibraryOf(options),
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
  function registerIntegrations(definition: PluginDefinition, activation: PluginStartContext): void {
    // A closing platform offers nothing, and the stop that follows ends this start like any other.
    if (closed || !directoryHome || !hasIntegrationDeclarations(definition.manifest)) return;
    const registry = integrationRegistryFor(directoryHome);
    const origin = definitionOrigin(definition);
    const reader = identity.localePacks(definition) ?? installedLocalePacks(definition);
    const icons = installedIcons(definition) ?? buildRegistration(origin.manifest)?.iconDataUris;
    const { plugin_id, install_id, installation_generation } = activation;
    const current = () => {
      if (closed || !pluginActivationOpen(activation)) return null;
      const record = records.get(install_id);
      return record?.installation_generation === installation_generation ? record : null;
    };
    const instance = {
      definition, installId: install_id, partitionId: options.project_id,
      contribution: () => supervisor.contribution(plugin_id),
      current: () => !!current(),
      live: () => current()?.state === "running" && supervisor.state(plugin_id)?.status === "running",
      granted: (permission: string) => pluginHoldsNow(activation, permission),
    };
    if (!registry.attach(instance, reader, icons)) throw new ActionError("actions.plugin_unavailable", "Installation changed during plugin startup", { text_key: "workbench.plugin-platform.error.installation-changed" });
    const detach = () => {
      unwatch();
      integrations.delete(detach);
      registry.detach(plugin_id, instance);
    };
    const unwatch = onPluginActivationRevoked(activation, () => {
      if (!pluginActivationOpen(activation)) detach();
    });
    integrations.add(detach);
  }
  const runtime: PluginRuntime = new PluginRuntime(records, executor,
    { registerIntegrations, installationChanged: changed, inProcess: options.inProcess, owners: HOST_CODE_OWNERS, ...options.home ? { notice: pluginStartNotices(options.home.directory, options.project_id) } : {}, releaseIds: releasePackagesFor(bundledDirectoryFor(options.home?.directory)), ...consents ? { consents } : {},
      assertPresentation: manifest => assertSurfacePresentation(manifest, { db: installDb, home: options.home?.directory, projectId: options.project_id, registry: options.actions.registry }),
      actions: options.actions, ...options.servicePermits ? { servicePermits: options.servicePermits } : {} });
  const supervisor = new PluginSupervisor(runtime, {
    changed,
    ...options.peerSources ? { peerSources: options.peerSources } : {},
  });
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
      read: (reference) => options.processItems.query.getArtifactVersion(options.project_id, reference) ?? options.artifacts.query.getArtifactVersion(options.project_id, reference),
      library: (reference) => options.artifacts.query.getArtifactVersion(options.project_id, reference),
    },
  });
  const events = new PluginEventBus({ projectId: options.project_id, lifecycle: supervisor, repository: new SqlitePluginEventsRepository(options.db) });
  const hostEvents = new PluginHostEvents({ projectId: options.project_id, lifecycle: supervisor });
  executor.attach({ supervisor, events, hostEvents, wiring, ...(options.dependencyCheck === undefined ? {} : { dependencyCheck: options.dependencyCheck }), scopeKey: options.scopeKey ?? options.project_id });
  let stopArtifactRefresh: (() => void) | undefined;
  const activeDue = new Set<{ pluginId: string; controller: AbortController; done: Promise<void> }>();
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
    if (supervisor.state(pluginId)?.status !== "running") abortDue(pluginId);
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
    closeOwnedStores() {
      if (ownedInstalls?.isOpen) ownedInstalls.close();
    },
    async deliverDue(pluginId, delivery) {
      const state = supervisor.state(pluginId), contribution = supervisor.contribution(pluginId);
      const installId = state?.install_id;
      const current = () => !closed && supervisor.state(pluginId)?.status === "running" && supervisor.state(pluginId)?.install_id === installId;
      if (!installId || !contribution || !current()) throw new ActionError("actions.plugin_unavailable", "Plugin is not running in this partition", { text_key: "common.error.plugin-unavailable" });
      if (!contribution.onDue) return undefined;
      const source = supervisor.activeInstance(pluginId)?.source?.();
      const manifest = source?.manifest ?? supervisor.manifest(pluginId);
      const refusals = manifest ? pluginRefusalDoor(pluginTextOwner(manifest).prefix, source?.activation ?? contribution) : undefined;
      const handler = contribution.onDue, controller = new AbortController();
      const beforeEffect = () => {
        if (controller.signal.aborted || !current()) throw platformRefusal(new ActionError("actions.plugin_unavailable", "Plugin instance stopped", { text_key: "common.error.plugin-unavailable" }));
      };
      const context: PluginDueContext = { project_id: options.project_id, plugin_id: pluginId, install_id: installId, signal: controller.signal, beforeEffect };
      let resolveDone!: () => void;
      const done = new Promise<void>(resolve => { resolveDone = resolve; });
      const active = { pluginId, controller, done };
      activeDue.add(active);
      try {
        const invoke = () => {
          beforeEffect();
          return handler.call(contribution, structuredClone(delivery), context);
        };
        const outcome = await outsidePluginAction(() => Promise.resolve().then(() => refusals ? refusals.guard(invoke) : invoke()));
        return outcome ?? undefined;
      } finally {
        activeDue.delete(active);
        controller.abort();
        resolveDone();
      }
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
    list: () => base.list().map(stored => project(stored)!),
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
